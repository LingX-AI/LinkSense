package main

import (
	"fmt"
	"strings"
	"time"

	"github.com/charmbracelet/x/ansi"
)

var (
	layerLabel   = translations{"镜像层", "Layer", "Capa", "Camada", "Couche", "レイヤー"}
	layerETA     = translations{"剩余", "ETA", "Faltan", "Restam", "Reste", "残り"}
	resumeBackup = translations{"验证数据库备份", "Verify database backup", "Verificar la copia de seguridad de la base de datos", "Verificar backup do banco de dados", "Vérifier la sauvegarde de la base de données", "データベースのバックアップを検証"}
)

func spinnerFrame(elapsed time.Duration) string {
	frames := []rune("⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏")
	index := int(max(0, elapsed) / (140 * time.Millisecond))
	return string(frames[index%len(frames)])
}

// Stage numbers come from the installer. A resumed operation has no known
// route until the engine has validated its checkpoint.
func (m *managerUI) stepRows(width, height int, now time.Time) []string {
	stage := m.progress.stage
	if m.screen != running || width < 1 || height < 1 ||
		!oneOf(m.target.Action, "install", "upgrade", "repair", "convert", "resume") ||
		(stage.Total != 7 && stage.Total != 9) || stage.Step < 1 || stage.Step > stage.Total {
		return nil
	}

	stageName := func(i int) string {
		key := stageKey(event{Action: m.target.Action, Step: i, Total: stage.Total})
		// Recovery verifies the checkpoint backup and may skip its creation.
		if key == "backup" && m.target.Action == "resume" {
			return resumeBackup.get(m.lang)
		}
		return labels[key].get(m.lang)
	}
	spinner := spinnerFrame(now.Sub(m.started))
	transfer := ""
	if stage.Step <= 4 && height >= 2 && len(m.progress.transfers) > 0 {
		transfer = m.transferRow(width, now)
		height--
	}

	// The diamond locates the active step. Only earlier steps are checked.
	length := max(1, min(width-8, 48))
	if height == 1 {
		length = 5
	}
	done := (stage.Step - 1) * (length - 1) / (stage.Total - 1)
	bar := m.style("1;36", strings.Repeat("━", done)+"◆") + m.style("2", strings.Repeat("─", length-1-done))
	count := fmt.Sprintf("%d/%d", stage.Step, stage.Total)
	header := "  " + m.style("1", count) + "  " + bar
	if height == 1 {
		header = m.style("1;36", spinner+" "+count) + " " + bar + " " + stageName(stage.Step)
	}
	rows := []string{ansi.Truncate(header, width, "…")}
	visible := min(height-1, stage.Total)
	first := max(1, min(stage.Step-visible/2, stage.Total-visible+1))
	for i := first; i < first+visible; i++ {
		title := fmt.Sprintf("%d  %s", i, stageName(i))
		var row string
		switch {
		case i < stage.Step:
			row = m.style("1;32", "✓") + "  " + title
		case i == stage.Step:
			row = m.style("1;36", spinner+"  "+title)
		default:
			row = m.style("2", "○  "+title)
		}
		rows = append(rows, ansi.Truncate("  "+row, width, "…"))
	}
	if transfer != "" {
		rows = append(rows, ansi.Truncate(m.style("36", transfer), width, "…"))
	}
	return rows
}

// The host samples Docker layers about every five seconds. Keep the speed
// and ETA only while the samples are fresh.
func (m *managerUI) transferRow(width int, now time.Time) string {
	transfers := m.progress.transfers
	latest := transfers[len(transfers)-1]
	var speed, eta string
	for i := len(transfers) - 1; i >= 0; i-- {
		e := transfers[i]
		if e.Type != "layer" || e.Bytes <= 0 || e.Size <= e.Bytes {
			continue
		}
		if latest.Type != "layer" {
			latest = e
		}
		age := now.Sub(m.started) - time.Duration(e.Elapsed)*time.Millisecond
		if e.Rate <= 0 || age > 12*time.Second {
			continue
		}
		latest = e
		switch {
		case e.Rate >= 1<<20:
			speed = fmt.Sprintf("%.2f MiB/s", float64(e.Rate)/(1<<20))
		case e.Rate >= 1<<10:
			speed = fmt.Sprintf("%.1f KiB/s", float64(e.Rate)/(1<<10))
		default:
			speed = fmt.Sprintf("%d B/s", e.Rate)
		}
		remaining := 1 + (e.Size-e.Bytes-1)/e.Rate
		eta = fmt.Sprintf("%ds", remaining)
		if remaining >= 60 {
			eta = fmt.Sprintf("%dm%02ds", remaining/60, remaining%60)
		}
		break
	}
	if latest.Type != "layer" {
		return "  " + formatEvent(m.lang, latest)
	}
	label := layerLabel.get(m.lang)
	stats := fmt.Sprintf("%.1f/%.1f MiB", float64(latest.Bytes)/(1<<20), float64(latest.Size)/(1<<20))
	if speed != "" {
		stats += "  " + speed + "  " + layerETA.get(m.lang) + " ~" + eta
	}
	for _, prefix := range []string{"  ↓  " + latest.Image + "  " + label + " " + latest.Layer, "  ↓  " + latest.Image + "  " + label, label} {
		if line := prefix + "  " + stats; ansi.StringWidth(line) <= width {
			return line
		}
	}
	if speed != "" {
		return label + " " + speed + " ~" + eta
	}
	return label + " " + stats
}
