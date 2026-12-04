package main

import (
	"context"
	"encoding/json"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	localCodexThreadPageSize = 30
	localCodexTurnPageSize   = 12
	localCodexMaxPrompt      = 128 << 10
	localCodexMaxText        = 64 << 10
	localCodexMaxCommand     = 16 << 10
	localCodexMaxPath        = 4096
	localCodexMaxPaths       = 64
	localCodexMaxApprovals   = 32
	localCodexMaxChangeItems = 128
)

var localCodexModelID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@+\-]{0,239}$`)
var localCodexEffortID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._\-]{0,63}$`)

type LocalCodexThread struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Cwd       string `json:"cwd"`
	UpdatedAt int64  `json:"updatedAt"`
	Status    string `json:"status"`
	Model     string `json:"model,omitempty"`
}

type LocalCodexThreadPage struct {
	Threads    []LocalCodexThread `json:"threads"`
	NextCursor string             `json:"nextCursor,omitempty"`
}

type LocalCodexTurnPage struct {
	Turns      []LocalCodexTurn `json:"turns"`
	NextCursor string           `json:"nextCursor,omitempty"`
}

type LocalCodexTurn struct {
	ID     string           `json:"id"`
	Status string           `json:"status"`
	Items  []LocalCodexItem `json:"items"`
}

type LocalCodexItem struct {
	ID     string   `json:"id"`
	Kind   string   `json:"kind"`
	Text   string   `json:"text,omitempty"`
	Output string   `json:"output,omitempty"`
	Status string   `json:"status,omitempty"`
	Cwd    string   `json:"cwd,omitempty"`
	Paths  []string `json:"paths,omitempty"`
}

type LocalCodexApproval struct {
	ID       string   `json:"id"`
	Kind     string   `json:"kind"`
	ThreadID string   `json:"threadId"`
	TurnID   string   `json:"turnId"`
	ItemID   string   `json:"itemId"`
	Command  string   `json:"command,omitempty"`
	Cwd      string   `json:"cwd,omitempty"`
	Paths    []string `json:"paths,omitempty"`
	Target   string   `json:"target,omitempty"`
	Ref      string   `json:"ref,omitempty"`
	Text     string   `json:"text,omitempty"`
}

type LocalCodexEvent struct {
	Kind       string                    `json:"kind"`
	ThreadID   string                    `json:"threadId,omitempty"`
	TurnID     string                    `json:"turnId,omitempty"`
	Turn       *LocalCodexTurn           `json:"turn,omitempty"`
	Item       *LocalCodexItem           `json:"item,omitempty"`
	ItemID     string                    `json:"itemId,omitempty"`
	Delta      string                    `json:"delta,omitempty"`
	Approval   *LocalCodexApproval       `json:"approval,omitempty"`
	ApprovalID string                    `json:"approvalId,omitempty"`
	Computer   *LocalCodexComputerStatus `json:"computer,omitempty"`
}

type localCodexThreadWire struct {
	ID, Name, Preview, Cwd, Model, ModelProvider string
	UpdatedAt                                    int64
	Ephemeral                                    bool
	Status                                       struct{ Type string }
}

type localCodexTurnWire struct {
	ID, Status string
	Items      []localCodexItemWire
}

type localCodexItemWire struct {
	ID, Type, Text, Command, Cwd, Status, AggregatedOutput string
	Server, Tool                                           string
	Arguments                                              json.RawMessage
	Content                                                []struct{ Type, Text string }
	Changes                                                []struct{ Path string }
}

type localCodexItemKey struct{ threadID, turnID, itemID string }

type localCodexPendingApproval struct {
	view             LocalCodexApproval
	wireID           json.RawMessage
	answered         bool
	computerQuestion string
}

func (c *localCodexClient) List(ctx context.Context, cursor string) (LocalCodexThreadPage, error) {
	return c.list(ctx, cursor, localCodexThreadPageSize)
}

func (c *localCodexClient) list(ctx context.Context, cursor string, limit int) (LocalCodexThreadPage, error) {
	if !validLocalCodexCursor(cursor) {
		return LocalCodexThreadPage{}, errLocalCodexRequest
	}
	params := map[string]any{
		"limit": limit, "sortKey": "updated_at", "sortDirection": "desc", "modelProviders": []string{localCodexProviderID},
	}
	if cursor != "" {
		params["cursor"] = cursor
	}
	var result struct {
		Data       []localCodexThreadWire
		NextCursor string
	}
	if err := c.call(ctx, "thread/list", params, &result); err != nil {
		return LocalCodexThreadPage{}, err
	}
	if result.Data == nil || len(result.Data) > limit || !validLocalCodexCursor(result.NextCursor) {
		return LocalCodexThreadPage{}, errLocalCodexRequest
	}
	page := LocalCodexThreadPage{Threads: make([]LocalCodexThread, 0, len(result.Data)), NextCursor: result.NextCursor}
	for _, wire := range result.Data {
		thread, ok := projectLocalCodexThread(wire)
		if !ok {
			return LocalCodexThreadPage{}, errLocalCodexRequest
		}
		page.Threads = append(page.Threads, thread)
	}
	return page, nil
}

func (c *localCodexClient) Read(ctx context.Context, threadID string) (LocalCodexThread, error) {
	if !validUUID(threadID) {
		return LocalCodexThread{}, errLocalCodexRequest
	}
	var result struct{ Thread localCodexThreadWire }
	if err := c.call(ctx, "thread/read", map[string]any{"threadId": threadID, "includeTurns": false}, &result); err != nil {
		return LocalCodexThread{}, err
	}
	if thread, ok := projectLocalCodexThread(result.Thread); ok && thread.ID == threadID {
		return thread, nil
	}
	return LocalCodexThread{}, errLocalCodexRequest
}

func (c *localCodexClient) History(ctx context.Context, threadID, cursor string) (LocalCodexTurnPage, error) {
	if !validUUID(threadID) || !validLocalCodexCursor(cursor) {
		return LocalCodexTurnPage{}, errLocalCodexRequest
	}
	params := map[string]any{
		"threadId": threadID, "limit": localCodexTurnPageSize, "itemsView": "full", "sortDirection": "desc",
	}
	if cursor != "" {
		params["cursor"] = cursor
	}
	message, err := c.requestRPC(ctx, "thread/turns/list", params, "")
	if err != nil {
		return LocalCodexTurnPage{}, err
	}
	if cursor == "" && len(message.Error) > 0 {
		// A newly created thread has no persisted turns until its first user message.
		var nativeError struct {
			Code    int
			Message string
		}
		if json.Unmarshal(message.Error, &nativeError) == nil && nativeError.Code == -32600 &&
			nativeError.Message == "thread "+threadID+" is not materialized yet; thread/turns/list is unavailable before first user message" {
			return LocalCodexTurnPage{Turns: []LocalCodexTurn{}}, nil
		}
	}
	var result struct {
		Data       []localCodexTurnWire
		NextCursor string
	}
	if err := decodeLocalCodexResult(message, &result); err != nil {
		return LocalCodexTurnPage{}, err
	}
	if result.Data == nil || len(result.Data) > localCodexTurnPageSize || !validLocalCodexCursor(result.NextCursor) {
		return LocalCodexTurnPage{}, errLocalCodexRequest
	}
	page := LocalCodexTurnPage{Turns: make([]LocalCodexTurn, 0, len(result.Data)), NextCursor: result.NextCursor}
	for _, wire := range result.Data {
		turn, ok := projectLocalCodexTurn(wire)
		if !ok {
			return LocalCodexTurnPage{}, errLocalCodexRequest
		}
		page.Turns = append(page.Turns, turn)
	}
	return page, nil
}

func (c *localCodexClient) Create(ctx context.Context, cwd, model string) (LocalCodexThread, error) {
	return c.openThread(ctx, "thread/start", "", cwd, model)
}

func (c *localCodexClient) Resume(ctx context.Context, threadID, cwd, model string) (LocalCodexThread, error) {
	if !validUUID(threadID) {
		return LocalCodexThread{}, errLocalCodexRequest
	}
	return c.openThread(ctx, "thread/resume", threadID, cwd, model)
}

func (c *localCodexClient) openThread(ctx context.Context, method, id, cwd, model string) (LocalCodexThread, error) {
	if !validLocalCodexPath(cwd) || !localCodexModelID.MatchString(model) {
		return LocalCodexThread{}, errLocalCodexRequest
	}
	cwd, err := filepath.EvalSymlinks(cwd)
	if err != nil || !validLocalCodexPath(cwd) || cwd == string(filepath.Separator) {
		return LocalCodexThread{}, errLocalCodexRequest
	}
	// Writable threads can otherwise auto-trust a repository and reload its
	// configuration. Keep every project layer above the chosen folder untrusted.
	projects := map[string]map[string]string{}
	for dir := cwd; ; dir = filepath.Dir(dir) {
		projects[dir] = map[string]string{"trust_level": "untrusted"}
		if dir == filepath.Dir(dir) {
			break
		}
	}
	params := map[string]any{
		"cwd": cwd, "model": model, "modelProvider": localCodexProviderID,
		"permissions": localCodexPermissionID, "runtimeWorkspaceRoots": []string{cwd},
		"approvalPolicy": "on-request", "approvalsReviewer": "user",
		"config": map[string]any{"projects": projects},
	}
	if id != "" {
		params["threadId"] = id
		params["excludeTurns"] = true
	}
	var result struct {
		Thread                                 localCodexThreadWire
		Cwd, ApprovalPolicy, ApprovalsReviewer string
		RuntimeWorkspaceRoots                  []string
		ActivePermissionProfile                struct{ ID string }
		Sandbox                                struct {
			Type          string
			NetworkAccess bool
			WritableRoots []string
		}
	}
	if err := c.call(ctx, method, params, &result); err != nil {
		return LocalCodexThread{}, err
	}
	thread, ok := projectLocalCodexThread(result.Thread)
	if !ok || (id != "" && thread.ID != id) || !sameLocalCodexDirectory(cwd, thread.Cwd) ||
		!sameLocalCodexDirectory(cwd, result.Cwd) || result.ActivePermissionProfile.ID != localCodexPermissionID ||
		len(result.RuntimeWorkspaceRoots) != 1 || !sameLocalCodexDirectory(cwd, result.RuntimeWorkspaceRoots[0]) ||
		result.ApprovalPolicy != "on-request" ||
		result.ApprovalsReviewer != "user" || result.Sandbox.Type != "workspaceWrite" ||
		result.Sandbox.NetworkAccess || len(result.Sandbox.WritableRoots) > 0 {
		return LocalCodexThread{}, errLocalCodexRequest
	}
	return thread, nil
}

func (c *localCodexClient) StartTurn(ctx context.Context, threadID, model, effort, prompt string) (LocalCodexTurn, error) {
	if !validUUID(threadID) || !localCodexModelID.MatchString(model) ||
		(effort != "" && !localCodexEffortID.MatchString(effort)) || len(prompt) > localCodexMaxPrompt ||
		!utf8.ValidString(prompt) || strings.TrimSpace(prompt) == "" {
		return LocalCodexTurn{}, errLocalCodexRequest
	}
	params := map[string]any{
		"threadId": threadID, "model": model,
		"input": []map[string]string{{"type": "text", "text": prompt}},
	}
	if effort != "" {
		params["effort"] = effort
	}
	var result struct{ Turn localCodexTurnWire }
	if err := c.callRPC(ctx, "turn/start", params, &result, threadID); err != nil {
		return LocalCodexTurn{}, err
	}
	if turn, ok := projectLocalCodexTurn(result.Turn); ok {
		return turn, nil
	}
	return LocalCodexTurn{}, errLocalCodexRequest
}

func (c *localCodexClient) Interrupt(ctx context.Context, threadID, turnID string) error {
	if !validUUID(threadID) || !validLocalCodexOpaque(turnID, 256) {
		return errLocalCodexRequest
	}
	c.revokeComputer(localCodexComputerScope{threadID, turnID})
	return c.call(ctx, "turn/interrupt", map[string]string{"threadId": threadID, "turnId": turnID}, nil)
}

func (c *localCodexClient) PendingApprovals(threadID string) []LocalCodexApproval {
	pending := make([]LocalCodexApproval, 0)
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, approval := range c.approvals {
		if approval.view.ThreadID == threadID && !approval.answered {
			pending = append(pending, approval.view)
		}
	}
	sort.Slice(pending, func(i, j int) bool { return pending[i].ID < pending[j].ID })
	return pending
}

func (c *localCodexClient) Approve(ctx context.Context, threadID, approvalID string, accept bool) error {
	if !validUUID(threadID) || !validUUID(approvalID) {
		return errLocalCodexRequest
	}
	c.mu.Lock()
	var key string
	var pending localCodexPendingApproval
	for id, item := range c.approvals {
		if item.view.ThreadID == threadID && item.view.ID == approvalID && !item.answered {
			key, pending = id, item
			pending.answered = true
			c.approvals[key] = pending
			break
		}
	}
	c.mu.Unlock()
	if key == "" {
		return errLocalCodexRequest
	}
	if pending.computerQuestion != "" {
		return c.approveComputer(ctx, pending, accept)
	}
	decision := "decline"
	if accept {
		decision = "accept"
	}
	if err := c.writeApproval(ctx, pending.wireID, decision); err != nil {
		c.mu.Lock()
		if current := c.approvals[key]; current.view.ID == approvalID {
			current.answered = false
			c.approvals[key] = current
		}
		c.mu.Unlock()
		return err
	}
	return nil
}

func (c *localCodexClient) writeApproval(ctx context.Context, id json.RawMessage, decision string) error {
	return c.write(ctx, map[string]any{"id": id, "result": map[string]string{"decision": decision}})
}

func (c *localCodexClient) handleRequest(message localCodexRPCFrame) {
	ctx, cancel := context.WithTimeout(context.Background(), localCodexWriteTimeout)
	defer cancel()
	if message.Method == "item/tool/requestUserInput" && c.handleComputerRequest(ctx, message) {
		return
	}
	var params struct {
		ThreadID, TurnID, ItemID, Command, Cwd, Kind, GrantRoot string
		NetworkApprovalContext, AdditionalPermissions           json.RawMessage
	}
	isCommand := message.Method == "item/commandExecution/requestApproval"
	isFile := message.Method == "item/fileChange/requestApproval"
	if !isCommand && !isFile {
		_ = c.write(ctx, map[string]any{"id": message.ID, "error": map[string]any{
			"code": -32601, "message": "Unsupported client request",
		}})
		return
	}
	if json.Unmarshal(message.Params, &params) != nil || !validUUID(params.ThreadID) ||
		!validLocalCodexOpaque(params.TurnID, 256) || !validLocalCodexOpaque(params.ItemID, 256) {
		_ = c.writeApproval(ctx, message.ID, "decline")
		return
	}
	approval := LocalCodexApproval{ID: newLocalRootID(), ThreadID: params.ThreadID, TurnID: params.TurnID, ItemID: params.ItemID}
	if isCommand && (params.Kind == "" || params.Kind == "command") &&
		!nonNullLocalCodexJSON(params.NetworkApprovalContext) && !nonNullLocalCodexJSON(params.AdditionalPermissions) &&
		strings.TrimSpace(params.Command) != "" && len(params.Command) <= localCodexMaxCommand &&
		!strings.ContainsRune(params.Command, 0) && validLocalCodexPath(params.Cwd) {
		approval.Kind, approval.Command, approval.Cwd = "command", params.Command, params.Cwd
	} else if isFile && params.GrantRoot == "" {
		c.mu.Lock()
		paths := c.fileChanges[localCodexItemKey{params.ThreadID, params.TurnID, params.ItemID}]
		c.mu.Unlock()
		if len(paths) > 0 {
			approval.Kind, approval.Paths = "fileChange", paths
		}
	}
	if approval.ID == "" || approval.Kind == "" || c.publish == nil {
		_ = c.writeApproval(ctx, message.ID, "decline")
		return
	}
	key, _ := localCodexWireID(message.ID)
	c.mu.Lock()
	_, duplicate := c.approvals[key]
	if duplicate || len(c.approvals) >= localCodexMaxApprovals {
		c.mu.Unlock()
		if duplicate {
			// A repeated wire id cannot replace the pending action a user sees.
			c.terminate()
			return
		}
		_ = c.writeApproval(ctx, message.ID, "decline")
		return
	}
	c.approvals[key] = localCodexPendingApproval{view: approval, wireID: message.ID}
	c.mu.Unlock()
	c.emit(LocalCodexEvent{Kind: "approvalRequested", ThreadID: approval.ThreadID, TurnID: approval.TurnID, Approval: &approval})
}

func (c *localCodexClient) handleNotification(method string, params json.RawMessage) {
	switch method {
	case "turn/started", "turn/completed":
		var input struct {
			ThreadID string
			Turn     localCodexTurnWire
		}
		if json.Unmarshal(params, &input) != nil || !validUUID(input.ThreadID) {
			return
		}
		turn, ok := projectLocalCodexTurn(input.Turn)
		if !ok {
			return
		}
		kind := "turnStarted"
		scope := localCodexComputerScope{input.ThreadID, turn.ID}
		c.mu.Lock()
		if method == "turn/completed" {
			kind = "turnCompleted"
			if execution, tracked := c.activeTurns[input.ThreadID]; tracked && execution.turnID == turn.ID {
				if execution.cancelComputer != nil {
					execution.cancelComputer()
				}
				delete(c.activeTurns, input.ThreadID)
			}
			for key := range c.computerItems {
				if key.computerScope() == scope {
					delete(c.computerItems, key)
				}
			}
			for key, approval := range c.approvals {
				if approval.computerQuestion != "" && approval.view.ThreadID == scope.thread && approval.view.TurnID == scope.turn {
					delete(c.approvals, key)
				}
			}
			for key := range c.fileChanges {
				if key.threadID == input.ThreadID && key.turnID == turn.ID {
					delete(c.fileChanges, key)
				}
			}
		} else if turn.Status == "inProgress" {
			c.bindTurnLocked(input.ThreadID, turn.ID)
		}
		c.mu.Unlock()
		if method == "turn/completed" && c.computer != nil {
			c.computer.session.stop(scope, false)
		}
		c.emit(LocalCodexEvent{Kind: kind, ThreadID: input.ThreadID, TurnID: turn.ID, Turn: &turn})
	case "item/started", "item/completed":
		var input struct {
			ThreadID, TurnID string
			Item             localCodexItemWire
		}
		if json.Unmarshal(params, &input) != nil || !validUUID(input.ThreadID) || !validLocalCodexOpaque(input.TurnID, 256) {
			return
		}
		if input.Item.Type == "mcpToolCall" {
			c.noteComputerItem(localCodexItemKey{input.ThreadID, input.TurnID, input.Item.ID},
				input.Item.Server, input.Item.Tool, input.Item.Status, input.Item.Arguments, method == "item/completed")
		}
		item, ok := projectLocalCodexItem(input.Item)
		if !ok {
			return
		}
		kind := "itemStarted"
		if method == "item/completed" {
			kind = "itemCompleted"
		}
		if item.Kind == "fileChange" {
			key := localCodexItemKey{input.ThreadID, input.TurnID, item.ID}
			c.mu.Lock()
			if kind == "itemCompleted" {
				delete(c.fileChanges, key)
			} else if len(item.Paths) > 0 && len(c.fileChanges) < localCodexMaxChangeItems {
				c.fileChanges[key] = item.Paths
			}
			c.mu.Unlock()
		}
		c.emit(LocalCodexEvent{Kind: kind, ThreadID: input.ThreadID, TurnID: input.TurnID, Item: &item})
	case "item/agentMessage/delta":
		var input struct{ ThreadID, TurnID, ItemID, Delta string }
		if json.Unmarshal(params, &input) == nil && validUUID(input.ThreadID) &&
			validLocalCodexOpaque(input.TurnID, 256) && validLocalCodexOpaque(input.ItemID, 256) && input.Delta != "" {
			c.emit(LocalCodexEvent{Kind: "assistantDelta", ThreadID: input.ThreadID, TurnID: input.TurnID,
				ItemID: input.ItemID, Delta: localCodexBoundedText(input.Delta, localCodexMaxText)})
		}
	case "serverRequest/resolved":
		var input struct {
			ThreadID  string
			RequestID json.RawMessage
		}
		if json.Unmarshal(params, &input) != nil {
			return
		}
		key, ok := localCodexWireID(input.RequestID)
		if !ok {
			return
		}
		c.mu.Lock()
		pending := c.approvals[key]
		matching := pending.view.ID != "" && pending.view.ThreadID == input.ThreadID
		if matching {
			delete(c.approvals, key)
		}
		c.mu.Unlock()
		if matching {
			c.emit(LocalCodexEvent{Kind: "approvalResolved", ThreadID: pending.view.ThreadID,
				TurnID: pending.view.TurnID, ApprovalID: pending.view.ID})
		}
	}
}

func (c *localCodexClient) emit(event LocalCodexEvent) {
	if c.publish != nil {
		c.publish(event)
	}
}

func projectLocalCodexThread(wire localCodexThreadWire) (LocalCodexThread, bool) {
	if !validUUID(wire.ID) || !validLocalCodexPath(wire.Cwd) || wire.Ephemeral || wire.UpdatedAt < 0 ||
		wire.ModelProvider != localCodexProviderID {
		return LocalCodexThread{}, false
	}
	switch wire.Status.Type {
	case "notLoaded", "idle", "active", "systemError":
	default:
		return LocalCodexThread{}, false
	}
	title := strings.TrimSpace(wire.Name)
	if title == "" {
		title = strings.TrimSpace(wire.Preview)
	}
	return LocalCodexThread{ID: wire.ID, Title: localCodexBoundedText(title, 512), Cwd: wire.Cwd,
		UpdatedAt: wire.UpdatedAt, Status: wire.Status.Type, Model: localCodexBoundedText(wire.Model, 240)}, true
}

func projectLocalCodexTurn(wire localCodexTurnWire) (LocalCodexTurn, bool) {
	if !validLocalCodexOpaque(wire.ID, 256) {
		return LocalCodexTurn{}, false
	}
	switch wire.Status {
	case "inProgress", "completed", "interrupted", "failed":
	default:
		return LocalCodexTurn{}, false
	}
	turn := LocalCodexTurn{ID: wire.ID, Status: wire.Status, Items: make([]LocalCodexItem, 0, len(wire.Items))}
	for _, raw := range wire.Items {
		if item, ok := projectLocalCodexItem(raw); ok {
			turn.Items = append(turn.Items, item)
		}
	}
	return turn, true
}

func projectLocalCodexItem(wire localCodexItemWire) (LocalCodexItem, bool) {
	if !validLocalCodexOpaque(wire.ID, 256) {
		return LocalCodexItem{}, false
	}
	item := LocalCodexItem{ID: wire.ID}
	switch wire.Type {
	case "userMessage":
		item.Kind = "user"
		var parts []string
		for _, part := range wire.Content {
			if part.Type == "text" && part.Text != "" {
				parts = append(parts, part.Text)
			}
		}
		item.Text = localCodexBoundedText(strings.Join(parts, "\n"), localCodexMaxText)
	case "agentMessage":
		item.Kind, item.Text = "assistant", localCodexBoundedText(wire.Text, localCodexMaxText)
	case "commandExecution":
		item.Kind, item.Text = "command", localCodexBoundedText(wire.Command, localCodexMaxCommand)
		item.Output = localCodexBoundedText(wire.AggregatedOutput, localCodexMaxText)
		if validLocalCodexPath(wire.Cwd) {
			item.Cwd = wire.Cwd
		}
	case "fileChange":
		item.Kind = "fileChange"
		if len(wire.Changes) <= localCodexMaxPaths {
			for _, change := range wire.Changes {
				if !validLocalCodexOpaque(change.Path, localCodexMaxPath) {
					item.Paths = nil
					break
				}
				item.Paths = append(item.Paths, change.Path)
			}
		}
	default:
		return LocalCodexItem{}, false
	}
	switch wire.Status {
	case "inProgress", "completed", "failed", "declined":
		item.Status = wire.Status
	}
	return item, true
}

func validLocalCodexCursor(cursor string) bool {
	return cursor == "" || validLocalCodexOpaque(cursor, 4096)
}

func validLocalCodexPath(path string) bool {
	return filepath.IsAbs(path) && validLocalCodexOpaque(path, localCodexMaxPath)
}

func validLocalCodexOpaque(value string, maxBytes int) bool {
	return value != "" && len(value) <= maxBytes && utf8.ValidString(value) && !strings.ContainsAny(value, "\r\n\x00")
}

func localCodexBoundedText(value string, maxBytes int) string {
	if len(value) <= maxBytes {
		return value
	}
	for !utf8.RuneStart(value[maxBytes]) {
		maxBytes--
	}
	return value[:maxBytes]
}

func localCodexWireID(id json.RawMessage) (string, bool) {
	if len(id) < 1 || len(id) > 1024 {
		return "", false
	}
	if id[0] == '"' {
		var value string
		if json.Unmarshal(id, &value) == nil && validLocalCodexOpaque(value, 256) {
			return "s:" + value, true
		}
		return "", false
	}
	if value, err := strconv.ParseInt(string(id), 10, 64); err == nil {
		return "n:" + strconv.FormatInt(value, 10), true
	}
	return "", false
}

func nonNullLocalCodexJSON(value json.RawMessage) bool {
	return len(value) > 0 && string(value) != "null"
}
