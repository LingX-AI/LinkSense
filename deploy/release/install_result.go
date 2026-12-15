package main

import (
	"fmt"
	"strings"

	"github.com/charmbracelet/x/ansi"
)

// Only a completed first installation (including Resume) has setup details.
func (m *managerUI) isInstallResult() bool {
	p := &m.progress
	return m.screen == result && m.exit == 0 && p.finish.Type == "finish" && p.finish.Exit == 0 &&
		oneOf(m.target.Action, "install", "resume") && p.credential.Type == "credential"
}

func (m *managerUI) installResultRows(width, available int) []string {
	p := &m.progress
	indent := "     "
	if width < 40 {
		indent = ""
	}
	heading := func(mark, label string) string {
		prefix := "  " + m.style("1;36", mark) + "  "
		if indent == "" || ansi.StringWidth(prefix+label) > width {
			prefix = ""
		}
		return ansi.Truncate(prefix+m.style("1", label), width, "…")
	}
	// Give copyable values their own lines. Never add spaces to a wrapped URL
	// or credential, even when a terminal is just one cell too narrow.
	value := func(code, s string) []string {
		if ansi.StringWidth(indent+s) <= width {
			return []string{indent + m.style(code, s)}
		}
		lines := strings.Split(ansi.Hardwrap(s, width, true), "\n")
		for i := range lines {
			lines[i] = m.style(code, lines[i])
		}
		return lines
	}
	note := func(s string) []string {
		lines := strings.Split(ansi.Wrap(s, width-len(indent), ""), "\n")
		for i := range lines {
			lines[i] = indent + lines[i]
		}
		return lines
	}

	c := p.credential
	pending := c.Code == "pending" && c.Credential != ""
	mark := "1"
	if oneOf(c.Code, "expired", "not_required") {
		mark = "↗"
	}
	openLabel := m.text("openInBrowser")
	if ansi.StringWidth(openLabel)+5 > width {
		openLabel = m.text("publicURL")
	}
	open := []string{heading(mark, openLabel)}
	if p.address != "" {
		open = append(open, value("4;36", p.address)...)
	} else {
		open = []string{heading(mark, m.text("address")), indent + m.style("1", "linksense address")}
	}
	var setup, help []string
	switch {
	case pending:
		token := c.Credential
		if p.credentialHidden {
			token = "••••••••••••••••"
		}
		label := labels["credentialTitle"].get(m.lang)
		if ansi.StringWidth(label)+5 > width {
			label = m.text("credentialShort")
		}
		setup = []string{heading("2", label)}
		setup = append(setup, value("1;36", token)...)
		help = note(labels["credentialExpires"].get(m.lang))
		// Show the recovery command only when it won't crowd the setup steps.
		if available-len(open)-len(setup)-len(help) >= 7 {
			again := indent + m.text("retrieveAgain") + "  " + m.style("1", "linksense credential")
			if ansi.StringWidth(again) <= width {
				help = append(help, "", again)
			} else {
				help = append(help, "", indent+m.text("retrieveAgain"), indent+m.style("1", "linksense credential"))
			}
		}
	case oneOf(c.Code, "expired", "not_required"):
		setup = note(formatEvent(m.lang, c))
	default:
		setup = note(labels["credentialRetrieve"].get(m.lang))
		if indent != "" {
			setup[0] = "  " + m.style("1;36", "2") + "  " + strings.TrimPrefix(setup[0], indent)
		}
		setup = append(setup, indent+m.style("1", "linksense credential"))
	}

	// Reserve page one for the two values. On the shortest terminals the
	// credential must stay together, even if the address needs a second page.
	if len(open)+len(setup) > available {
		if pending {
			setup[0] = m.style("1", m.text("credentialShort"))
		}
		if len(open)-1+len(setup) <= available {
			open = open[1:]
		} else if pending {
			rows := append(setup, make([]string, max(0, available-len(setup)))...)
			return append(append(rows, open...), help...)
		}
	}
	var rows []string
	edition, version, port := m.target.Edition, m.target.Version, m.target.Port
	if m.target.Action == "resume" {
		edition, version, port = m.instance.Edition, m.instance.Version, m.instance.Port
	}
	spare := available - len(open) - len(setup) - len(help)
	if spare >= 1 && edition != "" {
		name := "Core"
		if edition == "full" {
			name = "Full"
		}
		meta := strings.TrimSpace(name + " " + version)
		if port != 0 {
			meta += fmt.Sprintf("  ·  TCP %d", port)
		}
		rows = append(rows, ansi.Truncate("  "+meta, width, "…"))
		if spare >= 3 {
			rows = append(rows, "  "+m.style("2", strings.Repeat("─", width-2)))
		}
		if spare >= 5 {
			rows = append(rows, "")
		}
	}
	rows = append(rows, open...)
	if spare >= 2 {
		rows = append(rows, "")
	}
	rows = append(rows, setup...)
	return append(rows, help...)
}
