package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestLocalCodexRelayUsesSeparateCredentialsAndEndsOnSignOut(t *testing.T) {
	const owner = "10000000-0000-4000-8000-000000000001"
	const access = "native-access-test"
	const grant = "inference-grant-test"
	const payload = `{"model":"gpt-5.5","input":"test","stream":true}`
	const chunk = "event: response.created\ndata: {}\n\n"
	var grants, responses atomic.Int32
	cancelled := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, err := io.ReadAll(r.Body)
		if err != nil || r.Method != http.MethodPost || r.Header.Get("Cookie") != "" {
			t.Error("unexpected relay HTTP request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		switch r.URL.Path {
		case localModelGrantPath:
			grants.Add(1)
			var body map[string]string
			if json.Unmarshal(raw, &body) != nil || len(body) != 1 || body["model"] != "gpt-5.5" ||
				r.Header.Get("Authorization") != "Bearer "+access {
				t.Error("the grant request must send only the model and native access credential")
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"success":true,"data":{"token":"`+grant+`"}}`)
		case localModelResponsesPath:
			responses.Add(1)
			if string(raw) != payload || r.Header.Get("Authorization") != "Bearer "+grant {
				t.Error("the inference request must carry only the single-use grant and Responses input")
			}
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, chunk)
			w.(http.Flusher).Flush()
			<-r.Context().Done()
			close(cancelled)
		default:
			t.Error("unexpected upstream path")
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()
	server, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	d := &Desktop{server: server, serverProfile: testServerProfile(server.String())}
	d.session = &sessionTransport{server: server, base: upstream.Client().Transport, account: &d.account}
	d.account.set(owner, time.Now().Add(time.Hour))
	lease, ok := d.account.lease()
	if !ok || !d.account.setAccessToken(lease, access, time.Now().Add(time.Minute)) {
		t.Fatal("test could not establish the native lease")
	}
	ctx, cancel := context.WithTimeout(lease.sessionCtx, 5*time.Second)
	defer cancel()
	relay, err := d.startLocalCodexRelay(ctx, lease)
	if err != nil {
		t.Fatal(err)
	}
	defer relay.close()
	request := func(route, token string) *http.Response {
		t.Helper()
		req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, relay.url+route, strings.NewReader(payload))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		client := &http.Client{Timeout: 4 * time.Second}
		response, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return response
	}
	for _, response := range []*http.Response{request("/responses", "wrong"), request("/responses?test=1", relay.token)} {
		response.Body.Close()
		if response.StatusCode != http.StatusNotFound {
			t.Fatal("the loopback relay admitted an invalid caller or route")
		}
	}
	response := request("/responses", relay.token)
	defer response.Body.Close()
	got, err := bufio.NewReader(response.Body).ReadString('\n')
	if err != nil || got != strings.SplitAfter(chunk, "\n")[0] || response.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("the relay did not flush SSE while the upstream was active: %q, %v", got, err)
	}
	d.session.requestSignOut()
	select {
	case <-cancelled:
	case <-time.After(2 * time.Second):
		t.Fatal("sign-out did not cancel the upstream inference")
	}
	d.account.set(owner, time.Now().Add(time.Hour))
	if _, ok := d.account.accessTokenFor(lease); ok {
		t.Fatal("the prior sign-in retained a usable account credential")
	}
	if grants.Load() != 1 || responses.Load() != 1 {
		t.Fatalf("got %d grants and %d inference requests", grants.Load(), responses.Load())
	}
}

func TestLocalCodexWorkspaceAndArtifactStayOutsideAppData(t *testing.T) {
	parent, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	data, workspace := filepath.Join(parent, "app"), filepath.Join(parent, "workspace")
	for _, dir := range []string{data, workspace} {
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	d := &Desktop{dataRoot: data}
	for _, path := range []string{data, parent, "relative"} {
		if _, err := d.localCodexWorkspacePath(path); err == nil {
			t.Fatal("accepted app data, its ancestor, or a relative workspace")
		}
	}
	report := filepath.Join(workspace, "report.md")
	if err := os.WriteFile(report, []byte("# Report\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(data, filepath.Join(workspace, "private")); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"../app/report", "private", "private/report", data, "//"} {
		if _, err := localCodexArtifactName(workspace, path); !errors.Is(err, errLocalCodexArtifact) {
			t.Fatalf("accepted a path outside the artifact boundary: %q", path)
		}
	}
	name, err := localCodexArtifactName(workspace, report)
	if err != nil || name != "report.md" {
		t.Fatalf("native absolute artifact path was not accepted: %v", err)
	}
	artifact, err := readLocalCodexArtifact(workspace, name)
	if err != nil || artifact.State != "text" || artifact.Text != "# Report\n" {
		t.Fatalf("could not preview the selected workspace file: %v", err)
	}
	for name, content := range map[string][]byte{
		"large.txt":  bytes.Repeat([]byte("x"), localCodexPreviewLimit+1),
		"binary.bin": {0xff, 0xfe, 0x00},
	} {
		if err := os.WriteFile(filepath.Join(workspace, name), content, 0o600); err != nil {
			t.Fatal(err)
		}
		artifact, err := readLocalCodexArtifact(workspace, name)
		if err != nil || artifact.State != "unsupported" || artifact.Name != name || artifact.Text != "" {
			t.Fatalf("%s preview result = %+v, %v", name, artifact, err)
		}
	}
}

func TestDesktopWorkbenchDoesNotConnectCloudToolBridge(t *testing.T) {
	d := &Desktop{desktopWorkbench: true}
	status := d.connectDevice(deviceCredential{}, accountLease{})
	if !status.LocalToolsDisabled || status.ExecutionReady || d.currentDevice() != nil {
		t.Fatal("the isolated local workbench opened a cloud device connection")
	}
}
