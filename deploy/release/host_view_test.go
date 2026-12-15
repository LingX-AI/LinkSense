package main

import (
	"runtime"
	"strings"
	"testing"

	"github.com/charmbracelet/x/ansi"
)

func TestHostRowsLocalizedAndAligned(t *testing.T) {
	for _, lang := range languages {
		m := newUI(t.Context(), lang, request{}, nil)
		m.metrics = hostMetrics{CPUs: 8, Load1: 1.2, MemoryAvailable: 4 << 30, MemoryTotal: 16 << 30, DiskAvailable: 73 << 30, DiskTotal: 200 << 30}
		for width := 34; width <= 80; width++ {
			m.color = false
			rows := m.hostRows(width)
			if len(rows) != 4 || hostTitle.get(lang) == "" || hostMemory.get(lang) == "" {
				t.Fatalf("%s: incomplete host panel: %q", lang, rows)
			}
			left := []string{hostTitle.get(lang), "CPU 8", hostMemory.get(lang), m.text("rootDisk")}
			right := []string{m.text("freeTotal"), m.text("load") + " 1.20", "4.0 / 16.0 GiB", "73.0 / 200.0 GiB"}
			if runtime.GOOS == "darwin" {
				right[2] = "≈" + right[2]
			}
			m.color = true
			styled := m.hostRows(width)
			for i, row := range rows {
				if !strings.HasPrefix(row, left[i]) || !strings.HasSuffix(row, right[i]) || ansi.StringWidth(row) != width {
					t.Fatalf("%s at %d: misaligned %q", lang, width, row)
				}
				if strings.Contains(row, "\x1b") || ansi.Strip(styled[i]) != row || ansi.StringWidth(styled[i]) != width {
					t.Fatalf("color changed layout: %q versus %q", row, styled[i])
				}
			}
		}
	}
}

func TestHostRowsRepresentAvailableCapacity(t *testing.T) {
	m := newUI(t.Context(), "en-US", request{}, nil)
	m.color = false
	if m.hostRows(45) != nil {
		t.Fatal("empty metrics must not create a panel")
	}
	m.metrics = hostMetrics{CPUs: 4, Load1: -1, MemoryTotal: 16 << 30}
	rows := m.hostRows(45)
	if rows[1] != "CPU 4" || !strings.HasSuffix(rows[3], "—") || strings.ContainsAny(rows[3], "━─≈") {
		t.Fatalf("absent readings misrepresented: %q", rows)
	}
	if !strings.Contains(rows[2], "0.0 / 16.0 GiB") || strings.Contains(rows[2], "━") {
		t.Fatalf("zero free memory misrepresented: %q", rows[2])
	}
	m.metrics.MemoryAvailable = 4 << 30
	m.metrics.DiskAvailable, m.metrics.DiskTotal = 150<<30, 200<<30
	rows = m.hostRows(45)
	start := func(row string) int { return ansi.StringWidth(row[:strings.IndexAny(row, "━─")]) }
	if !strings.Contains(rows[2], "━") || !strings.Contains(rows[3], "━") || start(rows[2]) != start(rows[3]) ||
		strings.Count(rows[2], "━") >= strings.Count(rows[3], "━") || strings.Count(rows[2], "─") <= strings.Count(rows[3], "─") {
		t.Fatalf("bars must align and encode free space: %q", rows)
	}
	m.metrics.DiskAvailable, m.metrics.DiskTotal = 1234<<30, 4567<<30
	m.lang = "es-ES"
	if disk := m.hostRows(34)[3]; ansi.StringWidth(disk) > 34 || strings.ContainsAny(disk, "━─") || !strings.HasSuffix(disk, "1234.0/4567.0 GiB") {
		t.Fatalf("preserve values before bars on narrow terminals: %s", disk)
	}
}
