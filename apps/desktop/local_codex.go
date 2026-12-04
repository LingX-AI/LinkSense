package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	localCodexMinimumVersion = "0.172.0"
	localCodexProviderID     = "linksense"
	localCodexPermissionID   = "linksense-local"
	localCodexBearerEnv      = "LINKSENSE_LOCAL_CODEX_RELAY_TOKEN"
	localCodexStartupTimeout = 10 * time.Second
	localCodexCallTimeout    = 12 * time.Second
	localCodexWriteTimeout   = 2 * time.Second
	localCodexMaxFrame       = 32 << 20
	localCodexMaxRequest     = 1 << 20
	localCodexMaxInFlight    = 32
)

var (
	errLocalCodexUnavailable = errors.New("DESKTOP_CODEX_UNAVAILABLE")
	errLocalCodexRequest     = errors.New("DESKTOP_CODEX_REQUEST_FAILED")
	errLocalCodexTimeout     = errors.New("DESKTOP_CODEX_REQUEST_TIMEOUT")
	localCodexVersionPattern = regexp.MustCompile(`^codex(?:-cli)?\s+(\d+)\.(\d+)\.(\d+)([-+][A-Za-z0-9.+-]+)?$`)
)

type LocalCodexState string

const (
	LocalCodexMissing     LocalCodexState = "missing"
	LocalCodexOutdated    LocalCodexState = "outdated"
	LocalCodexUnavailable LocalCodexState = "unavailable"
	LocalCodexReady       LocalCodexState = "ready"
)

// LocalCodexStatus describes the installed CLI. The host publishes ready only
// after the app-server handshake and history probe have also succeeded.
type LocalCodexStatus struct {
	State          LocalCodexState `json:"state"`
	Version        string          `json:"version,omitempty"`
	MinimumVersion string          `json:"minimumVersion"`
	Path           string          `json:"path,omitempty"`
	RuntimeID      string          `json:"runtimeId,omitempty"`
}

type localCodexExecutable struct {
	path, searchPath string
}

func discoverLocalCodex(ctx context.Context, preferredPath string) (localCodexExecutable, LocalCodexStatus) {
	return discoverLocalCodexForCheck(ctx, preferredPath, "", nil)
}

func discoverLocalCodexForCheck(ctx context.Context, selectedPath, savedPath string, dirs []string) (localCodexExecutable, LocalCodexStatus) {
	status := LocalCodexStatus{State: LocalCodexUnavailable, MinimumVersion: localCodexMinimumVersion}
	if runtime.GOOS != "darwin" {
		return localCodexExecutable{}, status
	}
	if dirs == nil {
		userHome, err := os.UserHomeDir()
		if err != nil {
			return localCodexExecutable{}, status
		}
		dirs = localCodexSearchDirs(os.Getenv("PATH"), userHome, os.Getenv("FNM_DIR"))
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if selectedPath != "" || savedPath == "" {
		return findLocalCodex(ctx, selectedPath, dirs)
	}
	executable, status := findLocalCodex(ctx, savedPath, dirs)
	if status.State != LocalCodexMissing {
		return executable, status
	}
	return findLocalCodex(ctx, "", dirs)
}

func localCodexSearchDirs(inheritedPath, userHome, fnmDir string) []string {
	dirs := filepath.SplitList(inheritedPath)
	for _, dir := range []string{fnmDir, filepath.Join(userHome, "Library", "Application Support", "fnm"), filepath.Join(userHome, ".local", "share", "fnm")} {
		if filepath.IsAbs(dir) {
			dirs = append(dirs, filepath.Join(dir, "aliases", "default", "bin"))
		}
	}
	dirs = append(dirs, "/opt/homebrew/bin", "/usr/local/bin", filepath.Join(userHome, ".local", "bin"),
		filepath.Join(userHome, "Library", "pnpm", "bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin")
	seen := make(map[string]bool)
	var result []string
	for _, dir := range dirs {
		if filepath.IsAbs(dir) && !strings.ContainsAny(dir, "\r\n\x00") && !seen[dir] {
			seen[dir] = true
			result = append(result, dir)
		}
	}
	return result
}

func findLocalCodex(ctx context.Context, preferredPath string, dirs []string) (localCodexExecutable, LocalCodexStatus) {
	status := LocalCodexStatus{State: LocalCodexMissing, MinimumVersion: localCodexMinimumVersion}
	var candidates []string
	if preferredPath != "" {
		candidates = []string{preferredPath}
	} else {
		for _, dir := range dirs {
			candidates = append(candidates, filepath.Join(dir, "codex"))
		}
	}
	for _, candidate := range candidates {
		if ctx.Err() != nil {
			if status.State == LocalCodexMissing {
				status.State = LocalCodexUnavailable
			}
			break
		}
		if !filepath.IsAbs(candidate) || strings.ContainsAny(candidate, "\r\n\x00") {
			status.State = LocalCodexUnavailable
			continue
		}
		info, err := os.Stat(candidate)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o111 == 0 {
			if status.State == LocalCodexMissing {
				status.State, status.Path = LocalCodexUnavailable, candidate
			}
			continue
		}
		// npm's codex executable is a script. Its sibling node must also be
		// available when Finder launches the app with a short PATH.
		executable := localCodexExecutable{
			path:       candidate,
			searchPath: strings.Join(append([]string{filepath.Dir(candidate)}, dirs...), string(os.PathListSeparator)),
		}
		versionCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		version, compatible := localCodexVersion(versionCtx, executable)
		cancel()
		if compatible {
			status.State, status.Path, status.Version = LocalCodexReady, candidate, version
			return executable, status
		}
		if version != "" && status.State != LocalCodexOutdated {
			status.State, status.Path, status.Version = LocalCodexOutdated, candidate, version
		} else if status.State == LocalCodexMissing {
			status.State, status.Path = LocalCodexUnavailable, candidate
		}
	}
	return localCodexExecutable{}, status
}

func localCodexVersion(ctx context.Context, executable localCodexExecutable) (string, bool) {
	cmd := exec.Command(executable.path, "--version")
	cmd.Dir = string(filepath.Separator)
	cmd.Env = []string{"PATH=" + executable.searchPath}
	var output localCodexVersionOutput
	cmd.Stdout = &output
	stop, err := startRuntimeProcess(cmd)
	if err != nil {
		return "", false
	}
	defer stop()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		if err != nil {
			return "", false
		}
	case <-ctx.Done():
		stop()
		<-done
		return "", false
	}
	return parseLocalCodexVersion(output.String())
}

type localCodexVersionOutput struct{ bytes.Buffer }

func (out *localCodexVersionOutput) Write(p []byte) (int, error) {
	if out.Len()+len(p) > 1024 {
		return 0, errLocalCodexUnavailable
	}
	return out.Buffer.Write(p)
}

func parseLocalCodexVersion(output string) (string, bool) {
	match := localCodexVersionPattern.FindStringSubmatch(strings.TrimSpace(output))
	if match == nil {
		return "", false
	}
	version := strings.Join(match[1:4], ".") + match[4]
	minimum := strings.Split(localCodexMinimumVersion, ".")
	compatible := true
	for i, floorPart := range minimum {
		part, err := strconv.Atoi(match[i+1])
		if err != nil {
			return "", false
		}
		floor, _ := strconv.Atoi(floorPart)
		if part != floor {
			compatible = part > floor
			break
		}
	}
	return version, compatible && !strings.HasPrefix(match[4], "-")
}

func localCodexLaunchArgs(baseURL, searchPath, privateRoot string) []string {
	args := []string{"app-server", "--listen", "stdio://"}
	for _, value := range []string{
		`model_provider="` + localCodexProviderID + `"`,
		`model_providers.` + localCodexProviderID + `.name="LinkSense"`,
		`model_providers.` + localCodexProviderID + `.base_url=` + strconv.Quote(baseURL),
		`model_providers.` + localCodexProviderID + `.env_key="` + localCodexBearerEnv + `"`,
		`model_providers.` + localCodexProviderID + `.wire_api="responses"`,
		`model_providers.` + localCodexProviderID + `.supports_websockets=false`,
		`model_providers.` + localCodexProviderID + `.requires_openai_auth=false`,
		`cli_auth_credentials_store="file"`,
		`check_for_update_on_startup=false`,
		`analytics.enabled=false`,
		`feedback.enabled=false`,
		`web_search="disabled"`,
		`features.apps=false`,
		`features.goals=false`,
		`features.hooks=false`,
		`features.memories=false`,
		`features.multi_agent=false`,
		`features.multi_agent_v2=false`,
		`features.plugins=false`,
		`features.shell_snapshot=false`,
		`features.shell_snapshot_v2=false`,
		`allow_login_shell=false`,
		`shell_environment_policy.inherit="none"`,
		`shell_environment_policy.set.PATH=` + strconv.Quote(searchPath),
		`default_permissions="` + localCodexPermissionID + `"`,
		// Keep all LinkSense app data off limits even for approved commands.
		`permissions.` + localCodexPermissionID + `.filesystem={":root"="deny",":minimal"="read",":workspace_roots"="write",` + strconv.Quote(privateRoot) + `="deny"}`,
		`permissions.` + localCodexPermissionID + `.network.enabled=false`,
		`approval_policy="on-request"`,
		`approvals_reviewer="user"`,
	} {
		args = append(args, "-c", value)
	}
	return args
}

type localCodexRPCFrame struct {
	Method string          `json:"method"`
	ID     json.RawMessage `json:"id"`
	Params json.RawMessage `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  json.RawMessage `json:"error"`
}

type localCodexClient struct {
	input, output *os.File
	stopProcess   func()
	publish       func(LocalCodexEvent)
	readOnly      bool
	writeLock     chan struct{}
	done, reaped  chan struct{}
	stopOnce      sync.Once
	mu            sync.Mutex
	lastID        uint64
	waiting       map[uint64]chan localCodexRPCFrame
	approvals     map[string]localCodexPendingApproval
	fileChanges   map[localCodexItemKey][]string
	activeTurns   map[string]localCodexTurnExecution
	computer      *localCodexComputer
	computerItems map[localCodexItemKey]localCodexComputerItem
}

func startLocalCodex(ctx context.Context, executable localCodexExecutable, home, dataRoot, baseURL, token string, publish func(LocalCodexEvent), computers ...*localCodexComputer) (*localCodexClient, error) {
	readOnly := baseURL == "" && token == ""
	if readOnly {
		// Retain the provider id for native history filtering, without a relay.
		baseURL = "http://127.0.0.1:1"
		publish = nil
	}
	base, err := url.Parse(baseURL)
	if ctx.Err() != nil || err != nil || !validLocalCodexRelay(base) || !validLocalCodexPath(home) ||
		!validLocalCodexPath(dataRoot) || !filepath.IsAbs(executable.path) || (!readOnly && token == "") ||
		strings.ContainsAny(token, "\r\n\x00") {
		return nil, errLocalCodexUnavailable
	}
	privateRoot, err := filepath.EvalSymlinks(dataRoot)
	if err != nil || !validLocalCodexPath(privateRoot) || privateRoot == string(filepath.Separator) {
		return nil, errLocalCodexUnavailable
	}
	if err := secureRuntimeDirectory(home); err != nil {
		return nil, errLocalCodexUnavailable
	}
	canonicalHome, err := filepath.EvalSymlinks(home)
	if err != nil || canonicalHome == privateRoot || !localPathWithin(privateRoot, canonicalHome) {
		return nil, errLocalCodexUnavailable
	}
	childInput, input, err := os.Pipe()
	if err != nil {
		return nil, errLocalCodexUnavailable
	}
	defer childInput.Close()
	output, childOutput, err := os.Pipe()
	if err != nil {
		_ = input.Close()
		return nil, errLocalCodexUnavailable
	}
	defer childOutput.Close()
	var computer *localCodexComputer
	args := localCodexLaunchArgs(base.String(), executable.searchPath, privateRoot)
	if !readOnly && len(computers) == 1 && computers[0] != nil && computers[0].isAvailable() {
		computer = computers[0]
		args = append(args, computer.launchArgs()...)
	}
	cmd := exec.Command(executable.path, args...)
	cmd.Dir = home
	cmd.Env = []string{
		"PATH=" + executable.searchPath,
		"HOME=" + home,
		"CODEX_HOME=" + home,
		"CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED=1",
	}
	if !readOnly {
		cmd.Env = append(cmd.Env, localCodexBearerEnv+"="+token)
	}
	if computer != nil {
		cmd.Env = append(cmd.Env, localCodexComputerBearerEnv+"="+computer.token)
	}
	cmd.Stdin, cmd.Stdout = childInput, childOutput
	stop, err := startRuntimeProcess(cmd)
	if err != nil {
		_ = input.Close()
		_ = output.Close()
		return nil, errLocalCodexUnavailable
	}
	_ = childInput.Close()
	_ = childOutput.Close()
	client := &localCodexClient{
		input: input, output: output, stopProcess: stop, publish: publish, readOnly: readOnly,
		writeLock: make(chan struct{}, 1), done: make(chan struct{}), reaped: make(chan struct{}),
		waiting: make(map[uint64]chan localCodexRPCFrame), approvals: make(map[string]localCodexPendingApproval),
		fileChanges: make(map[localCodexItemKey][]string),
		activeTurns: make(map[string]localCodexTurnExecution),
		computer:    computer, computerItems: make(map[localCodexItemKey]localCodexComputerItem),
	}
	if computer != nil {
		computer.client.Store(client)
	}
	go client.readMessages()
	go func() {
		_ = cmd.Wait()
		// Let the reader drain the last replies before it closes the transport.
		stop()
		_ = output.SetReadDeadline(time.Now().Add(localCodexWriteTimeout))
		close(client.reaped)
	}()
	ctx, cancel := context.WithTimeout(ctx, localCodexStartupTimeout)
	defer cancel()
	if err := client.initialize(ctx, home); err != nil {
		client.Close()
		return nil, errLocalCodexUnavailable
	}
	return client, nil
}

func validLocalCodexRelay(base *url.URL) bool {
	if base == nil || base.Scheme != "http" || base.Hostname() != "127.0.0.1" || base.User != nil ||
		base.Port() == "" || base.Fragment != "" || base.RawQuery != "" || base.ForceQuery || base.RawPath != "" {
		return false
	}
	port, err := strconv.ParseUint(base.Port(), 10, 16)
	return err == nil && port != 0
}

func (c *localCodexClient) initialize(ctx context.Context, home string) error {
	var initialized struct {
		CodexHome      string `json:"codexHome"`
		PlatformFamily string `json:"platformFamily"`
	}
	if err := c.call(ctx, "initialize", map[string]any{
		"clientInfo":   map[string]string{"name": "linksense_desktop", "title": "LinkSense", "version": "1.0.0"},
		"capabilities": map[string]bool{"experimentalApi": true},
	}, &initialized); err != nil {
		return err
	}
	// Reject a launch that resolved to the user's personal Codex home.
	if initialized.PlatformFamily == "" || !sameLocalCodexDirectory(home, initialized.CodexHome) {
		return errLocalCodexUnavailable
	}
	if err := c.write(ctx, map[string]string{"method": "initialized"}); err != nil {
		return err
	}
	_, err := c.list(ctx, "", 1)
	return err
}

func sameLocalCodexDirectory(expected, reported string) bool {
	if !filepath.IsAbs(reported) {
		return false
	}
	expectedInfo, err := os.Stat(expected)
	if err != nil {
		return false
	}
	reportedInfo, err := os.Stat(reported)
	return err == nil && os.SameFile(expectedInfo, reportedInfo)
}

func (c *localCodexClient) Done() <-chan struct{} { return c.done }

func (c *localCodexClient) Close() {
	// EOF lets Codex flush the session before forcing the process group down.
	_ = c.input.Close()
	timer := time.NewTimer(1500 * time.Millisecond)
	defer timer.Stop()
	select {
	case <-c.reaped:
		c.terminate()
	case <-timer.C:
		c.terminate()
		<-c.reaped
	}
}

func (c *localCodexClient) terminate() {
	c.stopOnce.Do(func() {
		close(c.done)
		if c.computer != nil {
			c.computer.session.closeAdmission()
		}
		_ = c.input.Close()
		_ = c.output.Close()
		c.stopProcess()
	})
}

func (c *localCodexClient) readMessages() {
	defer c.terminate()
	scanner := bufio.NewScanner(c.output)
	scanner.Buffer(make([]byte, 32<<10), localCodexMaxFrame)
	for scanner.Scan() {
		var message localCodexRPCFrame
		if err := json.Unmarshal(scanner.Bytes(), &message); err != nil {
			return
		}
		if message.Method != "" {
			if len(message.ID) == 0 {
				c.handleNotification(message.Method, message.Params)
			} else if _, ok := localCodexWireID(message.ID); ok {
				c.handleRequest(message)
			} else {
				return
			}
			continue
		}
		id, err := strconv.ParseUint(string(message.ID), 10, 64)
		if err != nil || (len(message.Result) == 0) == (len(message.Error) == 0) {
			return
		}
		c.mu.Lock()
		c.noteTurnReplyLocked(id, message)
		if waiter := c.waiting[id]; waiter != nil {
			delete(c.waiting, id)
			waiter <- message
		}
		c.mu.Unlock()
	}
}

func (c *localCodexClient) write(ctx context.Context, message any) error {
	payload, err := json.Marshal(message)
	if err != nil || len(payload) >= localCodexMaxRequest {
		return errLocalCodexRequest
	}
	select {
	case <-ctx.Done():
		return errLocalCodexTimeout
	case <-c.done:
		return errLocalCodexUnavailable
	case c.writeLock <- struct{}{}:
	}
	defer func() { <-c.writeLock }()
	if ctx.Err() != nil {
		return errLocalCodexTimeout
	}
	deadline := time.Now().Add(localCodexWriteTimeout)
	if bounded, ok := ctx.Deadline(); ok && bounded.Before(deadline) {
		deadline = bounded
	}
	if err := c.input.SetWriteDeadline(deadline); err != nil {
		c.terminate()
		return errLocalCodexUnavailable
	}
	if _, err := c.input.Write(append(payload, '\n')); err != nil {
		// The peer may have seen a partial frame. End the transport instead of
		// sending a second copy or writing into a corrupted stream.
		c.terminate()
		return errLocalCodexUnavailable
	}
	return nil
}

func (c *localCodexClient) call(ctx context.Context, method string, params any, result any) error {
	return c.callRPC(ctx, method, params, result, "")
}

func (c *localCodexClient) callRPC(ctx context.Context, method string, params any, result any, startingThread string) error {
	message, err := c.requestRPC(ctx, method, params, startingThread)
	if err != nil {
		return err
	}
	return decodeLocalCodexResult(message, result)
}

func (c *localCodexClient) requestRPC(ctx context.Context, method string, params any, startingThread string) (localCodexRPCFrame, error) {
	if c.readOnly {
		switch method {
		case "initialize", "thread/list", "thread/read", "thread/turns/list":
		default:
			return localCodexRPCFrame{}, errAccountRequired
		}
	}
	ctx, cancel := context.WithTimeout(ctx, localCodexCallTimeout)
	defer cancel()
	waiter := make(chan localCodexRPCFrame, 1)
	c.mu.Lock()
	if len(c.waiting) >= localCodexMaxInFlight {
		c.mu.Unlock()
		return localCodexRPCFrame{}, errLocalCodexUnavailable
	}
	c.lastID++
	id := c.lastID
	if startingThread != "" {
		if _, busy := c.activeTurns[startingThread]; busy || len(c.activeTurns) >= localCodexMaxInFlight {
			c.mu.Unlock()
			return localCodexRPCFrame{}, errLocalCodexBusy
		}
		c.activeTurns[startingThread] = localCodexTurnExecution{requestID: id}
	}
	c.waiting[id] = waiter
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.waiting, id)
		c.mu.Unlock()
	}()
	if err := c.write(ctx, map[string]any{"id": id, "method": method, "params": params}); err != nil {
		c.mu.Lock()
		if turn := c.activeTurns[startingThread]; turn.requestID == id && turn.turnID == "" {
			delete(c.activeTurns, startingThread)
		}
		c.mu.Unlock()
		return localCodexRPCFrame{}, err
	}
	select {
	case message := <-waiter:
		return message, nil
	case <-ctx.Done():
		return localCodexRPCFrame{}, errLocalCodexTimeout
	case <-c.done:
		select {
		case message := <-waiter:
			return message, nil
		default:
			return localCodexRPCFrame{}, errLocalCodexUnavailable
		}
	}
}

func decodeLocalCodexResult(message localCodexRPCFrame, result any) error {
	if len(message.Error) > 0 ||
		(result != nil && (bytes.Equal(message.Result, []byte("null")) || json.Unmarshal(message.Result, result) != nil)) {
		return errLocalCodexRequest
	}
	return nil
}
