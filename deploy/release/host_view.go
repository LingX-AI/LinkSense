package main

import (
	"fmt"
	"math"
	"runtime"
	"strings"

	"github.com/charmbracelet/x/ansi"
)

var hostTitle = translations{"主机资源", "Host resources", "Recursos del equipo", "Recursos do sistema", "Ressources système", "ホストリソース"}
var hostMemory = translations{"内存", "Memory", "Memoria", "Memória", "Mémoire", "メモリ"}

func (m *managerUI) hostRows(width int) []string {
	h := m.metrics
	if h.CPUs == 0 {
		return nil
	}
	line := func(left, right string) string {
		if right == "" {
			return ansi.Truncate(left, width, "…")
		}
		room := width - ansi.StringWidth(right)
		if room < 2 {
			return ansi.Truncate(right, width, "…")
		}
		left = ansi.Truncate(left, room-1, "…")
		return left + strings.Repeat(" ", room-ansi.StringWidth(left)) + right
	}
	load := ""
	if h.Load1 >= 0 {
		load = fmt.Sprintf("%s %.2f", m.text("load"), h.Load1)
	}
	rows := []string{
		line(m.style("1;36", hostTitle.get(m.lang)), m.style("2", m.text("freeTotal"))),
		line(fmt.Sprintf("CPU %d", h.CPUs), load),
	}

	// Both bars share a column and scale. Drop them before shortening values.
	space := [...]struct {
		label, value string
		free, total  uint64
	}{
		{hostMemory.get(m.lang), "—", h.MemoryAvailable, h.MemoryTotal},
		{m.text("rootDisk"), "—", h.DiskAvailable, h.DiskTotal},
	}
	labelWidth, valueWidth := 0, 0
	for i := range space {
		s := &space[i]
		if s.total > 0 && s.free <= s.total {
			s.value = fmt.Sprintf("%.1f / %.1f GiB", float64(s.free)/(1<<30), float64(s.total)/(1<<30))
			if i == 0 && runtime.GOOS == "darwin" {
				s.value = "≈" + s.value
			}
			if ansi.StringWidth(s.label+s.value) >= width {
				s.value = strings.Replace(s.value, " / ", "/", 1)
			}
		}
		labelWidth = max(labelWidth, ansi.StringWidth(s.label))
		valueWidth = max(valueWidth, ansi.StringWidth(s.value))
	}
	length := min(20, width-labelWidth-valueWidth-4)
	for _, s := range space {
		if length >= 6 && s.total > 0 && s.free <= s.total {
			n := int(math.Round(float64(length) * float64(s.free) / float64(s.total)))
			s.label += strings.Repeat(" ", labelWidth+2-ansi.StringWidth(s.label))
			s.label += m.style("36", strings.Repeat("━", n)) + m.style("2", strings.Repeat("─", length-n))
		}
		rows = append(rows, line(s.label, s.value))
	}
	return rows
}
