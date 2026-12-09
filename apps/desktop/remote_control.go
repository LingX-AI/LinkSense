package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

const (
	desktopRemoteHostPath        = "/api/v1/desktop/remote/host/"
	desktopRemoteRequestTimeout  = 5 * time.Second
	desktopRemoteCommandTimeout  = 20 * time.Second
	desktopRemoteHeartbeat       = 5 * time.Second
	desktopRemoteSyncRetries     = 2
	desktopRemoteDisconnectLimit = 2 * time.Second
	desktopRemoteMaxPrompt       = 16 << 10
	// A printable JSON escape can occupy six wire bytes per decoded byte.
	desktopRemoteMaxResponse = 6*desktopRemoteMaxPrompt + 2048
	desktopRemoteMaxCommands = 1024
)

var (
	errDesktopRemoteUnavailable = errors.New("DESKTOP_REMOTE_UNAVAILABLE")
	errDesktopRemoteSyncOutage  = errors.New("desktop remote sync temporarily unavailable")
)

type DesktopRemoteControlState string

const (
	desktopRemoteOff         DesktopRemoteControlState = "off"
	desktopRemoteConnecting  DesktopRemoteControlState = "connecting"
	desktopRemoteConnected   DesktopRemoteControlState = "connected"
	desktopRemoteUnavailable DesktopRemoteControlState = "unavailable"
)

type DesktopRemoteControlStatus struct {
	State      DesktopRemoteControlState `json:"state"`
	FolderName string                    `json:"folderName,omitempty"`
}

type desktopRemoteControl struct {
	mu     sync.Mutex
	status DesktopRemoteControlStatus
	host   *desktopRemoteHost
}

type desktopRemoteHost struct {
	ctx     context.Context
	cancel  context.CancelFunc
	done    chan struct{}
	lease   accountLease
	run     *desktopLocalCodexRun // nil until the folder is selected and Codex is ready
	session *sessionTransport
	desktopRemoteHostProof
	// All mutable fields are guarded by desktopRemoteControl.mu.
	folder     string
	folderInfo os.FileInfo
	task       *desktopRemoteTask
	commandID  string
	uncertain  string
}

type desktopRemoteHostProof struct {
	ConnectionID string `json:"connection_id"`
	Secret       string `json:"secret"`
}

type desktopRemoteTask struct {
	ThreadID string `json:"thread_id"`
	TurnID   string `json:"turn_id,omitempty"`
	Status   string `json:"status"`
}

type desktopRemoteCommand struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	ThreadID string `json:"thread_id,omitempty"`
	TurnID   string `json:"turn_id,omitempty"`
	Model    string `json:"model,omitempty"`
	Effort   string `json:"effort,omitempty"`
	Prompt   string `json:"prompt,omitempty"`
}

type desktopRemoteResult struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

func (d *Desktop) GetRemoteControl(ctx context.Context) (DesktopRemoteControlStatus, error) {
	session, err := d.localCodexCallerSession(ctx)
	if err != nil {
		return DesktopRemoteControlStatus{}, err
	}
	if !desktopRemoteOriginAllowed(session.server, mygo.IsDev()) {
		return DesktopRemoteControlStatus{State: desktopRemoteUnavailable}, nil
	}
	state := &d.remoteControl
	state.mu.Lock()
	defer state.mu.Unlock()
	if host := state.host; host != nil {
		if host.session != session {
			return DesktopRemoteControlStatus{State: desktopRemoteOff}, nil
		}
		if state.status.State != desktopRemoteUnavailable && !d.remoteHostAuthorized(host) {
			host.cancel()
			return DesktopRemoteControlStatus{State: desktopRemoteOff}, nil
		}
	}
	if state.status.State == "" {
		return DesktopRemoteControlStatus{State: desktopRemoteOff}, nil
	}
	return state.status, nil
}

func (d *Desktop) EnableRemoteControl(ctx context.Context) (*DesktopRemoteControlStatus, error) {
	session, err := d.localCodexCallerSession(ctx)
	if err != nil {
		return nil, err
	}
	lease, ok := d.account.lease()
	if !ok || d.localCodexSession(lease, false) != session {
		return nil, errAccountRequired
	}
	if !desktopRemoteOriginAllowed(session.server, mygo.IsDev()) {
		return &DesktopRemoteControlStatus{State: desktopRemoteUnavailable}, nil
	}
	return d.pickRemoteControlFolder(ctx, lease, session, d.checkLocalCodexCaller)
}

func (d *Desktop) DisableRemoteControl(ctx context.Context) (DesktopRemoteControlStatus, error) {
	if err := d.checkLocalCodexCaller(ctx); err != nil {
		return DesktopRemoteControlStatus{}, err
	}
	waitForRemoteControlDisconnect(ctx, d.stopRemoteControl(nil))
	return DesktopRemoteControlStatus{State: desktopRemoteOff}, nil
}

func desktopRemoteOriginAllowed(origin *url.URL, development bool) bool {
	if origin == nil {
		return false
	}
	host := origin.Hostname()
	return origin.Scheme == "https" || (development && origin.Scheme == "http" &&
		(strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()))
}

func (d *Desktop) remoteHostAuthorized(host *desktopRemoteHost) bool {
	return host.ctx.Err() == nil && !d.quitting.Load() &&
		d.localCodexSession(host.lease, false) == host.session &&
		(host.run == nil || localCodexClientAlive(host.run.client))
}

func (d *Desktop) pickRemoteControlFolder(
	ctx context.Context, lease accountLease, session *sessionTransport, checkCaller func(context.Context) error,
) (*DesktopRemoteControlStatus, error) {
	state := &d.remoteControl
	state.mu.Lock()
	if ctx.Err() != nil || d.quitting.Load() || d.localCodexSession(lease, false) != session {
		state.mu.Unlock()
		return nil, errDesktopRemoteUnavailable
	}
	if current := state.host; current != nil {
		if current.session != session || current.lease.generation != lease.generation ||
			!d.remoteHostAuthorized(current) {
			state.mu.Unlock()
			return nil, errDesktopRemoteUnavailable
		}
		view := state.status
		state.mu.Unlock()
		return &view, nil
	}
	pendingCtx, cancel := context.WithCancel(lease.sessionCtx)
	defer cancel()
	defer context.AfterFunc(ctx, cancel)()
	host := &desktopRemoteHost{
		ctx: pendingCtx, cancel: cancel, done: make(chan struct{}), lease: lease, session: session,
		desktopRemoteHostProof: desktopRemoteHostProof{
			ConnectionID: newLocalRootID(), Secret: base64.RawURLEncoding.EncodeToString(randomLoginBytes()),
		},
	}
	if host.ConnectionID == "" {
		state.mu.Unlock()
		return nil, errDesktopRemoteUnavailable
	}
	state.host, state.status = host, DesktopRemoteControlStatus{State: desktopRemoteConnecting}
	state.mu.Unlock()
	defer func() {
		state.mu.Lock()
		if state.host == host && host.run == nil {
			state.host, state.status = nil, DesktopRemoteControlStatus{State: desktopRemoteOff}
		}
		state.mu.Unlock()
	}()

	pick := d.localCodexWorkspaceDialog
	if pick == nil {
		pick = mygo.Dialog.Open
	}
	paths, err := pick(mygo.OpenDialogOptions{Parent: d.mainWindow(), Directory: true})
	if err != nil {
		return nil, errDesktopRemoteUnavailable
	}
	if len(paths) == 0 {
		return nil, nil
	}
	if len(paths) != 1 || checkCaller(ctx) != nil || !d.remoteHostAuthorized(host) {
		return nil, errDesktopRemoteUnavailable
	}
	folder, err := d.localCodexWorkspacePath(paths[0])
	if err != nil || isLocalFilesystemRoot(folder) {
		return nil, errDesktopRemoteUnavailable
	}
	folderName := filepath.Base(folder)
	if !validLocalCodexOpaque(folderName, 480) || strings.TrimSpace(folderName) == "" ||
		utf8.RuneCountInString(folderName) > 120 ||
		strings.ContainsAny(folderName, `/\`) || strings.ContainsFunc(folderName, unicode.IsControl) {
		return nil, errDesktopRemoteUnavailable
	}
	// On Windows, retain identity from the opened directory rather than a lazy path-based stat.
	dir, err := os.Open(folder)
	if err != nil {
		return nil, errDesktopRemoteUnavailable
	}
	folderInfo, err := dir.Stat()
	dir.Close()
	if err != nil || !folderInfo.IsDir() {
		return nil, errDesktopRemoteUnavailable
	}

	run, err := d.getLocalCodexRun(lease)
	if errors.Is(err, errLocalCodexUnavailable) {
		if _, err := d.checkLocalCodex(pendingCtx, lease, ""); err != nil {
			return nil, err
		}
		run, err = d.getLocalCodexRun(lease)
	}
	if err != nil {
		return nil, err
	}
	if checkCaller(ctx) != nil || !d.remoteFolderCurrent(folder, folderInfo) {
		return nil, errDesktopRemoteUnavailable
	}

	state.mu.Lock()
	defer state.mu.Unlock()
	if state.host != host || ctx.Err() != nil || !d.remoteHostAuthorized(host) ||
		run.ctx.Err() != nil || !localCodexClientAlive(run.client) {
		return nil, errDesktopRemoteUnavailable
	}
	host.ctx, host.cancel = context.WithCancel(run.ctx)
	host.run, host.folder, host.folderInfo = run, folder, folderInfo
	state.status.FolderName = folderName
	view := state.status
	go d.serveRemoteControl(host, folderName)
	return &view, nil
}

func (d *Desktop) stopRemoteControl(run *desktopLocalCodexRun) <-chan struct{} {
	state := &d.remoteControl
	state.mu.Lock()
	defer state.mu.Unlock()
	host := state.host
	if run != nil && (host == nil || host.run != run) {
		return nil
	}
	state.status = DesktopRemoteControlStatus{State: desktopRemoteOff}
	if host == nil {
		return nil
	}
	host.cancel()
	host.task = nil
	if host.run == nil {
		state.host = nil
		return nil
	}
	return host.done
}

func waitForRemoteControlDisconnect(ctx context.Context, done <-chan struct{}) {
	if done == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, desktopRemoteDisconnectLimit)
	defer cancel()
	select {
	case <-done:
	case <-ctx.Done():
	}
}

func (d *Desktop) serveRemoteControl(host *desktopRemoteHost, folderName string) {
	state := &d.remoteControl
	var lastToken string
	var connectAttempted bool
	defer func() {
		state.mu.Lock()
		if d.remoteHostAuthorized(host) {
			state.status = DesktopRemoteControlStatus{State: desktopRemoteUnavailable}
		} else {
			state.status = DesktopRemoteControlStatus{State: desktopRemoteOff}
		}
		host.cancel()
		host.task = nil
		state.mu.Unlock()
		// Use only the last bearer for this connection, even after account invalidation.
		if connectAttempted {
			ctx, cancel := context.WithTimeout(context.Background(), desktopRemoteDisconnectLimit)
			_ = host.remoteRequest(ctx, lastToken, http.MethodDelete, "connection", host.desktopRemoteHostProof, nil)
			cancel()
		}
		state.mu.Lock()
		state.host = nil
		close(host.done)
		state.mu.Unlock()
	}()

	ctx, cancel := context.WithTimeout(host.ctx, desktopRemoteRequestTimeout)
	if err := host.run.client.checkRemoteCodexConfig(ctx, host.run.home); err != nil {
		cancel()
		return
	}
	token, err := d.ensureAccessToken(ctx, host.run.lease)
	if err == nil && d.remoteHostAuthorized(host) {
		lastToken, connectAttempted = token, true
		err = host.remoteRequest(ctx, token, http.MethodPost, "connect", struct {
			desktopRemoteHostProof
			FolderName string `json:"folder_name"`
			Platform   string `json:"platform"`
		}{host.desktopRemoteHostProof, folderName, runtime.GOOS}, nil)
	}
	cancel()
	if err != nil {
		return
	}
	state.mu.Lock()
	if !d.remoteHostAuthorized(host) {
		state.mu.Unlock()
		return
	}
	state.status.State = desktopRemoteConnected
	state.mu.Unlock()

	var result *desktopRemoteResult
	var syncSequence uint64
	claimed := make(map[string]struct{})
	syncFailures := 0
	for d.remoteHostAuthorized(host) {
		reconciled := d.reconcileRemoteControlTask(host)
		if reconciled != nil && (result == nil || reconciled.ID == result.ID) {
			result = reconciled
		}
		state.mu.Lock()
		task := host.task
		state.mu.Unlock()
		ctx, cancel := context.WithTimeout(host.ctx, desktopRemoteRequestTimeout)
		token, err := d.ensureAccessToken(ctx, host.run.lease)
		var next struct {
			Command json.RawMessage `json:"command"`
		}
		if err == nil && d.remoteHostAuthorized(host) {
			lastToken = token
			syncSequence++
			err = host.remoteRequest(ctx, token, http.MethodPost, "sync", struct {
				desktopRemoteHostProof
				Sequence uint64               `json:"sequence"`
				Task     *desktopRemoteTask   `json:"task"`
				Result   *desktopRemoteResult `json:"result,omitempty"`
			}{host.desktopRemoteHostProof, syncSequence, task, result}, &next)
		}
		cancel()
		if !d.remoteHostAuthorized(host) {
			return
		}
		switch {
		case errors.Is(err, errDesktopRemoteSyncOutage), errors.Is(err, errDesktopNetworkUnavailable):
			// Resume polling the existing lease with the same acknowledgement.
			// A claimed command is never replayed, even if its response was lost.
			syncFailures++
			if syncFailures > desktopRemoteSyncRetries {
				return
			}
		case err != nil || len(next.Command) == 0:
			return
		default:
			syncFailures, result = 0, nil
			if !bytes.Equal(next.Command, []byte("null")) {
				var command desktopRemoteCommand
				if err := decodeRemoteObject(next.Command, &command); err != nil || !command.valid() {
					return
				}
				if _, duplicate := claimed[command.ID]; duplicate || len(claimed) >= desktopRemoteMaxCommands {
					return
				}
				claimed[command.ID] = struct{}{}
				ctx, cancel := context.WithTimeout(host.ctx, desktopRemoteCommandTimeout)
				outcome := d.runRemoteControlCommand(ctx, host, command)
				cancel()
				result = &desktopRemoteResult{ID: command.ID, Status: outcome}
				continue
			}
		}
		timer := time.NewTimer(desktopRemoteHeartbeat)
		select {
		case <-host.ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (command desktopRemoteCommand) valid() bool {
	if !validUUID(command.ID) {
		return false
	}
	if command.Kind == "stop" {
		return validUUID(command.ThreadID) && validLocalCodexOpaque(command.TurnID, 256) &&
			command.Model == "" && command.Effort == "" && command.Prompt == ""
	}
	return ((command.Kind == "start" && command.ThreadID == "") ||
		(command.Kind == "continue" && validUUID(command.ThreadID))) && command.TurnID == "" &&
		localCodexModelID.MatchString(command.Model) &&
		(command.Effort == "" || localCodexEffortID.MatchString(command.Effort)) &&
		len(command.Prompt) <= desktopRemoteMaxPrompt && utf8.ValidString(command.Prompt) &&
		strings.TrimSpace(command.Prompt) != "" && !strings.ContainsRune(command.Prompt, 0)
}

func (t *desktopRemoteTask) active() bool {
	return t != nil && (t.Status == "running" || t.Status == "waiting")
}

func (d *Desktop) remoteFolderCurrent(folder string, original os.FileInfo) bool {
	root, err := d.localCodexWorkspacePath(folder)
	if err != nil || root != folder {
		return false
	}
	info, err := os.Stat(root)
	return err == nil && info.IsDir() && os.SameFile(info, original)
}

func (d *Desktop) runRemoteControlCommand(ctx context.Context, host *desktopRemoteHost, command desktopRemoteCommand) string {
	if !command.valid() || !d.remoteHostAuthorized(host) || ctx.Err() != nil {
		return "failed"
	}
	state, client := &d.remoteControl, host.run.client
	state.mu.Lock()
	priorTask, priorCommand, unresolved := host.task, host.commandID, host.uncertain
	state.mu.Unlock()
	if command.Kind == "stop" {
		if !priorTask.active() || command.ThreadID != priorTask.ThreadID || command.TurnID != priorTask.TurnID {
			return "failed"
		}
		client.mu.Lock()
		execution := client.activeTurns[command.ThreadID]
		client.mu.Unlock()
		if execution.turnID != command.TurnID || execution.remoteCommandID != priorCommand {
			return "failed"
		}
		if err := client.Interrupt(ctx, command.ThreadID, command.TurnID); err != nil {
			if errors.Is(err, errLocalCodexRequest) {
				return "failed"
			}
			return "unknown"
		}
		return "accepted"
	}
	if unresolved != "" || priorTask.active() ||
		(command.Kind == "continue" && (priorTask == nil || priorTask.ThreadID != command.ThreadID)) ||
		!d.remoteFolderCurrent(host.folder, host.folderInfo) {
		return "failed"
	}
	end, err := d.beginLocalCodexSubmit(host.run)
	if err != nil {
		return "failed"
	}
	defer end()
	if err := client.checkRemoteCodexConfig(ctx, host.run.home); err != nil || !d.remoteHostAuthorized(host) {
		d.stopRemoteControl(host.run)
		return "failed"
	}
	if !d.remoteFolderCurrent(host.folder, host.folderInfo) {
		return "failed"
	}
	var thread LocalCodexThread
	if command.Kind == "continue" {
		existing, err := client.Read(ctx, command.ThreadID)
		if err != nil || existing.Status == "active" || !sameLocalCodexDirectory(host.folder, existing.Cwd) ||
			!d.remoteFolderCurrent(host.folder, host.folderInfo) || !d.remoteHostAuthorized(host) {
			return "failed"
		}
		thread, err = client.openThread(ctx, "thread/resume", existing.ID, host.folder, command.Model, true)
		if err != nil {
			return "failed"
		}
	} else {
		thread, err = client.openThread(ctx, "thread/start", "", host.folder, command.Model, true)
		if err != nil {
			return "failed"
		}
	}
	if !d.remoteFolderCurrent(host.folder, host.folderInfo) {
		return "failed"
	}
	state.mu.Lock()
	if ctx.Err() != nil || !d.remoteHostAuthorized(host) {
		state.mu.Unlock()
		return "failed"
	}
	host.commandID = command.ID
	host.task = &desktopRemoteTask{ThreadID: thread.ID, Status: "running"}
	state.mu.Unlock()
	d.performance.noteSubmitStarted(thread.ID, time.Now())
	turn, uncertain, err := client.startTurnWithClientID(
		ctx, thread.ID, command.Model, command.Effort, command.Prompt, command.ID, localCodexApprovalNever, true,
	)
	state.mu.Lock()
	defer state.mu.Unlock()
	if host.task == nil {
		return "unknown"
	}
	switch {
	case err != nil:
		d.performance.noteSubmitFailed(thread.ID)
		host.task, host.commandID = priorTask, priorCommand
		return "failed"
	case uncertain:
		host.uncertain = command.ID
		return "unknown"
	default:
		updateRemoteControlTurn(host, turn.ID, turn.Status)
		return "accepted"
	}
}

func (d *Desktop) reconcileRemoteControlTask(host *desktopRemoteHost) *desktopRemoteResult {
	state := &d.remoteControl
	state.mu.Lock()
	task, commandID := host.task, host.uncertain
	state.mu.Unlock()
	if task == nil || commandID == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(host.ctx, desktopRemoteRequestTimeout)
	defer cancel()
	resolution, err := host.run.client.ReconcileSubmission(ctx, task.ThreadID, commandID)
	if err != nil {
		return nil
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	if host.task == nil || !d.remoteHostAuthorized(host) {
		return nil
	}
	switch resolution.State {
	case "accepted":
		host.uncertain = ""
		status := resolution.turnStatus
		if status == "" {
			status = "inProgress"
		}
		updateRemoteControlTurn(host, resolution.TurnID, status)
		return &desktopRemoteResult{ID: commandID, Status: "accepted"}
	case "notFound":
		host.uncertain = ""
		if host.task.TurnID == "" {
			host.task = &desktopRemoteTask{ThreadID: host.task.ThreadID, Status: "failed"}
		}
		return &desktopRemoteResult{ID: commandID, Status: "failed"}
	}
	return nil
}

func (d *Desktop) recordRemoteControlTurn(run *desktopLocalCodexRun, event LocalCodexEvent) {
	state := &d.remoteControl
	state.mu.Lock()
	defer state.mu.Unlock()
	host := state.host
	if host == nil || host.run != run || host.task == nil || host.task.ThreadID != event.ThreadID {
		return
	}
	if event.remoteCommandID != "" && event.remoteCommandID == host.commandID && event.Turn != nil {
		updateRemoteControlTurn(host, event.TurnID, event.Turn.Status)
		return
	}
	if event.TurnID != host.task.TurnID || !host.task.active() {
		return
	}
	switch {
	case event.Kind == "questionRequested" && event.Question != nil && event.Question.IsBlocking:
		host.task = &desktopRemoteTask{ThreadID: event.ThreadID, TurnID: event.TurnID, Status: "waiting"}
	case event.Kind == "questionResolved" && host.task.Status == "waiting":
		for _, question := range run.client.PendingQuestions(event.ThreadID) {
			if question.TurnID == event.TurnID && question.IsBlocking {
				return
			}
		}
		host.task = &desktopRemoteTask{ThreadID: event.ThreadID, TurnID: event.TurnID, Status: "running"}
	}
}

func updateRemoteControlTurn(host *desktopRemoteHost, turnID, status string) {
	task := host.task
	if !validLocalCodexOpaque(turnID, 256) || !task.active() || (task.TurnID != "" && task.TurnID != turnID) {
		return
	}
	if status == "inProgress" {
		status = task.Status
	}
	switch status {
	case "running", "waiting", "completed", "failed", "interrupted":
		host.task = &desktopRemoteTask{ThreadID: task.ThreadID, TurnID: turnID, Status: status}
	}
}

func (h *desktopRemoteHost) remoteRequest(
	ctx context.Context, token, method, route string, body, result any,
) error {
	payload, err := json.Marshal(body)
	if err != nil {
		return errDesktopRemoteUnavailable
	}
	endpoint := *h.session.server
	endpoint.Path = desktopRemoteHostPath + route
	request, err := http.NewRequestWithContext(ctx, method, endpoint.String(), bytes.NewReader(payload))
	if err != nil || ctx.Err() != nil {
		return errDesktopRemoteUnavailable
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Content-Type", "application/json")
	// Session transport is origin-restricted and never follows redirects.
	response, err := h.session.RoundTrip(request)
	if err != nil {
		if errors.Is(err, errDesktopAPIUnavailable) {
			return errDesktopRemoteSyncOutage
		}
		return errDesktopRemoteUnavailable
	}
	defer response.Body.Close()
	if isDesktopAPIOutage(response) {
		return errDesktopRemoteSyncOutage
	}
	mediaType, _, err := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" || response.StatusCode != http.StatusOK {
		return errDesktopRemoteUnavailable
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, desktopRemoteMaxResponse+1))
	if errors.Is(err, context.DeadlineExceeded) {
		return errDesktopRemoteSyncOutage
	}
	if err != nil || len(data) > desktopRemoteMaxResponse || !utf8.Valid(data) {
		return errDesktopRemoteUnavailable
	}
	var envelope struct {
		Success bool            `json:"success"`
		Data    json.RawMessage `json:"data"`
	}
	if json.Unmarshal(data, &envelope) != nil || !envelope.Success || len(envelope.Data) == 0 {
		return errDesktopRemoteUnavailable
	}
	if result == nil {
		if !bytes.Equal(envelope.Data, []byte("null")) {
			return errDesktopRemoteUnavailable
		}
		return nil
	}
	return decodeRemoteObject(envelope.Data, result)
}

func decodeRemoteObject(data json.RawMessage, result any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if len(data) == 0 || data[0] != '{' || decoder.Decode(result) != nil {
		return errDesktopRemoteUnavailable
	}
	return nil
}
