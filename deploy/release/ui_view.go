package main

import (
	"fmt"
	"strings"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func (m *managerUI) style(code, text string) string {
	if !m.color {
		return text
	}
	return "\033[" + code + "m" + text + "\033[0m"
}

func (m *managerUI) name(r request) string {
	label := actionLabel(m.lang, r.Action)
	if r.Edition != "" {
		edition := "Core"
		if r.Edition == "full" {
			edition = "Full"
		}
		// Keep the target distinguishable when long translations are clipped.
		if ansi.StringWidth(label)+10 > m.width {
			return edition + " · " + label
		}
		return label + " · " + edition
	}
	if r.Version != "" && (r.Action == "upgrade" || r.Action == "network") {
		label += " · " + r.Version
	}
	return label
}

func (m *managerUI) hint(r request) string {
	switch r.Action {
	case "install":
		return m.text(r.Edition)
	case "network", "diagnose", "check-convert", "resume", "uninstall":
		return m.text(r.Action)
	case "repair", "convert", "upgrade":
		return m.text("downtime")
	}
	return ""
}

func (m *managerUI) renderMenu(height int) []string {
	hint := m.hint(menuActions[m.selection])
	count := min(height-1, len(menuActions))
	first := min(max(0, m.selection-count/2), len(menuActions)-count)
	rows := make([]string, 0, height)
	for i := first; i < first+count; i++ {
		r := menuActions[i]
		if height >= len(menuActions)+5 && (r.Action == "status" || r.Action == "resume" || r.Action == "uninstall") {
			rows = append(rows, "")
		}
		if r.Action == "check-convert" {
			r.Action = "convert"
		}
		label := m.name(r)
		if i == m.selection {
			rows = append(rows, m.style("1;34", "› "+label))
		} else {
			rows = append(rows, "  "+label)
		}
	}
	if len(rows)+1 < height {
		rows = append(rows, "")
	}
	return append(rows, hint)
}

func (m *managerUI) details(width int) []string {
	p := &m.progress
	var rows []string
	add := func(s string) {
		rows = append(rows, strings.Split(ansi.Wrap(s, width, ""), "\n")...)
	}
	status := false
	for _, f := range p.facts {
		if f.Type == "status" {
			status = true
		}
		// The missing count is a one-time cache snapshot. Only the verified
		// counter below reflects progress once transfers have started.
		if f.Type == "images" && len(p.transfers) > 0 {
			continue
		}
		if m.screen == result && m.exit == 0 && (f.Type == "images" || f.Type == "memory" || f.Type == "startup" || f.Type == "storage") {
			continue
		}
		if m.target.Action == "install" && (f.Type == "release" || f.Type == "port") {
			continue
		}
		if m.screen == confirm && m.target.Action == "convert" && f.Type == "release" {
			continue
		}
		if f.Type != "failure" && f.Type != "probe" {
			add(formatEvent(m.lang, f))
		}
	}
	if (m.screen == running || m.exit != 0) && p.stage.Step > 0 {
		add(formatEvent(m.lang, p.stage))
	}
	if len(p.transfers) > 0 {
		if p.total > 0 {
			done := len(p.verified)
			n := min(20, width-ansi.StringWidth(m.text("verified"))-10)
			bar := ""
			if n > 4 {
				filled := min(n, n*done/p.total)
				bar = "  " + m.style("34", strings.Repeat("━", filled)) + strings.Repeat("─", n-filled)
			}
			add(fmt.Sprintf("%s  %d/%d%s", m.text("verified"), done, p.total, bar))
		}
		if m.screen == running && p.stage.Step < 5 {
			for _, e := range p.transfers {
				add(formatEvent(m.lang, e))
			}
		}
	}
	for _, f := range p.facts {
		if f.Type == "failure" || (f.Type == "probe" && (m.screen == running || m.screen == result && m.exit == 0)) {
			add(formatEvent(m.lang, f))
		}
	}
	switch m.screen {
	case confirm:
		if m.target.Action != "install" {
			add(m.hint(m.target))
		}
	case result:
		if p.finish.Type != "finish" || p.finish.Exit != m.exit {
			add(m.style("1;31", m.text("incomplete")))
		} else if m.exit != 0 {
			add(m.style("1;31", formatEvent(m.lang, p.finish)))
		} else if !status {
			add(m.style("1;32", formatEvent(m.lang, p.finish)))
			if m.target.Action == "install" {
				add(m.text("address") + "  linksense address")
				add(labels["credential"].get(m.lang))
			}
		}
	}
	return rows
}

func (m *managerUI) View() tea.View {
	width, height := max(1, min(88, m.width-1)), max(1, m.height-1)
	if m.width < 26 || m.height < 8 {
		return tea.NewView(ansi.Truncate(m.text("resize")+" · 26×8", width, "…"))
	}
	title := m.text("title")
	indicator := fmt.Sprintf("%02d / %02d", m.selection+1, len(menuActions))
	if m.screen != menu {
		title = m.name(m.target)
		indicator = ""
		if m.screen == running {
			t := int(time.Since(m.started).Seconds())
			indicator = fmt.Sprintf("%02d:%02d", t/60, t%60)
		} else if m.screen == result && m.progress.finish.Type == "finish" {
			t := m.progress.finish.Elapsed / 1000
			indicator = fmt.Sprintf("%02d:%02d", t/60, t%60)
		}
	}
	header := m.style("1;34", "LinkSense") + "  " + title
	rows := []string{}
	if pad := width - ansi.StringWidth(header) - len(indicator); pad >= 1 {
		rows = append(rows, strings.TrimRight(header+strings.Repeat(" ", pad)+indicator, " "))
	} else {
		rows = append(rows, m.style("1;34", "LinkSense")+"  "+indicator, title)
	}
	if height >= 12 {
		rows = append(rows, m.style("2", strings.Repeat("─", width)))
	}
	if m.screen != menu && m.target.Action == "install" {
		rows = append(rows, fmt.Sprintf("%s  ·  TCP %d", m.target.Version, m.target.Port))
	} else if m.screen == confirm && m.target.Action == "convert" {
		// Keep the approved release visible when details are paginated.
		release := formatEvent(m.lang, event{Type: "release", Version: m.target.Version})
		if ansi.StringWidth(release) > width {
			release = m.target.Version
		}
		rows = append(rows, release)
	}
	footer := m.text("menu")
	switch m.screen {
	case menu:
		rows = append(rows, m.renderMenu(height-len(rows)-1)...)
	default:
		var buttons string
		switch m.screen {
		case confirm:
			back, apply := m.text("back"), m.text("apply")
			if m.approve {
				apply = m.style("1;34", "› "+apply)
			} else {
				back = m.style("1;34", "› "+back)
			}
			buttons = back + "    " + apply
			footer = m.text("review")
		case running:
			footer = m.text("stop")
			if m.stopping {
				footer = m.text("stopping")
			} else if protected(m.target.Action, m.progress.stage.Step) {
				footer = m.text("critical")
			}
		case result:
			footer = m.text("done")
			if m.exit != 0 {
				footer = m.text("retry")
			}
		}
		body := m.details(width)
		avail := height - len(rows) - 1
		if buttons != "" {
			avail--
		}
		if len(body) > avail {
			pages := (len(body) + avail - 1) / avail
			page := (m.page%pages + pages) % pages
			first := max(0, len(body)-avail*(page+1))
			body = body[first : first+avail]
			footer = fmt.Sprintf("Pg↑↓ %d/%d  %s", pages-page, pages, footer)
		}
		rows = append(rows, body...)
		if len(body) < avail && height >= 12 {
			rows = append(rows, "")
		}
		if buttons != "" {
			rows = append(rows, buttons)
		}
	}
	rows = append(rows, footer)
	for i, line := range rows {
		rows[i] = ansi.Truncate(line, width, "…")
	}
	return tea.NewView(strings.Join(rows, "\n"))
}
