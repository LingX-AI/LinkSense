package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

const remoteTestCommandID = "76000000-0000-4000-8000-000000000001"

func remoteTestDesktop(t *testing.T, client *localCodexClient, transport http.RoundTripper) (*Desktop, *desktopLocalCodexRun) {
	t.Helper()
	server, err := url.Parse("https://linksense.example.test")
	if err != nil {
		t.Fatal(err)
	}
	d := &Desktop{dataRoot: t.TempDir()}
	d.session = &sessionTransport{server: server, account: &d.account, base: transport}
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	lease, ok := d.account.lease()
	if !ok || !d.account.setAccessToken(lease, "native-bearer", time.Now().Add(time.Minute)) {
		t.Fatal("initialize native account")
	}
	ctx, cancel := context.WithCancel(lease.sessionCtx)
	t.Cleanup(cancel)
	run := &desktopLocalCodexRun{ctx: ctx, cancel: cancel, client: client, lease: lease, home: t.TempDir()}
	d.localCodex.run = run
	return d, run
}

func remoteTestResponse(data string) *http.Response {
	return &http.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{"Content-Type": {"application/json; charset=utf-8"}},
		Body:       io.NopCloser(strings.NewReader(`{"success":true,"data":` + data + `}`)),
	}
}

func remoteTestSelectedFolder(t *testing.T) string {
	t.Helper()
	folder, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return folder
}

func TestRemoteControlRequiresAnExplicitCurrentFolderSelection(t *testing.T) {
	for _, action := range []string{"cancel", "disable", "account change", "caller change"} {
		t.Run(action, func(t *testing.T) {
			var requests atomic.Int32
			d, run := remoteTestDesktop(t, &localCodexClient{done: make(chan struct{})},
				roundTripperFunc(func(*http.Request) (*http.Response, error) {
					requests.Add(1)
					return nil, errors.New("unexpected request")
				}))
			folder := remoteTestSelectedFolder(t)
			var callerErr error
			d.localCodexWorkspaceDialog = func(options mygo.OpenDialogOptions) ([]string, error) {
				if !options.Directory {
					t.Error("expected a native directory picker")
				}
				switch action {
				case "cancel":
					return nil, nil
				case "disable":
					d.stopRemoteControl(nil)
				case "account change":
					d.account.set(otherAccountFixture, time.Now().Add(time.Hour))
				case "caller change":
					callerErr = errors.New("caller changed")
				}
				return []string{folder}, nil
			}
			view, err := d.pickRemoteControlFolder(t.Context(), run.lease, d.session, func(context.Context) error { return callerErr })
			if view != nil || (action == "cancel") != (err == nil) || d.remoteControl.host != nil || requests.Load() != 0 {
				t.Fatalf("picker %s returned %+v, %v and issued %d requests", action, view, err, requests.Load())
			}
		})
	}
}

func TestRemoteControlStartsCodexAfterFolderConsentWhenRuntimeIsCold(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "windows" {
		t.Skip("desktop workbench is available on macOS and Windows")
	}
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	input, err := os.Open(executable)
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	bin := t.TempDir()
	name := "codex"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	output, err := os.OpenFile(filepath.Join(bin, name), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o700)
	if err != nil {
		t.Fatal(err)
	}
	_, copyErr := io.Copy(output, input)
	if closeErr := output.Close(); copyErr != nil || closeErr != nil {
		t.Fatalf("copy discoverable Codex fixture: %v, %v", copyErr, closeErr)
	}

	for _, scenario := range []string{"accept", "cancel", "disconnect", "account change", "server change", "caller change", "disconnect during startup"} {
		t.Run(scenario, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
			defer cancel()
			connected := make(chan struct{})
			var connects atomic.Int32
			d, original := remoteTestDesktop(t, nil, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
				switch request.URL.Path {
				case desktopRemoteHostPath + "connect":
					connects.Add(1)
					close(connected)
				case desktopRemoteHostPath + "sync":
					return remoteTestResponse(`{"command":null}`), nil
				case desktopRemoteHostPath + "connection":
				default:
					t.Error("unexpected remote route")
					return nil, errors.New("unexpected remote route")
				}
				return remoteTestResponse("null"), nil
			}))
			d.localCodex.run = nil
			d.localCodex.searchDirs = []string{bin}
			t.Cleanup(d.stopLocalCodex)
			session, folder := d.session, remoteTestSelectedFolder(t)
			wantHome := filepath.Join(d.dataRoot, localCodexDirectory, serverCredentialKey(session.instanceID, session.server, original.lease.id))
			var callerErr error
			var picks int
			d.localCodexWorkspaceDialog = func(mygo.OpenDialogOptions) ([]string, error) {
				picks++
				if d.localCodex.run != nil || connects.Load() != 0 {
					t.Error("local startup or remote connection ran before folder consent")
				}
				switch scenario {
				case "cancel":
					return nil, nil
				case "disconnect":
					d.stopRemoteControl(nil)
				case "account change":
					d.account.set(otherAccountFixture, time.Now().Add(time.Hour))
				case "server change":
					d.mu.Lock()
					d.session = &sessionTransport{server: session.server}
					d.mu.Unlock()
				case "caller change":
					callerErr = errors.New("caller changed")
				}
				return []string{folder}, nil
			}
			if scenario == "disconnect during startup" {
				if err := os.MkdirAll(wantHome, 0o700); err != nil {
					t.Fatal(err)
				}
				marker := filepath.Join(wantHome, localCodexFixtureStallInitialize)
				if err := os.WriteFile(marker, nil, 0o600); err != nil {
					t.Fatal(err)
				}
				disconnected := make(chan time.Time, 1)
				go func() {
					ticker := time.NewTicker(10 * time.Millisecond)
					defer ticker.Stop()
					for {
						select {
						case <-ctx.Done():
							disconnected <- time.Time{}
							return
						case <-ticker.C:
							if content, _ := os.ReadFile(marker); string(content) == "received" {
								requested := time.Now()
								d.stopRemoteControl(nil)
								disconnected <- requested
								return
							}
						}
					}
				}()
				view, err := d.pickRemoteControlFolder(ctx, original.lease, session, func(context.Context) error { return nil })
				requested := <-disconnected
				if requested.IsZero() || time.Since(requested) >= localCodexStartupTimeout/2 ||
					picks != 1 || view != nil || err == nil ||
					d.remoteControl.host != nil || d.localCodex.run != nil || connects.Load() != 0 {
					t.Fatalf("disconnect during startup returned %+v, %v with %d connects and %d folder picks", view, err, connects.Load(), picks)
				}
				return
			}
			view, err := d.pickRemoteControlFolder(ctx, original.lease, session, func(context.Context) error { return callerErr })
			if picks != 1 {
				t.Fatalf("folder picker called %d times", picks)
			}
			if scenario != "accept" {
				if view != nil || (err == nil) != (scenario == "cancel") ||
					d.remoteControl.host != nil || d.localCodex.run != nil || connects.Load() != 0 {
					t.Fatalf("%s started local or remote execution: result=%+v, err=%v, connects=%d", scenario, view, err, connects.Load())
				}
				return
			}
			if err != nil || view == nil || view.State != desktopRemoteConnecting || view.FolderName != filepath.Base(folder) {
				t.Fatalf("cold opt-in returned %+v, %v", view, err)
			}
			select {
			case <-connected:
			case <-ctx.Done():
				t.Fatal("cold runtime did not register the remote connection")
			}
			run, err := d.getLocalCodexRun(original.lease)
			if err != nil {
				t.Fatal(err)
			}
			if run.lease.id != original.lease.id || run.lease.generation != original.lease.generation ||
				run.id == "" || run.home != wantHome {
				t.Fatal("startup did not use the current server and account runtime")
			}
			d.stateRemoteTestDone(t, d.stopRemoteControl(nil))
			if !localCodexClientAlive(run.client) || connects.Load() != 1 {
				t.Fatal("disconnect stopped local Codex or registered an extra remote connection")
			}
		})
	}
}

func TestRemoteControlEnableDoesNotReturnThePreviousAccountFolder(t *testing.T) {
	client, ctx := startLocalCodexFixture(t, nil)
	syncStarted := make(chan struct{})
	releaseSync := make(chan struct{})
	d, run := remoteTestDesktop(t, client, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
		switch request.URL.Path {
		case desktopRemoteHostPath + "connect", desktopRemoteHostPath + "connection":
			return remoteTestResponse("null"), nil
		case desktopRemoteHostPath + "sync":
			close(syncStarted)
			// Hold the old status until the request completes, even after sign-out.
			<-releaseSync
			return remoteTestResponse(`{"command":null}`), nil
		}
		return nil, errors.New("unexpected remote route")
	}))
	folder := remoteTestSelectedFolder(t)
	picks := 0
	d.localCodexWorkspaceDialog = func(mygo.OpenDialogOptions) ([]string, error) {
		picks++
		return []string{folder}, nil
	}
	checkCaller := func(context.Context) error { return nil }
	view, err := d.pickRemoteControlFolder(ctx, run.lease, d.session, checkCaller)
	defer func() {
		done := d.stopRemoteControl(nil)
		close(releaseSync)
		if done != nil {
			d.stateRemoteTestDone(t, done)
		}
	}()
	if err != nil || view == nil || view.FolderName != filepath.Base(folder) {
		t.Fatalf("initial consent returned %+v, %v", view, err)
	}
	select {
	case <-syncStarted:
	case <-ctx.Done():
		t.Fatal("fixture did not enter sync")
	}
	d.account.set(otherAccountFixture, time.Now().Add(time.Hour))
	current, ok := d.account.lease()
	if !ok {
		t.Fatal("new account was not active")
	}
	view, err = d.pickRemoteControlFolder(ctx, current, d.session, checkCaller)
	if view != nil || !errors.Is(err, errDesktopRemoteUnavailable) || picks != 1 {
		t.Fatalf("new account received status %+v, %v after %d picks", view, err, picks)
	}
}

func TestRemoteControlHostRunsOnlyTheExportedTaskAndDisconnects(t *testing.T) {
	t.Parallel()
	connected := make(chan struct{})
	finished := make(chan struct{})
	const stopID = "76000000-0000-4000-8000-000000000002"
	var proof desktopRemoteHostProof
	step := 0
	var d *Desktop
	var run *desktopLocalCodexRun
	client, _ := startLocalCodexFixture(t, func(event LocalCodexEvent) { d.recordRemoteControlTurn(run, event) })
	ctx, cancel := context.WithTimeout(t.Context(), 2*desktopRemoteHeartbeat+5*time.Second)
	defer cancel()
	d, run = remoteTestDesktop(t, client, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
		if request.URL.Host != "linksense.example.test" || request.URL.Scheme != "https" ||
			request.Header.Get("Authorization") != "Bearer native-bearer" || request.Header.Get("Cookie") != "" {
			t.Error("request escaped the selected server or used the wrong credentials")
		}
		raw, err := io.ReadAll(request.Body)
		var sent struct {
			desktopRemoteHostProof
			FolderName string
			Platform   string
			Sequence   uint64
			Task       *desktopRemoteTask
			Result     *desktopRemoteResult
		}
		if err != nil || json.Unmarshal(raw, &sent) != nil {
			t.Error("invalid host request")
			return nil, errors.New("fixture request invalid")
		}
		if !validUUID(sent.ConnectionID) || len(sent.Secret) != 43 {
			t.Error("host proof missing")
		}
		var properties map[string]json.RawMessage
		if err := json.Unmarshal(raw, &properties); err != nil {
			t.Error(err)
		}
		switch request.URL.Path {
		case desktopRemoteHostPath + "connect":
			if request.Method != http.MethodPost || strings.ContainsAny(propertiesString(properties, "folder_name"), `/\`) || len(properties) != 4 {
				t.Error("connect includes unexpected information")
			}
			proof = sent.desktopRemoteHostProof
			close(connected)
			return remoteTestResponse("null"), nil
		case desktopRemoteHostPath + "sync":
			if request.Method != http.MethodPost || sent.desktopRemoteHostProof != proof ||
				(len(properties) != 4 && len(properties) != 5) || properties["task"] == nil {
				t.Error("sync is missing proof/task or includes unexpected information")
			}
			step++
			if sent.Sequence != uint64(step) {
				t.Errorf("sync %d sent sequence %d", step, sent.Sequence)
			}
			switch step {
			case 1:
				if sent.Task != nil || sent.Result != nil {
					t.Error("pre-existing local work was included in the initial sync")
				}
				return remoteTestResponse(`{"command":{"id":"` + remoteTestCommandID + `","kind":"start","model":"fixture-model","prompt":"Create a fixture"}}`), nil
			case 2, 3, 4:
				if sent.Task == nil || *sent.Task != (desktopRemoteTask{localCodexFixtureThread, "turn", "running"}) ||
					sent.Result == nil || *sent.Result != (desktopRemoteResult{remoteTestCommandID, "accepted"}) {
					t.Errorf("start projection is invalid: task=%+v result=%+v", sent.Task, sent.Result)
				}
				if step == 2 {
					return nil, context.DeadlineExceeded
				}
				if step == 3 {
					response := remoteTestResponse("null")
					response.StatusCode = http.StatusServiceUnavailable
					return response, nil
				}
				return remoteTestResponse(`{"command":{"id":"` + stopID + `","kind":"stop","thread_id":"` + localCodexFixtureThread + `","turn_id":"turn"}}`), nil
			case 5:
				if sent.Task == nil || *sent.Task != (desktopRemoteTask{localCodexFixtureThread, "turn", "interrupted"}) ||
					sent.Result == nil || *sent.Result != (desktopRemoteResult{stopID, "accepted"}) {
					t.Errorf("stop projection is invalid: task=%+v result=%+v", sent.Task, sent.Result)
				}
				close(finished)
				return remoteTestResponse(`{"command":null}`), nil
			}
		case desktopRemoteHostPath + "connection":
			if request.Method != http.MethodDelete || sent.desktopRemoteHostProof != proof || len(properties) != 2 {
				t.Error("disconnect was not scoped to the active connection")
			}
			step++
			return remoteTestResponse("null"), nil
		}
		t.Error("unexpected remote route or sync")
		return nil, errors.New("unexpected fixture route")
	}))
	folder := remoteTestSelectedFolder(t)
	d.localCodexWorkspaceDialog = func(mygo.OpenDialogOptions) ([]string, error) { return []string{folder}, nil }
	view, err := d.pickRemoteControlFolder(ctx, run.lease, d.session, func(context.Context) error { return nil })
	if err != nil || view == nil || view.State != desktopRemoteConnecting || view.FolderName != filepath.Base(folder) {
		t.Fatalf("opt-in returned %+v, %v", view, err)
	}
	for _, progress := range []<-chan struct{}{connected, finished} {
		select {
		case <-progress:
		case <-ctx.Done():
			t.Fatal("remote sync did not execute")
		}
	}
	d.stateRemoteTestDone(t, d.stopRemoteControl(nil))
	if step != 6 || d.remoteControl.status.State != desktopRemoteOff {
		t.Fatalf("calls=%d, state=%s", step, d.remoteControl.status.State)
	}
	var executed struct{ OpenedPolicy, StartedPolicy, StartedClientID, InterruptedTurnID string }
	if err := client.call(ctx, "fixture/state", nil, &executed); err != nil ||
		executed.OpenedPolicy != localCodexApprovalNever || executed.StartedPolicy != localCodexApprovalNever ||
		executed.StartedClientID != remoteTestCommandID || executed.InterruptedTurnID != "turn" {
		t.Fatalf("native execution = %+v, %v", executed, err)
	}
}

func TestRemoteControlSeparatesInterruptRejectionFromLostReply(t *testing.T) {
	for _, row := range []struct{ model, want string }{
		{"fixture-interrupt-rejected", "failed"},
		{"fixture-interrupt-no-reply", "unknown"},
	} {
		t.Run(row.model, func(t *testing.T) {
			client, ctx := startLocalCodexFixture(t, nil)
			d, run := remoteTestDesktop(t, client, nil)
			turn, uncertain, err := client.startTurnWithClientID(
				ctx, localCodexFixtureThread, row.model, "", "Start a fixture.", remoteTestCommandID, localCodexApprovalNever, true,
			)
			if err != nil || uncertain {
				t.Fatalf("start fixture: uncertain=%t, err=%v", uncertain, err)
			}
			host := &desktopRemoteHost{
				ctx: run.ctx, lease: run.lease, run: run, session: d.session, commandID: remoteTestCommandID,
				task: &desktopRemoteTask{ThreadID: localCodexFixtureThread, TurnID: turn.ID, Status: "running"},
			}
			stopCtx, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
			defer cancel()
			if got := d.runRemoteControlCommand(stopCtx, host, desktopRemoteCommand{
				ID: newLocalRootID(), Kind: "stop", ThreadID: localCodexFixtureThread, TurnID: turn.ID,
			}); got != row.want || host.task.Status != "running" {
				t.Errorf("stop returned %q with task %q, want %q with a running task", got, host.task.Status, row.want)
			}
			var executed struct{ InterruptedTurnID string }
			if err := client.call(ctx, "fixture/state", nil, &executed); err != nil || executed.InterruptedTurnID != turn.ID {
				t.Fatalf("original interrupt did not reach the fixture: %+v, err=%v", executed, err)
			}
		})
	}
}

func propertiesString(properties map[string]json.RawMessage, key string) string {
	var value string
	_ = json.Unmarshal(properties[key], &value)
	return value
}

func (d *Desktop) stateRemoteTestDone(t *testing.T, done <-chan struct{}) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("remote host did not disconnect")
	}
}

func TestRemoteControlRejectsStaleScopesAndReconcilesUncertainTurn(t *testing.T) {
	client, fixtureCtx := startLocalCodexFixture(t, nil)
	d, run := remoteTestDesktop(t, client, nil)
	folder := remoteTestSelectedFolder(t)
	info, err := os.Stat(folder)
	if err != nil {
		t.Fatal(err)
	}
	host := &desktopRemoteHost{
		ctx: run.ctx, lease: run.lease, run: run, session: d.session, folder: folder, folderInfo: info,
		task: &desktopRemoteTask{ThreadID: localCodexFixtureThread, Status: "completed"},
	}
	command := desktopRemoteCommand{ID: remoteTestCommandID, Kind: "continue", ThreadID: otherAccountFixture, Model: "fixture-model", Prompt: "Follow up"}
	if got := d.runRemoteControlCommand(fixtureCtx, host, command); got != "failed" {
		t.Fatalf("unexported thread continued: %s", got)
	}
	command.ThreadID = localCodexFixtureThread
	if got := d.runRemoteControlCommand(fixtureCtx, host, command); got != "failed" {
		t.Fatalf("thread with an unexpected CWD continued: %s", got)
	}
	if err := client.call(fixtureCtx, "fixture/thread-cwd", folder, nil); err != nil {
		t.Fatal(err)
	}
	if err := client.call(fixtureCtx, "fixture/history-client-id", remoteTestCommandID, nil); err != nil {
		t.Fatal(err)
	}
	command.Model = "fixture-no-reply"
	ctx, cancel := context.WithTimeout(fixtureCtx, 150*time.Millisecond)
	defer cancel()
	if got := d.runRemoteControlCommand(ctx, host, command); got != "unknown" {
		t.Fatalf("lost reply returned %s", got)
	}
	if got := d.reconcileRemoteControlTask(host); got == nil || *got != (desktopRemoteResult{remoteTestCommandID, "accepted"}) ||
		host.task.Status != "completed" || host.task.TurnID != "newest" {
		t.Fatalf("native history reconciliation returned %+v and %+v", got, host.task)
	}
	if err := os.Rename(folder, folder+"-old"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Rename(folder+"-old", folder) })
	if err := os.Mkdir(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(folder) })
	if d.remoteFolderCurrent(host.folder, host.folderInfo) {
		t.Fatal("a replacement directory inherited the revoked folder grant")
	}
	d.account.set(otherAccountFixture, time.Now().Add(time.Hour))
	if d.remoteHostAuthorized(host) {
		t.Fatal("the next account inherited the old remote control lease")
	}
}

func TestRemoteControlRejectsCustomConfigUntilExplicitReconnect(t *testing.T) {
	client, ctx := startLocalCodexFixture(t, nil)
	if err := client.call(ctx, "fixture/config", map[string]any{"mcp_servers": map[string]any{}}, nil); err != nil {
		t.Fatal(err)
	}
	var requests atomic.Int32
	connected := make(chan struct{})
	d, run := remoteTestDesktop(t, client, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
		requests.Add(1)
		switch request.URL.Path {
		case desktopRemoteHostPath + "connect":
			close(connected)
		case desktopRemoteHostPath + "sync":
			return remoteTestResponse(`{"command":null}`), nil
		case desktopRemoteHostPath + "connection":
		default:
			t.Error("unexpected remote route")
		}
		return remoteTestResponse("null"), nil
	}))
	folder := remoteTestSelectedFolder(t)
	var picks int
	d.localCodexWorkspaceDialog = func(mygo.OpenDialogOptions) ([]string, error) {
		picks++
		return []string{folder}, nil
	}
	connect := func() <-chan struct{} {
		t.Helper()
		view, err := d.pickRemoteControlFolder(ctx, run.lease, d.session, func(context.Context) error { return nil })
		if err != nil || view == nil || view.State != desktopRemoteConnecting {
			t.Fatalf("opt-in returned %+v, %v", view, err)
		}
		d.remoteControl.mu.Lock()
		defer d.remoteControl.mu.Unlock()
		if d.remoteControl.host == nil {
			return nil
		}
		return d.remoteControl.host.done
	}
	assertUnavailable := func() {
		t.Helper()
		if done := connect(); done != nil {
			d.stateRemoteTestDone(t, done)
		}
		if d.remoteControl.status.State != desktopRemoteUnavailable || requests.Load() != 0 {
			t.Fatalf("custom configuration set state %q and issued %d requests", d.remoteControl.status.State, requests.Load())
		}
	}
	assertUnavailable()

	if err := client.call(ctx, "fixture/config", map[string]any{"projects": map[string]any{}}, nil); err != nil {
		t.Fatal(err)
	}
	rules := filepath.Join(run.home, "rules")
	if err := os.Mkdir(rules, 0o700); err != nil {
		t.Fatal(err)
	}
	ruleFile := filepath.Join(rules, "override.rules")
	if err := os.WriteFile(ruleFile, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	assertUnavailable()
	if err := os.Remove(ruleFile); err != nil {
		t.Fatal(err)
	}
	if err := client.call(ctx, "fixture/config-requirements", map[string]any{}, nil); err != nil {
		t.Fatal(err)
	}
	assertUnavailable()
	if err := client.call(ctx, "fixture/config-requirements", nil, nil); err != nil {
		t.Fatal(err)
	}

	done := connect()
	select {
	case <-connected:
	case <-ctx.Done():
		t.Fatal("explicit reconnect did not publish the lease")
	}
	d.stopRemoteControl(nil)
	d.stateRemoteTestDone(t, done)
	if picks != 4 || d.remoteControl.status.State != desktopRemoteOff {
		t.Fatalf("picks=%d, state=%s", picks, d.remoteControl.status.State)
	}
}

func TestRemoteControlDoesNotRunACommandDeliveredDuringDisconnect(t *testing.T) {
	client, ctx := startLocalCodexFixture(t, nil)
	syncStarted := make(chan struct{})
	var cleanup atomic.Bool
	d, run := remoteTestDesktop(t, client, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
		switch request.URL.Path {
		case desktopRemoteHostPath + "connect":
			return remoteTestResponse("null"), nil
		case desktopRemoteHostPath + "sync":
			close(syncStarted)
			<-request.Context().Done()
			return remoteTestResponse(`{"command":{"id":"` + remoteTestCommandID + `","kind":"start","model":"fixture-model","prompt":"Late command"}}`), nil
		case desktopRemoteHostPath + "connection":
			cleanup.Store(true)
			return remoteTestResponse("null"), nil
		}
		return nil, errors.New("unexpected remote route")
	}))
	folder := remoteTestSelectedFolder(t)
	d.localCodexWorkspaceDialog = func(mygo.OpenDialogOptions) ([]string, error) { return []string{folder}, nil }
	if _, err := d.pickRemoteControlFolder(ctx, run.lease, d.session, func(context.Context) error { return nil }); err != nil {
		t.Fatal(err)
	}
	select {
	case <-syncStarted:
	case <-ctx.Done():
		t.Fatal("fixture did not enter sync")
	}
	d.stateRemoteTestDone(t, d.stopRemoteControl(nil))
	var executed struct{ OpenedPolicy, StartedClientID string }
	if err := client.call(ctx, "fixture/state", nil, &executed); err != nil ||
		executed.OpenedPolicy != "" || executed.StartedClientID != "" || !cleanup.Load() {
		t.Fatalf("late response produced native activity %+v, err=%v, cleanup=%t", executed, err, cleanup.Load())
	}
}

func TestRemoteControlReportsLateResolutionForTheOriginalCommand(t *testing.T) {
	t.Parallel()
	client, _ := startLocalCodexFixture(t, nil)
	ctx, cancel := context.WithTimeout(t.Context(), desktopRemoteHeartbeat+3*time.Second)
	defer cancel()
	reconciled := make(chan struct{})
	var syncs int
	d, run := remoteTestDesktop(t, client, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
		switch request.URL.Path {
		case desktopRemoteHostPath + "connect", desktopRemoteHostPath + "connection":
			return remoteTestResponse("null"), nil
		case desktopRemoteHostPath + "sync":
			var body struct {
				Task   *desktopRemoteTask
				Result *desktopRemoteResult
			}
			if err := json.NewDecoder(request.Body).Decode(&body); err != nil {
				return nil, err
			}
			syncs++
			switch syncs {
			case 1:
				return remoteTestResponse(`{"command":{"id":"` + remoteTestCommandID + `","kind":"start","model":"fixture-uncertain-start","prompt":"Delayed reply"}}`), nil
			case 2:
				if body.Result == nil || *body.Result != (desktopRemoteResult{remoteTestCommandID, "unknown"}) {
					t.Errorf("first acknowledgement = %+v", body.Result)
				}
				if err := client.call(ctx, "fixture/history-client-id", remoteTestCommandID, nil); err != nil {
					t.Error(err)
					return nil, err
				}
			case 3:
				if body.Result == nil || *body.Result != (desktopRemoteResult{remoteTestCommandID, "accepted"}) ||
					body.Task == nil || *body.Task != (desktopRemoteTask{localCodexFixtureThread, "newest", "completed"}) {
					t.Errorf("late task/result = %+v, %+v", body.Task, body.Result)
				}
				close(reconciled)
			default:
				t.Error("unexpected extra sync")
			}
			return remoteTestResponse(`{"command":null}`), nil
		}
		return nil, errors.New("unexpected remote route")
	}))
	folder := remoteTestSelectedFolder(t)
	d.localCodexWorkspaceDialog = func(mygo.OpenDialogOptions) ([]string, error) { return []string{folder}, nil }
	if _, err := d.pickRemoteControlFolder(ctx, run.lease, d.session, func(context.Context) error { return nil }); err != nil {
		t.Fatal(err)
	}
	select {
	case <-reconciled:
	case <-ctx.Done():
		t.Fatal("host did not report the reconciled native submission")
	}
	d.stateRemoteTestDone(t, d.stopRemoteControl(nil))
}

func TestRemoteControlRequiresTLSAndStrictBoundedCommandResponses(t *testing.T) {
	for _, row := range []struct {
		origin    string
		dev, want bool
	}{
		{"https://linksense.example.test", false, true},
		{"http://192.0.2.1", true, false},
		{"http://127.0.0.1", false, false},
		{"http://127.0.0.1", true, true},
		{"http://[::1]", true, true},
	} {
		origin, _ := url.Parse(row.origin)
		if got := desktopRemoteOriginAllowed(origin, row.dev); got != row.want {
			t.Errorf("%s (development=%t): accepted=%t", row.origin, row.dev, got)
		}
	}
	responses := []*http.Response{
		remoteTestResponse(`{"command":{"kind":"start","cwd":"/tmp"}}`),
		remoteTestResponse(`{"command":null,"extra":"unexpected"}`),
		remoteTestResponse(`{"command":null}` + strings.Repeat(" ", desktopRemoteMaxResponse)),
		remoteTestResponse(`{"command":null}`),
		remoteTestResponse(`{"command":null}`),
		remoteTestResponse(`{"command":null}`),
		remoteTestResponse(`{"command":null}`),
	}
	responses[3].Header.Set("Content-Type", "text/html")
	responses[4].StatusCode = http.StatusTemporaryRedirect
	responses[4].Header.Set("Location", "https://elsewhere.example.test")
	responses[5].StatusCode = http.StatusUnauthorized
	responses[6].StatusCode = http.StatusForbidden
	server, _ := url.Parse("https://linksense.example.test")
	for index, response := range responses {
		var requests int
		host := &desktopRemoteHost{session: &sessionTransport{server: server, base: roundTripperFunc(
			func(*http.Request) (*http.Response, error) {
				requests++
				return response, nil
			},
		)}}
		var result struct {
			Command *desktopRemoteCommand `json:"command"`
		}
		err := host.remoteRequest(t.Context(), "native-bearer", http.MethodPost, "sync", nil, &result)
		if !errors.Is(err, errDesktopRemoteUnavailable) || requests != 1 {
			t.Errorf("response %d returned %v with %d attempts", index, err, requests)
		}
	}
}

func TestRemoteControlAcceptsMaximumDecodedPromptWithJSONEscaping(t *testing.T) {
	server, _ := url.Parse("https://linksense.example.test")
	prompt := strings.Repeat("\x1f", desktopRemoteMaxPrompt-1) + "x"
	body, err := json.Marshal(map[string]any{"command": desktopRemoteCommand{
		ID: remoteTestCommandID, Kind: "start", Model: "fixture-model", Prompt: prompt,
	}})
	if err != nil || len(body) <= 32<<10 {
		t.Fatal("fixture must exceed the previous wire limit")
	}
	host := &desktopRemoteHost{session: &sessionTransport{server: server, base: roundTripperFunc(
		func(*http.Request) (*http.Response, error) { return remoteTestResponse(string(body)), nil },
	)}}
	var result struct{ Command desktopRemoteCommand }
	err = host.remoteRequest(t.Context(), "native-bearer", http.MethodPost, "sync", nil, &result)
	if err != nil || !result.Command.valid() || result.Command.Prompt != prompt {
		t.Fatalf("max prompt was rejected or altered: length=%d, err=%v", len(result.Command.Prompt), err)
	}
}
