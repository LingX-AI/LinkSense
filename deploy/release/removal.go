package main

import (
	"fmt"
	"strings"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

type removalState struct {
	erase, invalid bool
	scope          purgeScope
	typed          string
	page           int
}

func (m *managerUI) removalKey(k string) tea.Cmd {
	s := &m.removal
	if m.screen == chooseData {
		switch k {
		case "down", "right", "j", "end":
			s.erase = true
		case "up", "left", "k", "home":
			s.erase = false
		case "tab", "shift+tab":
			s.erase = !s.erase
		case "enter":
			if s.erase {
				return m.choose(request{Action: "check-purge"})
			}
			return m.choose(request{Action: "uninstall"})
		}
		return nil
	}
	// Do not allow the review to be bypassed on a short terminal.
	_, _, last := m.scopePage(min(88, m.width-1), m.height-1)
	switch k {
	case "pgdown", "down", "right":
		s.page = min(last, s.page+1)
		return nil
	case "pgup", "up", "left":
		s.page = max(0, min(last, s.page)-1)
		s.typed = ""
		return nil
	}
	if s.page < last {
		return nil
	}
	switch k {
	case "enter":
		if s.typed == "purge" && !s.invalid {
			return m.start(request{Action: "purge", PurgeDigest: s.scope.Digest, Confirmation: s.typed})
		}
		s.typed, s.invalid = "", true
	case "ctrl+u":
		s.typed, s.invalid = "", false
	case "backspace":
		if len(s.typed) > 0 {
			s.typed = s.typed[:len(s.typed)-1]
		}
		s.invalid = false
	default:
		// Never drop a bad character and silently turn a longer word into consent.
		if len(k) != 1 || k[0] < '!' || k[0] > '~' || len(s.typed) >= 12 {
			s.typed, s.invalid = "?", true
		} else {
			s.typed += k
			s.invalid = false
		}
	}
	return nil
}

// Keep complete Docker names together when filling each line.
func resourceNames(names string, width int) []string {
	var rows []string
	line := ""
	for _, name := range strings.Fields(names) {
		if line != "" && len(line)+2+len(name) > width {
			rows = append(rows, line)
			line = ""
		}
		if line != "" {
			line += "  "
		}
		line += name
	}
	return append(rows, line)
}

func (m *managerUI) scopePage(width, height int) ([]string, int, int) {
	s := m.removal
	space := width - 2
	body := strings.Split(ansi.Wrap(m.text("removeRuntime"), space, ""), "\n")
	for _, group := range []struct{ key, value string }{
		{"folder", s.scope.Directory}, {"volumes", s.scope.Volumes}, {"networks", s.scope.Networks},
	} {
		if height >= 17 {
			body = append(body, "")
		}
		body = append(body, m.style("1;36", m.text(group.key)))
		for _, row := range resourceNames(group.value, space) {
			body = append(body, strings.Split(ansi.Hardwrap(row, space, true), "\n")...)
		}
	}
	size := height - 4
	if height >= 15 {
		size -= 2
	}
	last := (len(body) - 1) / size
	page := min(s.page, last)
	return body[page*size : min((page+1)*size, len(body))], page, last
}

func (m *managerUI) removalView(brand string, width, height int) tea.View {
	s := m.removal
	title := m.name(m.target)
	rows := []string{brand + "  " + m.style("1", title)}
	var cursor *tea.Cursor
	keys := m.text("dataKeys")
	if m.screen == chooseData {
		if height >= 11 {
			rows = append(rows, "")
		}
		rows = append(rows, m.style("1;36", "  ◆ ")+m.style("1", m.text("dataQuestion")))
		if height >= 15 {
			rows = append(rows, "")
		}
		rows = append(rows, m.choice(m.text("keepData"), !s.erase), m.choice(m.text("deleteData"), s.erase))
		if height >= 11 {
			rows = append(rows, "")
		}
		hint := m.text("keepHint")
		if s.erase {
			hint = m.text("deleteHint")
		}
		for _, text := range []string{hint, m.text("removeRuntime")} {
			for _, line := range strings.Split(ansi.Wrap(text, width-2, ""), "\n") {
				if len(rows) >= height-1 {
					break
				}
				if text == hint && s.erase {
					line = m.style("33", line)
				}
				rows = append(rows, "  "+line)
			}
		}
		if len(rows) < height-1 {
			rows = append(rows, "")
		}
	} else {
		body, page, last := m.scopePage(width, height)
		rows = append(rows, m.style("1;31", "! "+m.text("permanent")))
		if height >= 15 {
			rows = append(rows, "")
		}
		for _, row := range body {
			rows = append(rows, "  "+row)
		}
		if height >= 15 {
			rows = append(rows, "")
		}
		keys = m.text("purgeMore")
		if page == last {
			prompt := m.text("purgeType")
			if s.invalid {
				prompt = m.style("1;31", "! "+prompt)
			}
			if ansi.StringWidth(prompt)+len(s.typed)+4 > width {
				prompt = "purge"
			}
			line := prompt + "  › " + s.typed
			cursor = tea.NewCursor(ansi.StringWidth(line), len(rows))
			rows = append(rows, line)
			keys = m.text("purgeKeys")
		}
		if last > 0 {
			keys = fmt.Sprintf("Pg↑↓ %d/%d  ", page+1, last+1) + keys
		}
	}
	rows = append(rows, m.shortcuts(keys, width))
	for i, line := range rows {
		rows[i] = ansi.Truncate(line, width, "…")
	}
	view := tea.NewView(strings.Join(rows, "\n"))
	view.Cursor = cursor
	return view
}
