//go:build darwin

package main

import (
	"testing"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo/ui"
)

func newPickerTestModel(tx locales.Messages, options []computerPickerOption) *computerPickerModel {
	return &computerPickerModel{
		tx: tx, options: options, chosen: ui.NewSignal(-1), done: make(chan computerPickerOutcome, 1),
	}
}

func pickerOutcome(model *computerPickerModel) (computerPickerOutcome, bool) {
	select {
	case outcome := <-model.done:
		return outcome, true
	default:
		return computerPickerOutcome{}, false
	}
}

func TestComputerPickerRequiresFocusSelectionAndExplicitConfirm(t *testing.T) {
	target := computerSelectedTarget{BundleID: "com.example.editor", WindowID: "42", PID: 7, ProcessInstance: "instance"}
	model := newPickerTestModel(locales.In("en-US"), []computerPickerOption{{Label: "Editor — Untitled", Target: target}})
	focused := false
	model.focused = func() bool { return focused }
	tester := ui.NewTester(model.view, 620, 500)
	t.Cleanup(tester.Close)
	tx := locales.In("en-US")

	// Confirm with no row chosen does nothing.
	if err := tester.Click(tx.ComputerPickerConfirm()); err != nil {
		t.Fatal(err)
	}
	if _, ok := pickerOutcome(model); ok {
		t.Fatal("confirm without a selection produced an outcome")
	}
	// Choosing a row still needs focus.
	if err := tester.Click("Editor — Untitled"); err != nil {
		t.Fatal(err)
	}
	if model.chosen.Peek() != 0 {
		t.Fatalf("the row was not chosen: %d", model.chosen.Peek())
	}
	if err := tester.Click(tx.ComputerPickerConfirm()); err != nil {
		t.Fatal(err)
	}
	if _, ok := pickerOutcome(model); ok {
		t.Fatal("an unfocused picker accepted a selection")
	}
	// With focus, the same explicit confirm produces the exact target.
	focused = true
	if err := tester.Click(tx.ComputerPickerConfirm()); err != nil {
		t.Fatal(err)
	}
	outcome, ok := pickerOutcome(model)
	if !ok || !outcome.selected || outcome.target != target {
		t.Fatalf("confirm produced %+v", outcome)
	}
}

func TestComputerPickerCancelAndEmptyInventory(t *testing.T) {
	model := newPickerTestModel(locales.In("en-US"), nil)
	model.focused = func() bool { return true }
	tester := ui.NewTester(model.view, 620, 500)
	t.Cleanup(tester.Close)
	tx := locales.In("en-US")
	if err := tester.Click(tx.ComputerPickerCancel()); err != nil {
		t.Fatal(err)
	}
	outcome, ok := pickerOutcome(model)
	if !ok || outcome.selected {
		t.Fatalf("cancel produced %+v", outcome)
	}

	// A second close/cancel is idempotent.
	model.cancel()
	if _, ok := pickerOutcome(model); ok {
		t.Fatal("the picker reported two outcomes")
	}
}

func TestComputerPickerRowsAreUniqueAndBounded(t *testing.T) {
	options := computerPickerOptions([]computerPickerCandidate{
		{AppName: "Editor", Title: "One", Target: computerSelectedTarget{BundleID: "a", WindowID: "1", PID: 1, ProcessInstance: "i"}},
		{AppName: "Editor", Title: "Two", Target: computerSelectedTarget{BundleID: "b", WindowID: "2", PID: 2, ProcessInstance: "i"}},
	})
	model := newPickerTestModel(locales.In("en-US"), options)
	model.focused = func() bool { return true }
	tester := ui.NewTester(model.view, 620, 500)
	t.Cleanup(tester.Close)
	row, ok := tester.Find(options[1].Label)
	if !ok {
		t.Fatal("the second row was not shown")
	}
	tester.ClickCount(row.Center(), 2)
	if model.chosen.Peek() != 1 {
		t.Fatalf("the second row was not chosen: %d", model.chosen.Peek())
	}
	if _, ok := pickerOutcome(model); ok {
		t.Fatal("a double click confirmed the selection")
	}
	tester.Key(0, ui.KeyEnter)
	outcome, ok := pickerOutcome(model)
	if !ok || outcome.target.BundleID != "b" {
		t.Fatalf("confirm chose %+v", outcome)
	}
	if _, ok := pickerOutcome(model); ok {
		t.Fatal("the picker reported two outcomes")
	}
}
