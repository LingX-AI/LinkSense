//go:build desktop_local_codex_integration

package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestLocalCodexInstalledCLIImageRelay(t *testing.T) {
	const model = "gpt-5.5"
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Second)
	defer cancel()
	cli, status := discoverLocalCodex(ctx, os.Getenv("LINKSENSE_TEST_CODEX_PATH"))
	if status.State != LocalCodexReady {
		t.Fatalf("installed CLI not ready: %+v", status)
	}
	private := t.TempDir()
	home := filepath.Join(private, "account")
	workspace, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := secureRuntimeDirectory(home); err != nil {
		t.Fatal(err)
	}
	attach := func(name, mime string, data []byte) string {
		t.Helper()
		stored, err := storeLocalCodexImage(home, name, mime, data)
		if err != nil {
			t.Fatal(err)
		}
		return stored.ID
	}
	large := largeLocalCodexTestPNG(t)
	ids := []string{
		attach("fixture-a.png", "image/png", large),
		attach("fixture-b.png", "image/png", large),
		attach("fixture.gif", "image/gif", localCodexTestGIF(t)),
		attach("fixture-c.png", "image/png", localCodexTestPNG(t)),
	}
	paths, err := resolveLocalCodexImagePaths(home, ids)
	if err != nil {
		t.Fatal(err)
	}
	var wantImages [][32]byte
	for _, path := range paths {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		wantImages = append(wantImages, sha256.Sum256(data))
	}
	var grants, requests atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case localModelGrantPath:
			grants.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"success":true,"data":{"token":"image-fixture-grant"}}`)
		case localModelResponsesPath:
			if r.Header.Get("Authorization") != "Bearer image-fixture-grant" {
				t.Error("gateway did not receive the fixture grant from the relay")
			}
			body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, localModelMaxBody))
			var request struct {
				Model string
				Input []struct {
					Content []struct {
						Type     string
						ImageURL string `json:"image_url"`
					}
				}
			}
			if err != nil || json.Unmarshal(body, &request) != nil || request.Model != model {
				t.Errorf("invalid outbound request (%d bytes): %v", len(body), err)
				http.Error(w, "invalid fixture request", http.StatusBadRequest)
				return
			}
			var gotImages [][32]byte
			for _, item := range request.Input {
				for _, part := range item.Content {
					if part.Type != "input_image" {
						continue
					}
					prefix, b64, _ := strings.Cut(part.ImageURL, ",")
					data, err := base64.StdEncoding.DecodeString(b64)
					if prefix != "data:image/png;base64" || err != nil {
						t.Error("invalid PNG data URL in native outbound request")
					}
					gotImages = append(gotImages, sha256.Sum256(data))
				}
			}
			if !reflect.DeepEqual(gotImages, wantImages) {
				t.Errorf("Codex image count or contents changed: got %d images, want %d", len(gotImages), len(wantImages))
			}
			sequence := requests.Add(1)
			t.Logf("native image request %d: %d bytes and %d PNGs", sequence, len(body), len(gotImages))
			w.Header().Set("Content-Type", "text/event-stream")
			localCodexSSEFixture(t, w, sequence, map[string]any{
				"type": "message", "id": "fixture-image-answer", "role": "assistant", "status": "completed",
				"content": []map[string]any{{"type": "output_text", "text": "Checked.", "annotations": []any{}}},
			}, "Checked.")
		default:
			t.Error("unexpected request to the image gateway fixture")
			http.NotFound(w, r)
		}
	}))
	defer gateway.Close()
	server, err := url.Parse(gateway.URL)
	if err != nil {
		t.Fatal(err)
	}
	d := &Desktop{server: server, serverProfile: testServerProfile(server.String())}
	d.session = &sessionTransport{server: server, base: gateway.Client().Transport, account: &d.account}
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	lease, ok := d.account.lease()
	if !ok || !d.account.setAccessToken(lease, "image-fixture-access", time.Now().Add(time.Hour)) {
		t.Fatal("could not establish the fixture lease")
	}
	relay, err := d.startLocalCodexRelay(ctx, lease)
	if err != nil {
		t.Fatal(err)
	}
	defer relay.close()
	events := make(chan LocalCodexEvent, 128)
	start := func() *localCodexClient {
		t.Helper()
		client, err := startLocalCodex(ctx, cli, home, private, relay.url, relay.token, func(event LocalCodexEvent) {
			select {
			case events <- event:
			case <-ctx.Done():
			}
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(client.Close)
		return client
	}
	run := func(client *localCodexClient, thread, prompt string, wantError LocalCodexErrorCode, paths ...string) string {
		t.Helper()
		turn, uncertain, err := client.StartTurnWithClientID(ctx, thread, model, "", prompt, newLocalRootID(), localCodexApprovalOnRequest, paths...)
		if err != nil || uncertain {
			t.Fatalf("start image turn: uncertain=%t err=%v", uncertain, err)
		}
		wantStatus := "completed"
		if wantError != "" {
			wantStatus = "failed"
		}
		for {
			select {
			case event := <-events:
				if event.Kind != "turnCompleted" || event.TurnID != turn.ID {
					continue
				}
				if event.Turn == nil || event.Turn.Status != wantStatus || event.Turn.ErrorCode != wantError {
					t.Fatalf("image turn outcome = %+v, want %s / %q", event.Turn, wantStatus, wantError)
				}
				return turn.ID
			case <-ctx.Done():
				t.Fatalf("waiting for image turn: %v", ctx.Err())
			}
		}
	}
	client := start()
	thread, err := client.Create(ctx, workspace, model)
	if err != nil {
		t.Fatal(err)
	}
	first := run(client, thread.ID, "", "", paths...)
	client.Close()
	client = start()
	if _, err := client.Resume(ctx, thread.ID, workspace, model); err != nil {
		t.Fatal(err)
	}
	page, err := client.History(ctx, thread.ID, "")
	if err != nil || len(page.Turns) != 1 || page.Turns[0].ID != first || len(page.Turns[0].Items) == 0 ||
		page.Turns[0].Items[0].ImageCount != len(ids) {
		t.Fatalf("image-only turn missing from history after restart: %v", err)
	}
	run(client, thread.ID, "Follow up on the images.", "")
	// A valid second attachment batch exceeds the relay cap when Codex includes history.
	run(client, thread.ID, "Compare with two more images.", LocalCodexErrorRequestTooLarge, paths[:2]...)
	if grants.Load() != 2 || requests.Load() != 2 {
		t.Fatalf("oversized request reached gateway: got %d grants and %d requests, want 2 of each", grants.Load(), requests.Load())
	}
}
