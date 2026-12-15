package main

import (
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/x/ansi"
)

func TestStepRowsShowEveryStageAndOnlyTickCurrentWork(t *testing.T) {
	for _, tc := range []struct {
		action string
		total  int
	}{
		{"install", 7}, {"upgrade", 9}, {"repair", 7}, {"convert", 9}, {"resume", 7}, {"resume", 9},
	} {
		for _, lang := range languages {
			m := newUI(t.Context(), lang, request{}, nil)
			m.started, m.screen, m.target.Action = time.Unix(100, 0), running, tc.action
			m.progress.record(event{Type: "stage", Action: tc.action, Step: 4, Total: tc.total})
			rows := m.stepRows(79, 13, m.started)
			if len(rows) != tc.total+1 || !strings.Contains(ansi.Strip(rows[0]), "4/") || !strings.Contains(rows[0], "━") || !strings.Contains(rows[0], "─") {
				t.Fatalf("%s %s: incomplete stage tracker: %q", lang, tc.action, rows)
			}
			tick := m.stepRows(79, 13, m.started.Add(140*time.Millisecond))
			for i, row := range rows {
				if (row != tick[i]) != (i == 4) {
					t.Fatalf("unexpected change on row %d: %s", i, row)
				}
				if i == 0 {
					continue
				}
				key := stageKey(event{Step: i, Total: tc.total, Action: tc.action})
				label := labels[key].get(lang)
				if key == "backup" && tc.action == "resume" {
					label = resumeBackup.get(lang)
					if label == "" || strings.Contains(row, labels[key].get(lang)) {
						t.Errorf("resume should not promise a new backup: %s", row)
					}
				}
				if !strings.Contains(ansi.Strip(row), label) || strings.Contains(row, "✓") != (i < 4) {
					t.Fatalf("%s %s: stage %d mislabeled or prematurely complete: %q", lang, tc.action, i, row)
				}
			}
		}
	}
}

func TestStepRowsScopeAndSmallTerminals(t *testing.T) {
	m := newUI(t.Context(), "en-US", request{}, nil)
	m.started, m.screen, m.target.Action = time.Unix(100, 0), running, "upgrade"
	if len(m.stepRows(79, 13, m.started)) != 0 {
		t.Fatal("no stage event yet")
	}
	m.progress.record(event{Type: "stage", Step: 9, Total: 9})
	for _, action := range []string{"plan", "check-convert", "doctor", "status", "network", "uninstall", "start"} {
		m.target.Action = action
		if len(m.stepRows(79, 13, m.started)) != 0 {
			t.Fatalf("unexpected steps for %s", action)
		}
	}
	m.target.Action = "upgrade"
	for _, screen := range []uiScreen{menu, confirm, result} {
		m.screen = screen
		if len(m.stepRows(79, 13, m.started)) != 0 {
			t.Fatalf("unexpected steps on screen %d", screen)
		}
	}
	m.screen = running
	for _, lang := range languages {
		m.lang = lang
		for _, color := range []bool{true, false} {
			m.color = color
			m.progress.record(event{Type: "layer", Image: "LINKSENSE_MIGRATE", Layer: "bce0ce44dfed", Bytes: 1 << 20, Size: 28 << 20, Rate: 1 << 20})
			for _, step := range []int{1, 4, 9} {
				m.progress.stage.Step = step
				for _, size := range [][2]int{{25, 1}, {25, 2}, {33, 4}, {61, 7}, {79, 13}} {
					width, height := size[0], size[1]
					rows := m.stepRows(width, height, m.started)
					if len(rows) > height {
						t.Fatalf("over height: %v", rows)
					}
					for _, row := range rows {
						if ansi.StringWidth(row) > width || !color && strings.Contains(row, "\x1b") {
							t.Fatalf("width or color: %q", row)
						}
					}
					s := ansi.Strip(strings.Join(rows, "\n"))
					active := labels[stageKey(m.progress.stage)].get(lang)
					first := string([]rune(active)[:3])
					if !strings.Contains(s, first) || (step < 9) != strings.Contains(rows[0], "─") {
						t.Fatalf("current step or remaining progress lost at %v: %s", size, s)
					}
					if step == 9 && strings.Contains(s, "MiB/s") {
						t.Fatalf("old transfer shown while saving: %s", s)
					}
				}
			}
		}
	}
}

func TestStepRowsUseOnlyMeasuredRatesAndLayerETA(t *testing.T) {
	m := newUI(t.Context(), "en-US", request{}, nil)
	m.started, m.screen, m.target.Action = time.Unix(100, 0), running, "install"
	m.progress.record(event{Type: "stage", Step: 3, Total: 7})
	sample := event{Type: "layer", Image: "POSTGRES", Layer: "ab12cd340def", Bytes: 4 << 20, Size: 17 << 20, Elapsed: 1000}
	text := func(seconds, width int) string {
		return ansi.Strip(strings.Join(m.stepRows(width, 13, m.started.Add(time.Duration(seconds)*time.Second)), "\n"))
	}
	m.progress.record(sample)
	if s := text(1, 79); !strings.Contains(s, "POSTGRES") || strings.Contains(s, "ETA") || strings.Contains(s, "MiB/s") {
		t.Fatalf("unmeasured transfer: %s", s)
	}
	sample.Rate = 2 << 20
	m.progress.record(sample)
	m.progress.record(event{Type: "pull", Image: "BUSYBOX", Source: "mirror"})
	if s := text(3, 79); !strings.Contains(s, "POSTGRES") || !strings.Contains(s, "Layer") || !strings.Contains(s, "MiB/s") || !strings.Contains(s, "ETA") || !strings.Contains(s, "7s") {
		t.Fatalf("missing real per-layer progress or rounded-down ETA: %s", s)
	}
	if s := text(3, 25); !strings.Contains(s, "MiB/s") || !strings.Contains(s, "7s") {
		t.Fatalf("compact transfer: %s", s)
	}
	if s := text(15, 79); strings.Contains(s, "MiB/s") || strings.Contains(s, "ETA") {
		t.Fatalf("stale speed: %s", s)
	}
	sample.Rate = 128 << 10
	m.progress.record(sample)
	if s := text(4, 79); !strings.Contains(s, "128.0 KiB/s") || !strings.Contains(s, "1m44s") {
		t.Fatal(s)
	}
	sample.Bytes = sample.Size
	m.progress.record(sample)
	if s := text(4, 79); strings.Contains(s, "KiB/s") || strings.Contains(s, "ETA") {
		t.Fatalf("ETA for complete layer: %s", s)
	}
	m.progress.record(event{Type: "image", Image: "POSTGRES", Source: "origin"})
	if s := text(4, 79); strings.Contains(s, "MiB/s") || strings.Contains(s, "ETA") {
		t.Fatalf("stale completed speed: %s", s)
	}
}
