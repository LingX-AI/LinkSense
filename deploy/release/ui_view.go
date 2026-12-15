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
	if m.instance.Code == "retained" && r.Action == "repair" {
		return m.text("restore")
	}
	if r.Action == "uninstall" && (m.screen == menu || m.screen == chooseData) {
		if m.instance.Code == "retained" {
			return m.text("cleanUp")
		}
		return m.text("uninstallMenu")
	}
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
	if m.instance.Code == "retained" && r.Action == "repair" {
		return m.text("restoreHint")
	}
	if r.Action == "uninstall" && m.screen == menu {
		return m.text("uninstallHint")
	}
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

func (m *managerUI) failureText(f event) string {
	if oneOf(m.target.Action, "uninstall", "check-purge", "purge") && oneOf(f.Code, "engine", "invalid_config") {
		return m.text("purgeBlocked")
	}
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

func (m *managerUI) details(width, available int) []string {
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
	installed := m.screen == result && m.exit == 0 && p.finish.Type == "finish" && p.finish.Exit == 0 &&
		(m.target.Action == "install" || m.target.Action == "resume" && p.credential.Type == "credential")
	if installed {
		// Keep the entire token on page one. Never insert spaces into a
		// wrapped selection that the user will paste into the password field.
		if token := p.credential.Credential; p.credential.Code == "pending" && token != "" {
			lines := strings.Split(ansi.Hardwrap(token, width, true), "\n")
			add(ok, m.style("1", labels["credentialTitle"].get(m.lang)))
			if len(rows)+len(lines) > available {
				rows = []string{ansi.Truncate(m.style("1", labels["credentialTitle"].get(m.lang)), width, "…")}
			}
			for _, line := range lines {
				rows = append(rows, m.style("1;36", line))
			}
			add(warn, m.style("33", labels["credentialExpires"].get(m.lang)))
		}
		switch p.credential.Code {
		case "expired", "not_required":
			add(info, formatEvent(m.lang, p.credential))
		default:
			add(info, labels["credentialRetrieve"].get(m.lang))
			add("", m.style("1", "linksense credential"))
		}
	}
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
		if f.Type == "purge" {
			continue
		}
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
			case "cleanup":
				mark = ok
				if f.Unverified > 0 {
					mark = warn
				}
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
			if m.target.Action == "purge" {
				add(info, m.text("purged"))
			}
			if m.target.Action == "uninstall" {
				add(info, m.text("kept"))
			}
			if installed {
				add(info, m.text("address")+"  linksense address")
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
	indicator := ""
	if m.screen != menu {
		title = m.name(m.target)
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
	if m.screen == chooseData || m.screen == purgeReview {
		return m.removalView(brand, width, height)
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
		return m.homeView(rows, width, height)
	}
	if height >= 12 {
		rows = append(rows, "")
	}
	if m.target.Action == "install" && !(m.screen == result && height < 8 && m.progress.credential.Code == "pending") {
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
	var footer, buttons string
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
	avail := height - len(rows) - 1
	if buttons != "" {
		avail--
	}
	body := m.details(width, avail)
	if m.screen == confirm && m.target.Action == "install" && m.target.PublicURL != "" {
		body = append(strings.Split(ansi.Wrap("  ↗  "+m.target.PublicURL, width, ""), "\n"), body...)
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
