package main

import (
	"strings"
	"testing"

	"github.com/charmbracelet/x/ansi"
)

func TestGroupedHomeKeepsFocusAndShortcutsVisible(t *testing.T) {
	for _, lang := range languages {
		m := newUI(t.Context(), lang, request{}, nil)
		m.setInstance(event{Type: "overview", Code: "ready", Version: "v0.3.16", Edition: "core", Port: 18081, Address: "http://192.0.2.42:18081"})
		m.health = event{Type: "doctor", Code: "installed"}
		m.metrics = hostMetrics{CPUs: 8, Load1: .54, MemoryTotal: 10 << 30, MemoryAvailable: 8 << 30, DiskTotal: 96 << 30, DiskAvailable: 67 << 30}
		for _, size := range [][2]int{{88, 25}, {80, 24}, {75, 19}, {52, 21}, {30, 12}, {26, 8}} {
			m.width, m.height = size[0], size[1]
			var initialHeight int
			for i := range m.actions {
				m.selection = i
				m.color = true
				view := ansi.Strip(m.View().Content)
				m.color = false
				selectKey := strings.Fields(m.text("menu"))[2]
				if view != m.View().Content || !strings.Contains(view, "›") || !strings.Contains(view, selectKey) || strings.Contains(view, "\033") {
					t.Fatalf("%s %v: %s", lang, size, view)
				}
				rows := strings.Split(view, "\n")
				if len(rows) >= m.height || i > 0 && len(rows) != initialHeight {
					t.Fatalf("jumping or overflowing menu %s %v: %s", lang, size, view)
				}
				initialHeight = len(rows)
				for _, row := range rows {
					if ansi.StringWidth(row) >= m.width {
						t.Fatal(row)
					}
				}
				if m.width >= 80 {
					for _, s := range []string{"│", hostTitle.get(lang), "CPU 8", "192.0.2.42:18081", "Core v0.3.16", "✓"} {
						if !strings.Contains(view, s) {
							t.Fatalf("%s missing %s: %s", lang, s, view)
						}
					}
					if strings.Contains(view, labels["installedOK"].get(lang)) || strings.Contains(view, actionLabel(lang, "uninstall")) {
						t.Fatalf("redundant health or preset retention: %s", view)
					}
				}
			}
		}
	}
}
