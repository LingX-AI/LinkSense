package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	m1bComputerMaxWork        = 5 * time.Second
	m1bComputerMaxNativeID    = 240
	m1bComputerMaxObservID    = 120
	m1bComputerMaxRef         = 200
	m1bComputerDefaultTimeout = 8_000
	m1bComputerMinTimeout     = 100
	m1bComputerMaxTimeout     = 20_000
	m1bComputerMaxTextUnits   = 8_000
	m1bComputerMaxTextBytes   = 8_192
	m1bComputerTombstoneGrace = time.Minute

	computerWaitMet                 = "met"
	computerWaitTimedOut            = "timed_out"
	computerWaitPredicateActionable = "actionable"
)

var (
	errM1BComputerInvalid = errors.New("COMPUTER_INVALID")
	computerRefPattern    = regexp.MustCompile(`^@[A-Za-z0-9_-]{3,64}:e[0-9]{1,10}$`)
)

type m1bComputerSelection struct {
	OwnerID           string
	LinkID            string
	ConversationID    string
	RuntimeGeneration string
	TurnID            string
	SessionID         string
	SelectionID       string
	ExpiresAt         time.Time
}

func (selection m1bComputerSelection) bindingKey() string {
	return strings.ToLower(strings.Join([]string{
		selection.OwnerID, selection.LinkID, selection.ConversationID, selection.RuntimeGeneration,
		selection.TurnID, selection.SessionID, selection.SelectionID,
	}, "\x00"))
}

func m1bComputerTombstoneDeadline(selection m1bComputerSelection, now time.Time) time.Time {
	deadline := selection.ExpiresAt
	if deadline.Before(now) {
		deadline = now
	}
	return deadline.Add(m1bComputerTombstoneGrace)
}

type m1bComputerAct struct {
	Action        string
	ObservationID string
	Ref           string
	Text          string
	TimeoutMS     int
}

type m1bComputerWait struct {
	ObservationID string
	Ref           string
	TimeoutMS     int
}

type m1bComputerStatus struct {
	Available           bool                   `json:"available"`
	Permissions         m1bComputerPermissions `json:"permissions"`
	ActiveGrant         bool                   `json:"active_grant"`
	AgentDesktopVersion string                 `json:"agent_desktop_version,omitempty"`
}

type m1bComputerPermissions struct {
	Accessibility string `json:"accessibility"`
}

type m1bComputerObservation struct {
	ObservationID string            `json:"observation_id"`
	TreeQuality   string            `json:"tree_quality"`
	Truncated     bool              `json:"truncated"`
	Nodes         []m1bComputerNode `json:"nodes"`
}

type m1bComputerNode struct {
	Ref  string  `json:"ref"`
	Role string  `json:"role"`
	Name *string `json:"name,omitempty"`
}

type m1bComputerActResult struct {
	OK       bool   `json:"ok"`
	Effect   string `json:"effect,omitempty"`
	WaitedMS int    `json:"waited_ms"`
	Error    string `json:"error,omitempty"`
}

type m1bComputerWaitResult struct {
	Result   string `json:"result"`
	WaitedMS int    `json:"waited_ms"`
}

type m1bComputerResult struct {
	kind        string
	status      m1bComputerStatus
	observation m1bComputerObservation
	wait        m1bComputerWaitResult
	act         m1bComputerActResult
	failure     string
}

func m1bComputerStatusResult(result m1bComputerStatus) m1bComputerResult {
	return m1bComputerResult{kind: "status", status: result}
}

func m1bComputerObservationResult(result m1bComputerObservation) m1bComputerResult {
	return m1bComputerResult{kind: "observe", observation: result}
}

func m1bComputerWaitOutcome(result m1bComputerWaitResult) m1bComputerResult {
	return m1bComputerResult{kind: "wait", wait: result}
}

func m1bComputerActOutcome(result m1bComputerActResult) m1bComputerResult {
	return m1bComputerResult{kind: "act", act: result}
}

func m1bComputerFailure(code string) m1bComputerResult {
	return m1bComputerResult{kind: "failure", failure: code}
}

type m1bComputerExecutor interface {
	selection() m1bComputerSelection
	status(context.Context, m1bComputerSelection) m1bComputerResult
	observe(context.Context, m1bComputerSelection) m1bComputerResult
	wait(context.Context, m1bComputerSelection, m1bComputerWait) m1bComputerResult
	act(context.Context, m1bComputerSelection, string, m1bComputerAct) m1bComputerResult
	invalidate(m1bComputerSelection)
}

func m1bComputerParseWait(raw []byte) (m1bComputerWait, error) {
	if !utf8.Valid(raw) {
		return m1bComputerWait{}, errM1BComputerInvalid
	}
	var input struct {
		ObservationID string          `json:"observation_id"`
		Ref           string          `json:"ref"`
		TimeoutMS     json.RawMessage `json:"timeout_ms"`
	}
	if m1bDecodeStrict(raw, &input) != nil ||
		!m1bComputerStringOK(input.ObservationID, 1, m1bComputerMaxObservID) ||
		!m1bComputerStringOK(input.Ref, 1, m1bComputerMaxRef) ||
		!computerRefPattern.MatchString(input.Ref) {
		return m1bComputerWait{}, errM1BComputerInvalid
	}
	timeout, err := m1bComputerTimeout(input.TimeoutMS)
	if err != nil {
		return m1bComputerWait{}, err
	}
	return m1bComputerWait{
		ObservationID: input.ObservationID, Ref: input.Ref, TimeoutMS: timeout,
	}, nil
}

func m1bComputerParseAct(raw []byte) (m1bComputerAct, error) {
	if !utf8.Valid(raw) {
		return m1bComputerAct{}, errM1BComputerInvalid
	}
	var header struct {
		Action string `json:"action"`
	}
	if json.Unmarshal(raw, &header) != nil {
		return m1bComputerAct{}, errM1BComputerInvalid
	}
	var act m1bComputerAct
	switch header.Action {
	case "click":
		var input struct {
			Action        string          `json:"action"`
			ObservationID string          `json:"observation_id"`
			Ref           string          `json:"ref"`
			TimeoutMS     json.RawMessage `json:"timeout_ms"`
		}
		if m1bDecodeStrict(raw, &input) != nil || input.Action != "click" {
			return m1bComputerAct{}, errM1BComputerInvalid
		}
		timeout, err := m1bComputerTimeout(input.TimeoutMS)
		if err != nil {
			return m1bComputerAct{}, err
		}
		act = m1bComputerAct{Action: "click", ObservationID: input.ObservationID, Ref: input.Ref, TimeoutMS: timeout}
	case "type":
		var input struct {
			Action        string          `json:"action"`
			ObservationID string          `json:"observation_id"`
			Ref           string          `json:"ref"`
			Text          string          `json:"text"`
			TimeoutMS     json.RawMessage `json:"timeout_ms"`
		}
		if m1bDecodeStrict(raw, &input) != nil || input.Action != "type" {
			return m1bComputerAct{}, errM1BComputerInvalid
		}
		timeout, err := m1bComputerTimeout(input.TimeoutMS)
		if err != nil {
			return m1bComputerAct{}, err
		}
		act = m1bComputerAct{
			Action: "type", ObservationID: input.ObservationID, Ref: input.Ref,
			Text: input.Text, TimeoutMS: timeout,
		}
	default:
		return m1bComputerAct{}, errM1BComputerInvalid
	}
	if !m1bComputerStringOK(act.ObservationID, 1, m1bComputerMaxObservID) ||
		!m1bComputerStringOK(act.Ref, 1, m1bComputerMaxRef) {
		return m1bComputerAct{}, errM1BComputerInvalid
	}
	if act.Action == "type" &&
		(!m1bComputerStringOK(act.Text, 1, m1bComputerMaxTextUnits) ||
			len(act.Text) > m1bComputerMaxTextBytes) {
		return m1bComputerAct{}, errM1BComputerInvalid
	}
	return act, nil
}

func m1bComputerTimeout(raw []byte) (int, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return m1bComputerDefaultTimeout, nil
	}
	if bytes.Equal(trimmed, []byte("null")) {
		return 0, errM1BComputerInvalid
	}
	var timeout int
	if json.Unmarshal(trimmed, &timeout) != nil ||
		timeout < m1bComputerMinTimeout || timeout > m1bComputerMaxTimeout {
		return 0, errM1BComputerInvalid
	}
	return timeout, nil
}

func m1bComputerStringOK(value string, min, max int) bool {
	if !utf8.ValidString(value) {
		return false
	}
	units := 0
	for _, char := range value {
		if char > 0xFFFF {
			units += 2
		} else {
			units++
		}
	}
	return units >= min && units <= max
}

func validObservationID(value string) bool {
	if len(value) != 32 {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

func validActionText(value string) bool {
	if value == "" || len(value) > m1bComputerMaxTextBytes || !utf8.ValidString(value) {
		return false
	}
	for _, char := range value {
		if char == 0 || (char < 0x20 && char != '\n' && char != '\r' && char != '\t') ||
			(char >= 0x7f && char <= 0x9f) {
			return false
		}
	}
	return true
}

func m1bDecodeStrict(data []byte, target any) error {
	if !json.Valid(data) {
		return errM1BComputerInvalid
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return errM1BComputerInvalid
	}
	return nil
}
