//go:build desktop_local_codex_integration

package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestLocalCodexInstalledCLIReview(t *testing.T) {
	const (
		model        = "gpt-5.5"
		token        = "local-codex-review-fixture"
		findingTitle = "Use a specific fixture label"
		findingBody  = "A descriptive label makes the fixture easier to identify."
		filename     = "review-fixture.go"
	)
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	cli, status := discoverLocalCodex(ctx, os.Getenv("LINKSENSE_TEST_CODEX_PATH"))
	if status.State != LocalCodexReady {
		t.Fatalf("installed CLI not ready: %+v", status)
	}
	workspace, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	git := exec.CommandContext(ctx, "git", "init", "--quiet", "--template=")
	git.Dir = workspace
	git.Env = append(desktopRuntimeEnvironment(os.Environ()), "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL="+os.DevNull)
	if output, err := git.CombinedOutput(); err != nil {
		t.Fatalf("initialize review workspace: %v\n%s", err, output)
	}
	path := filepath.Join(workspace, filename)
	if err := os.WriteFile(path, []byte("package fixture\n\nconst Label = \"sample\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	review, err := json.Marshal(map[string]any{
		"findings": []map[string]any{{
			"title": findingTitle, "body": findingBody, "confidence_score": 0.9, "priority": 2,
			"code_location": map[string]any{
				"absolute_file_path": path, "line_range": map[string]int{"start": 3, "end": 3},
			},
		}},
		"overall_correctness": "patch is incorrect", "overall_explanation": "The fixture needs a clearer label.",
		"overall_confidence_score": 0.9,
	})
	if err != nil {
		t.Fatal(err)
	}
	var requests atomic.Int32
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Model  string
			Stream bool
		}
		if r.Method != http.MethodPost || r.URL.Path != "/v1/responses" || r.Header.Get("Authorization") != "Bearer "+token ||
			json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&body) != nil || body.Model != model || !body.Stream {
			t.Error("unexpected reviewer model request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		sequence := requests.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		localCodexSSEFixture(t, w, sequence, map[string]any{
			"type": "message", "id": "review-result", "role": "assistant", "status": "completed",
			"content": []map[string]any{{"type": "output_text", "text": string(review), "annotations": []any{}}},
		}, string(review))
	}))
	defer relay.Close()
	events := make(chan LocalCodexEvent, 64)
	private := t.TempDir()
	client, err := startLocalCodex(ctx, cli, filepath.Join(private, "account"), private, relay.URL+"/v1", token, func(event LocalCodexEvent) {
		select {
		case events <- event:
		case <-ctx.Done():
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	thread, err := client.Create(ctx, workspace, model)
	if err != nil {
		t.Fatalf("create review thread: %v", err)
	}
	turn, err := client.Review(ctx, thread.ID)
	if err != nil || turn.Status != "inProgress" {
		t.Fatalf("start native review: status=%q, %v", turn.Status, err)
	}
	var started bool
	var projected *LocalCodexItem
reviewCompleted:
	for {
		select {
		case event := <-events:
			if event.ThreadID != thread.ID || event.TurnID != turn.ID {
				continue
			}
			if item := event.Item; item != nil && item.Kind == "review" {
				if event.Kind == "itemStarted" && item.Status == "inProgress" && item.Text == "current changes" {
					started = true
				}
				if event.Kind == "itemCompleted" && item.Status == "completed" {
					projected = item
				}
			}
			if event.Kind == "turnCompleted" {
				if event.Turn == nil || event.Turn.Status != "completed" {
					t.Fatalf("native review did not complete: %+v", event.Turn)
				}
				break reviewCompleted
			}
		case <-client.Done():
			t.Fatal("App Server closed during review")
		case <-ctx.Done():
			t.Fatalf("wait for native review: %v", ctx.Err())
		}
	}
	if !started || projected == nil || !strings.Contains(projected.Text, findingTitle) ||
		!strings.Contains(projected.Text, findingBody) || !strings.Contains(projected.Text, filename+":3-3") {
		t.Fatalf("expected completed findings for the uncommitted file and line, got %+v", projected)
	}
	history, err := client.History(ctx, thread.ID, "")
	if err != nil {
		t.Fatalf("read native review history: %v", err)
	}
	if !slices.ContainsFunc(history.Turns, func(stored LocalCodexTurn) bool {
		return stored.ID == turn.ID && stored.Status == "completed" && slices.ContainsFunc(stored.Items, func(item LocalCodexItem) bool {
			return item.Kind == "review" && item.Status == "completed" && item.Text == projected.Text
		})
	}) {
		t.Fatal("native turn history did not contain the completed review findings")
	}
	if requests.Load() != 1 {
		t.Errorf("review inference requests=%d, want 1", requests.Load())
	}
}
