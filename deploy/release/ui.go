package main

import (
	"context"
	"fmt"
	"os"
	"slices"
	"sync"
	"time"

	tea "charm.land/bubbletea/v2"
)

type uiScreen int

const (
	menu uiScreen = iota
	chooseData
	purgeReview
	confirm
	running
	result
)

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
	checking                             <-chan homeMsg
	background                           sync.WaitGroup
	actions                              []request
	moved                                bool
	metrics                              hostMetrics
	instance, update                     event
	settings                             *installSettings
	removal                              removalState
}

func newUI(ctx context.Context, lang string, initial request, run runner) *managerUI {
	_, noColor := os.LookupEnv("NO_COLOR")
	return &managerUI{ctx: ctx, lang: lang, language: languageSelection{system: lang}, initial: initial, run: run, actions: actionsFor(event{}), width: 80, height: 24, color: !noColor && os.Getenv("TERM") != "dumb"}
}

func runUI(ctx context.Context, override string, initial request) int {
	system := systemLanguage(ctx)
	m := newUI(ctx, system, initial, nil)
	m.loadLanguage(system, override, languageFile())
	_, err := tea.NewProgram(m, tea.WithContext(ctx), tea.WithoutSignalHandler()).Run()
	if m.checkCancel != nil {
		m.checkCancel()
	}
	m.background.Wait()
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
	credential       event
	address          string
	credentialHidden bool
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
	case "credential":
		p.credential = e
	case "address":
		p.address = e.Address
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
				// One Docker sample can include many idle layers. Don't let one
				// hide another layer's measured speed from the same batch.
				if e.Type == "layer" && prev.Type == "layer" && e.Layer != prev.Layer && e.Rate == 0 && prev.Rate > 0 && e.Elapsed-prev.Elapsed < 1000 {
					return
				}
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
		case <-time.After(140 * time.Millisecond):
			return uiTick{}
		}
	}
}

// Capture the language at handoff. An active command keeps its original
// environment while structured events render in the user's current language.
func (m *managerUI) currentRunner() runner {
	if m.run != nil {
		return m.run
	}
	return engine(m.lang)
}

// These private probes are independent. Neither can change the install's
// exit code or publish its own errors into the interactive progress stream.
func readInstallDetail(ctx context.Context, run runner, action string, limit time.Duration) event {
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	var result event
	code := run(ctx, request{Action: action}, func(e event) {
		if e.Type == action {
			result = e
		}
	})
	if code != 0 || ctx.Err() != nil || result.Type != action {
		return event{Type: action, Code: "unavailable"}
	}
	return result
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
	// The child is the only consumer of this one-use confirmation.
	m.target.PurgeDigest, m.target.Confirmation = "", ""
	m.removal = removalState{}
	m.opening, m.guideFailed = false, false
	m.page = 0
	m.cancel, m.stream, m.stopping = cancel, ch, false
	m.progress = uiProgress{}
	run := m.currentRunner()
	go func() {
		defer close(ch)
		installed := false
		code := run(ctx, r, func(e event) {
			if e.Type == "installed" {
				installed = true
				return
			}
			ch <- e
		})
		if installed && code == 0 && ctx.Err() == nil {
			ch <- readInstallDetail(ctx, run, "credential", 8*time.Second)
			if ctx.Err() == nil {
				ch <- readInstallDetail(ctx, run, "address", 2*time.Second)
			}
		}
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
	case "check-purge", "purge":
		// Every retry must review a newly checked scope.
		return m.start(request{Action: "check-purge"})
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
	case "check-purge":
		if len(m.progress.facts) != 1 {
			m.exit = 1
			return
		}
		e := m.progress.facts[0]
		if e.Type != "purge" || e.Edition != m.instance.Edition || e.Version != m.instance.Version || !digestPattern.MatchString(e.Scope.Digest) {
			m.exit = 1
			return
		}
		m.screen, m.target = purgeReview, request{Action: "purge"}
		m.removal = removalState{scope: e.Scope}
		m.progress = uiProgress{}
	case "purge", "uninstall":
		m.moved = false
	case "plan", "check-convert":
		// The check releases its lock. Pin the reviewed manifest so a
		// concurrent upgrade cannot change the release under confirmation.
		install := m.target.Action == "plan"
		r := request{Action: "convert", Edition: m.target.Edition}
		if install {
			r.Action = "install"
			r.PublicURL = m.target.PublicURL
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
		if r.Version == "" || r.Manifest == "" || (install && (r.Port <= 0 || m.target.Port != 0 && r.Port != m.target.Port)) {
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
	case homeMsg:
		return m, m.homeResult(v)
	case tea.WindowSizeMsg:
		if m.screen == purgeReview && (v.Width != m.width || v.Height != m.height) {
			m.removal.typed, m.removal.page = "", 0
		}
		m.width, m.height = v.Width, v.Height
	case tea.PasteMsg:
		if m.screen == purgeReview {
			m.removal.typed = ""
			m.removal.invalid = true
		}
		if m.settings != nil && !m.language.open && m.width >= 26 && m.height >= 8 {
			m.settings.insert(v.Content, true)
		}
	case tea.KeyPressMsg:
		if (m.screen == purgeReview || m.screen == chooseData) && v.IsRepeat {
			return m, nil
		}
		if m.settings != nil && !m.language.open {
			if v.IsRepeat && v.Code == tea.KeyEnter {
				return m, nil
			}
			if v.Text != "" && m.width >= 26 && m.height >= 8 {
				m.settings.insert(v.Text, false)
				return m, nil
			}
			return m, m.key(v.String())
		}
		if v.IsRepeat && (v.Code == tea.KeyEnter || v.Code == 'o' || v.Code == 'l' || v.Code == 'L' || v.Code == 'r' || v.Code == 'u' || v.Code == 'h') {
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
	if m.settings != nil && k != "ctrl+c" && k != "ctrl+l" {
		return m.settingsKey(k)
	}
	if (k == "l" || k == "L" || k == "shift+l" || k == "ctrl+l") && m.width >= 26 && m.height >= 8 {
		m.removal.typed = ""
		m.removal.page = 0
		m.language.cursor = 1 + slices.Index(languages[:], m.language.preference)
		m.language.open = true
		return nil
	}
	if m.screen != menu && m.screen != purgeReview && (k == "pgup" || k == "pgdown") {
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
	if m.isInstallResult() && m.progress.credential.Code == "pending" {
		if k == "h" {
			m.progress.credentialHidden = !m.progress.credentialHidden
			m.page = 0
			return nil
		}
		if k == "q" || k == "ctrl+c" {
			m.progress.credential.Credential = ""
		}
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
		return m.returnToMenu()
	}
	if m.width < 26 || m.height < 8 {
		return nil
	}
	if m.screen == chooseData || m.screen == purgeReview {
		return m.removalKey(k)
	}
	if k == "e" && m.canEditInstall() {
		m.editInstall()
		return nil
	}
	switch m.screen {
	case menu:
		if oneOf(k, "down", "j", "tab", "up", "k", "shift+tab", "home", "end") {
			m.moved = true
		}
		switch k {
		case "r":
			return m.Init()
		case "u":
			if m.update.Type == "update" {
				return m.choose(m.upgradeRequest())
			}
		case "d":
			doctor := request{Action: "doctor"}
			if slices.Contains(m.actions, doctor) {
				return m.choose(doctor)
			}
		case "down", "j", "tab":
			m.selection = (m.selection + 1) % len(m.actions)
		case "up", "k", "shift+tab":
			m.selection = (m.selection + len(m.actions) - 1) % len(m.actions)
		case "home":
			m.selection = 0
		case "end":
			m.selection = len(m.actions) - 1
		case "enter":
			r := m.actions[m.selection]
			if r.Action == "uninstall" {
				m.screen, m.target, m.approve = chooseData, r, false
				m.removal = removalState{}
				return nil
			}
			if r.Action == "upgrade" {
				return m.choose(m.upgradeRequest())
			}
			if r.Action == "install" || r.Action == "network" {
				r.Version = m.initial.Version
			}
			if r.Action == "install" {
				r.Port = m.initial.Port
				r.PublicURL = m.initial.PublicURL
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
			return m.returnToMenu()
		}
	case result:
		if k == "o" {
			return m.openGuide()
		}
		if k == "r" && m.exit != 0 {
			return m.choose(m.target)
		}
		if k == "enter" {
			return m.returnToMenu()
		}
	}
	return nil
}
