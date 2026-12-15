package main

import (
	"fmt"
	"runtime"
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

// Use terminal colors and single-cell symbols so SSH needs no icon font.
var actionIcons = map[string]string{
	"install": "↓", "status": "◉", "doctor": "⊕", "network": "↔", "diagnose": "≡",
	"resume": "↻", "start": "▶", "stop": "■", "repair": "✚", "upgrade": "↑",
	"convert": "⇄", "uninstall": "−",
}

func (m *managerUI) choice(label string, selected bool) string {
	if selected {
		return m.style("1;36", "› ") + m.style("30;106", " "+label+" ")
	}
	return "   " + label + " "
}

func (m *managerUI) shortcuts(text string, width int) string {
	if !m.language.open && m.screen == running && (m.stopping || protected(m.target.Action, m.progress.stage.Step)) {
		return m.style("1;33", text)
	}
	parts := strings.Split(text, "  ")
	compact := ansi.StringWidth(text) > width
	for i, part := range parts {
		if key, action, ok := strings.Cut(part, " "); ok {
			parts[i] = m.style("1;36", key)
			if !compact || key == "Pg↑↓" {
				parts[i] += " " + action
			}
		}
	}
	if compact {
		return strings.Join(parts, " ")
	}
	return strings.Join(parts, "  ")
}

func (m *managerUI) name(r request) string {
	label := actionLabel(m.lang, r.Action)
	if r.Edition != "" {
		edition := "Core"
		if r.Edition == "full" {
			edition = "Full"
		}
		// Keep the target distinguishable when long translations are clipped.
		if ansi.StringWidth(label)+12 > m.width {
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
	case "stop":
		return m.text("stopServices")
	case "status", "doctor", "network", "diagnose", "check-convert", "resume", "start", "uninstall":
		return m.text(r.Action)
	case "repair", "convert", "upgrade":
		return m.text("downtime")
	}
	return ""
}

func (m *managerUI) doctorLine() string {
	mark, summary := m.style("1;33", "!"), m.text("checkTimeout")
	switch m.health.Type {
	case "checking":
		mark, summary = m.style("36", "◇"), m.text("checking")
	case "doctor":
		mark, summary = m.style("1;32", "✓"), formatEvent(m.lang, m.health)
	case "failure":
		summary = advice(m.health.Code).get(m.lang)
		if issue, ok := dockerIssues[m.health.Code]; ok {
			summary = issue.get(m.lang)
		}
		summary += "  " + m.style("1;36", "d") + " " + m.text("howToFix")
	}
	return "  " + mark + "  " + m.style("1", "Doctor") + "  " + summary
}

func (m *managerUI) renderMenu(height int) []string {
	menuActions := m.actions
	hint := m.hint(menuActions[m.selection])
	rows := make([]string, 0, height)
	rail := ""
	if m.width >= 42 {
		rail = m.style("2", "  │ ")
	}
	if height >= len(menuActions)+3 {
		rows = append(rows, m.style("1;36", "  ◆  ")+m.style("1", m.text("choose")), rail)
		height -= 2
	}
	count := min(height-1, len(menuActions))
	first := min(max(0, m.selection-count/2), len(menuActions)-count)
	for i := first; i < first+count; i++ {
		r := menuActions[i]
		if i > first && height >= len(menuActions)+3 && (oneOf(r.Action, "start", "stop", "uninstall", "status") || r.Action == "doctor" && menuActions[i-1].Action == "install") {
			rows = append(rows, rail)
		}
		if r.Action == "check-convert" {
			r.Action = "convert"
		}
		label := m.name(r)
		if rail != "" {
			icon := actionIcons[r.Action]
			if i != m.selection {
				color := "36"
				if r.Action == "uninstall" {
					color = "33"
				}
				icon = m.style(color, icon)
			}
			label = icon + "  " + label
		}
		rows = append(rows, rail+m.choice(label, i == m.selection))
	}
	if height > len(rows)+1 {
		rows = append(rows, rail)
	}
	if rail != "" {
		hint = m.style("36", "  └  ") + hint
	}
	return append(rows, hint)
}

func (m *managerUI) failureText(f event) string {
	if m.target.Action == "network" && oneOf(f.Code, "engine", "network", "pull", "download") {
		hint := m.text("checkRegistry")
		for _, probe := range m.progress.facts {
			if probe.Type != "network" || probe.Source != "fail" {
				continue
			}
			switch probe.Code {
			case "docker":
				hint = advice("docker").get(m.lang)
			case "credentials":
				hint = advice("credential").get(m.lang)
			case "terminal", "tokenizer":
				hint = m.text("checkHTTPS")
			}
			break
		}
		return fmt.Sprintf("[%s] %s", f.Code, hint)
	}
	return formatEvent(m.lang, f)
}

func (m *managerUI) details(width int) []string {
	p := &m.progress
	var rows []string
	add := func(mark, s string) {
		if width < 40 {
			mark = ""
		}
		if mark != "" {
			mark = "  " + mark + "  "
		}
		indent := ansi.StringWidth(mark)
		for _, line := range strings.Split(ansi.Wrap(s, width-indent, ""), "\n") {
			rows = append(rows, mark+line)
			mark = strings.Repeat(" ", indent)
		}
	}
	info, warn := m.style("36", "◇"), m.style("1;33", "!")
	ok, failed := m.style("1;32", "✓"), m.style("1;31", "✗")
	if code := m.setupProblem(); code != "" {
		if code == "port" {
			port := "18081–18100"
			if m.target.Port != 0 {
				port = fmt.Sprint(m.target.Port)
			} else if m.target.PublicURL != "" {
				port = "18081"
			}
			add(warn, m.style("1", "TCP "+port)+"  "+advice("port").get(m.lang))
			return rows
		}
		if title, known := dockerIssues[code]; known {
			if m.target.Action == "doctor" {
				// Only the local Doctor checks these prerequisites in order.
				if code != "docker_missing" {
					add(ok, "Docker CLI")
				}
				if code == "compose_missing" {
					add(ok, "Docker Engine")
				}
			}
			add(warn, m.style("1", title.get(m.lang)))
			if m.target.Action == "doctor" {
				switch code {
				case "docker_missing":
					add(m.style("2", "○"), m.text("uncheckedEngine"))
					fallthrough
				case "docker_context", "docker_unreachable":
					add(m.style("2", "○"), m.text("uncheckedCompose"))
				}
			}
			add(info, dockerNextStep(code, runtime.GOOS).get(m.lang))
			if runtime.GOOS == "darwin" && code == "docker_missing" {
				chip := "Intel"
				if runtime.GOARCH == "arm64" {
					chip = "Apple silicon"
				}
				add(m.style("36", "│"), "Docker Desktop for Mac · "+chip)
			}
			if url := dockerGuide(code, runtime.GOOS); url != "" {
				add(m.style("36", "↗"), url)
			}
			if m.guideFailed {
				add(warn, m.text("openManually"))
			}
		} else {
			add(warn, advice(code).get(m.lang))
		}
		return rows
	}
	// Only a genuinely absent directory emits missing. Never suggest a new
	// installation for an existing but untrusted or damaged instance.
	if m.screen == result && m.exit == 1 && p.finish.Type == "finish" && p.finish.Exit == m.exit &&
		len(p.facts) == 1 && p.facts[0].Type == "failure" {
		switch {
		case m.target.Action == "status" && p.facts[0].Code == "missing":
			add(m.style("1;33", "○"), m.style("1", m.text("absent")))
			add(m.style("2", "│"), m.text("firstInstall"))
			add(m.style("2", "└"), m.text("otherDir"))
			return rows
		case m.target.Action == "resume" && p.facts[0].Code == "no_checkpoint":
			add(info, m.text("noResume"))
			return rows
		}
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
			mark := info
			switch f.Type {
			case "doctor":
				mark = ok
			case "status", "network":
				mark = warn
				if f.Code == "ready" || f.Source == "pass" {
					mark = ok
				} else if f.Source == "fail" {
					mark = failed
				}
			case "memory", "startup", "storage":
				mark = ok
				if f.Required > f.Available {
					mark = warn
				}
			}
			add(mark, formatEvent(m.lang, f))
			if f.Type == "status" && f.Address != "" {
				add(m.style("36", "↗"), f.Address)
			}
		}
	}
	hasSteps := m.screen == running && oneOf(m.target.Action, "install", "upgrade", "convert", "resume", "repair") && p.stage.Step > 0
	if !hasSteps && (m.screen == running || m.exit != 0) && p.stage.Step > 0 {
		add(m.style("1;36", "◆"), m.style("1", formatEvent(m.lang, p.stage)))
	}
	if len(p.transfers) > 0 {
		if p.total > 0 {
			done := len(p.verified)
			n := min(24, width-ansi.StringWidth(m.text("verified"))-15)
			bar := ""
			if n > 4 {
				filled := min(n, n*done/p.total)
				bar = "  " + m.style("36", strings.Repeat("━", filled)) + m.style("2", strings.Repeat("─", n-filled))
			}
			add(info, fmt.Sprintf("%s  %d/%d%s", m.text("verified"), done, p.total, bar))
		}
		if !hasSteps && m.screen == running && p.stage.Step < 5 {
			for _, e := range p.transfers {
				add(m.style("2", "│"), formatEvent(m.lang, e))
			}
		}
	}
	for _, f := range p.facts {
		if f.Type == "failure" && m.screen == result {
			add(failed, m.failureText(f))
		} else if f.Type == "probe" && (m.screen == running || m.screen == result && m.exit == 0) {
			add(info, formatEvent(m.lang, f))
		}
	}
	switch m.screen {
	case running:
		if len(rows) == 0 && !hasSteps {
			add(m.style("1;36", spinnerFrame(time.Since(m.started))), m.text("working"))
		}
	case confirm:
		if m.target.Action != "install" {
			add(info, m.hint(m.target))
		}
	case result:
		if p.finish.Type != "finish" || p.finish.Exit != m.exit {
			add(failed, m.style("1;31", m.text("incomplete")))
		} else if m.exit == 130 {
			add(warn, formatEvent(m.lang, p.finish))
		} else if m.exit != 0 {
			add(failed, m.style("1;31", formatEvent(m.lang, p.finish)))
		} else if !status {
			add(ok, m.style("1;32", formatEvent(m.lang, p.finish)))
			if m.target.Action == "install" {
				add(info, m.text("address")+"  linksense address")
				add(info, labels["credential"].get(m.lang))
			}
		}
	}
	return rows
}

func (m *managerUI) languageView(brand string, width, height int) tea.View {
	p := m.language
	rows := []string{brand + "  " + m.style("1", m.text("language"))}
	if height >= 12 {
		rows = append(rows, "")
	}
	total := len(languages) + 1
	visible := min(total, height-len(rows)-1)
	if visible < total {
		counter := fmt.Sprintf("%d/%d", p.cursor+1, total)
		if ansi.StringWidth(rows[0])+len(counter)+1 > width {
			rows[0] = brand + "  " + m.style("1", m.lang)
		}
		rows[0] += strings.Repeat(" ", width-ansi.StringWidth(rows[0])-len(counter)) + m.style("2", counter)
	}
	first := min(max(0, p.cursor-visible/2), total-visible)
	for i := first; i < first+visible; i++ {
		label := m.text("systemLanguage") + " · " + p.system
		if ansi.StringWidth(label)+6 > width {
			label = m.text("systemShort") + " · " + p.system
		}
		active := p.preference == ""
		if i > 0 {
			lang := languages[i-1]
			label = languageNames.get(lang)
			if width >= 38 {
				label += " · " + lang
			}
			active = p.preference == lang
		}
		if active {
			label = "✓ " + label
		} else {
			label = "  " + label
		}
		rows = append(rows, m.choice(label, p.cursor == i))
	}
	if height >= 12 {
		rows = append(rows, "")
	}
	rows = append(rows, m.shortcuts(m.text("chooseLanguage"), width))
	for i, row := range rows {
		rows[i] = ansi.Truncate(row, width, "…")
	}
	return tea.NewView(strings.Join(rows, "\n"))
}

func (m *managerUI) View() tea.View {
	width, height := max(1, min(88, m.width-1)), max(1, m.height-1)
	if m.width < 26 || m.height < 8 {
		return tea.NewView(ansi.Truncate(m.text("resize")+" · 26×8", width, "…"))
	}
	title := m.text("title")
	indicator := fmt.Sprintf("%02d / %02d", m.selection+1, len(m.actions))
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
	// Reverse the user's own foreground/background pair. ANSI blue and bright
	// white can both be light pastels, making the title nearly invisible.
	brand := m.style("1;7", " LinkSense ")
	if m.language.open {
		return m.languageView(brand, width, height)
	}
	if m.settings != nil {
		return m.settingsView(brand, width, height)
	}
	header := brand + "  " + m.style("1", title)
	key := m.style("1;36", "L")
	lang := key + " " + m.text("language") + " · " + m.lang
	if m.language.unsaved {
		lang = key + " " + m.style("33", m.text("notSaved")) + " · " + m.lang
	}
	if ansi.StringWidth(header+lang)+len(indicator)+4 > width {
		lang = key + " " + m.lang
		if m.language.unsaved {
			lang += "!"
		}
	}
	right := lang
	if indicator != "" {
		right += "  " + m.style("2", indicator)
	}
	rows := []string{}
	if pad := width - ansi.StringWidth(header+right); pad >= 1 {
		rows = append(rows, header+strings.Repeat(" ", pad)+right)
	} else {
		rows = append(rows, brand+" "+lang+" "+strings.ReplaceAll(indicator, " ", ""), m.style("1", title))
	}
	if m.screen == menu {
		space := height - len(rows) - 3
		if m.canEditInstall() && space >= 2 {
			rows = append(rows, m.installSummary())
			space--
		}
		rows = append(rows, m.overviewLines(width, space)...)
		if height-len(rows) > len(m.actions)+5 {
			rows = append(rows, "")
		}
	} else if height >= 12 {
		rows = append(rows, "")
	}
	if m.screen != menu && m.target.Action == "install" {
		rows = append(rows, fmt.Sprintf("%s  ·  TCP %d", m.target.Version, m.target.Port))
	} else if m.screen == confirm && m.target.Action == "upgrade" && m.target.Version != "" {
		target := m.target.Version
		if m.instance.Version != "" {
			target = m.instance.Version + " → " + target
		}
		rows = append(rows, target)
	} else if m.screen == confirm && m.target.Action == "convert" {
		// Keep the approved release visible when details are paginated.
		release := formatEvent(m.lang, event{Type: "release", Version: m.target.Version})
		if ansi.StringWidth(release) > width {
			release = m.target.Version
		}
		rows = append(rows, release)
	}
	footer := m.text("menu") + "  r " + m.text("refresh")
	switch m.screen {
	case menu:
		rows = append(rows, m.renderMenu(height-len(rows)-1)...)
	default:
		var buttons string
		switch m.screen {
		case confirm:
			buttons = m.choice(m.text("back"), !m.approve) + " " + m.choice(m.text("apply"), m.approve)
			prompt := m.style("1;36", "  ◆  ") + m.text("proceed") + "  "
			if ansi.StringWidth(prompt+buttons) <= width {
				buttons = prompt + buttons
			}
			footer = m.text("review")
		case running:
			rows = append(rows, m.stepRows(width, height-len(rows)-2, time.Now())...)
			footer = m.text("stop")
			if m.stopping {
				footer = m.text("stopping")
			} else if protected(m.target.Action, m.progress.stage.Step) {
				footer = m.text("critical")
			}
		case result:
			footer = m.text("done")
			if m.setupProblem() != "" {
				footer = m.text("recheck")
				if m.canOpenGuide() {
					footer = m.text("openGuide") + "  " + footer
				}
			} else if m.exit != 0 {
				footer = m.text("retry")
			}
		}
		if m.canEditInstall() {
			footer = "e " + m.text("editSettings") + "  " + footer
		}
		body := m.details(width)
		if m.screen == confirm && m.target.Action == "install" && m.target.PublicURL != "" {
			body = append(strings.Split(ansi.Wrap("  ↗  "+m.target.PublicURL, width, ""), "\n"), body...)
		}
		avail := height - len(rows) - 1
		if buttons != "" {
			avail--
		}
		if len(body) > avail {
			pages := (len(body) + avail - 1) / avail
			// Keep live progress in view. Read static questions and results
			// from the beginning, without duplicating the last partial page.
			page := (-m.page%pages + pages) % pages
			if m.screen == running {
				page = (page + pages - 1) % pages
				end := len(body) - (pages-1-page)*avail
				body = body[max(0, end-avail):end]
			} else {
				first := page * avail
				body = body[first:min(first+avail, len(body))]
			}
			footer = fmt.Sprintf("Pg↑↓ %d/%d  %s", page+1, pages, footer)
		}
		rows = append(rows, body...)
		if len(body) < avail && height >= 12 {
			rows = append(rows, "")
		}
		if buttons != "" {
			rows = append(rows, buttons)
		}
	}
	if len(rows)+1 < height && m.width >= 42 && rows[len(rows)-1] != "" {
		rows = append(rows, "")
	}
	footer = m.shortcuts(footer, width)
	if width >= ansi.StringWidth(footer)+5 {
		footer = "     " + footer
	}
	rows = append(rows, footer)
	for i, line := range rows {
		rows[i] = ansi.Truncate(line, width, "…")
	}
	return tea.NewView(strings.Join(rows, "\n"))
}
