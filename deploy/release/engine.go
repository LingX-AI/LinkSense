package main

import (
	"bufio"
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

//go:embed linksense-host.sh linksense-installer.sh linksense-cli.sh
var scripts embed.FS

// The manager owns presentation, never a second copy of installation state.
// Invoke only the bundled engine, not commands found in the install directory.
func shellCommand(dir, lang string, r request) *exec.Cmd {
	file := "linksense-installer.sh"
	var args []string
	action, edition := r.Action, r.Edition
	var target, version, port, purge string
	env := os.Environ()
	check := false
	switch r.Action {
	case "plan", "install":
		origin, ok := installOrigin(r.PublicURL)
		if !ok || r.Port < 0 || r.Port > 65535 {
			return nil
		}
		// An empty field explicitly clears any inherited origin after editing.
		env = append(env, "LINKSENSE_PUBLIC_BASE_URL="+origin)
		action = "install"
		if r.Action == "plan" {
			args = []string{"--plan"}
		}
		version = r.Version
		if r.Port > 0 {
			port = strconv.Itoa(r.Port)
		}
	case "network":
		action, edition, version = "install", "core", r.Version
		args = []string{"--check-network"}
	case "check-convert", "convert":
		action, target, check = "convert", edition, r.Action == "check-convert"
	case "repair", "resume":
	case "upgrade":
		version = r.Version
	case "status", "doctor", "diagnose", "credential", "uninstall", "check-purge", "purge", "start", "stop", "overview", "check-update":
		file = "linksense-cli.sh"
		action = ""
		args = []string{r.Action}
		switch r.Action {
		case "overview":
			args = []string{"status", "--overview"}
		case "check-update":
			args = []string{"upgrade", "--check"}
		case "status", "diagnose":
			args = append(args, "--json")
		case "uninstall":
			args = append(args, "--keep-data")
		case "check-purge", "purge":
			args = []string{"uninstall", "--purge"}
			purge = "preview"
			if r.Action == "purge" {
				if !digestPattern.MatchString(r.PurgeDigest) || r.Confirmation != "purge" {
					return nil
				}
				purge = r.PurgeDigest
			}
		}
	default:
		return nil
	}
	cmd := exec.Command("/bin/sh", append([]string{filepath.Join(dir, file)}, args...)...)
	if r.Action == "purge" {
		cmd.Stdin = strings.NewReader(r.Confirmation + "\n")
	}
	// os/exec keeps the last value for duplicate keys. Do not inherit a
	// different operation, confirmation, edition or preview from the environment.
	cmd.Env = append(env,
		"LINKSENSE_MANAGER_EVENTS=1", "LINKSENSE_MANAGER_MANIFEST="+r.Manifest,
		"LINKSENSE_MANAGER_PURGE="+purge,
		"LINKSENSE_CLI_LANGUAGE="+lang, "LINKSENSE_INSTALL_ACTION="+action,
		"LINKSENSE_INSTALL_EDITION="+edition, "LINKSENSE_VERSION="+version,
		"LINKSENSE_HTTP_PORT="+port, "LINKSENSE_CONVERT_TO="+target,
		"LINKSENSE_CONVERT_CHECK="+strconv.FormatBool(check),
		"LINKSENSE_BOOTSTRAP_STARTED_EPOCH=")
	if readOnlyProbe(r.Action) {
		// Keep any watchdog files under the manager's cleanup on cancellation.
		cmd.Env = append(cmd.Env, "TMPDIR="+dir)
	}
	return cmd
}

var archivePattern = regexp.MustCompile(`^/[A-Za-z0-9_./-]+/diagnostics/linksense-diagnostics-[0-9]{8}T[0-9]{6}Z-[0-9]+\.tar\.gz$`)
var addressPattern = regexp.MustCompile(`^https?://(?:\[[0-9A-Fa-f:]+\]|[A-Za-z0-9.-]+)(?::[0-9]{1,5})?$`)
var purgeDirectory = regexp.MustCompile(`^/[A-Za-z0-9_./-]+$`)

func readOnlyProbe(action string) bool {
	return oneOf(action, "doctor", "overview", "check-update", "credential")
}

// A destructive preview must name exactly the resources that prepare_uninstall
// permits. A Core installation can retain the two Full volumes after conversion.
func parsePurgeSummary(data []byte) (event, bool) {
	if !json.Valid(data) {
		return event{}, false
	}
	e := event{Type: "purge", Action: "check-purge"}
	s := &e.Scope
	// Reject missing, duplicate or ambiguous keys before displaying a scope.
	fields := map[string]*string{
		"version": &e.Version, "edition": &e.Edition, "install_dir": &s.Directory,
		"volumes": &s.Volumes, "networks": &s.Networks, "scope_sha256": &s.Digest,
	}
	d := json.NewDecoder(bytes.NewReader(data))
	if first, _ := d.Token(); first != json.Delim('{') {
		return event{}, false
	}
	for d.More() {
		token, err := d.Token()
		name, ok := token.(string)
		if err != nil || !ok || fields[name] == nil || d.Decode(fields[name]) != nil {
			return event{}, false
		}
		delete(fields, name)
	}
	if len(fields) != 0 || len(e.Version) > 64 || !versionPattern.MatchString(e.Version) ||
		!oneOf(e.Edition, "core", "full") || !digestPattern.MatchString(s.Digest) {
		return event{}, false
	}
	// Keep the exact spelling of a validated installation path, including
	// trailing separators, just like host_use_recorded_directory.
	if !purgeDirectory.MatchString(s.Directory) || strings.Trim(s.Directory, "/") == "" ||
		strings.Contains(s.Directory+"/", "/./") || strings.Contains(s.Directory+"/", "/../") {
		return event{}, false
	}
	const common = "linksense-postgres linksense-redis linksense-minio linksense-user-data"
	const full = common + " linksense-elasticsearch linksense-tokenizer linksense-backups"
	networks := "linksense-internal linksense-worker-control linksense-worker-egress"
	if e.Edition == "full" {
		networks += " linksense-knowledge-internal"
	}
	validVolumes := s.Volumes == full || e.Edition == "core" && s.Volumes == common+" linksense-backups"
	if !validVolumes || s.Networks != networks {
		return event{}, false
	}
	return e, true
}

func parseSummary(action string, data []byte) (event, bool) {
	if action == "check-purge" {
		return parsePurgeSummary(data)
	}
	if action == "credential" {
		var s struct {
			Status, Credential string
		}
		dec := json.NewDecoder(bytes.NewReader(data))
		dec.DisallowUnknownFields()
		if dec.Decode(&s) != nil {
			return event{}, false
		}
		var extra any
		if dec.Decode(&extra) != io.EOF {
			return event{}, false
		}
		e := event{Type: "credential", Code: s.Status}
		switch s.Status {
		case "pending":
			if !digestPattern.MatchString(s.Credential) {
				return event{}, false
			}
			e.Credential = s.Credential
		case "expired", "not_required":
			if s.Credential != "" {
				return event{}, false
			}
		default:
			return event{}, false
		}
		return e, true
	}
	var s struct {
		Edition, Version, Archive, State, Target string
		Address                                  string `json:"public_base_url"`
		Manifest                                 string `json:"manifest_sha256"`
		Port                                     int    `json:"http_port"`
		Ready, Pending                           *bool
	}
	if json.Unmarshal(data, &s) != nil {
		return event{}, false
	}
	if action == "overview" && s.State == "fresh" {
		return event{Type: "overview", Code: "fresh"}, s.Edition == "" && s.Version == "" && s.Address == "" && s.Port == 0
	}
	if len(s.Version) > 64 || !versionPattern.MatchString(s.Version) || !oneOf(s.Edition, "core", "full") {
		return event{}, false
	}
	e := event{Edition: s.Edition, Version: s.Version}
	switch action {
	case "overview":
		if oneOf(s.State, "legacy", "legacy-pending") {
			if s.Version != "v0.1.0" {
				return event{}, false
			}
		} else if !oneOf(s.State, "ready", "starting", "running", "stopped", "retained", "pending", "unknown") {
			return event{}, false
		}
		if s.Port < 1 || s.Port > 65535 || len(s.Address) > 280 || !addressPattern.MatchString(s.Address) {
			return event{}, false
		}
		e.Type, e.Code, e.Port, e.Address = "overview", s.State, s.Port, s.Address
		return e, true
	case "check-update":
		e.Type, e.Target, e.Manifest = "update", s.Target, s.Manifest
		return e, len(s.Target) <= 64 && versionPattern.MatchString(s.Target) && s.Target != s.Version && digestPattern.MatchString(s.Manifest)
	case "status":
		if s.Port < 1 || s.Port > 65535 || s.Ready == nil || s.Pending == nil || (*s.Ready && *s.Pending) {
			return event{}, false
		}
		e.Type, e.Code, e.Port = "status", "unavailable", s.Port
		if len(s.Address) <= 280 && addressPattern.MatchString(s.Address) {
			e.Address = s.Address
		}
		if *s.Ready {
			e.Code = "ready"
		} else if *s.Pending {
			e.Code = "pending"
		}
		return e, true
	case "diagnose":
		e.Type, e.Archive = "archive", s.Archive
		return e, archivePattern.MatchString(s.Archive) && !strings.Contains(s.Archive, "/../")
	}
	return event{}, false
}

type summaryBuffer struct{ buf bytes.Buffer }

func (b *summaryBuffer) Write(data []byte) (int, error) {
	if b.buf.Len()+len(data) > 16384 {
		return 0, io.ErrShortBuffer
	}
	return b.buf.Write(data)
}

func execute(ctx context.Context, cmd *exec.Cmd, action string, send func(event)) int {
	if ctx.Err() != nil {
		return 130
	}
	read, write, err := os.Pipe()
	if err != nil {
		return 70
	}
	defer read.Close()
	cmd.ExtraFiles = []*os.File{write}
	// Terminal Ctrl+C belongs to the manager. Let the engine trap TERM, reap
	// transfer jobs and release its lock. Never signal a running migration.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	var summary summaryBuffer
	capture := oneOf(action, "status", "diagnose", "overview", "check-update", "check-purge", "credential")
	if capture {
		cmd.Stdout = &summary
	}
	err = cmd.Start()
	write.Close()
	if err != nil {
		return 70
	}
	var committed atomic.Bool
	committed.Store(protected(action, 0))
	stop := context.AfterFunc(ctx, func() {
		if readOnlyProbe(action) {
			// A read-only probe may be waiting on a hung Docker or HTTP client.
			// Kill only its dedicated group. Mutating commands keep their traps.
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		} else if !committed.Load() {
			_ = cmd.Process.Signal(syscall.SIGTERM)
		}
	})
	done := make(chan error, 1)
	go func() {
		err := cmd.Wait()
		stop()
		done <- err
		// A long-lived external helper may have inherited the event pipe.
		_ = read.SetReadDeadline(time.Now().Add(time.Second))
	}()
	scanner := bufio.NewScanner(read)
	malformed := false
	failure := ""
	var doctor, cleanup event
	removing := oneOf(action, "purge", "uninstall")
	rates := make(progress)
	for scanner.Scan() {
		e, valid := parseEvent(scanner.Text())
		if !valid {
			malformed = true
			continue
		}
		// A failed probe can be recovered by a fallback. Report failures only
		// when the actual operation fails, including nested diagnostic commands.
		if e.Type == "failure" {
			failure = e.Code
			continue
		}
		if action == "check-purge" {
			// Only the dedicated preview on stdout can carry a deletion scope.
			malformed = true
			continue
		}
		if removing || e.Type == "cleanup" {
			if !removing || e.Type != "cleanup" || cleanup.Type != "" {
				malformed = true
			} else {
				cleanup = e
			}
			continue
		}
		if action == "doctor" || e.Type == "doctor" {
			// Publish only after a clean exit with a single recognized result.
			if action != "doctor" || e.Type != "doctor" || doctor.Type != "" {
				malformed = true
			} else {
				doctor = e
			}
			continue
		}
		if e.Type == "stage" && protected(action, e.Step) {
			committed.Store(true)
		}
		rates.measure(&e, time.Now())
		send(e)
	}
	if err := scanner.Err(); err != nil && !errors.Is(err, os.ErrDeadlineExceeded) {
		malformed = true
		_, _ = io.Copy(io.Discard, read)
	}
	err = <-done
	// Preview takes the installation lock, so cancellation must allow the
	// regular signal handler to release it before discarding any stale scope.
	strictSummary := readOnlyProbe(action) || action == "check-purge"
	if strictSummary && ctx.Err() != nil {
		return 130
	}
	if err != nil {
		if failure != "" {
			send(event{Type: "failure", Code: failure})
		}
		if code := cmd.ProcessState.ExitCode(); code > 0 {
			return code
		}
		if ctx.Err() != nil {
			return 130
		}
		return 70
	}
	if capture && !(action == "check-update" && summary.buf.Len() == 0) {
		if e, valid := parseSummary(action, summary.buf.Bytes()); valid && (!strictSummary || !malformed && failure == "") {
			send(e)
		} else {
			malformed = true
		}
	}
	if malformed || (action == "doctor" && (doctor.Type != "doctor" || failure != "")) ||
		(removing && (cleanup.Type != "cleanup" || failure != "")) {
		send(event{Type: "failure", Code: "protocol"})
		return 70
	}
	if action == "doctor" {
		send(doctor)
	} else if removing {
		send(cleanup)
	}
	return 0
}

func engine(lang string) runner {
	return func(ctx context.Context, r request, emit func(event)) (code int) {
		started := time.Now()
		failed := false
		send := func(e event) {
			e.Action = r.Action
			e.Elapsed = time.Since(started).Milliseconds()
			if e.Type == "failure" {
				failed = true
			}
			emit(e)
		}
		send(event{Type: "start", Edition: r.Edition})
		defer func() {
			if !failed && code != 0 && code != 130 {
				failure := "engine"
				if code == 77 {
					failure = "permissions"
				}
				send(event{Type: "failure", Code: failure})
			}
			send(event{Type: "finish", Exit: code})
		}()
		if runtime.GOOS == "linux" && os.Geteuid() != 0 && r.Action != "network" || runtime.GOOS == "darwin" && os.Geteuid() == 0 {
			return 77
		}
		dir, err := os.MkdirTemp("", "linksense-manager-")
		if err != nil {
			return 70
		}
		defer os.RemoveAll(dir)
		if os.CopyFS(dir, scripts) != nil {
			return 70
		}
		cmd := shellCommand(dir, lang, r)
		if cmd == nil {
			return 64
		}
		code = execute(ctx, cmd, r.Action, send)
		if code == 0 && r.Action == "install" && ctx.Err() == nil {
			if e, ok := readCredential(ctx, dir, lang); ok {
				send(e)
			} else if ctx.Err() == nil {
				send(event{Type: "credential", Code: "unavailable"})
			}
		}
		return code
	}
}

func readCredential(ctx context.Context, dir, lang string) (event, bool) {
	credentialCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	cmd := shellCommand(dir, lang, request{Action: "credential"})
	if cmd == nil {
		return event{}, false
	}
	var result event
	code := execute(credentialCtx, cmd, "credential", func(e event) {
		if e.Type == "credential" {
			result = e
		}
	})
	if code != 0 || result.Type != "credential" {
		return event{}, false
	}
	return result, true
}
