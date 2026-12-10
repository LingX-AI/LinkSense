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
	"unicode/utf8"

	"github.com/egoist/mygo"
)

func writeLocalCodexContentFixture(t *testing.T, root, name, text string) {
	t.Helper()
	path := filepath.Join(root, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

func searchLocalCodexContentFixture(t *testing.T, root, query string) LocalCodexFileContentSearch {
	t.Helper()
	matcher, err := localCodexContentMatcher(query)
	if err != nil {
		t.Fatal(err)
	}
	result, err := searchLocalCodexFileContents(t.Context(), root, matcher)
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func TestLocalCodexFileContentsMatchesLiteralUnicodeAndKeepsSourceLines(t *testing.T) {
	root := artifactTestRoot(t)
	writeLocalCodexContentFixture(t, root, "docs/Résumé.md", "RÉSUMÉ-x\r\n    Résumé.* aquí\r\n\rΣΦ\r\nRÉSUMÉ.*\n")
	writeLocalCodexContentFixture(t, root, "ROOT.txt", "résumé.* résumé.*")
	result := searchLocalCodexContentFixture(t, root, "  réSuMé.*  ")
	want := []LocalCodexFileContentMatch{
		{Path: "ROOT.txt", Line: 1, Text: "résumé.* résumé.*"},
		{Path: "docs/Résumé.md", Line: 2, Text: "    Résumé.* aquí"},
		{Path: "docs/Résumé.md", Line: 5, Text: "RÉSUMÉ.*"},
	}
	if result.Truncated || !slices.Equal(result.Matches, want) {
		t.Fatalf("literal results = %+v, want %v", result, want)
	}
	result = searchLocalCodexContentFixture(t, root, "ςφ")
	if want := []LocalCodexFileContentMatch{{Path: "docs/Résumé.md", Line: 4, Text: "ΣΦ"}}; result.Truncated || !slices.Equal(result.Matches, want) {
		t.Fatalf("Unicode case-fold results = %+v, want %v", result, want)
	}
	encoded, err := json.Marshal(searchLocalCodexContentFixture(t, root, "absent"))
	if err != nil || string(encoded) != `{"matches":[],"truncated":false}` {
		t.Fatalf("empty results JSON = %s, %v", encoded, err)
	}
}

func TestLocalCodexFileContentsRejectsInvalidQueries(t *testing.T) {
	for _, query := range []string{"", "。  ", "字\u200d", "\x00\xff", "a\nb", "a\rb",
		strings.Repeat("a", localCodexContentQueryLimit+1), strings.Repeat("😀", localCodexContentQueryLimit/2+1)} {
		if _, err := localCodexContentMatcher(query); !errors.Is(err, errLocalCodexArtifact) {
			t.Errorf("accepted query %q: %v", query, err)
		}
	}
	for _, query := range []string{strings.Repeat("a", localCodexContentQueryLimit), strings.Repeat("😀", localCodexContentQueryLimit/2), "甲\t乙"} {
		if _, err := localCodexContentMatcher(query); err != nil {
			t.Errorf("rejected valid query %q: %v", query, err)
		}
	}
}

func TestLocalCodexFileContentsSkipsHiddenGeneratedAndUnsupportedFiles(t *testing.T) {
	root := artifactTestRoot(t)
	for _, name := range []string{".env", ".folder/config.txt", "nested/.env", ".git/config",
		"Git~1/config", "node_modules/library/example.txt", "nested/DIST/README.txt", "build/generated.txt"} {
		writeLocalCodexContentFixture(t, root, name, "find me")
	}
	writeLocalCodexContentFixture(t, root, "nul.bin", "find me\x00")
	writeLocalCodexContentFixture(t, root, "bad-utf8.txt", "find me\xff")
	writeLocalCodexContentFixture(t, root, "control.bin", "find me\x01")
	writeLocalCodexContentFixture(t, root, "nested/safe.txt", "find me")
	result := searchLocalCodexContentFixture(t, root, "find me")
	want := []LocalCodexFileContentMatch{{Path: "nested/safe.txt", Line: 1, Text: "find me"}}
	if result.Truncated || !slices.Equal(result.Matches, want) {
		t.Fatalf("content search exposed an excluded file: %+v", result)
	}
}

func TestLocalCodexFileContentsDoesNotReadLinks(t *testing.T) {
	root, outside := artifactTestRoot(t), artifactTestRoot(t)
	const text = "the search marker"
	writeLocalCodexContentFixture(t, outside, "private.txt", text)
	writeLocalCodexContentFixture(t, root, "docs/safe.txt", text)
	outsideFile := filepath.Join(outside, "private.txt")
	if err := os.Link(outsideFile, filepath.Join(root, "hard.txt")); err != nil {
		t.Fatal(err)
	}
	assertSafe := func(t *testing.T) {
		t.Helper()
		result := searchLocalCodexContentFixture(t, root, "marker")
		want := []LocalCodexFileContentMatch{{Path: "docs/safe.txt", Line: 1, Text: text}}
		if result.Truncated || !slices.Equal(result.Matches, want) {
			t.Fatalf("content search followed a link: %+v", result)
		}
	}
	t.Run("hardlink", assertSafe)
	t.Run("symlink", func(t *testing.T) {
		for name, target := range map[string]string{"outside-folder": outside, "inside-folder": "docs", "linked.txt": outsideFile} {
			if err := os.Symlink(target, filepath.Join(root, name)); err != nil {
				const windowsPrivilegeNotHeld = syscall.Errno(1314)
				if runtime.GOOS == "windows" && (errors.Is(err, os.ErrPermission) || errors.Is(err, windowsPrivilegeNotHeld)) {
					t.Skip("Windows test environment does not grant symlink creation")
				}
				t.Fatal(err)
			}
		}
		assertSafe(t)
	})
}

func TestLocalCodexFileContentsBoundsResultsAndSnippets(t *testing.T) {
	root := artifactTestRoot(t)
	line := strings.Repeat("😀", 300) + "KeYwoRd" + strings.Repeat("界", 300)
	writeLocalCodexContentFixture(t, root, "data.txt", strings.Repeat(line+"\r\n", localCodexFileSearchLimit-1)+"keyword\r\n")
	result := searchLocalCodexContentFixture(t, root, "keyword")
	if result.Truncated || len(result.Matches) != localCodexFileSearchLimit {
		t.Fatalf("exact result limit = %d matches, truncated %t", len(result.Matches), result.Truncated)
	}
	writeLocalCodexContentFixture(t, root, "data.txt", strings.Repeat(line+"\r\n", localCodexFileSearchLimit+1))
	result = searchLocalCodexContentFixture(t, root, "keyword")
	if !result.Truncated || len(result.Matches) != localCodexFileSearchLimit {
		t.Fatalf("overflow = %d matches, truncated %t", len(result.Matches), result.Truncated)
	}
	for i, match := range result.Matches {
		if match.Path != "data.txt" || match.Line != i+1 || utf8.RuneCountInString(match.Text) > localCodexContentSnippetLimit ||
			!utf8.ValidString(match.Text) || !strings.Contains(match.Text, "KeYwoRd") || !strings.HasPrefix(match.Text, "…") || !strings.HasSuffix(match.Text, "…") {
			t.Fatalf("match %d has an incorrect bounded snippet: %+v", i, match)
		}
	}
}

func TestLocalCodexFileContentsBoundsIOAndTraversal(t *testing.T) {
	t.Run("aggregate bytes include discarded content", func(t *testing.T) {
		root := artifactTestRoot(t)
		binary := "\x00" + strings.Repeat("x", localCodexPreviewLimit-1)
		for i := range localCodexContentByteLimit / localCodexPreviewLimit {
			writeLocalCodexContentFixture(t, root, fmt.Sprintf("binary-%02d", i), binary)
		}
		result := searchLocalCodexContentFixture(t, root, "needle")
		if !result.Truncated || len(result.Matches) != 0 {
			t.Fatalf("aggregate ceiling did not account for discarded bytes: %+v", result)
		}
		fileRoot, err := os.OpenRoot(root)
		if err != nil {
			t.Fatal(err)
		}
		defer fileRoot.Close()
		info, err := fileRoot.Lstat("binary-00")
		if err != nil {
			t.Fatal(err)
		}
		remaining := info.Size() + 7
		if text, partial := readLocalCodexContentFile(fileRoot, "binary-00", info, &remaining); text != "" || partial || remaining != 7 {
			t.Fatalf("discarded file consumed incorrect bytes: remaining %d, partial %t", remaining, partial)
		}
		if text, partial := readLocalCodexContentFile(fileRoot, "binary-00", info, &remaining); text != "" || !partial || remaining != 7 {
			t.Fatalf("file larger than remaining budget was read: remaining %d, partial %t", remaining, partial)
		}
	})
	t.Run("large text", func(t *testing.T) {
		root := artifactTestRoot(t)
		writeLocalCodexContentFixture(t, root, "large.txt", strings.Repeat("x", localCodexPreviewLimit)+"needle")
		writeLocalCodexContentFixture(t, root, "small.txt", "needle")
		result := searchLocalCodexContentFixture(t, root, "needle")
		want := []LocalCodexFileContentMatch{{Path: "small.txt", Line: 1, Text: "needle"}}
		if !result.Truncated || !slices.Equal(result.Matches, want) {
			t.Fatalf("oversized text escaped its file ceiling: %+v", result)
		}
	})
	t.Run("depth", func(t *testing.T) {
		root := artifactTestRoot(t)
		writeLocalCodexContentFixture(t, root, strings.Repeat("d/", localCodexFileScanDepth+1)+"deep.txt", "needle")
		result := searchLocalCodexContentFixture(t, root, "needle")
		if !result.Truncated || len(result.Matches) != 0 {
			t.Fatalf("unbounded depth scan: %+v", result)
		}
	})
	t.Run("cancellation", func(t *testing.T) {
		root := artifactTestRoot(t)
		matcher, err := localCodexContentMatcher("needle")
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		if result, err := searchLocalCodexFileContents(ctx, root, matcher); !errors.Is(err, context.Canceled) || len(result.Matches) != 0 {
			t.Fatalf("canceled search returned %+v, %v", result, err)
		}
	})
}

func TestSearchLocalCodexFileContentsUsesScopedNativeThread(t *testing.T) {
	for _, mode := range []string{"untrusted", "offline", "private root", "wrong thread", "replaced account", "closed runtime"} {
		t.Run(mode, func(t *testing.T) {
			const threadID = notificationConversationID
			const text = "workspace needle"
			d, run := localNotificationFixture(t)
			d.desktopWorkbench, d.dataRoot = true, artifactTestRoot(t)
			root := artifactTestRoot(t)
			writeLocalCodexContentFixture(t, root, "allowed.txt", text)
			writeLocalCodexContentFixture(t, d.dataRoot, "private.txt", "private needle")
			if mode == "untrusted" {
				if result, err := d.SearchLocalCodexFileContents(t.Context(), threadID, "needle"); err == nil || len(result.Matches) != 0 {
					t.Fatalf("search from outside the main page = %+v, %v", result, err)
				}
				return
			}
			if runtime.GOOS != "darwin" && runtime.GOOS != "windows" {
				t.Skip("Desktop Workbench is only available on macOS and Windows")
			}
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

			calls := make(chan localCodexRPCFrame, 1)
			go func() {
				var request localCodexRPCFrame
				_ = json.NewDecoder(peerInput).Decode(&request)
				calls <- request
			}()
			type response struct {
				result LocalCodexFileContentSearch
				err    error
			}
			responses := make(chan response, 1)
			go func() {
				result, err := d.SearchLocalCodexFileContents(t.Context(), threadID, "needle")
				responses <- response{result, err}
			}()
			var request localCodexRPCFrame
			select {
			case request = <-calls:
			case result := <-responses:
				t.Fatalf("search returned before native thread authorization: %v", result.err)
			case <-time.After(localCodexFileScanTimeout):
				t.Fatal("missing native thread authorization request")
			}
			var params struct {
				ThreadID     string `json:"threadId"`
				IncludeTurns bool   `json:"includeTurns"`
			}
			if request.Method != "thread/read" || json.Unmarshal(request.Params, &params) != nil || params.ThreadID != threadID || params.IncludeTurns {
				t.Fatalf("unexpected native authorization request: %+v", request)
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
			if err := json.NewEncoder(peerOutput).Encode(map[string]any{
				"id": request.ID, "result": map[string]any{"thread": map[string]any{
					"id": nativeID, "cwd": root, "modelProvider": localCodexProviderID, "status": map[string]string{"type": "idle"},
				}},
			}); err != nil {
				t.Fatal(err)
			}
			var want []LocalCodexFileContentMatch
			if wantErr == nil {
				want = []LocalCodexFileContentMatch{{Path: "allowed.txt", Line: 1, Text: text}}
			}
			select {
			case response := <-responses:
				if !errors.Is(response.err, wantErr) || response.result.Truncated || !slices.Equal(response.result.Matches, want) {
					t.Fatalf("search returned %+v, %v; want %v, %v", response.result, response.err, want, wantErr)
				}
			case <-time.After(localCodexFileScanTimeout):
				t.Fatal("search did not resolve")
			}
		})
	}
}
