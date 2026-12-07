//go:build darwin

package main

// Native MyGo picker for one computer-control target.
//
// The picker is a MyGo native-UI sheet, not the shared WebView page. It shows
// only sanitized, bounded application names and window titles from the signed
// driver's inventory. The selected four-part window identity stays in this
// process; the page, server, model and diagnostics never see it. An explicit
// row choice plus the confirm button (or Return on a focused
// list) is required, the window must still have focus, and closing, Escape or
// Cancel reports a cancellation.

import (
	"context"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

type computerPickerOption struct {
	Label  string
	Target computerSelectedTarget
}

type computerPickerCandidate struct {
	AppName string
	Title   string
	Target  computerSelectedTarget
}

func computerPickerOptions(candidates []computerPickerCandidate) []computerPickerOption {
	options := make([]computerPickerOption, 0, len(candidates))
	for _, candidate := range candidates {
		label := computerDisplayLabel(candidate.AppName, candidate.Title)
		if label != "" {
			options = append(options, computerPickerOption{Label: label, Target: candidate.Target})
		}
	}
	return options
}

func computerDisplayLabel(appName, title string) string {
	app := sanitizeComputerDisplayText(appName, 120)
	title = sanitizeComputerDisplayText(title, 200)
	switch {
	case app != "" && title != "":
		return app + " — " + title
	case app != "":
		return app
	default:
		return title
	}
}

func sanitizeComputerDisplayText(value string, maxUnits int) string {
	if maxUnits <= 0 || !utf8.ValidString(value) {
		return ""
	}
	var builder strings.Builder
	units, lastSpace := 0, true
	for _, char := range value {
		if unicode.IsControl(char) || char == '‪' || char == '‫' || char == '‬' ||
			char == '‭' || char == '‮' || char == '⁦' || char == '⁧' ||
			char == '⁨' || char == '⁩' || char == '‎' || char == '‏' {
			char = ' '
		}
		if unicode.IsSpace(char) {
			if lastSpace {
				continue
			}
			char, lastSpace = ' ', true
		} else {
			lastSpace = false
		}
		width := 1
		if char > 0xFFFF {
			width = 2
		}
		if units+width > maxUnits {
			break
		}
		builder.WriteRune(char)
		units += width
	}
	return strings.TrimSpace(builder.String())
}

type computerPickerOutcome struct {
	target   computerSelectedTarget
	selected bool
}

type computerPickerModel struct {
	tx      locales.Messages
	options []computerPickerOption
	list    ui.ListState
	chosen  int
	focused func() bool
	done    chan computerPickerOutcome
	once    sync.Once
}

func (model *computerPickerModel) finish(outcome computerPickerOutcome) {
	model.once.Do(func() { model.done <- outcome })
}

func (model *computerPickerModel) cancel() {
	model.finish(computerPickerOutcome{})
}

func (model *computerPickerModel) confirm() {
	// Focus is part of the gesture: a click delivered to an inactive window or
	// an automated selection after focus moved elsewhere chooses nothing.
	if model.focused == nil || !model.focused() {
		return
	}
	if model.chosen < 0 || model.chosen >= len(model.options) {
		return
	}
	target := model.options[model.chosen].Target
	if target.validate() != nil {
		return
	}
	model.finish(computerPickerOutcome{target: target, selected: true})
}

func (model *computerPickerModel) view(c *ui.Context) {
	c.OnWindowShortcut(0, ui.KeyEscape, model.cancel)
	ui.Column(c).Fill().Padding(20).Gap(12).Children(func() {
		ui.Text(c, model.tx.ComputerPickerTitle()).FontSize(18).Bold()
		ui.Text(c, model.tx.ComputerPickerHint()).FontSize(12).TextColor(c.Theme().TextMuted)
		if len(model.options) == 0 {
			ui.Text(c, model.tx.ComputerPickerEmpty()).Grow(1)
		} else {
			list := ui.List(c, &model.list, len(model.options), func(index int) {
				ui.Text(c, model.options[index].Label).Padding(8)
			}).Grow(1)
			if list.Submitted() {
				model.confirm()
			}
		}
		ui.Row(c).Gap(8).Justify(ui.End).Children(func() {
			ui.Button(c, model.tx.ComputerPickerCancel()).OnClick(model.cancel)
			confirm := ui.PrimaryButton(c, model.tx.ComputerPickerConfirm()).
				Disabled(len(model.options) == 0 || model.chosen < 0)
			confirm.OnClick(model.confirm)
		})
	})
}

func showComputerTargetPicker(ctx context.Context, parent *mygo.Window, options []computerPickerOption) (computerSelectedTarget, error) {
	if err := ctx.Err(); err != nil {
		return computerSelectedTarget{}, err
	}
	tx := locales.In(mygo.App.Locale())
	model := &computerPickerModel{
		tx: tx, options: options, chosen: -1, done: make(chan computerPickerOutcome, 1),
	}
	model.list.Selected = &model.chosen
	model.list.Label = func(index int) string {
		if index < 0 || index >= len(model.options) {
			return ""
		}
		return model.options[index].Label
	}
	windowOptions := mygo.WindowOptions{
		Title: tx.ComputerPickerTitle(), Width: 620, Height: 500, MinWidth: 460, MinHeight: 320,
		Content: ui.View(model.view),
	}
	if parent != nil {
		windowOptions.Parent = parent
		windowOptions.Modal = true
	}
	var window *mygo.Window
	mygo.App.WhenReady(func() {
		if ctx.Err() != nil {
			return
		}
		window = mygo.NewWindow(windowOptions)
		model.focused = window.IsFocused
		window.OnClose(func(*mygo.CloseEvent) { model.cancel() })
		window.Show()
		window.Focus()
	})
	// A cancellation during application shutdown cannot wait on the main
	// thread while that thread waits for the native executor to finish.
	defer mygo.App.WhenReady(func() {
		if window != nil && !window.IsDestroyed() {
			window.Close()
		}
	})
	select {
	case outcome := <-model.done:
		if !outcome.selected {
			return computerSelectedTarget{}, errComputerPickerCanceled
		}
		return outcome.target, nil
	case <-ctx.Done():
		model.cancel()
		return computerSelectedTarget{}, ctx.Err()
	}
}
