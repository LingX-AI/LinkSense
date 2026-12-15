package main

import (
	"context"
	"fmt"
	"os"
	"slices"
	"time"

	tea "charm.land/bubbletea/v2"
)

type uiScreen int

const (
	menu uiScreen = iota
	confirm
	running
	result
)

// A conversion is only offered after its check. Never expose a purge action.
var menuActions = []request{
	{Action: "install", Edition: "core"}, {Action: "install", Edition: "full"},
	{Action: "status"}, {Action: "doctor"}, {Action: "network"}, {Action: "diagnose"}, {Action: "resume"},
	{Action: "start"}, {Action: "repair"}, {Action: "upgrade"},
	{Action: "check-convert", Edition: "full"}, {Action: "check-convert", Edition: "core"},
	{Action: "uninstall"},
}

type managerUI struct {
	ctx                                  context.Context
	lang                                 string
	language                             languageSelection
	run                                  runner
	initial, target                      request
	screen                               uiScreen
	width, height, selection, page, exit int
	color, approve, stopping             bool
	started                              time.Time
	cancel                               context.CancelFunc
	stream                               <-chan event
	progress                             uiProgress
	health                               event
	opening, guideFailed                 bool
	checkCancel                          context.CancelFunc
	checking                             <-chan doctorMsg
}

func newUI(ctx context.Context, lang string, initial request, run runner) *managerUI {
	_, noColor := os.LookupEnv("NO_COLOR")
	return &managerUI{ctx: ctx, lang: lang, language: languageSelection{system: lang}, initial: initial, run: run, width: 80, height: 24, color: !noColor && os.Getenv("TERM") != "dumb"}
}

func runUI(ctx context.Context, override string, initial request) int {
	system := systemLanguage(ctx)
	m := newUI(ctx, system, initial, nil)
	m.loadLanguage(system, override, languageFile())
	_, err := tea.NewProgram(m, tea.WithContext(ctx), tea.WithoutSignalHandler()).Run()
	if m.checkCancel != nil {
		m.checkCancel()
	}
	if m.checking != nil {
		for range m.checking {
		}
	}
	// Terminal loss and process signals may end Tea before the child exits.
	// Drain even in that case, so the shell can finish cleanup under its lock.
	if m.stream != nil {
		m.cancel()
		for range m.stream {
		}
	}
	if ctx.Err() != nil {
		return 130
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, m.text("terminal"))
		return 1
	}
	return m.exit
}

type uiProgress struct {
	stage, finish    event
	facts, transfers []event
	verified         map[string]bool
	total            int
}

func (p *uiProgress) record(e event) {
	switch e.Type {
	case "start":
	case "stage":
		p.stage = e
	case "finish":
		p.finish = e
	case "pull", "image", "layer":
		if e.Type == "image" {
			if p.verified == nil {
				p.verified = make(map[string]bool)
			}
			p.verified[e.Image] = true
		}
		// One line per transfer, even when Docker repeatedly updates a layer.
		for i, prev := range p.transfers {
			if prev.Image == e.Image {
				p.transfers = append(p.transfers[:i], p.transfers[i+1:]...)
				break
			}
		}
		p.transfers = append(p.transfers, e)
		if len(p.transfers) > 2 {
			p.transfers = p.transfers[1:]
		}
	default:
		if e.Type == "images" {
			p.total = e.Total
		}
		p.facts = append(p.facts, e)
		if len(p.facts) > 24 {
			p.facts = p.facts[1:]
		}
	}
}

type uiClosed struct{}
type uiTick struct{}

func nextUIEvent(ch <-chan event) tea.Cmd {
	return func() tea.Msg {
		select {
		case e, ok := <-ch:
			if !ok {
				return uiClosed{}
			}
			return e
		case <-time.After(time.Second):
			return uiTick{}
		}
	}
}

type doctorMsg struct{ report event }

// Capture the language at handoff. An active command keeps its original
// environment while structured events render in the user's current language.
func (m *managerUI) currentRunner() runner {
	if m.run != nil {
		return m.run
	}
	return engine(m.lang)
}

func (p *uiProgress) doctorSummary() event {
	if p.finish.Type == "finish" && len(p.facts) == 1 {
		f := p.facts[0]
		if (p.finish.Exit == 0 && f.Type == "doctor") || (p.finish.Exit != 0 && f.Type == "failure") {
			return f
		}
	}
	return event{Type: "failure", Code: "protocol"}
}

// The startup check is advisory. Keep its result separate from foreground
// events so a late response can never change the selection or approve a plan.
func (m *managerUI) Init() tea.Cmd {
	ctx, cancel := context.WithTimeout(m.ctx, 15*time.Second)
	ch := make(chan doctorMsg, 1)
	m.health, m.checkCancel, m.checking = event{Type: "checking"}, cancel, ch
	run := m.currentRunner()
	go func() {
		defer close(ch)
		defer cancel()
		var p uiProgress
		run(ctx, request{Action: "doctor"}, p.record)
		report := p.doctorSummary()
		if ctx.Err() == context.DeadlineExceeded {
			report = event{Type: "timeout"}
		}
		ch <- doctorMsg{report}
	}()
	return func() tea.Msg { return <-ch }
}

func (m *managerUI) start(r request) tea.Cmd {
	if m.checkCancel != nil {
		m.checkCancel()
		m.checkCancel = nil
		m.health = event{}
	}
	if !oneOf(r.Action, "status", "network", "diagnose", "plan", "check-convert") {
		m.health = event{}
	}
	ctx, cancel := context.WithCancel(m.ctx)
	ch := make(chan event)
	m.screen, m.target, m.started = running, r, time.Now()
	m.opening, m.guideFailed = false, false
	m.page = 0
	m.cancel, m.stream, m.stopping = cancel, ch, false
	m.progress = uiProgress{}
	run := m.currentRunner()
	go func() {
		defer close(ch)
		run(ctx, r, func(e event) { ch <- e })
	}()
	return nextUIEvent(ch)
}

func (m *managerUI) choose(r request) tea.Cmd {
	switch r.Action {
	case "install", "plan":
		r.Action = "plan"
		return m.start(r)
	case "status", "doctor":
		return m.start(r)
	case "convert":
		// Retry checks the currently installed release before asking again.
		r = request{Action: "check-convert", Edition: r.Edition}
	}
	m.screen, m.target, m.approve = confirm, r, false
	m.page = 0
	m.progress = uiProgress{}
	return nil
}

func (m *managerUI) complete() {
	m.cancel()
	m.stream = nil
	m.page = 0
	m.screen = result
	m.exit = m.progress.finish.Exit
	if m.target.Action == "doctor" && !m.stopping {
		m.health = m.progress.doctorSummary()
	} else if m.target.Action == "plan" {
		if code := m.setupProblem(); code != "" {
			m.health = event{Type: "failure", Code: code}
		} else if m.exit == 0 && m.health.Type == "failure" {
			m.health = event{}
		}
	}
	if m.progress.finish.Type != "finish" {
		m.exit = 1
		return
	}
	if m.exit != 0 || m.stopping {
		return
	}
	switch m.target.Action {
	case "plan", "check-convert":
		// The check releases its lock. Pin the reviewed manifest so a
		// concurrent upgrade cannot change the release under confirmation.
		install := m.target.Action == "plan"
		r := request{Action: "convert", Edition: m.target.Edition}
		if install {
			r.Action = "install"
		}
		for _, e := range m.progress.facts {
			switch e.Type {
			case "release":
				r.Version, r.Manifest = e.Version, e.Manifest
			case "port":
				if install {
					r.Port = e.Port
				}
			}
		}
		if r.Version == "" || r.Manifest == "" || (install && r.Port <= 0) {
			m.exit = 1
			return
		}
		m.target, m.screen, m.approve = r, confirm, install
	}
}

func (m *managerUI) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch v := msg.(type) {
	case guideMsg:
		if v.started == m.started {
			m.opening, m.guideFailed = false, v.failed
		}
	case doctorMsg:
		if m.checkCancel != nil {
			m.health, m.checkCancel = v.report, nil
		}
	case tea.WindowSizeMsg:
		m.width, m.height = v.Width, v.Height
	case tea.KeyPressMsg:
		if v.IsRepeat && (v.Code == tea.KeyEnter || v.Code == 'o' || v.Code == 'l' || v.Code == 'L') {
			return m, nil
		}
		return m, m.key(v.String())
	case event:
		m.progress.record(v)
		return m, nextUIEvent(m.stream)
	case uiTick:
		return m, nextUIEvent(m.stream)
	case uiClosed:
		m.complete()
	}
	return m, nil
}

func (m *managerUI) key(k string) tea.Cmd {
	if m.language.open {
		if k != "ctrl+c" {
			if k == "esc" || (m.width >= 26 && m.height >= 8) {
				m.languageKey(k)
			}
			return nil
		}
		m.language.open = false
	}
	if (k == "l" || k == "L" || k == "shift+l") && m.width >= 26 && m.height >= 8 {
		m.language.cursor = 1 + slices.Index(languages[:], m.language.preference)
		m.language.open = true
		return nil
	}
	if m.screen != menu && (k == "pgup" || k == "pgdown") {
		if k == "pgup" {
			m.page++
		} else {
			m.page--
		}
		return nil
	}
	if m.screen == running {
		if k == "ctrl+c" && !m.stopping && !protected(m.target.Action, m.progress.stage.Step) {
			m.cancel()
			m.stopping = true
		}
		return nil
	}
	if k == "ctrl+c" {
		m.exit = 130
		return tea.Quit
	}
	if k == "q" {
		if m.target.Action == "doctor" && m.health.Type == "failure" && m.health.Code != "protocol" && m.health.Code != "engine" {
			// Leaving an advisory check is a normal interactive exit.
			m.exit = 0
		}
		return tea.Quit
	}
	if k == "esc" {
		m.screen = menu
		return nil
	}
	if m.width < 26 || m.height < 8 {
		return nil
	}
	switch m.screen {
	case menu:
		switch k {
		case "d":
			return m.choose(request{Action: "doctor"})
		case "down", "j", "tab":
			m.selection = (m.selection + 1) % len(menuActions)
		case "up", "k", "shift+tab":
			m.selection = (m.selection + len(menuActions) - 1) % len(menuActions)
		case "home":
			m.selection = 0
		case "end":
			m.selection = len(menuActions) - 1
		case "enter":
			r := menuActions[m.selection]
			if r.Action == "install" || r.Action == "upgrade" || r.Action == "network" {
				r.Version = m.initial.Version
			}
			if r.Action == "install" {
				r.Port = m.initial.Port
			}
			return m.choose(r)
		}
	case confirm:
		switch k {
		case "left", "up", "k":
			m.approve = false
		case "right", "down", "j":
			m.approve = true
		case "tab", "shift+tab":
			m.approve = !m.approve
		case "enter":
			if m.approve {
				return m.start(m.target)
			}
			m.screen = menu
		}
	case result:
		if k == "o" {
			return m.openGuide()
		}
		if k == "r" && m.exit != 0 {
			return m.choose(m.target)
		}
		if k == "enter" {
			m.screen = menu
		}
	}
	return nil
}
