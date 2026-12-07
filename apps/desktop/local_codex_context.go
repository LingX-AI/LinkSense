package main

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	localCodexGitTimeout   = 2 * time.Second
	localCodexMaxGitOutput = 64 << 10
	localCodexMaxGitBranch = 256
)

func localCodexGitContext(ctx context.Context, cwd string) (string, bool, bool) {
	if !validLocalCodexPath(cwd) {
		return "", false, false
	}
	canonical, err := filepath.EvalSymlinks(cwd)
	if err != nil || !validLocalCodexPath(canonical) {
		return "", false, false
	}
	info, err := os.Stat(canonical)
	if err != nil || !info.IsDir() {
		return "", false, false
	}
	git, err := exec.LookPath("git")
	if err != nil {
		return "", false, false
	}
	if !filepath.IsAbs(git) {
		git, err = filepath.Abs(git)
	}
	if err != nil {
		return "", false, false
	}
	git, err = canonicalLocalCodexExecutable(git)
	if err != nil || !localCodexPathTrusted(git) {
		return "", false, false
	}
	probe, cancel := context.WithTimeout(ctx, localCodexGitTimeout)
	defer cancel()
	command := exec.Command(git, "-C", canonical, "status", "--porcelain=v1", "--branch", "--untracked-files=normal")
	command.Dir = canonical
	command.Env = desktopRuntimeEnvironment(os.Environ())
	var output localCodexGitOutput
	command.Stdout, command.Stderr = &output, &output
	stop, err := startRuntimeProcess(command)
	if err != nil {
		return "", false, false
	}
	defer stop()
	done := make(chan error, 1)
	go func() { done <- command.Wait() }()
	select {
	case err = <-done:
		if err != nil {
			return "", false, false
		}
	case <-probe.Done():
		stop()
		<-done
		return "", false, false
	}
	return parseLocalCodexGitStatus(output.String())
}

type localCodexGitOutput struct{ bytes.Buffer }

func (output *localCodexGitOutput) Write(data []byte) (int, error) {
	if output.Len()+len(data) > localCodexMaxGitOutput {
		return 0, errLocalCodexUnavailable
	}
	return output.Buffer.Write(data)
}

func parseLocalCodexGitStatus(output string) (string, bool, bool) {
	if !utf8.ValidString(output) {
		return "", false, false
	}
	lines := strings.Split(strings.TrimSpace(output), "\n")
	if len(lines) == 0 || !strings.HasPrefix(lines[0], "## ") {
		return "", false, false
	}
	branch := strings.TrimSpace(strings.TrimPrefix(lines[0], "## "))
	for _, prefix := range []string{"No commits yet on ", "Initial commit on "} {
		branch = strings.TrimPrefix(branch, prefix)
	}
	if branch == "HEAD (no branch)" {
		branch = "HEAD"
	} else {
		branch = strings.SplitN(branch, "...", 2)[0]
		branch = strings.SplitN(branch, " [", 2)[0]
	}
	branch = strings.TrimSpace(branch)
	if branch == "" || len(branch) > localCodexMaxGitBranch ||
		strings.IndexFunc(branch, unicode.IsControl) >= 0 {
		return "", false, false
	}
	return branch, len(lines) > 1, true
}
