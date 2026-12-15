package main

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

// A draft belongs to one fresh install. Escape leaves the last preview intact.
type installSettings struct {
	edition       string
	values        [2]string
	field, cursor int
	issue         string
}

func (m *managerUI) canEditInstall() bool {
	if m.instance.Code != "fresh" {
		return false
	}
	switch m.screen {
	case menu:
		return m.actions[m.selection].Action == "install"
	case confirm:
		return m.target.Action == "install"
	case result:
		return m.exit != 0 && (m.target.Action == "plan" || m.target.Action == "install" && m.setupProblem() == "port")
	}
	return false
}

func (m *managerUI) editInstall() {
	s := &installSettings{edition: m.target.Edition}
	if m.screen == menu {
		s.edition = m.actions[m.selection].Edition
	}
	if m.initial.Port > 0 {
		s.values[0] = strconv.Itoa(m.initial.Port)
	}
	s.cursor = len(s.values[0])
	s.values[1] = m.initial.PublicURL
	m.settings = s
}

// Both fields use the shell's ASCII alphabet. Reject a whole paste instead
// of removing unsupported characters and submitting a different destination.
var fieldInput = [...]*regexp.Regexp{
	regexp.MustCompile(`^[0-9]{1,5}$`), regexp.MustCompile(`^[A-Za-z0-9:/.[\]-]{1,280}$`),
}

func (s *installSettings) insert(text string, paste bool) {
	v := s.values[s.field]
	invalid := [2]string{"badPort", "badOrigin"}[s.field]
	if len(text)+len(v) > 280 {
		s.issue = invalid
		return
	}
	value := v[:s.cursor] + text + v[s.cursor:]
	valid := fieldInput[s.field].MatchString(value)
	if valid && paste {
		if s.field == 0 {
			_, valid = installPort(value)
		} else {
			_, valid = installOrigin(value)
		}
	}
	if !valid {
		s.issue = invalid
		return
	}
	s.values[s.field], s.cursor, s.issue = value, s.cursor+len(text), ""
}

func (m *managerUI) settingsKey(key string) tea.Cmd {
	s := m.settings
	if key == "esc" {
		m.settings = nil
		return nil
	}
	if m.width < 26 || m.height < 8 {
		return nil
	}
	v := s.values[s.field]
	switch key {
	case "tab", "shift+tab", "up", "down":
		s.field = 1 - s.field
		s.cursor = len(s.values[s.field])
	case "ctrl+u":
		s.values[s.field], s.cursor, s.issue = "", 0, ""
	case "left":
		s.cursor = max(0, s.cursor-1)
	case "right":
		s.cursor = min(len(v), s.cursor+1)
	case "home", "ctrl+a":
		s.cursor = 0
	case "end", "ctrl+e":
		s.cursor = len(v)
	case "backspace", "ctrl+h":
		if s.cursor > 0 {
			s.values[s.field], s.cursor, s.issue = v[:s.cursor-1]+v[s.cursor:], s.cursor-1, ""
		}
	case "delete":
		if s.cursor < len(v) {
			s.values[s.field], s.issue = v[:s.cursor]+v[s.cursor+1:], ""
		}
	case "enter":
		if s.issue != "" {
			return nil
		}
		port, ok := installPort(s.values[0])
		if !ok {
			s.field, s.cursor, s.issue = 0, len(s.values[0]), "badPort"
			return nil
		}
		origin, ok := installOrigin(s.values[1])
		if !ok {
			s.field, s.cursor, s.issue = 1, len(s.values[1]), "badOrigin"
			return nil
		}
		m.initial.Port, m.initial.PublicURL = port, origin
		m.settings = nil
		return m.choose(request{Action: "plan", Edition: s.edition, Version: m.initial.Version, Port: port, PublicURL: origin})
	default:
		if len(key) == 1 {
			s.insert(key, false)
		}
	}
	return nil
}

func (m *managerUI) settingsView(brand string, width, height int) tea.View {
	s := m.settings
	rows := []string{brand + "  " + m.style("1", m.name(request{Action: "install", Edition: s.edition}))}
	if height >= 12 {
		rows = append(rows, "", m.style("1;36", "  ◆  ")+m.text("editSettings"), "")
	}
	var cursor *tea.Cursor
	for i, label := range []string{labels["port"].get(m.lang), m.text("publicURL")} {
		if i == 1 && height >= 16 {
			rows = append(rows, "")
		}
		value := s.values[i]
		mark := "    "
		if i == s.field {
			mark = m.style("1;36", "  › ")
			label = m.style("1;36", label)
		}
		rows = append(rows, mark+label)
		prefix := "    "
		if height >= 12 {
			prefix += "  "
		}
		if i == s.field {
			offset := max(0, s.cursor-(width-len(prefix)-2))
			value = value[offset:]
			cursor = tea.NewCursor(len(prefix)+s.cursor-offset, len(rows))
		}
		if s.values[i] == "" {
			hint := m.text("autoOrigin")
			if i == 0 {
				hint = m.defaultPort(s.values[1])
			}
			value = m.style("2", hint)
		}
		rows = append(rows, prefix+value)
	}
	hint := m.text("portHint")
	if s.field == 1 {
		hint = m.text("originHint")
	}
	if s.issue != "" {
		hint = m.style("1;33", "! "+m.text(s.issue))
	}
	if height >= 12 {
		rows = append(rows, "")
	}
	for _, line := range strings.Split(ansi.Wrap(hint, width-2, ""), "\n") {
		if len(rows) >= height-1 {
			break
		}
		rows = append(rows, "  "+line)
	}
	if len(rows)+3 <= height {
		rows = append(rows, "", "  "+m.shortcuts(m.text("editHelp"), width-2))
	}
	rows = append(rows, "  "+m.shortcuts(m.text("fieldKeys"), width-2))
	for i, line := range rows {
		rows[i] = ansi.Truncate(line, width, "…")
	}
	view := tea.NewView(strings.Join(rows, "\n"))
	view.Cursor = cursor
	return view
}

func (m *managerUI) defaultPort(origin string) string {
	// select_available_port reserves the default when an origin is explicit.
	if origin != "" {
		return "TCP 18081"
	}
	return m.text("autoPort")
}

func (m *managerUI) installSummary() string {
	port := m.defaultPort(m.initial.PublicURL)
	if m.initial.Port != 0 {
		port = fmt.Sprintf("TCP %d", m.initial.Port)
	}
	origin := m.initial.PublicURL
	if origin == "" {
		origin = m.text("autoOrigin")
	}
	summary := port + "  ·  " + origin
	if !m.canEditInstall() {
		return m.style("1", labels["port"].get(m.lang)) + "\n" + summary
	}
	return m.style("1;36", "e") + " " + m.text("editSettings") + "\n" + summary
}
