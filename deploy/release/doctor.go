package main

import (
	"context"
	"os/exec"
	"runtime"
	"time"

	tea "charm.land/bubbletea/v2"
)

const macDockerGuide = "https://docs.docker.com/desktop/setup/install/mac-install/"

// Use only the bundled probe's explicit outcomes. In particular, an unreachable
// engine is not evidence that Docker is absent or that the service is stopped.
func dockerGuide(code, platform string) string {
	switch code {
	case "docker_missing", "docker_client", "docker_api", "compose_missing", "compose_old":
		if platform == "darwin" {
			return macDockerGuide
		}
		if code == "compose_missing" || code == "compose_old" {
			return "https://docs.docker.com/compose/install/linux/"
		}
		return "https://docs.docker.com/engine/install/"
	}
	return ""
}

func dockerNextStep(code, platform string) translations {
	switch code {
	case "docker_context":
		return uiLabels["localContext"]
	case "docker_unreachable":
		if platform == "darwin" {
			return uiLabels["startDesktop"]
		}
		return uiLabels["startEngine"]
	case "docker_missing":
		if platform == "darwin" {
			return uiLabels["getDesktop"]
		}
		return uiLabels["getEngine"]
	case "compose_missing", "compose_old":
		if platform == "linux" {
			return uiLabels["getCompose"]
		}
	}
	if platform == "darwin" {
		return uiLabels["updateDesktop"]
	}
	return uiLabels["updateEngine"]
}

// Only a completed check can offer remediation. A retry returns to that
// check, never to an install, a repair, or any other operation that writes.
func (m *managerUI) setupProblem() string {
	if m.screen != result || m.stopping || m.exit == 0 || m.exit == 130 ||
		m.progress.finish.Type != "finish" || m.progress.finish.Exit != m.exit ||
		!oneOf(m.target.Action, "doctor", "plan", "install") {
		return ""
	}
	for _, f := range m.progress.facts {
		if f.Type == "failure" {
			if m.target.Action == "install" && (f.Code != "port" || m.progress.stage.Step != 1) {
				return ""
			}
			if f.Code == "port" {
				return "port"
			}
			if _, known := dockerIssues[f.Code]; known || m.target.Action == "doctor" && !oneOf(f.Code, "engine", "protocol") {
				return f.Code
			}
		}
	}
	return ""
}

func (m *managerUI) canOpenGuide() bool {
	return runtime.GOOS == "darwin" && dockerGuide(m.setupProblem(), runtime.GOOS) == macDockerGuide
}

type guideMsg struct {
	started time.Time
	failed  bool
}

func (m *managerUI) openGuide() tea.Cmd {
	if !m.canOpenGuide() || m.opening {
		return nil
	}
	m.opening, m.guideFailed = true, false
	ctx, started := m.ctx, m.started
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		// Only Docker’s official setup page, after the user presses o on macOS.
		err := exec.CommandContext(ctx, "/usr/bin/open", macDockerGuide).Run()
		return guideMsg{started: started, failed: err != nil}
	}
}
