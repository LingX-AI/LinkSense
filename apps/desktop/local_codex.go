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
	"sync/atomic"
	"time"
)

const (
	localCodexMinimumVersion = "0.174.0"
	localCodexProviderID     = "linksense"
	localCodexPermissionID   = "linksense-local"
	localCodexBearerEnv      = "LINKSENSE_LOCAL_CODEX_RELAY_TOKEN"
	localCodexStartupTimeout = 10 * time.Second
	localCodexCallTimeout    = 12 * time.Second
	localCodexWriteTimeout   = 2 * time.Second
	localCodexMaxFrame       = 32 << 20
	localCodexMaxRequest     = 1 << 20
	localCodexMaxInFlight    = 32

	localCodexApprovalOnRequest = "on-request"
	localCodexApprovalNever     = "never"
)

var (
	errLocalCodexUnavailable        = errors.New("DESKTOP_CODEX_UNAVAILABLE")
	errLocalCodexSandboxUnavailable = errors.New("DESKTOP_CODEX_SANDBOX_UNAVAILABLE")
	errLocalCodexRequest            = errors.New("DESKTOP_CODEX_REQUEST_FAILED")
	errLocalCodexTimeout            = errors.New("DESKTOP_CODEX_REQUEST_TIMEOUT")
	localCodexVersionPattern        = regexp.MustCompile(`^codex(?:-cli)?\s+(\d+)\.(\d+)\.(\d+)([-+][A-Za-z0-9.+-]+)?$`)
	localCodexVerifiedVersions      = map[string]struct{}{
		localCodexMinimumVersion: {},
		"0.175.0":                {},
	}
)

type LocalCodexState string

const (
	LocalCodexMissing            LocalCodexState = "missing"
	LocalCodexOutdated           LocalCodexState = "outdated"
	LocalCodexUnavailable        LocalCodexState = "unavailable"
	LocalCodexSandboxUnavailable LocalCodexState = "sandboxUnavailable"
	LocalCodexReady              LocalCodexState = "ready"
)

// LocalCodexStatus describes the installed CLI. The host publishes ready only
// after the app-server handshake and runtime probes have also succeeded.
type LocalCodexStatus struct {
	State          LocalCodexState `json:"state"`
	Version        string          `json:"version,omitempty"`
	MinimumVersion string          `json:"minimumVersion"`
	Path           string          `json:"path,omitempty"`
	RuntimeID      string          `json:"runtimeId,omitempty"`
}

type localCodexExecutable struct {
	path, command, searchPath string
	prefixArgs                []string
}

func discoverLocalCodex(ctx context.Context, preferredPath string) (localCodexExecutable, LocalCodexStatus) {
	return discoverLocalCodexForCheck(ctx, preferredPath, "", nil)
}

func discoverLocalCodexForCheck(ctx context.Context, selectedPath, savedPath string, dirs []string) (localCodexExecutable, LocalCodexStatus) {
	status := LocalCodexStatus{State: LocalCodexUnavailable, MinimumVersion: localCodexMinimumVersion}
	if runtime.GOOS != "darwin" && runtime.GOOS != "windows" {
		return localCodexExecutable{}, status
	}
	if dirs == nil {
		userHome, err := os.UserHomeDir()
		if err != nil {
			return localCodexExecutable{}, status
		}
		dirs = localCodexSearchDirs(os.Getenv("PATH"), userHome, os.Getenv("FNM_DIR"))
		if selectedPath == "" {
			selectedPath = strings.TrimSpace(os.Getenv("CODEX_CLI_PATH"))
		}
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
	if runtime.GOOS == "windows" {
		for _, dir := range []string{
			filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "OpenAI", "Codex", "bin"),
			filepath.Join(os.Getenv("APPDATA"), "npm"),
			filepath.Join(userHome, "AppData", "Local", "pnpm"),
			filepath.Join(fnmDir, "aliases", "default"),
			filepath.Join(fnmDir, "aliases", "default", "bin"),
		} {
			dirs = append(dirs, dir)
		}
	} else {
		for _, dir := range []string{fnmDir, filepath.Join(userHome, "Library", "Application Support", "fnm"), filepath.Join(userHome, ".local", "share", "fnm")} {
			if filepath.IsAbs(dir) {
				dirs = append(dirs, filepath.Join(dir, "aliases", "default", "bin"))
			}
		}
		dirs = append(dirs, "/opt/homebrew/bin", "/usr/local/bin", filepath.Join(userHome, ".local", "bin"),
			filepath.Join(userHome, "Library", "pnpm", "bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin")
	}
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
		names := []string{"codex"}
		if runtime.GOOS == "windows" {
			names = []string{"codex.exe", "codex.cmd"}
		}
		for _, dir := range dirs {
			for _, name := range names {
				candidates = append(candidates, filepath.Join(dir, name))
			}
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
		if err != nil || !info.Mode().IsRegular() ||
			(runtime.GOOS != "windows" && info.Mode().Perm()&0o111 == 0) {
			if status.State == LocalCodexMissing {
				status.State, status.Path = LocalCodexUnavailable, candidate
			}
			continue
		}
		// npm's codex executable is a script. Its sibling node must also be
		// available when Finder launches the app with a short PATH.
		executable, err := localCodexCandidate(candidate, dirs)
		if err != nil {
			if status.State == LocalCodexMissing {
				status.State, status.Path = LocalCodexUnavailable, candidate
			}
			continue
		}
		versionCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		version, compatible := localCodexVersion(versionCtx, executable)
		cancel()
		if compatible {
			status.State, status.Path, status.Version = LocalCodexReady, executable.path, version
			return executable, status
		}
		if version != "" && status.State != LocalCodexOutdated {
			status.State, status.Path, status.Version = LocalCodexOutdated, executable.path, version
		} else if status.State == LocalCodexMissing {
			status.State, status.Path = LocalCodexUnavailable, candidate
		}
	}
	return localCodexExecutable{}, status
}

func localCodexVersion(ctx context.Context, executable localCodexExecutable) (string, bool) {
	cmd := exec.Command(executable.commandPath(), executable.arguments("--version")...)
	cmd.Dir = localCodexCommandRoot(executable.commandPath())
	cmd.Env = localCodexEnvironment(executable.searchPath, "")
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

func localCodexCandidate(candidate string, dirs []string) (localCodexExecutable, error) {
	canonicalCandidate, err := canonicalLocalCodexExecutable(candidate)
	if err != nil || !localCodexPathTrusted(canonicalCandidate) {
		return localCodexExecutable{}, errLocalCodexUnavailable
	}
	searchDirs := append([]string{filepath.Dir(candidate), filepath.Dir(canonicalCandidate)}, dirs...)
	searchPath := strings.Join(searchDirs, string(os.PathListSeparator))
	executable := localCodexExecutable{
		path: canonicalCandidate, command: canonicalCandidate, searchPath: searchPath,
	}
	if runtime.GOOS != "windows" || !strings.EqualFold(filepath.Ext(candidate), ".cmd") {
		return executable, nil
	}
	script := filepath.Join(filepath.Dir(candidate), "node_modules", "@openai", "codex", "bin", "codex.js")
	script, err = canonicalLocalCodexExecutable(script)
	if err != nil || !localCodexPathTrusted(script) {
		return localCodexExecutable{}, errLocalCodexUnavailable
	}
	for _, dir := range append([]string{filepath.Dir(candidate)}, dirs...) {
		node := filepath.Join(dir, "node.exe")
		node, err = canonicalLocalCodexExecutable(node)
		if err == nil && localCodexPathTrusted(node) {
			executable.command = node
			executable.prefixArgs = []string{script}
			return executable, nil
		}
	}
	return localCodexExecutable{}, errLocalCodexUnavailable
}

func canonicalLocalCodexExecutable(path string) (string, error) {
	if !filepath.IsAbs(path) || strings.ContainsAny(path, "\r\n\x00") {
		return "", errLocalCodexUnavailable
	}
	canonical, err := filepath.EvalSymlinks(filepath.Clean(path))
	if err != nil || !filepath.IsAbs(canonical) || strings.ContainsAny(canonical, "\r\n\x00") {
		return "", errLocalCodexUnavailable
	}
	info, err := os.Stat(canonical)
	if err != nil || !info.Mode().IsRegular() {
		return "", errLocalCodexUnavailable
	}
	return canonical, nil
}

func (e localCodexExecutable) commandPath() string {
	if e.command != "" {
		return e.command
	}
	return e.path
}

func (e localCodexExecutable) arguments(args ...string) []string {
	return append(append([]string{}, e.prefixArgs...), args...)
}

func localCodexCommandRoot(command string) string {
	if volume := filepath.VolumeName(command); volume != "" {
		return volume + string(filepath.Separator)
	}
	return string(filepath.Separator)
}

func desktopRuntimeEnvironment(environment []string) []string {
	allowed := map[string]bool{
		"path": true, "lang": true, "lc_all": true, "shell": true,
		"tmpdir": true, "tmp": true, "temp": true,
		"systemroot": true, "windir": true, "comspec": true, "pathext": true,
	}
	if runtime.GOOS == "windows" {
		allowed["systemdrive"], allowed["localappdata"] = true, true
	}
	result := []string{"NODE_ENV=production"}
	for _, entry := range environment {
		key, _, exists := strings.Cut(entry, "=")
		if exists && allowed[strings.ToLower(key)] {
			result = append(result, entry)
		}
	}
	return result
}

func ensureRuntimeDirectory(root string) (os.FileInfo, error) {
	if err := os.MkdirAll(filepath.Dir(root), 0o700); err != nil {
		return nil, err
	}
	if err := os.Mkdir(root, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	info, err := os.Lstat(root)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("DESKTOP_RUNTIME_DIRECTORY_UNSAFE")
	}
	return info, nil
}

func localCodexEnvironment(searchPath, home string) []string {
	environment := desktopRuntimeEnvironment(os.Environ())
	environment = replaceEnvironmentValue(environment, "PATH", searchPath)
	if home != "" {
		environment = replaceEnvironmentValue(environment, "HOME", home)
		environment = replaceEnvironmentValue(environment, "USERPROFILE", home)
		environment = replaceEnvironmentValue(environment, "CODEX_HOME", home)
	}
	return environment
}

func validLocalRelativePath(relative string, allowRoot bool) bool {
	if strings.ContainsRune(relative, 0) || strings.Contains(relative, "\\") {
		return false
	}
	if relative == "" {
		return allowRoot
	}
	for _, segment := range strings.Split(filepath.ToSlash(relative), "/") {
		if segment == "" || segment == "." || segment == ".." {
			return false
		}
	}
	return true
}

func localPathWithin(root, target string) bool {
	relative, err := filepath.Rel(root, target)
	if err != nil || filepath.IsAbs(relative) {
		return false
	}
	return relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

func replaceEnvironmentValue(environment []string, key, value string) []string {
	result := make([]string, 0, len(environment)+1)
	for _, entry := range environment {
		name, _, ok := strings.Cut(entry, "=")
		if !ok || strings.EqualFold(name, key) {
			continue
		}
		result = append(result, entry)
	}
	return append(result, key+"="+value)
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
	_, compatible := localCodexVerifiedVersions[version]
	return version, compatible
}

func localCodexLaunchArgs(baseURL, searchPath, privateRoot string, readOnly bool) []string {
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
		`approval_policy="` + localCodexApprovalOnRequest + `"`,
		`approvals_reviewer="user"`,
	} {
		args = append(args, "-c", value)
	}
	if runtime.GOOS == "windows" && !readOnly {
		// Invalid configuration must stop startup before Codex can fall back to defaults.
		args = append(args, "--strict-config", "-c", `windows.sandbox="mxc"`)
		if systemRoot := os.Getenv("SystemRoot"); validLocalCodexPath(systemRoot) {
			// MXC requires SystemRoot even when the shell environment starts empty.
			args = append(args, "-c", `shell_environment_policy.set.SystemRoot=`+strconv.Quote(systemRoot))
		}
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
	input, output      *os.File
	stopProcess        func()
	publish            func(LocalCodexEvent)
	readOnly           bool
	writeLock          chan struct{}
	done, reaped       chan struct{}
	stopOnce           sync.Once
	mu                 sync.Mutex
	activityChanged    func()
	lastID             uint64
	waiting            map[uint64]chan localCodexRPCFrame
	approvals          map[string]localCodexPendingApproval
	questions          map[string]localCodexPendingQuestion
	submissions        map[string]localCodexSubmissionExecution
	fileChanges        map[localCodexItemKey]localCodexChangeSnapshot
	turnDiffs          map[localCodexTurnKey]localCodexDiffSnapshot
	activeTurns        map[string]localCodexTurnExecution
	computer           *localCodexComputer
	computerItems      map[localCodexItemKey]localCodexComputerItem
	protocolInvalid    atomic.Bool
	initializeDuration time.Duration
	handshakeDuration  time.Duration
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
		!validLocalCodexPath(dataRoot) || !filepath.IsAbs(executable.path) ||
		!filepath.IsAbs(executable.commandPath()) || (!readOnly && token == "") ||
		strings.ContainsAny(token, "\r\n\x00") {
		return nil, errLocalCodexUnavailable
	}
	privateRoot, err := filepath.EvalSymlinks(dataRoot)
	if err != nil || !validLocalCodexPath(privateRoot) || isLocalFilesystemRoot(privateRoot) {
		return nil, errLocalCodexUnavailable
	}
	if err := secureRuntimeDirectory(home); err != nil {
		return nil, errLocalCodexUnavailable
	}
	canonicalHome, err := filepath.EvalSymlinks(home)
	if err != nil || canonicalHome == privateRoot || !localPathWithin(privateRoot, canonicalHome) {
		return nil, errLocalCodexUnavailable
	}
	input, childInput, err := localCodexStdioPipe(true)
	if err != nil {
		return nil, errLocalCodexUnavailable
	}
	defer childInput.Close()
	output, childOutput, err := localCodexStdioPipe(false)
	if err != nil {
		_ = input.Close()
		return nil, errLocalCodexUnavailable
	}
	defer childOutput.Close()
	var computer *localCodexComputer
	args := localCodexLaunchArgs(base.String(), executable.searchPath, privateRoot, readOnly)
	if !readOnly && len(computers) == 1 && computers[0] != nil && computers[0].isAvailable() {
		computer = computers[0]
		args = append(args, computer.launchArgs()...)
	}
	cmd := exec.Command(executable.commandPath(), executable.arguments(args...)...)
	cmd.Dir = home
	cmd.Env = append(localCodexEnvironment(executable.searchPath, home),
		"CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED=1")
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
		questions:   make(map[string]localCodexPendingQuestion),
		submissions: make(map[string]localCodexSubmissionExecution),
		fileChanges: make(map[localCodexItemKey]localCodexChangeSnapshot),
		turnDiffs:   make(map[localCodexTurnKey]localCodexDiffSnapshot),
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
	if !readOnly {
		if err := client.probeLocalCodexPlatformSandbox(ctx); err != nil {
			client.Close()
			return nil, err
		}
	}
	return client, nil
}

func (c *localCodexClient) probeWindowsSandbox(ctx context.Context, systemDirectory string) error {
	var readiness struct{ Status string }
	if err := c.call(ctx, "windowsSandbox/readiness", nil, &readiness); err != nil || readiness.Status != "ready" {
		return errLocalCodexSandboxUnavailable
	}
	const marker = "LINKSENSE_SANDBOX_READY"
	var result struct {
		ExitCode *int
		Stdout   string
	}
	// Readiness reports selection. Launch the installed native sandbox with the unchanged profile.
	err := c.call(ctx, "command/exec", map[string]any{
		"command":        []string{filepath.Join(systemDirectory, "cmd.exe"), "/d", "/c", "echo", marker},
		"cwd":            systemDirectory,
		"timeoutMs":      4000,
		"outputBytesCap": 128,
	}, &result)
	if err != nil || result.ExitCode == nil || *result.ExitCode != 0 || strings.TrimSpace(result.Stdout) != marker {
		return errLocalCodexSandboxUnavailable
	}
	return nil
}

func isLocalFilesystemRoot(value string) bool {
	volume := filepath.VolumeName(value)
	return filepath.Clean(value) == filepath.Clean(volume+string(filepath.Separator))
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
	handshakeStarted := time.Now()
	initializeStarted := time.Now()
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
	c.initializeDuration = time.Since(initializeStarted)
	if _, err := c.list(ctx, "", "", 1); err != nil {
		return err
	}
	c.handshakeDuration = time.Since(handshakeStarted)
	return nil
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
		c.mu.Lock()
		for _, execution := range c.activeTurns {
			if execution.cancelComputer != nil {
				execution.cancelComputer()
			}
		}
		clear(c.waiting)
		clear(c.approvals)
		clear(c.questions)
		clear(c.submissions)
		clear(c.fileChanges)
		clear(c.turnDiffs)
		clear(c.activeTurns)
		clear(c.computerItems)
		c.mu.Unlock()
		if c.computer != nil {
			c.computer.session.closeAdmission()
		}
		close(c.done)
		_ = c.input.Close()
		_ = c.output.Close()
		c.stopProcess()
	})
}

func (c *localCodexClient) failProtocol() {
	c.protocolInvalid.Store(true)
	c.terminate()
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
		becameIdle := c.noteTurnReplyLocked(id, message)
		activityChanged := c.activityChanged
		c.noteSubmissionReplyLocked(id, message)
		if waiter := c.waiting[id]; waiter != nil {
			delete(c.waiting, id)
			waiter <- message
		}
		c.mu.Unlock()
		if becameIdle && activityChanged != nil {
			activityChanged()
		}
	}
}

func (c *localCodexClient) write(ctx context.Context, message any) error {
	_, err := c.writeRPCFrame(ctx, message)
	return err
}

func (c *localCodexClient) writeRPCFrame(ctx context.Context, message any) (bool, error) {
	payload, err := json.Marshal(message)
	if err != nil || len(payload) >= localCodexMaxRequest {
		return false, errLocalCodexRequest
	}
	select {
	case <-ctx.Done():
		return false, errLocalCodexTimeout
	case <-c.done:
		return false, errLocalCodexUnavailable
	case c.writeLock <- struct{}{}:
	}
	defer func() { <-c.writeLock }()
	if ctx.Err() != nil {
		return false, errLocalCodexTimeout
	}
	deadline := time.Now().Add(localCodexWriteTimeout)
	if bounded, ok := ctx.Deadline(); ok && bounded.Before(deadline) {
		deadline = bounded
	}
	if err := c.input.SetWriteDeadline(deadline); err != nil {
		c.terminate()
		return false, errLocalCodexUnavailable
	}
	if _, err := c.input.Write(append(payload, '\n')); err != nil {
		// A failed pipe write cannot prove which bytes Codex consumed, so require reconciliation.
		c.terminate()
		return true, errLocalCodexUnavailable
	}
	return true, nil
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
	message, _, err := c.requestRPCWithSubmission(ctx, method, params, startingThread, nil)
	return message, err
}

func (c *localCodexClient) requestRPCWithSubmission(
	ctx context.Context,
	method string,
	params any,
	startingThread string,
	submission *localCodexSubmissionExecution,
) (localCodexRPCFrame, bool, error) {
	if c.readOnly {
		switch method {
		case "initialize", "thread/list", "thread/read", "thread/turns/list":
		default:
			return localCodexRPCFrame{}, false, errAccountRequired
		}
	}
	ctx, cancel := context.WithTimeout(ctx, localCodexCallTimeout)
	defer cancel()
	waiter := make(chan localCodexRPCFrame, 1)
	c.mu.Lock()
	if len(c.waiting) >= localCodexMaxInFlight {
		c.mu.Unlock()
		return localCodexRPCFrame{}, false, errLocalCodexUnavailable
	}
	if submission != nil {
		if c.submissions == nil {
			c.submissions = make(map[string]localCodexSubmissionExecution)
		}
		if _, duplicate := c.submissions[submission.clientUserMessageID]; duplicate ||
			len(c.submissions) >= localCodexMaxInFlight {
			c.mu.Unlock()
			return localCodexRPCFrame{}, false, errLocalCodexBusy
		}
	}
	c.lastID++
	id := c.lastID
	if startingThread != "" {
		if _, busy := c.activeTurns[startingThread]; busy || len(c.activeTurns) >= localCodexMaxInFlight {
			c.mu.Unlock()
			return localCodexRPCFrame{}, false, errLocalCodexBusy
		}
		execution := localCodexTurnExecution{requestID: id}
		if submission != nil && submission.remote {
			execution.remoteCommandID = submission.clientUserMessageID
		}
		c.activeTurns[startingThread] = execution
	}
	if submission != nil {
		submission.requestID = id
		c.submissions[submission.clientUserMessageID] = *submission
	}
	c.waiting[id] = waiter
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.waiting, id)
		c.mu.Unlock()
	}()
	writeAttempted, err := c.writeRPCFrame(ctx, map[string]any{"id": id, "method": method, "params": params})
	if err != nil {
		c.mu.Lock()
		if turn := c.activeTurns[startingThread]; turn.requestID == id && turn.turnID == "" {
			delete(c.activeTurns, startingThread)
		}
		if submission != nil {
			delete(c.submissions, submission.clientUserMessageID)
		}
		c.mu.Unlock()
		return localCodexRPCFrame{}, submission != nil && writeAttempted, err
	}
	select {
	case message := <-waiter:
		return message, false, nil
	case <-ctx.Done():
		return localCodexRPCFrame{}, submission != nil, errLocalCodexTimeout
	case <-c.done:
		select {
		case message := <-waiter:
			return message, false, nil
		default:
			return localCodexRPCFrame{}, submission != nil, errLocalCodexUnavailable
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
