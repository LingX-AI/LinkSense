package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func writeLocalCodexFileFixtures(t *testing.T, root string, names ...string) {
	t.Helper()
	for _, name := range names {
		full := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(full), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte("fixture contents"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestLocalCodexFilesBrowseOnlyImmediateValidEntries(t *testing.T) {
	root := artifactTestRoot(t)
	writeLocalCodexFileFixtures(t, root, "folder/My Résumé.md", "README.md", ".editorconfig",
		".git/config", "folder/.git", "node_modules/package/test.js", "Git~1/config")
	if runtime.GOOS != "windows" {
		writeLocalCodexFileFixtures(t, root, "a:notes.md", "invalid\tname.txt", "invalid\\name.txt")
	}
	want := []LocalCodexFileEntry{
		{Path: "folder", Kind: "directory"}, {Path: "node_modules", Kind: "directory"},
		{Path: ".editorconfig", Kind: "file"}, {Path: "README.md", Kind: "file"},
	}
	if runtime.GOOS != "windows" {
		want = append(want, LocalCodexFileEntry{Path: "a:notes.md", Kind: "file"})
	}
	listing, err := browseLocalCodexFiles(t.Context(), root, "", " ")
	if err != nil || listing.Truncated || !slices.Equal(listing.Entries, want) {
		t.Fatalf("root browse = %+v, %v, want %v", listing, err, want)
	}
	listing, err = browseLocalCodexFiles(t.Context(), root, "folder", "")
	if want := []LocalCodexFileEntry{{Path: "folder/My Résumé.md", Kind: "file"}}; err != nil || listing.Truncated || !slices.Equal(listing.Entries, want) {
		t.Fatalf("folder browse = %+v, %v, want %v", listing, err, want)
	}

	listing, err = browseLocalCodexFiles(t.Context(), root, "", "missing")
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(listing)
	if err != nil || string(encoded) != `{"entries":[],"truncated":false}` {
		t.Fatalf("empty listing JSON = %s, %v", encoded, err)
	}
}

func TestLocalCodexFilesSearchRanksNamesAndSkipsGeneratedSubtrees(t *testing.T) {
	root := artifactTestRoot(t)
	writeLocalCodexFileFixtures(t, root, "docs/README.md", "docs/old-Readme.md.bak", "docs/readme.md assets/note.txt",
		"alternate/README.md", "docs/node_modules/README.md", "build/README.md", ".git/README.md")
	listing, err := browseLocalCodexFiles(t.Context(), root, "docs", "  ReAdMe.MD  ")
	want := []LocalCodexFileEntry{
		{Path: "docs/README.md", Kind: "file"}, {Path: "docs/old-Readme.md.bak", Kind: "file"},
		{Path: "docs/readme.md assets/note.txt", Kind: "file"},
	}
	if err != nil || listing.Truncated || !slices.Equal(listing.Entries, want) {
		t.Fatalf("search = %+v, %v, want %v", listing, err, want)
	}
	listing, err = browseLocalCodexFiles(t.Context(), root, "", "readme.md")
	want = append([]LocalCodexFileEntry{{Path: "alternate/README.md", Kind: "file"}}, want...)
	if err != nil || listing.Truncated || !slices.Equal(listing.Entries, want) {
		t.Fatalf("root search = %+v, %v, want %v", listing, err, want)
	}
	listing, err = browseLocalCodexFiles(t.Context(), root, "docs/node_modules", "")
	want = []LocalCodexFileEntry{{Path: "docs/node_modules/README.md", Kind: "file"}}
	if err != nil || listing.Truncated || !slices.Equal(listing.Entries, want) {
		t.Fatalf("explicit generated directory browse = %+v, %v, want %v", listing, err, want)
	}
}

func TestLocalCodexFilesRejectsInvalidDirectoryPaths(t *testing.T) {
	root := artifactTestRoot(t)
	writeLocalCodexFileFixtures(t, root, "sub/a.txt", ".git/config", "Git~1/config")
	for _, name := range []string{".", "..", "../sub", "sub/", "sub\\a.txt", "sub/../sub", "sub//a.txt",
		"sub/a.txt", ".git", "Git~1", "sub\t", filepath.Join(root, "sub")} {
		if _, err := browseLocalCodexFiles(t.Context(), root, name, ""); !errors.Is(err, errLocalCodexArtifact) {
			t.Errorf("accepted directory %q: %v", name, err)
		}
	}
}

func TestLocalCodexFilesIgnoresSymbolicLinks(t *testing.T) {
	root, outside := artifactTestRoot(t), artifactTestRoot(t)
	writeLocalCodexFileFixtures(t, root, "docs/safe.txt")
	writeLocalCodexFileFixtures(t, outside, "child/private.txt")
	for name, target := range map[string]string{
		"outside-dir": outside, "inside-dir": "docs", "file-link.txt": filepath.Join(outside, "child", "private.txt"),
	} {
		if err := os.Symlink(target, filepath.Join(root, name)); err != nil {
			const windowsPrivilegeNotHeld = syscall.Errno(1314)
			if runtime.GOOS == "windows" && (errors.Is(err, os.ErrPermission) || errors.Is(err, windowsPrivilegeNotHeld)) {
				t.Skip("Windows test environment does not grant symlink creation")
			}
			t.Fatal(err)
		}
	}
	listing, err := browseLocalCodexFiles(t.Context(), root, "", "")
	want := []LocalCodexFileEntry{{Path: "docs", Kind: "directory"}}
	if err != nil || listing.Truncated || !slices.Equal(listing.Entries, want) {
		t.Fatalf("browse followed a link: %+v, %v", listing, err)
	}
	for _, path := range []string{"outside-dir", "outside-dir/child", "inside-dir"} {
		if _, err := browseLocalCodexFiles(t.Context(), root, path, ""); !errors.Is(err, errLocalCodexArtifact) {
			t.Errorf("direct browse followed %q: %v", path, err)
		}
	}
	listing, err = browseLocalCodexFiles(t.Context(), root, "", ".txt")
	want = []LocalCodexFileEntry{{Path: "docs/safe.txt", Kind: "file"}}
	if err != nil || listing.Truncated || !slices.Equal(listing.Entries, want) {
		t.Fatalf("search followed a link: %+v, %v", listing, err)
	}
}

func TestLocalCodexFilesBoundsResultsAndTraversal(t *testing.T) {
	t.Run("result limits", func(t *testing.T) {
		root := artifactTestRoot(t)
		for i := localCodexFileBrowseLimit; i >= 0; i-- {
			writeLocalCodexFileFixtures(t, root, fmt.Sprintf("match-%03d.txt", i))
		}
		for search, limit := range map[string]int{"": localCodexFileBrowseLimit, "match": localCodexFileSearchLimit} {
			listing, err := browseLocalCodexFiles(t.Context(), root, "", search)
			if err != nil || !listing.Truncated || len(listing.Entries) != limit {
				t.Fatalf("query %q = %d matches, truncated %t, %v", search, len(listing.Entries), listing.Truncated, err)
			}
			if first, last := listing.Entries[0].Path, listing.Entries[limit-1].Path; first != "match-000.txt" || last != fmt.Sprintf("match-%03d.txt", limit-1) {
				t.Fatalf("query %q selected the wrong stable range: %q to %q", search, first, last)
			}
		}
	})
	t.Run("depth", func(t *testing.T) {
		root := artifactTestRoot(t)
		deep := strings.Repeat("d/", localCodexFileScanDepth+1)
		writeLocalCodexFileFixtures(t, root, deep+"deep.txt", "visible.txt")
		listing, err := browseLocalCodexFiles(t.Context(), root, "", ".txt")
		want := []LocalCodexFileEntry{{Path: "visible.txt", Kind: "file"}}
		if err != nil || !listing.Truncated || !slices.Equal(listing.Entries, want) {
			t.Fatalf("deep search = %+v, %v", listing, err)
		}
	})
	t.Run("scan limit without a match", func(t *testing.T) {
		root := artifactTestRoot(t)
		for i := range localCodexFileScanLimit + 1 {
			f, err := os.Create(filepath.Join(root, fmt.Sprintf("scan-%05d.txt", i)))
			if err != nil {
				t.Fatal(err)
			}
			if err := f.Close(); err != nil {
				t.Fatal(err)
			}
		}
		listing, err := browseLocalCodexFiles(t.Context(), root, "", "missing")
		if err != nil || !listing.Truncated || len(listing.Entries) != 0 {
			t.Fatalf("bounded scan = %+v, %v", listing, err)
		}
	})
	t.Run("canceled and elapsed contexts", func(t *testing.T) {
		root := artifactTestRoot(t)
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		if _, err := browseLocalCodexFiles(ctx, root, "", ""); !errors.Is(err, context.Canceled) {
			t.Fatalf("canceled scan returned %v", err)
		}
		ctx, cancel = context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
		defer cancel()
		if _, err := browseLocalCodexFiles(ctx, root, "", ""); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("expired scan returned %v", err)
		}
	})
}

func TestBrowseLocalCodexFilesUsesScopedNativeThread(t *testing.T) {
	for _, mode := range []string{"untrusted", "authorized", "offline", "private root", "wrong thread", "replaced account", "closed runtime"} {
		t.Run(mode, func(t *testing.T) {
			const threadID = "20000000-0000-4000-8000-000000000001"
			d, run := localNotificationFixture(t)
			d.desktopWorkbench, d.dataRoot = true, artifactTestRoot(t)
			root := artifactTestRoot(t)
			writeLocalCodexFileFixtures(t, root, "allowed.txt")
			writeLocalCodexFileFixtures(t, d.dataRoot, "private.txt")
			if mode == "untrusted" {
				if listing, err := d.BrowseLocalCodexFiles(t.Context(), threadID, "", ""); err == nil || len(listing.Entries) != 0 {
					t.Fatalf("browse from outside the main page = %+v, %v", listing, err)
				}
				return
			}
			if runtime.GOOS != "darwin" && runtime.GOOS != "windows" {
				t.Skip("Desktop Workbench is only available on macOS and Windows")
			}
			// Pair a zero native Window with a nil CallerPage to exercise the
			// account and App Server scope without launching the WebView.
			d.window = &mygo.Window{}
			if mode == "offline" {
				d.account.setIdentity(run.lease.id, time.Now().Add(time.Hour), true, nil)
				var ok bool
				run.lease, ok = d.account.localLease(true)
				if !ok {
					t.Fatal("offline account did not establish a lease")
				}
				run.client.readOnly = true
			}
			connect := func(parentWrites bool) (*os.File, *os.File) {
				t.Helper()
				parent, peer, err := localCodexStdioPipe(parentWrites)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { parent.Close(); peer.Close() })
				return parent, peer
			}
			var peerInput, peerOutput *os.File
			run.client.input, peerInput = connect(true)
			run.client.output, peerOutput = connect(false)
			run.client.stopProcess = func() {}
			run.client.writeLock = make(chan struct{}, 1)
			run.client.waiting = make(map[uint64]chan localCodexRPCFrame)
			go run.client.readMessages()
			t.Cleanup(run.client.terminate)

			type response struct {
				listing LocalCodexFileListing
				err     error
			}
			calls, responses := make(chan localCodexRPCFrame, 1), make(chan response, 1)
			go func() {
				var request localCodexRPCFrame
				if json.NewDecoder(peerInput).Decode(&request) == nil {
					calls <- request
				}
				close(calls)
			}()
			go func() {
				listing, err := d.BrowseLocalCodexFiles(t.Context(), threadID, "", "")
				responses <- response{listing: listing, err: err}
			}()
			var request localCodexRPCFrame
			select {
			case request = <-calls:
			case result := <-responses:
				t.Fatalf("listing failed before native thread read: %v", result.err)
			case <-time.After(2 * time.Second):
				t.Fatal("native thread read was not sent")
			}
			var params struct {
				ThreadID     string `json:"threadId"`
				IncludeTurns bool   `json:"includeTurns"`
			}
			if request.Method != "thread/read" || json.Unmarshal(request.Params, &params) != nil ||
				params.ThreadID != threadID || params.IncludeTurns {
				t.Fatalf("unexpected thread authorization request: %+v", request)
			}
			nativeID := threadID
			var wantErr error
			switch mode {
			case "private root":
				root = d.dataRoot
				wantErr = errLocalCodexArtifact
			case "wrong thread":
				nativeID = "20000000-0000-4000-8000-000000000002"
				wantErr = errLocalCodexRequest
			case "replaced account":
				d.account.set("10000000-0000-4000-8000-000000000002", time.Now().Add(time.Hour))
				wantErr = errAccountRequired
			case "closed runtime":
				run.cancel()
				wantErr = errLocalCodexUnavailable
			}
			reply := map[string]any{
				"id": request.ID, "result": map[string]any{"thread": map[string]any{
					"id": nativeID, "cwd": root, "modelProvider": localCodexProviderID, "status": map[string]string{"type": "idle"},
				}},
			}
			if err := json.NewEncoder(peerOutput).Encode(reply); err != nil {
				t.Fatal(err)
			}
			select {
			case result := <-responses:
				if !errors.Is(result.err, wantErr) {
					t.Fatalf("listing = %+v, %v, want %v", result.listing, result.err, wantErr)
				}
				var want []LocalCodexFileEntry
				if wantErr == nil {
					want = []LocalCodexFileEntry{{Path: "allowed.txt", Kind: "file"}}
				}
				if result.listing.Truncated || !slices.Equal(result.listing.Entries, want) {
					t.Fatalf("entries = %+v, want %v", result.listing, want)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("listing was not returned")
			}
		})
	}
}
