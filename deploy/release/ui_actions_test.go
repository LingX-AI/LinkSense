package main

import (
	"slices"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func TestUIEveryMenuActionFromSelectionToResult(t *testing.T) {
	initial := request{Version: "v1.2.3", Port: 18901}
	digest := strings.Repeat("b", 64)
	install := func(edition string) []request {
		return []request{
			{Action: "plan", Edition: edition, Version: initial.Version, Port: initial.Port},
			{Action: "install", Edition: edition, Version: initial.Version, Port: initial.Port, Manifest: digest},
		}
	}
	convert := func(edition string) []request {
		return []request{
			{Action: "check-convert", Edition: edition},
			{Action: "convert", Edition: edition, Version: "v1.2.2", Manifest: digest},
		}
	}
	// An explicit inventory keeps new entries (including any destructive option)
	// from silently inheriting another action's approvals or CLI overrides.
	flows := [][]request{
		install("core"), install("full"),
		{{Action: "status"}}, {{Action: "doctor"}}, {{Action: "network", Version: initial.Version}}, {{Action: "diagnose"}},
		{{Action: "resume"}}, {{Action: "start"}}, {{Action: "stop"}}, {{Action: "repair"}}, {{Action: "upgrade", Version: initial.Version}},
		convert("full"), convert("core"), {{Action: "uninstall"}},
	}
	examples := map[request]event{}
	for _, state := range []event{{Code: "fresh"}, {Code: "pending", Edition: "core"}, {Code: "ready", Edition: "full"}, {Code: "stopped", Edition: "core"}} {
		for _, action := range actionsFor(state) {
			examples[action] = state
		}
	}
	if len(examples) != len(flows) {
		t.Fatalf("tested %d of %d menu entries", len(flows), len(examples))
	}
	for _, flow := range flows {
		last := flow[len(flow)-1]
		t.Run(strings.TrimSpace(last.Action+" "+last.Edition), func(t *testing.T) {
			var calls []request
			var replies [][]event
			marker := labels["done"].get("en-US")
			for _, r := range flow {
				var facts []event
				switch r.Action {
				case "plan", "check-convert":
					facts = append(facts, event{Type: "release", Version: last.Version, Manifest: digest})
					if r.Action == "plan" {
						facts = append(facts, event{Type: "port", Port: initial.Port})
					}
				case "status":
					marker = labels["ready"].get("en-US")
					facts = append(facts, event{Type: "status", Code: "ready", Version: "v1.2.2", Edition: "core", Port: 18081})
				case "doctor":
					marker = "Docker"
					facts = append(facts, event{Type: "doctor", Code: "host"})
				case "network":
					marker = labels["terminal"].get("en-US")
					facts = append(facts, event{Type: "network", Code: "terminal", Source: "pass"})
				case "diagnose":
					marker = "linksense-diagnostics-20261215T010203Z-42.tar.gz"
					facts = append(facts, event{Type: "archive", Archive: "/test/diagnostics/" + marker})
				}
				replies = append(replies, append(facts, event{Type: "finish"}))
			}
			m := newUI(t.Context(), "en-US", initial, uiScript(&calls, replies...))
			action := request{Action: flow[0].Action, Edition: flow[0].Edition}
			if action.Action == "plan" {
				action.Action = "install"
			}
			m.setInstance(examples[action])
			row := slices.Index(m.actions, action)
			if row < 0 {
				t.Fatalf("missing menu entry %+v", action)
			}
			press := func(key rune) { uiDrain(t, m, uiKey(m, key)) }
			for range row {
				press(tea.KeyDown)
			}
			press(tea.KeyEnter)
			if action.Action == "uninstall" {
				if len(calls) != 0 || !strings.Contains(m.View().Content, "Keep data") {
					t.Fatal("expected the keep or delete choice before approval")
				}
				press(tea.KeyEnter)
			}
			for step, r := range flow {
				if r.Action != "plan" && r.Action != "status" && r.Action != "doctor" {
					if m.screen != confirm || m.approve != (r.Action == "install") || len(calls) != step {
						t.Fatalf("unsafe confirmation for %s: %+v", r.Action, calls)
					}
					press(tea.KeyRight)
					press(tea.KeyEnter)
				}
				if !slices.Equal(calls, flow[:step+1]) {
					t.Fatalf("got %+v, want %+v", calls, flow[:step+1])
				}
			}
			if view := ansi.Strip(m.View().Content); m.screen != result || m.exit != 0 || !strings.Contains(view, marker) {
				t.Fatalf("missing result %q in %s", marker, view)
			}
			press(tea.KeyEnter)
			press(tea.KeyHome)
			press(tea.KeyDown)
			if m.screen != menu || m.selection != 1 || !slices.Equal(calls, flow) {
				t.Fatal("returning to the menu did not restore navigation or repeated an operation")
			}
		})
	}
}
