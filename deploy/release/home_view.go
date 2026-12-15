package main

import (
	"fmt"
	"strings"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func (m *managerUI) homeGroup(r request) string {
	switch r.Action {
	case "install":
		return "installGroup"
	case "resume":
		return "restoreGroup"
	case "status", "doctor", "network", "diagnose":
		return "inspectGroup"
	case "uninstall":
		return ""
	case "repair":
		if m.instance.Code == "retained" {
			return "restoreGroup"
		}
	}
	return "serviceGroup"
}

func fitRow(text string, width int) string {
	text = ansi.Truncate(text, width, "…")
	return text + strings.Repeat(" ", width-ansi.StringWidth(text))
}

func (m *managerUI) homeActions(width, height int) []string {
	var rows []string
	var last string
	focus := 0
	for i, r := range m.actions {
		group := m.homeGroup(r)
		if group != last {
			if i > 0 {
				rows = append(rows, "")
			}
			if group != "" {
				rows = append(rows, "   "+m.style("1;36", m.text(group)))
			}
			last = group
		}
		if r.Action == "check-convert" {
			r.Action = "convert"
		}
		label := m.name(r)
		selected := i == m.selection
		if selected {
			focus = len(rows)
		}
		if width >= 30 {
			icon := actionIcons[r.Action]
			if !selected {
				code := "36"
				if r.Action == "uninstall" {
					code = "33"
				}
				icon = m.style(code, icon)
			}
			label = icon + "  " + label
		}
		rows = append(rows, m.choice(fitRow(label, width-4), selected))
	}
	if len(rows) <= height {
		return rows
	}
	first := min(max(0, focus-height/2), len(rows)-height)
	return rows[first : first+height]
}

func (m *managerUI) homeStatus(width int) []string {
	var rows []string
	s := m.instance
	if s.Version != "" && s.Edition != "" {
		edition := "Core"
		if s.Edition == "full" {
			edition = "Full"
		}
		code, mark := "1;33", "◐ "
		switch s.Code {
		case "ready":
			code, mark = "1;32", "● "
		case "stopped", "retained":
			code, mark = "1", "○ "
		}
		name := m.style("1", edition+" "+s.Version)
		state := m.style(code, mark+m.text("service-"+s.Code))
		if pad := width - ansi.StringWidth(name+state); pad >= 2 {
			rows = append(rows, name+strings.Repeat(" ", pad)+state)
		} else {
			rows = append(rows, name, state)
		}
		if s.Code != "retained" {
			endpoint := s.Address
			if s.Port > 0 && !strings.HasSuffix(endpoint, fmt.Sprintf(":%d", s.Port)) {
				endpoint = strings.TrimSpace(endpoint + fmt.Sprintf("  TCP %d", s.Port))
			}
			if endpoint != "" {
				rows = append(rows, strings.Split(ansi.Wrap(m.style("36", "↗ "+endpoint), width, ""), "\n")...)
			}
		}
	}
	if m.instance.Code == "fresh" {
		rows = append(rows, strings.Split(ansi.Wrap(m.installSummary(), width, ""), "\n")...)
	}
	if m.health.Type != "" {
		mark, hint := m.style("1;33", "!"), m.text("checkTimeout")
		switch m.health.Type {
		case "checking":
			mark, hint = m.style("36", "◇"), m.text("checking")
		case "doctor":
			mark, hint = m.style("1;32", "✓"), m.text("doctorOK")
		case "failure":
			hint = advice(m.health.Code).get(m.lang)
			if issue, ok := dockerIssues[m.health.Code]; ok {
				hint = issue.get(m.lang)
			}
			hint = m.style("1;36", "d") + " " + m.text("howToFix") + "\n" + hint
		}
		rows = append(rows, strings.Split(ansi.Wrap(mark+" "+m.style("1", "Doctor")+"  "+hint, width, ""), "\n")...)
	}
	return rows
}

func (m *managerUI) homeInfo(width, height int) []string {
	rows := m.homeStatus(width)
	if m.update.Type == "update" {
		versions := m.update.Version + " → " + m.update.Target
		hint := m.style("1;33", "↑ "+m.text("updateAvailable"))
		key := m.style("1;36", "u") + " " + actionLabel(m.lang, "upgrade")
		if len(rows)+2 <= height && ansi.StringWidth(versions+"  "+key) <= width {
			rows = append(rows, hint, versions+"  "+key)
		} else {
			rows = rows[:min(len(rows), height-1)]
			if ansi.StringWidth(versions)+4 > width {
				versions = m.update.Target
			}
			rows = append(rows, m.style("1;36", "u ↑ ")+versions)
		}
	}
	if len(rows)+5 <= height && m.metrics.CPUs > 0 {
		if len(rows) > 0 {
			rows = append(rows, "")
		}
		rows = append(rows, m.hostRows(width)...)
	}
	return rows[:min(height, len(rows))]
}

func (m *managerUI) homeView(rows []string, width, height int) tea.View {
	footer := m.shortcuts(m.text("menu")+"  r "+m.text("refresh"), width)
	hint := m.hint(m.actions[m.selection])
	space := height - len(rows) - 1
	if width >= 74 && space >= 16 {
		left := min(38, width*43/100)
		right := width - left - 5
		padding := 0
		if space >= 18 {
			padding = 1
		}
		size := min(space-2-2*padding, max(13, len(m.actions)+6))
		actions := m.homeActions(left-1, size)
		info := m.homeInfo(right, size-4)
		for len(info) < size-4 {
			info = append(info, "")
		}
		info = append(info, m.style("1;36", "◆ ")+m.style("1", m.text("aboutAction")))
		info = append(info, strings.Split(ansi.Wrap(hint, right, ""), "\n")...)
		rule := func(joint string) string {
			return m.style("2", strings.Repeat("─", left+1)+joint+strings.Repeat("─", width-left-2))
		}
		rows = append(rows, rule("┬"))
		for i := -padding; i < size+padding; i++ {
			a, b := "", ""
			if i >= 0 && i < len(actions) {
				a = actions[i]
			}
			if i >= 0 && i < min(size, len(info)) {
				b = info[i]
			}
			rows = append(rows, fitRow(a, left+1)+m.style("2", "│")+"  "+b)
		}
		rows = append(rows, rule("┴"))
	} else {
		// Small SSH windows scroll the actions around the cursor, never the keys.
		if space >= 10 {
			rows = append(rows, m.style("2", strings.Repeat("─", width)))
			space--
		}
		info := m.homeInfo(width, min(9, max(1, space-3)))
		rows = append(rows, info...)
		space -= len(info)
		if space >= 7 {
			rows = append(rows, "")
			space--
		}
		rows = append(rows, m.homeActions(width, space-1)...)
		rows = append(rows, m.style("36", "◆ ")+hint)
	}
	if ansi.StringWidth(footer)+2 <= width {
		footer = "  " + footer
	}
	rows = append(rows, footer)
	for i, row := range rows {
		rows[i] = ansi.Truncate(row, width, "…")
	}
	return tea.NewView(strings.Join(rows, "\n"))
}
