package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
)

const diagnosticsExportFileName = "linksense-diagnostics.json"

// diagnosticReport is the fixed, minimal document the native menu exports. It
// has no device id, name, server URL, path, message, log, timestamp or task
// content; the JSON shape is part of the export contract.
type diagnosticReport struct {
	AppVersion  string                `json:"appVersion"`
	Platform    string                `json:"platform"`
	Arch        string                `json:"arch"`
	Codex       diagnosticCodex       `json:"codex"`
	Computer    diagnosticComputer    `json:"computer"`
	Update      diagnosticUpdate      `json:"update"`
	Performance diagnosticPerformance `json:"performance"`
	ErrorCode   string                `json:"errorCode,omitempty"`
}

type diagnosticCodex struct {
	State              LocalCodexState `json:"state"`
	Version            string          `json:"version,omitempty"`
	MinimumVersion     string          `json:"minimumVersion"`
	AppServerHandshake bool            `json:"appServerHandshake"`
}

type diagnosticComputer struct {
	Capability          string                `json:"capability"`
	AgentDesktopVersion string                `json:"agentDesktopVersion,omitempty"`
	Permissions         diagnosticPermissions `json:"permissions"`
}

type diagnosticUpdate struct {
	State   DesktopUpdateState   `json:"state"`
	Channel DesktopUpdateChannel `json:"channel"`
}

type diagnosticPermissions struct {
	Accessibility   diagnosticPermission `json:"accessibility"`
	ScreenRecording diagnosticPermission `json:"screenRecording"`
}

type diagnosticPermission struct {
	Status ComputerPermissionStatus `json:"status"`
	Reason ComputerPermissionReason `json:"reason"`
}

func diagnosticErrorCode(code string) string {
	switch code {
	case "AUTH_REQUIRED", "RUNNER_UNAVAILABLE", "DESKTOP_PROTOCOL_ERROR",
		"DESKTOP_CONNECTION_REPLACED", "DESKTOP_CODEX_UNAVAILABLE", "DESKTOP_CODEX_SANDBOX_UNAVAILABLE",
		"DESKTOP_SERVER_VERIFICATION_FAILED", "DESKTOP_UPDATE_REQUIRED":
		return code
	default:
		return ""
	}
}

// desktopDiagnosticVersion uses the MyGo bundle version already validated by
// the bridge. An unpackaged build or an unavailable or invalid version is
// reported honestly as development.
func desktopDiagnosticVersion() string {
	if version, ok := desktopAppVersionHeaderValue(); ok {
		return version
	}
	return "development"
}

func (d *Desktop) diagnosticSnapshot() diagnosticReport {
	codex := diagnosticCodex{
		State: LocalCodexUnavailable, MinimumVersion: localCodexMinimumVersion,
	}
	update := diagnosticUpdate{State: UpdateUnavailable, Channel: UpdateChannelStable}
	computer := diagnosticComputer{Capability: "unavailable"}
	performance := diagnosticPerformance{}
	errorCode := ""
	if d != nil {
		performance = d.performance.snapshot()
		d.localCodex.mu.Lock()
		codex.State = d.localCodex.status.State
		if codex.State == "" {
			codex.State = LocalCodexUnavailable
		}
		codex.Version = d.localCodex.status.Version
		run := d.localCodex.run
		codex.AppServerHandshake = codex.State == LocalCodexReady && run != nil &&
			run.client != nil && localCodexClientAlive(run.client)
		d.localCodex.mu.Unlock()
		if diagnosticComputerAvailable(d) {
			computer.Capability = "available"
			computer.AgentDesktopVersion = diagnosticAgentDesktopVersion()
		}
		if updates := d.updateController(); updates != nil {
			updates.mu.Lock()
			update.State = updates.result.State
			if update.State == "" {
				update.State = UpdateIdle
			}
			update.Channel = updates.channel
			updates.mu.Unlock()
		}
		if last := d.diagnostics.lastError.Load(); last != nil {
			errorCode = *last
		}
	}
	accessibility := checkComputerPermission(ComputerPermissionAccessibility)
	screenRecording := checkComputerPermission(ComputerPermissionScreenRecording)
	computer.Permissions = diagnosticPermissions{
		Accessibility: diagnosticPermission{
			Status: accessibility.Status, Reason: accessibility.Reason,
		},
		ScreenRecording: diagnosticPermission{
			Status: screenRecording.Status, Reason: screenRecording.Reason,
		},
	}
	return diagnosticReport{
		AppVersion:  desktopDiagnosticVersion(),
		Platform:    runtime.GOOS,
		Arch:        runtime.GOARCH,
		Codex:       codex,
		Computer:    computer,
		Update:      update,
		Performance: performance,
		ErrorCode:   errorCode,
	}
}

// desktopDiagnostics owns at most one export and the three UI/file seams used
// by tests. Production leaves the function fields nil and uses MyGo/Go below.
type desktopDiagnostics struct {
	busy      atomic.Bool
	lastError atomic.Pointer[string]
	save      func(mygo.SaveDialogOptions) (string, error)
	message   func(mygo.MessageOptions) (mygo.MessageResult, error)
	write     func(string, []byte) error
}

func (d *Desktop) recordDiagnosticError(code string) {
	if d == nil {
		return
	}
	code = diagnosticErrorCode(code)
	if code == "" {
		return
	}
	value := code
	d.diagnostics.lastError.Store(&value)
}

func defaultDiagnosticsSavePath() string {
	if dir, err := mygo.App.Path(mygo.PathDocuments); err == nil && dir != "" {
		return filepath.Join(dir, diagnosticsExportFileName)
	}
	return diagnosticsExportFileName
}

// startDiagnosticsExport returns immediately, refuses to start while the app
// is quitting, and refuses a second panel while one export is saving or writing.
func (d *Desktop) startDiagnosticsExport(tx locales.Messages) {
	if d == nil || d.quitting.Load() || !d.diagnostics.busy.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer d.diagnostics.busy.Store(false)
		d.runDiagnosticsExport(tx)
	}()
}

func (d *Desktop) runDiagnosticsExport(tx locales.Messages) {
	if d.quitting.Load() {
		return
	}
	report, err := json.MarshalIndent(d.diagnosticSnapshot(), "", "  ")
	if err != nil {
		d.showDiagnosticsFailure(tx)
		return
	}
	report = append(report, '\n')
	if d.quitting.Load() {
		return
	}
	parent := d.mainWindow()
	save := d.diagnostics.save
	if save == nil {
		save = mygo.Dialog.Save
	}
	target, err := save(mygo.SaveDialogOptions{
		Parent:      parent,
		Title:       tx.DiagnosticsExportTitle(),
		DefaultPath: defaultDiagnosticsSavePath(),
		Message:     tx.DiagnosticsPrivacy(),
		Filters:     []mygo.FileFilter{{Name: "JSON", Extensions: []string{"json"}}},
	})
	if err != nil {
		d.showDiagnosticsFailure(tx)
		return
	}
	if target == "" {
		return // The user canceled: no file and no failure dialog.
	}
	if d.quitting.Load() {
		return
	}
	write := d.diagnostics.write
	if write == nil {
		write = writePrivateDiagnostics
	}
	if err := write(target, report); err != nil {
		d.showDiagnosticsFailure(tx)
	}
}

// showDiagnosticsFailure shows only a localized, bounded heading and detail.
// macOS shows Message and Detail and discards Title, so no path or raw error
// enters either field and neither is ever logged.
func (d *Desktop) showDiagnosticsFailure(tx locales.Messages) {
	if d.quitting.Load() {
		return
	}
	message := d.diagnostics.message
	if message == nil {
		message = mygo.Dialog.Message
	}
	_, _ = message(mygo.MessageOptions{
		Parent:  d.mainWindow(),
		Type:    mygo.MessageError,
		Message: tx.DiagnosticsExportFailedHeading(),
		Detail:  tx.DiagnosticsExportFailedDetail(),
	})
}

func writePrivateDiagnostics(path string, data []byte) error {
	return writePrivateDiagnosticsWithRename(path, data, os.Rename)
}

// writePrivateDiagnosticsWithRename writes a private sibling temporary file,
// closes it, then atomically renames it over the user's chosen path. An
// existing target is untouched until that rename, and a final symlink is
// replaced rather than followed. Any failed attempt removes its temp file.
func writePrivateDiagnosticsWithRename(path string, data []byte, rename func(string, string) error) (err error) {
	targetDir := filepath.Dir(path)
	temp, err := os.CreateTemp(targetDir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	renamed := false
	defer func() {
		if !renamed {
			_ = os.Remove(tempPath)
		}
	}()
	if err := temp.Chmod(0o600); err != nil {
		_ = temp.Close()
		return err
	}
	if _, err := temp.Write(data); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	if err := rename(tempPath, path); err != nil {
		return err
	}
	renamed = true
	return nil
}
