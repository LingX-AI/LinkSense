package main

import (
	"context"
	"fmt"
	"runtime"
	"slices"
	"strings"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func (e event) pending() bool {
	return oneOf(e.Code, "pending", "legacy-pending")
}

// Only a verified absence admits a fresh installation. Never infer "stopped"
// from a failed health check, or offer conversion to the current edition.
func actionsFor(instance event) []request {
	var actions []request
	switch instance.Code {
	case "legacy", "legacy-pending":
		// Only the upgrade engine can validate a format-1 runtime.
		action := "upgrade"
		if instance.pending() {
			action = "resume"
		}
		return []request{{Action: action}, {Action: "network"}}
	case "fresh":
		actions = append(actions, request{Action: "install", Edition: "core"}, request{Action: "install", Edition: "full"})
	case "pending":
		actions = append(actions, request{Action: "resume"})
	}
	installed := oneOf(instance.Edition, "core", "full") && instance.Code != "fresh"
	if installed {
		actions = append(actions, request{Action: "status"})
	}
	actions = append(actions, request{Action: "doctor"}, request{Action: "network"})
	if !installed {
		return actions
	}
	actions = append(actions, request{Action: "diagnose"})
	switch instance.Code {
	case "pending":
		return actions
	case "ready", "running", "starting":
		actions = append(actions, request{Action: "stop"})
	case "stopped":
		actions = append(actions, request{Action: "start"})
	}
	other := "full"
	if instance.Edition == "full" {
		other = "core"
	}
	return append(actions, request{Action: "repair"}, request{Action: "upgrade"},
		request{Action: "check-convert", Edition: other}, request{Action: "uninstall"})
}

func (m *managerUI) setInstance(e event) {
	previous := m.actions[m.selection]
	if e.Code != "fresh" {
		m.settings = nil
	}
	if m.screen == confirm && (e.Version != m.instance.Version || e.Edition != m.instance.Edition ||
		e.Port != m.instance.Port || e.Address != m.instance.Address || e.Code != m.instance.Code) {
		m.screen, m.approve = menu, false
	}
	if m.instance.Version != e.Version || m.instance.Edition != e.Edition || e.pending() {
		m.update = event{}
	}
	m.instance, m.actions = e, actionsFor(e)
	m.selection = 0
	if m.moved {
		// Never turn a highlighted Start into Stop under the user's cursor.
		m.selection = max(0, slices.Index(m.actions, previous))
	}
}

type homeMsg struct {
	source  <-chan homeMsg
	kind    string
	report  event
	metrics hostMetrics
}

func nextHome(ch <-chan homeMsg) tea.Cmd {
	return func() tea.Msg { return <-ch }
}

// A single reader owns the advisory probes. A foreground operation cancels
// this generation before it can publish a stale menu or touch its selection.
func (m *managerUI) Init() tea.Cmd {
	if m.checkCancel != nil {
		m.checkCancel()
	}
	ctx, cancel := context.WithCancel(m.ctx)
	ch := make(chan homeMsg, 4)
	m.checkCancel, m.checking = cancel, ch
	m.health = event{Type: "checking"}
	run := m.currentRunner()
	pinned := m.initial.Version != ""
	m.background.Go(func() {
		defer close(ch)
		defer cancel()
		publish := func(msg homeMsg) {
			msg.source = ch
			select {
			case ch <- msg:
			case <-ctx.Done():
			}
		}
		probe := func(action string, limit time.Duration) event {
			c, cancel := context.WithTimeout(ctx, limit)
			defer cancel()
			var p uiProgress
			code := run(c, request{Action: action}, p.record)
			if c.Err() != nil {
				return event{Type: "timeout"}
			}
			if action == "doctor" {
				return p.doctorSummary()
			}
			if code == 0 && p.finish.Type == "finish" && p.finish.Exit == 0 && len(p.facts) == 1 {
				return p.facts[0]
			}
			return event{}
		}
		var last event
		for first := true; ctx.Err() == nil; first = false {
			metrics := readHostMetrics(ctx)
			instance := probe("overview", 12*time.Second)
			if instance.Type != "overview" {
				instance = event{}
			}
			if ctx.Err() != nil {
				return
			}
			publish(homeMsg{kind: "overview", report: instance, metrics: metrics})
			if first || last.Code != instance.Code || last.Version != instance.Version || last.Edition != instance.Edition {
				var health event
				if !instance.pending() && !oneOf(instance.Code, "starting", "stopped", "legacy") && ctx.Err() == nil {
					health = probe("doctor", 15*time.Second)
				}
				publish(homeMsg{kind: "doctor", report: health})
			}
			if !pinned && instance.Version != "" && !instance.pending() && ctx.Err() == nil &&
				(first || last.Version != instance.Version || last.Edition != instance.Edition || last.pending()) {
				publish(homeMsg{kind: "update", report: probe("check-update", 10*time.Second)})
			}
			last = instance
			delay := 15 * time.Second
			if oneOf(instance.Code, "starting", "running") {
				delay = 4 * time.Second
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(delay):
			}
		}
	})
	return nextHome(ch)
}

func (m *managerUI) homeResult(msg homeMsg) tea.Cmd {
	if msg.source != m.checking || m.checkCancel == nil || msg.source == nil {
		return nil
	}
	e := msg.report
	switch msg.kind {
	case "overview":
		m.metrics = msg.metrics
		if e.Code != m.instance.Code || e.Version != m.instance.Version || e.Edition != m.instance.Edition {
			m.health = event{Type: "checking"}
		}
		m.setInstance(e)
	case "doctor":
		m.health = e
	case "update":
		m.update = event{}
		if e.Type == "update" && e.Version == m.instance.Version && e.Edition == m.instance.Edition && !m.instance.pending() {
			m.update = e
		}
	}
	return nextHome(msg.source)
}

func (m *managerUI) returnToMenu() tea.Cmd {
	m.screen = menu
	if m.checking != nil && m.checkCancel == nil {
		m.setInstance(event{})
		return m.Init()
	}
	return nil
}

func (m *managerUI) upgradeRequest() request {
	if m.update.Type == "update" {
		return request{Action: "upgrade", Version: m.update.Target, Manifest: m.update.Manifest}
	}
	return request{Action: "upgrade", Version: m.initial.Version}
}

func (m *managerUI) resourceLines(width int) []string {
	h := m.metrics
	if h.CPUs == 0 {
		return nil
	}
	cpu := fmt.Sprintf("CPU %d", h.CPUs)
	if h.Load1 >= 0 {
		cpu += fmt.Sprintf(" · %s %.2f", m.text("load"), h.Load1)
	}
	capacity := func(available, total uint64) string {
		if total == 0 {
			return "—"
		}
		return fmt.Sprintf("%.1f/%.1f GiB", float64(available)/(1<<30), float64(total)/(1<<30))
	}
	ram := capacity(h.MemoryAvailable, h.MemoryTotal)
	if runtime.GOOS == "darwin" && h.MemoryTotal > 0 {
		ram = "≈" + ram
	}
	memory := "RAM " + ram
	disk := m.text("rootDisk") + " " + capacity(h.DiskAvailable, h.DiskTotal)
	space := m.text("freeTotal") + "  " + memory + "  ·  " + disk
	if ansi.StringWidth(cpu+"  ·  "+space) <= width-2 {
		return []string{cpu + "  ·  " + space}
	}
	if ansi.StringWidth(space) <= width-2 {
		return []string{cpu, space}
	}
	return []string{cpu, m.text("freeTotal"), memory, disk}
}

func (m *managerUI) overviewLines(width, height int) []string {
	var lines []string
	s := m.instance
	if s.Version != "" && s.Edition != "" {
		name := "Core"
		if s.Edition == "full" {
			name = "Full"
		}
		label := m.style("1", name+" "+s.Version) + "  ·  " + m.text("service-"+s.Code)
		endpoint := s.Address
		if !strings.HasSuffix(endpoint, fmt.Sprintf(":%d", s.Port)) {
			endpoint += fmt.Sprintf(" · TCP %d", s.Port)
		}
		if ansi.StringWidth(label+endpoint)+6 <= width {
			lines = append(lines, label+"  ·  "+m.style("36", endpoint))
		} else {
			lines = append(lines, label, m.style("36", endpoint))
		}
	}
	if m.update.Type == "update" {
		key := m.style("1;36", "u") + " " + actionLabel(m.lang, "upgrade")
		versions := m.update.Version + " → " + m.update.Target
		line := m.style("1;33", "↑ "+m.text("updateAvailable")) + "  " + versions + "  ·  " + key
		if ansi.StringWidth(line) > width-2 {
			line = key + "  " + versions
		}
		if ansi.StringWidth(line) > width-2 {
			line = m.style("1;36", "u ↑") + " " + versions
		}
		if ansi.StringWidth(line) > width-2 {
			line = "u ↑ " + m.update.Target
		}
		lines = append(lines, line)
	}
	// Keep the action, its explanation and the footer visible on small SSH screens.
	if len(lines) < height && m.health.Type != "" {
		lines = append(lines, strings.TrimLeft(m.doctorLine(), " "))
	}
	for _, line := range m.resourceLines(width) {
		if len(lines) >= height {
			break
		}
		lines = append(lines, m.style("2", line))
	}
	if len(lines) > height {
		// Prefer edition + current version and the update shortcut on 26×8.
		lines = append(lines[:height-1], lines[len(lines)-1])
	}
	for i := range lines {
		lines[i] = "  " + lines[i]
	}
	return lines
}
