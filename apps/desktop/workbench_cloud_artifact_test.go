package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestWorkbenchCloudArtifactCommitsOnlyAnAuthorizedCompleteDownload(t *testing.T) {
	const owner = "10000000-0000-4000-8000-000000000001"
	const conversation = "20000000-0000-4000-8000-000000000001"
	const file = "20000000-0000-4000-8000-000000000002"
	const report = "Synthetic cloud report\n"
	for _, scenario := range []string{"complete", "capacity", "expired", "unauthorized", "truncated", "sign-out", "navigation", "active-writer"} {
		t.Run(scenario, func(t *testing.T) {
			d := &Desktop{dataRoot: t.TempDir()}
			page := &mygo.Page{}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != fmt.Sprintf("/api/v1/conversations/%s/files/%s/download", conversation, file) ||
					r.URL.RawQuery != "execution_target=cloud" ||
					r.Header.Get("Authorization") != "Bearer native-access-test" || r.Header.Get("Cookie") != "" {
					t.Error("the save did not use the authenticated cloud artifact route")
					w.WriteHeader(http.StatusForbidden)
					return
				}
				if scenario == "unauthorized" {
					w.WriteHeader(http.StatusForbidden)
					return
				}
				w.Header().Set("Content-Disposition", "attachment; filename=report.txt")
				size := len(report)
				if scenario == "truncated" {
					size++
				}
				w.Header().Set("Content-Length", strconv.Itoa(size))
				if scenario == "sign-out" {
					d.session.requestSignOut()
				}
				if scenario == "navigation" {
					cancel()
					d.downloads.navigated(page)
				}
				_, _ = io.WriteString(w, report)
			}))
			defer server.Close()
			origin, err := url.Parse(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			d.server = origin
			d.session = &sessionTransport{server: origin, base: server.Client().Transport, account: &d.account}
			d.account.set(owner, time.Now().Add(time.Minute))
			lease, ok := d.account.lease()
			if !ok || !d.account.setAccessToken(lease, "native-access-test", time.Now().Add(time.Minute)) {
				t.Fatal("the fixture could not establish a native account lease")
			}
			destination := t.TempDir()
			parent, err := filepath.EvalSymlinks(destination)
			if err != nil {
				t.Fatal(err)
			}
			target := filepath.Join(parent, "renamed.txt")
			const original = "Original file"
			if err := os.WriteFile(target, []byte(original), 0o600); err != nil {
				t.Fatal(err)
			}
			if scenario == "capacity" {
				for range artifactDownloadMaximum {
					if _, err := d.downloads.begin(lease, page); err != nil {
						t.Fatal(err)
					}
				}
			}
			now := time.Now()
			d.downloads.now = func() time.Time { return now }
			handle, err := d.downloads.begin(lease, page)
			if (scenario == "capacity" && !errors.Is(err, errArtifactDownloadUnavailable)) ||
				(scenario != "capacity" && err != nil) {
				t.Fatalf("new handle state: %v", err)
			}
			if scenario == "expired" {
				now = now.Add(artifactDownloadLifetime)
			}
			if scenario == "active-writer" && !d.downloads.untracked(page, "test-writer", target) {
				t.Fatal("fixture could not set up an active writer")
			}
			saved, err := d.saveCloudArtifact(ctx, lease, conversation, file, target, handle)
			wantContent := original
			if scenario == "complete" || scenario == "capacity" || scenario == "expired" {
				wantContent = report
				if saved == nil || saved.Name != "renamed.txt" || err != nil {
					t.Fatalf("complete save did not return its actual basename: %+v, %v", saved, err)
				}
				if scenario == "complete" {
					if saved.Handle != handle {
						t.Fatal("successful native save did not offer its own Finder ticket")
					}
					ticket, ok := d.downloads.takeCompleted(page, saved.Handle)
					if !ok {
						t.Fatal("the saved file did not have a completed ticket")
					}
					path, err := artifactDownloadRevealPath(ticket)
					if err != nil || path != target || !d.account.matches(ticket.lease) {
						t.Fatalf("completed ticket lacks file or account provenance: %q, %v", path, err)
					}
					if _, ok := d.downloads.takeCompleted(page, saved.Handle); ok {
						t.Fatal("the completed handle could be replayed")
					}
				} else if saved.Handle != "" {
					t.Fatal("without available tracker capacity or a live ticket, Save As must return only the name")
				}
			} else if saved != nil || err == nil {
				t.Fatal("an incomplete or invalidated download was committed")
			}
			got, err := os.ReadFile(target)
			if err != nil || string(got) != wantContent {
				t.Fatalf("destination content = %q, want %q, error = %v", got, wantContent, err)
			}
			entries, err := os.ReadDir(destination)
			if err != nil || len(entries) != 1 {
				t.Fatalf("a temporary file escaped cleanup: %v, %v", entries, err)
			}
		})
	}
}
