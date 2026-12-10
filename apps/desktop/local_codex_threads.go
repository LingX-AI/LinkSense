package main

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	localCodexThreadPageSize      = 30
	localCodexTurnPageSize        = 12
	localCodexMaxPrompt           = 128 << 10
	localCodexMaxText             = 64 << 10
	localCodexMaxCommand          = 16 << 10
	localCodexMaxPath             = 4096
	localCodexMaxPaths            = 64
	localCodexMaxApprovals        = 32
	localCodexMaxChangeItems      = 128
	localCodexMaxPlanSteps        = 64
	localCodexMaxPlanStep         = 4096
	localCodexMaxDiffBytes        = 256 << 10
	localCodexMaxDiffLines        = 2000
	localCodexMaxActions          = 16
	localCodexMaxReason           = 8 << 10
	localCodexMaxSearch           = 512
	localCodexMaxThreadName       = 512
	localCodexMaxQuestions        = 16
	localCodexMaxOptions          = 32
	localCodexMaxQuestionID       = 256
	localCodexMaxQuestionRequests = 32
	localCodexMaxHeader           = 256
	localCodexMaxQuestion         = 4096
	localCodexMaxOptionLabel      = 512
	localCodexMaxOptionHelp       = 2048
	localCodexMaxAnswer           = 4096
)

var localCodexModelID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@+\-]{0,239}$`)
var localCodexEffortID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._\-]{0,63}$`)

type LocalCodexThread struct {
	ID            string `json:"id"`
	Title         string `json:"title"`
	Cwd           string `json:"cwd"`
	UpdatedAt     int64  `json:"updatedAt"`
	Status        string `json:"status"`
	Model         string `json:"model,omitempty"`
	GitRepository bool   `json:"gitRepository,omitempty"`
	GitBranch     string `json:"gitBranch,omitempty"`
	GitDirty      bool   `json:"gitDirty,omitempty"`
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
	ID        string              `json:"id"`
	Status    string              `json:"status"`
	ErrorCode LocalCodexErrorCode `json:"errorCode,omitempty"`
	Diff      *string             `json:"diff,omitempty"`
	Truncated bool                `json:"truncated,omitempty"`
	Items     []LocalCodexItem    `json:"items"`
}

type LocalCodexErrorCode string

const (
	LocalCodexErrorContextWindow          LocalCodexErrorCode = "contextWindow"
	LocalCodexErrorUsageLimit             LocalCodexErrorCode = "usageLimit"
	LocalCodexErrorRateLimit              LocalCodexErrorCode = "rateLimit"
	LocalCodexErrorServerOverloaded       LocalCodexErrorCode = "serverOverloaded"
	LocalCodexErrorModelNotFound          LocalCodexErrorCode = "modelNotFound"
	LocalCodexErrorUnauthorized           LocalCodexErrorCode = "unauthorized"
	LocalCodexErrorSandbox                LocalCodexErrorCode = "sandbox"
	LocalCodexErrorTransport              LocalCodexErrorCode = "transport"
	LocalCodexErrorRequestTooLarge        LocalCodexErrorCode = "requestTooLarge"
	LocalCodexErrorActiveTurnNotSteerable LocalCodexErrorCode = "activeTurnNotSteerable"
)

type LocalCodexItem struct {
	ID                  string                    `json:"id"`
	Kind                string                    `json:"kind"`
	ClientUserMessageID string                    `json:"clientUserMessageId,omitempty"`
	Text                string                    `json:"text,omitempty"`
	Output              string                    `json:"output,omitempty"`
	Status              string                    `json:"status,omitempty"`
	Cwd                 string                    `json:"cwd,omitempty"`
	Paths               []string                  `json:"paths,omitempty"`
	Changes             []LocalCodexFileChange    `json:"changes,omitempty"`
	CommandActions      []LocalCodexCommandAction `json:"commandActions,omitempty"`
	ImageCount          int                       `json:"imageCount,omitempty"`
	Truncated           bool                      `json:"truncated,omitempty"`
}

type LocalCodexFileChange struct {
	Path      string `json:"path"`
	Kind      string `json:"kind"`
	Diff      string `json:"diff,omitempty"`
	MovePath  string `json:"movePath,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
}

type LocalCodexCommandAction struct {
	Type  string `json:"type"`
	Name  string `json:"name,omitempty"`
	Path  string `json:"path,omitempty"`
	Query string `json:"query,omitempty"`
}

type LocalCodexPlanStep struct {
	Step   string `json:"step"`
	Status string `json:"status"`
}

type LocalCodexPlan struct {
	Explanation *string              `json:"explanation"`
	Steps       []LocalCodexPlanStep `json:"steps"`
}

type LocalCodexApproval struct {
	ID             string                    `json:"id"`
	Kind           string                    `json:"kind"`
	ThreadID       string                    `json:"threadId"`
	TurnID         string                    `json:"turnId"`
	ItemID         string                    `json:"itemId"`
	Command        string                    `json:"command,omitempty"`
	Cwd            string                    `json:"cwd,omitempty"`
	Reason         string                    `json:"reason,omitempty"`
	Paths          []string                  `json:"paths,omitempty"`
	Changes        []LocalCodexFileChange    `json:"changes,omitempty"`
	CommandActions []LocalCodexCommandAction `json:"commandActions,omitempty"`
	Truncated      bool                      `json:"truncated,omitempty"`
	Target         string                    `json:"target,omitempty"`
	Ref            string                    `json:"ref,omitempty"`
	Text           string                    `json:"text,omitempty"`
	Risk           string                    `json:"risk,omitempty"`
}

type LocalCodexQuestionOption struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

type LocalCodexQuestion struct {
	ID       string                     `json:"id"`
	Header   string                     `json:"header"`
	Question string                     `json:"question"`
	Options  []LocalCodexQuestionOption `json:"options,omitempty"`
	IsOther  bool                       `json:"isOther"`
	IsSecret bool                       `json:"isSecret"`
}

type LocalCodexQuestionRequest struct {
	ID         string               `json:"id"`
	ThreadID   string               `json:"threadId"`
	TurnID     string               `json:"turnId"`
	ItemID     string               `json:"itemId"`
	IsBlocking bool                 `json:"isBlocking"`
	Questions  []LocalCodexQuestion `json:"questions"`
}

type LocalCodexQuestionAnswer struct {
	QuestionID string `json:"questionId"`
	Value      string `json:"value"`
	Custom     bool   `json:"custom,omitempty"`
}

type LocalCodexTokenUsage struct {
	UsedTokens    int64 `json:"usedTokens"`
	ContextWindow int64 `json:"contextWindow"`
}

type LocalCodexSubmissionResolution struct {
	State               string `json:"state"`
	ThreadID            string `json:"threadId"`
	TurnID              string `json:"turnId,omitempty"`
	ClientUserMessageID string `json:"clientUserMessageId"`
	turnStatus          string
}

type LocalCodexEvent struct {
	Kind            string                     `json:"kind"`
	ThreadID        string                     `json:"threadId,omitempty"`
	TurnID          string                     `json:"turnId,omitempty"`
	Turn            *LocalCodexTurn            `json:"turn,omitempty"`
	Item            *LocalCodexItem            `json:"item,omitempty"`
	ItemID          string                     `json:"itemId,omitempty"`
	Delta           string                     `json:"delta,omitempty"`
	Approval        *LocalCodexApproval        `json:"approval,omitempty"`
	ApprovalID      string                     `json:"approvalId,omitempty"`
	Question        *LocalCodexQuestionRequest `json:"question,omitempty"`
	QuestionID      string                     `json:"questionId,omitempty"`
	Computer        *LocalCodexComputerStatus  `json:"computer,omitempty"`
	Plan            *LocalCodexPlan            `json:"plan,omitempty"`
	Diff            *string                    `json:"diff,omitempty"`
	Changes         []LocalCodexFileChange     `json:"changes,omitempty"`
	TokenUsage      *LocalCodexTokenUsage      `json:"tokenUsage,omitempty"`
	Truncated       bool                       `json:"truncated,omitempty"`
	remoteCommandID string
}

type localCodexThreadWire struct {
	ID, Name, Preview, Cwd, Model, ModelProvider string
	UpdatedAt                                    int64
	Ephemeral                                    bool
	Status                                       struct{ Type string }
}

type localCodexTurnWire struct {
	ID, Status, ItemsView string
	Items                 []localCodexItemWire
	Error                 *struct {
		CodexErrorInfo json.RawMessage
	}
}

type localCodexItemWire struct {
	ID, Type, Text, Command, Cwd, Status, AggregatedOutput, Review string
	ClientID                                                       string
	Server, Tool                                                   string
	Arguments                                                      json.RawMessage
	Content                                                        []struct{ Type, Text string }
	Changes                                                        []localCodexFileChangeWire
	CommandActions                                                 []localCodexCommandActionWire
}

type localCodexFileChangeWire struct {
	Path, Diff string
	Kind       struct {
		Type     string
		MovePath *string `json:"move_path"`
	}
}

type localCodexCommandActionWire struct {
	Type, Command, Name, Path, Query string
}

type localCodexChangeSnapshot struct {
	changes   []LocalCodexFileChange
	truncated bool
}

type localCodexDiffSnapshot struct {
	diff      string
	truncated bool
}

type localCodexTokenUsageWire struct {
	Last struct {
		TotalTokens int64
	}
	ModelContextWindow *int64
}

type localCodexTurnKey struct{ threadID, turnID string }
type localCodexItemKey struct{ threadID, turnID, itemID string }

type localCodexPendingApproval struct {
	view             LocalCodexApproval
	wireID           json.RawMessage
	answered         bool
	computerQuestion string
}

type localCodexPendingQuestion struct {
	view     LocalCodexQuestionRequest
	wireID   json.RawMessage
	answered bool
}

type localCodexQuestionRequestWire struct {
	ThreadID, TurnID, ItemID string
	IsBlocking               bool
	Questions                []struct {
		ID, Header, Question string
		Options              []struct {
			Label, Description string
		}
		IsOther, IsSecret bool
	}
}

func (c *localCodexClient) List(ctx context.Context, cursor, searchTerm string) (LocalCodexThreadPage, error) {
	return c.list(ctx, cursor, searchTerm, localCodexThreadPageSize)
}

func (c *localCodexClient) list(ctx context.Context, cursor, searchTerm string, limit int) (LocalCodexThreadPage, error) {
	if !validLocalCodexSearch(searchTerm) {
		return LocalCodexThreadPage{}, errLocalCodexRequest
	}
	searchTerm = strings.TrimSpace(searchTerm)
	if !validLocalCodexCursor(cursor) {
		return LocalCodexThreadPage{}, errLocalCodexRequest
	}
	params := map[string]any{
		"limit": limit, "sortKey": "updated_at", "sortDirection": "desc", "modelProviders": []string{localCodexProviderID},
	}
	if cursor != "" {
		params["cursor"] = cursor
	}
	if searchTerm != "" {
		params["searchTerm"] = searchTerm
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
		thread, ok := c.projectLocalCodexThread(wire)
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
	if thread, ok := c.projectLocalCodexThread(result.Thread); ok && thread.ID == threadID {
		return thread, nil
	}
	return LocalCodexThread{}, errLocalCodexRequest
}

func (c *localCodexClient) History(ctx context.Context, threadID, cursor string) (LocalCodexTurnPage, error) {
	return c.history(ctx, threadID, cursor, false)
}

func (c *localCodexClient) history(ctx context.Context, threadID, cursor string, reconcile bool) (LocalCodexTurnPage, error) {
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
		if json.Unmarshal(message.Error, &nativeError) == nil && nativeError.Code == -32600 {
			switch nativeError.Message {
			case "thread " + threadID + " is not materialized yet; thread/turns/list is unavailable before first user message":
				return LocalCodexTurnPage{Turns: []LocalCodexTurn{}}, nil
			case "thread not loaded: " + threadID:
				// After restart Codex reports this only when neither a rollout nor a live thread exists.
				if reconcile {
					return LocalCodexTurnPage{Turns: []LocalCodexTurn{}}, nil
				}
			}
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
		if !ok || (wire.ItemsView != "" && wire.ItemsView != "full") {
			return LocalCodexTurnPage{}, errLocalCodexRequest
		}
		turn = c.projectRecoveredTurn(threadID, turn)
		page.Turns = append(page.Turns, turn)
	}
	return page, nil
}

func (c *localCodexClient) ReconcileSubmission(
	ctx context.Context,
	threadID, clientUserMessageID string,
) (LocalCodexSubmissionResolution, error) {
	if !validUUID(threadID) || !validUUID(clientUserMessageID) {
		return LocalCodexSubmissionResolution{}, errLocalCodexRequest
	}
	ctx, cancel := context.WithTimeout(ctx, localCodexCallTimeout)
	defer cancel()
	seen := map[string]bool{}
	for cursor := ""; ; {
		page, err := c.history(ctx, threadID, cursor, true)
		if err != nil {
			return LocalCodexSubmissionResolution{}, err
		}
		for _, turn := range page.Turns {
			for _, item := range turn.Items {
				if item.Kind == "user" && item.ClientUserMessageID == clientUserMessageID {
					c.finishSubmission(clientUserMessageID)
					return LocalCodexSubmissionResolution{
						State: "accepted", ThreadID: threadID, TurnID: turn.ID,
						ClientUserMessageID: clientUserMessageID, turnStatus: turn.Status,
					}, nil
				}
			}
		}
		cursor = page.NextCursor
		if cursor == "" {
			break
		}
		if seen[cursor] {
			return LocalCodexSubmissionResolution{}, errLocalCodexRequest
		}
		seen[cursor] = true
	}
	c.mu.Lock()
	submission, pending := c.submissions[clientUserMessageID]
	if pending && submission.threadID == threadID && submission.observed {
		delete(c.submissions, clientUserMessageID)
		c.mu.Unlock()
		return LocalCodexSubmissionResolution{
			State: "accepted", ThreadID: threadID, TurnID: submission.turnID,
			ClientUserMessageID: clientUserMessageID,
		}, nil
	}
	c.mu.Unlock()
	state := "notFound"
	turnID := ""
	if pending && submission.threadID == threadID {
		state, turnID = "pending", submission.turnID
	}
	return LocalCodexSubmissionResolution{
		State: state, ThreadID: threadID, TurnID: turnID, ClientUserMessageID: clientUserMessageID,
	}, nil
}

func (c *localCodexClient) projectRecoveredTurn(threadID string, turn LocalCodexTurn) LocalCodexTurn {
	if turn.Status != "inProgress" {
		return turn
	}
	c.mu.Lock()
	execution, active := c.activeTurns[threadID]
	active = active && execution.turnID == turn.ID
	c.mu.Unlock()
	if active {
		return turn
	}
	turn.Status = "interrupted"
	items := make([]LocalCodexItem, len(turn.Items))
	copy(items, turn.Items)
	turn.Items = items
	for index := range turn.Items {
		if turn.Items[index].Status == "inProgress" {
			turn.Items[index].Status = "failed"
		}
	}
	return turn
}

func (c *localCodexClient) Create(ctx context.Context, cwd, model string) (LocalCodexThread, error) {
	return c.openThread(ctx, "thread/start", "", cwd, model, false)
}

func (c *localCodexClient) Resume(ctx context.Context, threadID, cwd, model string) (LocalCodexThread, error) {
	if !validUUID(threadID) {
		return LocalCodexThread{}, errLocalCodexRequest
	}
	return c.openThread(ctx, "thread/resume", threadID, cwd, model, false)
}

func validLocalCodexApprovalPolicy(policy string) bool {
	return policy == localCodexApprovalOnRequest || policy == localCodexApprovalNever
}

func (c *localCodexClient) openThread(ctx context.Context, method, id, cwd, model string, remote bool) (LocalCodexThread, error) {
	if !validLocalCodexPath(cwd) || !localCodexModelID.MatchString(model) {
		return LocalCodexThread{}, errLocalCodexRequest
	}
	cwd, err := filepath.EvalSymlinks(cwd)
	if err != nil || !validLocalCodexPath(cwd) || isLocalFilesystemRoot(cwd) {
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
	config := map[string]any{"projects": projects}
	params := map[string]any{
		"cwd": cwd, "model": model, "modelProvider": localCodexProviderID,
		"permissions": localCodexPermissionID, "runtimeWorkspaceRoots": []string{cwd},
		"approvalsReviewer": "user",
		"config":            config,
	}
	approvalPolicy := ""
	if remote {
		approvalPolicy = localCodexApprovalNever
		// Override individual keys without replacing the process's hardening or MCP transport.
		for _, name := range []string{
			"browser_use", "browser_use_external", "browser_use_full_cdp_access",
			"in_app_browser", "computer_use", "request_permissions_tool", "skill_mcp_dependency_install",
		} {
			config["features."+name] = false
		}
		// A remote thread must not invoke even the host's explicitly configured Computer MCP.
		if c.computer != nil {
			prefix := "mcp_servers." + localCodexComputerServer
			config[prefix+".enabled"], config[prefix+".required"] = false, false
		}
	} else if id == "" {
		approvalPolicy = localCodexApprovalOnRequest
	}
	if approvalPolicy != "" {
		params["approvalPolicy"] = approvalPolicy
	}
	if id != "" {
		params["threadId"] = id
		params["excludeTurns"] = true
		if remote {
			// Codex reuses a subscribed thread's existing config rather than applying resume overrides.
			var unsubscribed struct{ Status string }
			if err := c.call(ctx, "thread/unsubscribe", map[string]string{"threadId": id}, &unsubscribed); err != nil {
				return LocalCodexThread{}, err
			}
			switch unsubscribed.Status {
			case "notLoaded", "notSubscribed", "unsubscribed":
			default:
				return LocalCodexThread{}, errLocalCodexRequest
			}
		}
	}
	var result struct {
		Thread                                                localCodexThreadWire
		Cwd, ApprovalPolicy, ApprovalsReviewer, ModelProvider string
		RuntimeWorkspaceRoots                                 []string
		ActivePermissionProfile                               struct{ ID string }
		Sandbox                                               struct {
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
		!validLocalCodexApprovalPolicy(result.ApprovalPolicy) ||
		(approvalPolicy != "" && result.ApprovalPolicy != approvalPolicy) ||
		result.ApprovalsReviewer != "user" || result.Sandbox.Type != "workspaceWrite" ||
		result.Sandbox.NetworkAccess || len(result.Sandbox.WritableRoots) > 0 ||
		(remote && result.ModelProvider != localCodexProviderID) {
		return LocalCodexThread{}, errLocalCodexRequest
	}
	return thread, nil
}

func (c *localCodexClient) StartTurn(ctx context.Context, threadID, model, effort, prompt string) (LocalCodexTurn, error) {
	clientUserMessageID := newLocalRootID()
	if clientUserMessageID == "" {
		return LocalCodexTurn{}, errLocalCodexUnavailable
	}
	turn, uncertain, err := c.StartTurnWithClientID(
		ctx, threadID, model, effort, prompt, clientUserMessageID, localCodexApprovalOnRequest,
	)
	if uncertain {
		return LocalCodexTurn{}, errLocalCodexTimeout
	}
	return turn, err
}

func (c *localCodexClient) StartTurnWithClientID(
	ctx context.Context,
	threadID, model, effort, prompt, clientUserMessageID, approvalPolicy string,
	imagePaths ...string,
) (LocalCodexTurn, bool, error) {
	return c.startTurnWithClientID(ctx, threadID, model, effort, prompt, clientUserMessageID, approvalPolicy, false, imagePaths...)
}

func (c *localCodexClient) startTurnWithClientID(
	ctx context.Context,
	threadID, model, effort, prompt, clientUserMessageID, approvalPolicy string,
	remote bool,
	imagePaths ...string,
) (LocalCodexTurn, bool, error) {
	input, ok := localCodexTurnInput(prompt, imagePaths)
	if !ok || !validUUID(threadID) || !localCodexModelID.MatchString(model) ||
		(effort != "" && !localCodexEffortID.MatchString(effort)) || !validUUID(clientUserMessageID) ||
		!validLocalCodexApprovalPolicy(approvalPolicy) ||
		(remote && (approvalPolicy != localCodexApprovalNever || len(imagePaths) != 0)) {
		return LocalCodexTurn{}, false, errLocalCodexRequest
	}
	params := map[string]any{
		"threadId": threadID, "model": model, "clientUserMessageId": clientUserMessageID,
		"input": input, "approvalPolicy": approvalPolicy,
	}
	if effort != "" {
		params["effort"] = effort
	}
	submission := &localCodexSubmissionExecution{
		clientUserMessageID: clientUserMessageID, threadID: threadID, remote: remote,
	}
	message, uncertain, err := c.requestRPCWithSubmission(ctx, "turn/start", params, threadID, submission)
	if err != nil {
		if uncertain {
			return LocalCodexTurn{}, true, nil
		}
		return LocalCodexTurn{}, false, err
	}
	if len(message.Error) > 0 {
		c.finishSubmission(clientUserMessageID)
		return LocalCodexTurn{}, false, errLocalCodexRequest
	}
	var result struct{ Turn localCodexTurnWire }
	if json.Unmarshal(message.Result, &result) != nil {
		return LocalCodexTurn{}, true, nil
	}
	if turn, ok := projectLocalCodexTurn(result.Turn); ok {
		c.finishSubmission(clientUserMessageID)
		return turn, false, nil
	}
	return LocalCodexTurn{}, true, nil
}

func (c *localCodexClient) Interrupt(ctx context.Context, threadID, turnID string) error {
	if !validUUID(threadID) || !validLocalCodexOpaque(turnID, 256) {
		return errLocalCodexRequest
	}
	c.revokeComputer(localCodexComputerScope{threadID, turnID})
	return c.call(ctx, "turn/interrupt", map[string]string{"threadId": threadID, "turnId": turnID}, nil)
}

func (c *localCodexClient) Steer(ctx context.Context, threadID, turnID, prompt string) error {
	clientUserMessageID := newLocalRootID()
	if clientUserMessageID == "" {
		return errLocalCodexUnavailable
	}
	uncertain, err := c.SteerWithClientID(ctx, threadID, turnID, prompt, clientUserMessageID)
	if uncertain {
		return errLocalCodexTimeout
	}
	return err
}

func (c *localCodexClient) SteerWithClientID(
	ctx context.Context,
	threadID, turnID, prompt, clientUserMessageID string,
	imagePaths ...string,
) (bool, error) {
	input, ok := localCodexTurnInput(prompt, imagePaths)
	if !ok || !validUUID(threadID) || !validLocalCodexOpaque(turnID, 256) ||
		!validUUID(clientUserMessageID) {
		return false, errLocalCodexRequest
	}
	submission := &localCodexSubmissionExecution{
		clientUserMessageID: clientUserMessageID, threadID: threadID, turnID: turnID,
	}
	message, uncertain, err := c.requestRPCWithSubmission(ctx, "turn/steer", map[string]any{
		"threadId": threadID, "expectedTurnId": turnID,
		"clientUserMessageId": clientUserMessageID,
		"input":               input,
	}, "", submission)
	if err != nil {
		if uncertain {
			return true, nil
		}
		return false, err
	}
	if len(message.Error) > 0 {
		c.finishSubmission(clientUserMessageID)
		return false, errLocalCodexRequest
	}
	var result struct{ TurnID string }
	if json.Unmarshal(message.Result, &result) != nil {
		return true, nil
	}
	if result.TurnID != turnID {
		return true, nil
	}
	c.finishSubmission(clientUserMessageID)
	return false, nil
}

func (c *localCodexClient) Review(ctx context.Context, threadID string) (LocalCodexTurn, error) {
	if !validUUID(threadID) {
		return LocalCodexTurn{}, errLocalCodexRequest
	}
	message, err := c.requestRPC(ctx, "review/start", map[string]any{
		"threadId": threadID,
		"delivery": "inline",
		"target":   map[string]string{"type": "uncommittedChanges"},
	}, threadID)
	if err != nil {
		return LocalCodexTurn{}, err
	}
	if len(message.Error) > 0 {
		return LocalCodexTurn{}, errLocalCodexRequest
	}
	var result struct {
		ReviewThreadID string
		Turn           localCodexTurnWire
	}
	if json.Unmarshal(message.Result, &result) != nil || result.ReviewThreadID != threadID {
		return LocalCodexTurn{}, errLocalCodexRequest
	}
	turn, ok := projectLocalCodexTurn(result.Turn)
	if !ok {
		return LocalCodexTurn{}, errLocalCodexRequest
	}
	return turn, nil
}

func (c *localCodexClient) Rename(ctx context.Context, threadID, name string) error {
	name = strings.TrimSpace(name)
	if !validUUID(threadID) || !validLocalCodexThreadName(name) {
		return errLocalCodexRequest
	}
	return c.call(ctx, "thread/name/set", map[string]string{"threadId": threadID, "name": name}, nil)
}

func (c *localCodexClient) Delete(ctx context.Context, threadID string) error {
	if !validUUID(threadID) {
		return errLocalCodexRequest
	}
	c.mu.Lock()
	_, active := c.activeTurns[threadID]
	c.mu.Unlock()
	if active {
		return errLocalCodexBusy
	}
	return c.call(ctx, "thread/delete", map[string]string{"threadId": threadID}, nil)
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

func (c *localCodexClient) PendingQuestions(threadID string) []LocalCodexQuestionRequest {
	pending := make([]LocalCodexQuestionRequest, 0)
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, question := range c.questions {
		if question.view.ThreadID == threadID && !question.answered {
			pending = append(pending, question.view)
		}
	}
	sort.Slice(pending, func(i, j int) bool { return pending[i].ID < pending[j].ID })
	return pending
}

func (c *localCodexClient) AnswerQuestions(
	ctx context.Context,
	threadID, turnID, requestID string,
	answers []LocalCodexQuestionAnswer,
) error {
	if !validUUID(threadID) || !validLocalCodexOpaque(turnID, 256) || !validUUID(requestID) {
		return errLocalCodexRequest
	}
	c.mu.Lock()
	var key string
	var pending localCodexPendingQuestion
	for id, item := range c.questions {
		if item.view.ThreadID == threadID && item.view.TurnID == turnID &&
			item.view.ID == requestID && !item.answered {
			key, pending = id, item
			break
		}
	}
	c.mu.Unlock()
	if key == "" {
		return errLocalCodexRequest
	}
	result, ok := projectLocalCodexQuestionAnswers(pending.view.Questions, answers)
	if !ok {
		return errLocalCodexRequest
	}
	c.mu.Lock()
	current, found := c.questions[key]
	if !found || current.answered || current.view.ID != requestID ||
		current.view.ThreadID != threadID || current.view.TurnID != turnID {
		c.mu.Unlock()
		return errLocalCodexRequest
	}
	current.answered = true
	c.questions[key] = current
	c.mu.Unlock()
	if err := c.write(ctx, map[string]any{"id": pending.wireID, "result": map[string]any{"answers": result}}); err != nil {
		c.mu.Lock()
		if current := c.questions[key]; current.view.ID == requestID {
			current.answered = false
			c.questions[key] = current
		}
		c.mu.Unlock()
		return err
	}
	return nil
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
	if message.Method == "item/tool/requestUserInput" {
		if c.handleComputerRequest(ctx, message) {
			return
		}
		c.handleQuestionRequest(ctx, message)
		return
	}
	var params struct {
		ThreadID, TurnID, ItemID, Command, Cwd, Kind, GrantRoot string
		NetworkApprovalContext, AdditionalPermissions           json.RawMessage
		Reason                                                  *string
		CommandActions                                          []localCodexCommandActionWire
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
	c.mu.Lock()
	remote := c.activeTurns[params.ThreadID].remoteCommandID != ""
	c.mu.Unlock()
	if remote {
		_ = c.writeApproval(ctx, message.ID, "decline")
		return
	}
	approval := LocalCodexApproval{ID: newLocalRootID(), ThreadID: params.ThreadID, TurnID: params.TurnID, ItemID: params.ItemID}
	if isCommand && (params.Kind == "" || params.Kind == "command") &&
		!nonNullLocalCodexJSON(params.NetworkApprovalContext) && !nonNullLocalCodexJSON(params.AdditionalPermissions) &&
		strings.TrimSpace(params.Command) != "" && len(params.Command) <= localCodexMaxCommand &&
		!strings.ContainsRune(params.Command, 0) && validLocalCodexPath(params.Cwd) {
		approval.Kind, approval.Command, approval.Cwd = "command", params.Command, params.Cwd
		if params.Reason != nil {
			if !utf8.ValidString(*params.Reason) || strings.ContainsRune(*params.Reason, 0) {
				_ = c.writeApproval(ctx, message.ID, "decline")
				return
			}
			approval.Reason = strings.TrimSpace(localCodexBoundedText(*params.Reason, localCodexMaxReason))
			approval.Truncated = len(*params.Reason) > localCodexMaxReason
		}
		actions, truncated := projectLocalCodexCommandActions(params.CommandActions)
		approval.CommandActions = actions
		approval.Truncated = approval.Truncated || truncated
	} else if isFile && params.GrantRoot == "" {
		c.mu.Lock()
		snapshot := c.fileChanges[localCodexItemKey{params.ThreadID, params.TurnID, params.ItemID}]
		c.mu.Unlock()
		if len(snapshot.changes) > 0 {
			approval.Kind = "fileChange"
			approval.Changes = append([]LocalCodexFileChange(nil), snapshot.changes...)
			approval.Paths = localCodexChangePaths(snapshot.changes)
			approval.Truncated = snapshot.truncated
		}
	}
	if approval.ID == "" || approval.Kind == "" || c.publish == nil {
		_ = c.writeApproval(ctx, message.ID, "decline")
		return
	}
	key, _ := localCodexWireID(message.ID)
	c.mu.Lock()
	_, duplicateApproval := c.approvals[key]
	_, duplicateQuestion := c.questions[key]
	if duplicateApproval || duplicateQuestion || len(c.approvals) >= localCodexMaxApprovals {
		c.mu.Unlock()
		if duplicateApproval || duplicateQuestion {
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

func (c *localCodexClient) handleQuestionRequest(ctx context.Context, message localCodexRPCFrame) {
	var input localCodexQuestionRequestWire
	if json.Unmarshal(message.Params, &input) != nil {
		c.writeQuestionError(ctx, message.ID)
		return
	}
	request, ok := projectLocalCodexQuestionRequest(input)
	if !ok || c.publish == nil {
		c.writeQuestionError(ctx, message.ID)
		return
	}
	key, _ := localCodexWireID(message.ID)
	request.ID = newLocalRootID()
	if request.ID == "" {
		c.writeQuestionError(ctx, message.ID)
		return
	}
	c.mu.Lock()
	_, duplicateApproval := c.approvals[key]
	_, duplicateQuestion := c.questions[key]
	if duplicateApproval || duplicateQuestion {
		c.mu.Unlock()
		c.terminate()
		return
	}
	if len(c.questions) >= localCodexMaxQuestionRequests {
		c.mu.Unlock()
		c.writeQuestionError(ctx, message.ID)
		return
	}
	c.questions[key] = localCodexPendingQuestion{view: request, wireID: message.ID}
	c.mu.Unlock()
	c.emit(LocalCodexEvent{
		Kind: "questionRequested", ThreadID: request.ThreadID, TurnID: request.TurnID, Question: &request,
	})
}

func (c *localCodexClient) writeQuestionError(ctx context.Context, id json.RawMessage) {
	_ = c.write(ctx, map[string]any{
		"id":    id,
		"error": map[string]any{"code": -32602, "message": "Invalid user input request"},
	})
}

func (c *localCodexClient) handleNotification(method string, params json.RawMessage) {
	switch method {
	case "turn/started", "turn/completed":
		var input struct {
			ThreadID string
			Turn     localCodexTurnWire
		}
		if json.Unmarshal(params, &input) != nil || !validUUID(input.ThreadID) {
			c.failProtocol()
			return
		}
		turn, ok := projectLocalCodexTurn(input.Turn)
		if !ok {
			c.failProtocol()
			return
		}
		if (method == "turn/started" && turn.Status != "inProgress") ||
			(method == "turn/completed" && turn.Status == "inProgress") {
			c.failProtocol()
			return
		}
		kind := "turnStarted"
		scope := localCodexComputerScope{input.ThreadID, turn.ID}
		remoteCommandID := ""
		c.mu.Lock()
		if method == "turn/completed" {
			kind = "turnCompleted"
			if diff, ok := c.turnDiffs[localCodexTurnKey{input.ThreadID, turn.ID}]; ok {
				turn.Diff, turn.Truncated = &diff.diff, diff.truncated
				delete(c.turnDiffs, localCodexTurnKey{input.ThreadID, turn.ID})
			}
			if execution, tracked := c.activeTurns[input.ThreadID]; tracked && execution.turnID == turn.ID {
				remoteCommandID = execution.remoteCommandID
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
			for key, question := range c.questions {
				if question.view.ThreadID == scope.thread && question.view.TurnID == scope.turn {
					delete(c.questions, key)
				}
			}
			for key := range c.fileChanges {
				if key.threadID == input.ThreadID && key.turnID == turn.ID {
					delete(c.fileChanges, key)
				}
			}
		} else if turn.Status == "inProgress" {
			c.bindTurnLocked(input.ThreadID, turn.ID)
			if execution := c.activeTurns[input.ThreadID]; execution.turnID == turn.ID {
				remoteCommandID = execution.remoteCommandID
			}
		}
		c.mu.Unlock()
		if method == "turn/completed" && c.computer != nil {
			c.computer.session.stop(scope, false)
		}
		c.emit(LocalCodexEvent{Kind: kind, ThreadID: input.ThreadID, TurnID: turn.ID, Turn: &turn, remoteCommandID: remoteCommandID})
	case "item/started", "item/completed":
		var input struct {
			ThreadID, TurnID string
			Item             localCodexItemWire
		}
		if json.Unmarshal(params, &input) != nil || !validUUID(input.ThreadID) || !validLocalCodexOpaque(input.TurnID, 256) {
			c.failProtocol()
			return
		}
		if input.Item.Type == "mcpToolCall" {
			if !validIgnoredLocalCodexItem(input.Item) {
				c.failProtocol()
				return
			}
			c.noteComputerItem(localCodexItemKey{input.ThreadID, input.TurnID, input.Item.ID},
				input.Item.Server, input.Item.Tool, input.Item.Status, input.Item.Arguments, method == "item/completed")
			return
		}
		if input.Item.Type == "reasoning" {
			if !validIgnoredLocalCodexItem(input.Item) {
				c.failProtocol()
			}
			return
		}
		item, ok := projectLocalCodexItem(input.Item)
		if !ok {
			c.failProtocol()
			return
		}
		if item.Kind == "user" && item.ClientUserMessageID != "" {
			c.mu.Lock()
			if execution, found := c.activeTurns[input.ThreadID]; found && execution.turnID == "" {
				c.bindTurnLocked(input.ThreadID, input.TurnID)
			}
			if submission, found := c.submissions[item.ClientUserMessageID]; found &&
				submission.threadID == input.ThreadID &&
				(submission.turnID == "" || submission.turnID == input.TurnID) {
				submission.turnID = input.TurnID
				submission.observed = true
				c.submissions[item.ClientUserMessageID] = submission
			}
			c.mu.Unlock()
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
			} else if len(item.Changes) > 0 && len(c.fileChanges) < localCodexMaxChangeItems {
				if c.fileChanges == nil {
					c.fileChanges = make(map[localCodexItemKey]localCodexChangeSnapshot)
				}
				c.fileChanges[key] = localCodexChangeSnapshot{
					changes:   append([]LocalCodexFileChange(nil), item.Changes...),
					truncated: item.Truncated,
				}
			}
			c.mu.Unlock()
		}
		c.emit(LocalCodexEvent{Kind: kind, ThreadID: input.ThreadID, TurnID: input.TurnID, Item: &item})
	case "item/agentMessage/delta":
		var input struct{ ThreadID, TurnID, ItemID, Delta string }
		if json.Unmarshal(params, &input) != nil || !validUUID(input.ThreadID) ||
			!validLocalCodexOpaque(input.TurnID, 256) || !validLocalCodexOpaque(input.ItemID, 256) ||
			input.Delta == "" || !utf8.ValidString(input.Delta) || strings.ContainsRune(input.Delta, 0) {
			c.failProtocol()
			return
		}
		c.emit(LocalCodexEvent{Kind: "assistantDelta", ThreadID: input.ThreadID, TurnID: input.TurnID,
			ItemID: input.ItemID, Delta: localCodexBoundedText(input.Delta, localCodexMaxText)})
	case "item/commandExecution/outputDelta":
		var input struct{ ThreadID, TurnID, ItemID, Delta string }
		if json.Unmarshal(params, &input) != nil || !validUUID(input.ThreadID) ||
			!validLocalCodexOpaque(input.TurnID, 256) || !validLocalCodexOpaque(input.ItemID, 256) ||
			input.Delta == "" || !utf8.ValidString(input.Delta) || strings.ContainsRune(input.Delta, 0) {
			c.failProtocol()
			return
		}
		c.emit(LocalCodexEvent{Kind: "commandOutputDelta", ThreadID: input.ThreadID, TurnID: input.TurnID,
			ItemID: input.ItemID, Delta: localCodexBoundedTail(input.Delta, localCodexMaxText),
			Truncated: len(input.Delta) > localCodexMaxText})
	case "item/fileChange/patchUpdated":
		var input struct {
			ThreadID, TurnID, ItemID string
			Changes                  []localCodexFileChangeWire
		}
		if json.Unmarshal(params, &input) != nil || !validUUID(input.ThreadID) ||
			!validLocalCodexOpaque(input.TurnID, 256) || !validLocalCodexOpaque(input.ItemID, 256) {
			c.failProtocol()
			return
		}
		snapshot, ok := projectLocalCodexFileChanges(input.Changes)
		if !ok || len(snapshot.changes) == 0 {
			c.failProtocol()
			return
		}
		key := localCodexItemKey{input.ThreadID, input.TurnID, input.ItemID}
		c.mu.Lock()
		if c.fileChanges == nil {
			c.fileChanges = make(map[localCodexItemKey]localCodexChangeSnapshot)
		}
		if len(c.fileChanges) < localCodexMaxChangeItems || c.fileChanges[key].changes != nil {
			c.fileChanges[key] = snapshot
		}
		c.mu.Unlock()
		c.emit(LocalCodexEvent{
			Kind: "fileChangeUpdated", ThreadID: input.ThreadID, TurnID: input.TurnID, ItemID: input.ItemID,
			Changes: append([]LocalCodexFileChange(nil), snapshot.changes...), Truncated: snapshot.truncated,
		})
	case "turn/diff/updated":
		var input struct {
			ThreadID, TurnID string
			Diff             *string
		}
		if json.Unmarshal(params, &input) != nil || !validUUID(input.ThreadID) ||
			!validLocalCodexOpaque(input.TurnID, 256) || input.Diff == nil {
			c.failProtocol()
			return
		}
		diff, truncated, ok := localCodexBoundedDiff(*input.Diff, localCodexMaxDiffBytes, localCodexMaxDiffLines)
		if !ok {
			c.failProtocol()
			return
		}
		c.mu.Lock()
		if c.turnDiffs == nil {
			c.turnDiffs = make(map[localCodexTurnKey]localCodexDiffSnapshot)
		}
		c.turnDiffs[localCodexTurnKey{input.ThreadID, input.TurnID}] = localCodexDiffSnapshot{
			diff: diff, truncated: truncated,
		}
		c.mu.Unlock()
		c.emit(LocalCodexEvent{
			Kind: "turnDiffUpdated", ThreadID: input.ThreadID, TurnID: input.TurnID,
			Diff: &diff, Truncated: truncated,
		})
	case "thread/tokenUsage/updated":
		var input struct {
			ThreadID, TurnID string
			TokenUsage       localCodexTokenUsageWire
		}
		if json.Unmarshal(params, &input) != nil || !validUUID(input.ThreadID) ||
			!validLocalCodexOpaque(input.TurnID, 256) || input.TokenUsage.ModelContextWindow == nil ||
			*input.TokenUsage.ModelContextWindow <= 0 || input.TokenUsage.Last.TotalTokens < 0 {
			c.failProtocol()
			return
		}
		usage := LocalCodexTokenUsage{
			UsedTokens: input.TokenUsage.Last.TotalTokens, ContextWindow: *input.TokenUsage.ModelContextWindow,
		}
		c.emit(LocalCodexEvent{
			Kind: "tokenUsageUpdated", ThreadID: input.ThreadID, TurnID: input.TurnID, TokenUsage: &usage,
		})
	case "turn/plan/updated":
		var input struct {
			ThreadID    string
			TurnID      string
			Explanation *string
			Plan        []LocalCodexPlanStep
		}
		if json.Unmarshal(params, &input) != nil || !validUUID(input.ThreadID) ||
			!validLocalCodexOpaque(input.TurnID, 256) || len(input.Plan) > localCodexMaxPlanSteps {
			c.failProtocol()
			return
		}
		plan := LocalCodexPlan{Steps: make([]LocalCodexPlanStep, 0, len(input.Plan))}
		if input.Explanation != nil {
			if !validLocalCodexPlanText(*input.Explanation, localCodexMaxText, true) {
				c.failProtocol()
				return
			}
			explanation := strings.TrimSpace(*input.Explanation)
			plan.Explanation = &explanation
		}
		for _, step := range input.Plan {
			if !validLocalCodexPlanText(step.Step, localCodexMaxPlanStep, false) {
				c.failProtocol()
				return
			}
			switch step.Status {
			case "pending", "inProgress", "completed":
			default:
				c.failProtocol()
				return
			}
			step.Step = strings.TrimSpace(step.Step)
			plan.Steps = append(plan.Steps, step)
		}
		c.emit(LocalCodexEvent{
			Kind: "planUpdated", ThreadID: input.ThreadID, TurnID: input.TurnID, Plan: &plan,
		})
	case "serverRequest/resolved":
		var input struct {
			ThreadID  string
			RequestID json.RawMessage
		}
		if json.Unmarshal(params, &input) != nil || !validUUID(input.ThreadID) {
			c.failProtocol()
			return
		}
		key, ok := localCodexWireID(input.RequestID)
		if !ok {
			c.failProtocol()
			return
		}
		c.mu.Lock()
		approval := c.approvals[key]
		approvalMatching := approval.view.ID != "" && approval.view.ThreadID == input.ThreadID
		question := c.questions[key]
		questionMatching := question.view.ID != "" && question.view.ThreadID == input.ThreadID
		if approvalMatching {
			delete(c.approvals, key)
		}
		if questionMatching {
			delete(c.questions, key)
		}
		c.mu.Unlock()
		if approvalMatching {
			c.emit(LocalCodexEvent{Kind: "approvalResolved", ThreadID: approval.view.ThreadID,
				TurnID: approval.view.TurnID, ApprovalID: approval.view.ID})
		}
		if questionMatching {
			c.emit(LocalCodexEvent{Kind: "questionResolved", ThreadID: question.view.ThreadID,
				TurnID: question.view.TurnID, QuestionID: question.view.ID})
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

func (c *localCodexClient) projectLocalCodexThread(wire localCodexThreadWire) (LocalCodexThread, bool) {
	thread, ok := projectLocalCodexThread(wire)
	if !ok || thread.Status != "active" {
		return thread, ok
	}
	c.mu.Lock()
	_, active := c.activeTurns[thread.ID]
	c.mu.Unlock()
	if !active {
		thread.Status = "idle"
	}
	return thread, true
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
	turn := LocalCodexTurn{
		ID: wire.ID, Status: wire.Status,
		Items: make([]LocalCodexItem, 0, len(wire.Items)),
	}
	if wire.Error != nil {
		turn.ErrorCode = projectLocalCodexError(wire.Error.CodexErrorInfo)
	}
	for _, raw := range wire.Items {
		if item, ok := projectLocalCodexItem(raw); ok {
			turn.Items = append(turn.Items, item)
		} else if !validIgnoredLocalCodexItem(raw) {
			return LocalCodexTurn{}, false
		}
	}
	return turn, true
}

func validIgnoredLocalCodexItem(wire localCodexItemWire) bool {
	if !validLocalCodexOpaque(wire.ID, 256) {
		return false
	}
	switch wire.Type {
	case "reasoning", "mcpToolCall":
	default:
		return false
	}
	switch wire.Status {
	case "", "inProgress", "completed", "failed", "declined":
		return true
	default:
		return false
	}
}

func projectLocalCodexError(raw json.RawMessage) LocalCodexErrorCode {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var code string
	if json.Unmarshal(raw, &code) == nil {
		switch code {
		case "contextWindowExceeded":
			return LocalCodexErrorContextWindow
		case "sessionBudgetExceeded", "usageLimitExceeded", "apiKeySpendLimitExceeded",
			"projectSpendLimitExceeded", "organizationSpendLimitExceeded":
			return LocalCodexErrorUsageLimit
		case "rateLimitExceeded":
			return LocalCodexErrorRateLimit
		case "flexUnavailable", "serverOverloaded", "policyCapacityUnavailable":
			return LocalCodexErrorServerOverloaded
		case "modelNotFound":
			return LocalCodexErrorModelNotFound
		case "unauthorized":
			return LocalCodexErrorUnauthorized
		case "sandboxError":
			return LocalCodexErrorSandbox
		}
		return ""
	}
	var object map[string]json.RawMessage
	if json.Unmarshal(raw, &object) != nil || len(object) != 1 {
		return ""
	}
	for key, value := range object {
		switch key {
		case "httpConnectionFailed", "responseStreamConnectionFailed",
			"responseStreamDisconnected", "responseTooManyFailedAttempts":
			var status struct {
				HTTPStatusCode int `json:"httpStatusCode"`
			}
			if json.Unmarshal(value, &status) == nil && status.HTTPStatusCode == http.StatusRequestEntityTooLarge {
				return LocalCodexErrorRequestTooLarge
			}
			return LocalCodexErrorTransport
		case "activeTurnNotSteerable":
			return LocalCodexErrorActiveTurnNotSteerable
		}
	}
	return ""
}

func projectLocalCodexItem(wire localCodexItemWire) (LocalCodexItem, bool) {
	if !validLocalCodexOpaque(wire.ID, 256) {
		return LocalCodexItem{}, false
	}
	item := LocalCodexItem{ID: wire.ID}
	switch wire.Type {
	case "userMessage":
		item.Kind = "user"
		if wire.ClientID != "" {
			if !validUUID(wire.ClientID) {
				return LocalCodexItem{}, false
			}
			item.ClientUserMessageID = wire.ClientID
		}
		var parts []string
		for _, part := range wire.Content {
			if part.Type == "text" && part.Text != "" {
				parts = append(parts, part.Text)
			} else if part.Type == "image" || part.Type == "localImage" {
				item.ImageCount++
			}
		}
		item.Text = localCodexBoundedText(strings.Join(parts, "\n"), localCodexMaxText)
	case "agentMessage":
		item.Kind, item.Text = "assistant", localCodexBoundedText(wire.Text, localCodexMaxText)
	case "commandExecution":
		item.Kind, item.Text = "command", localCodexBoundedText(wire.Command, localCodexMaxCommand)
		item.Output = localCodexBoundedTail(wire.AggregatedOutput, localCodexMaxText)
		item.Truncated = len(wire.AggregatedOutput) > localCodexMaxText
		item.CommandActions, _ = projectLocalCodexCommandActions(wire.CommandActions)
		if validLocalCodexPath(wire.Cwd) {
			item.Cwd = wire.Cwd
		}
	case "fileChange":
		item.Kind = "fileChange"
		snapshot, ok := projectLocalCodexFileChanges(wire.Changes)
		if !ok {
			return LocalCodexItem{}, false
		}
		item.Changes = snapshot.changes
		item.Paths = localCodexChangePaths(snapshot.changes)
		item.Truncated = snapshot.truncated
	case "enteredReviewMode":
		item.Kind, item.Status = "review", "inProgress"
		item.Text = localCodexBoundedText(strings.TrimSpace(wire.Review), localCodexMaxText)
	case "exitedReviewMode":
		item.Kind, item.Status = "review", "completed"
		item.Text = localCodexBoundedText(strings.TrimSpace(wire.Review), localCodexMaxText)
	default:
		return LocalCodexItem{}, false
	}
	switch wire.Status {
	case "inProgress", "completed", "failed", "declined":
		item.Status = wire.Status
	}
	return item, true
}

func localCodexTurnInput(prompt string, imagePaths []string) ([]map[string]string, bool) {
	if len(prompt) > localCodexMaxPrompt || !utf8.ValidString(prompt) || strings.ContainsRune(prompt, 0) ||
		len(imagePaths) > localCodexMaxImages {
		return nil, false
	}
	input := make([]map[string]string, 0, 1+len(imagePaths))
	if strings.TrimSpace(prompt) != "" {
		input = append(input, map[string]string{"type": "text", "text": prompt})
	}
	seen := make(map[string]struct{}, len(imagePaths))
	for _, path := range imagePaths {
		if !validLocalCodexPath(path) {
			return nil, false
		}
		if _, duplicate := seen[path]; duplicate {
			return nil, false
		}
		seen[path] = struct{}{}
		input = append(input, map[string]string{"type": "localImage", "path": path})
	}
	return input, len(input) > 0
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

func localCodexBoundedTail(value string, maxBytes int) string {
	if len(value) <= maxBytes {
		return value
	}
	start := len(value) - maxBytes
	for start < len(value) && !utf8.RuneStart(value[start]) {
		start++
	}
	return value[start:]
}

func localCodexBoundedDiff(value string, maxBytes, maxLines int) (string, bool, bool) {
	if !utf8.ValidString(value) || strings.ContainsRune(value, 0) {
		return "", false, false
	}
	cut := len(value)
	if cut > maxBytes {
		cut = maxBytes
		for cut > 0 && !utf8.RuneStart(value[cut]) {
			cut--
		}
	}
	if value != "" {
		if maxLines <= 0 {
			cut = 0
		} else {
			lines := 0
			for index := 0; index < len(value) && index < cut; index++ {
				if value[index] == '\n' {
					lines++
					if lines == maxLines {
						cut = index + 1
						break
					}
				}
			}
		}
	}
	return value[:cut], cut < len(value), true
}

func localCodexDiffLines(value string) int {
	if value == "" {
		return 0
	}
	lines := strings.Count(value, "\n")
	if !strings.HasSuffix(value, "\n") {
		lines++
	}
	return lines
}

func projectLocalCodexFileChanges(wire []localCodexFileChangeWire) (localCodexChangeSnapshot, bool) {
	snapshot := localCodexChangeSnapshot{
		changes:   make([]LocalCodexFileChange, 0, min(len(wire), localCodexMaxPaths)),
		truncated: len(wire) > localCodexMaxPaths,
	}
	remainingBytes, remainingLines := localCodexMaxDiffBytes, localCodexMaxDiffLines
	for index, change := range wire {
		if index >= localCodexMaxPaths {
			break
		}
		if !validLocalCodexOpaque(change.Path, localCodexMaxPath) {
			return localCodexChangeSnapshot{}, false
		}
		switch change.Kind.Type {
		case "add", "delete", "update":
		default:
			return localCodexChangeSnapshot{}, false
		}
		projected := LocalCodexFileChange{Path: change.Path, Kind: change.Kind.Type}
		if change.Kind.MovePath != nil {
			if change.Kind.Type != "update" || !validLocalCodexOpaque(*change.Kind.MovePath, localCodexMaxPath) {
				return localCodexChangeSnapshot{}, false
			}
			projected.MovePath = *change.Kind.MovePath
		}
		diff, truncated, ok := localCodexBoundedDiff(change.Diff, remainingBytes, remainingLines)
		if !ok {
			return localCodexChangeSnapshot{}, false
		}
		projected.Diff = diff
		projected.Truncated = truncated
		snapshot.truncated = snapshot.truncated || truncated
		remainingBytes -= len(diff)
		remainingLines -= localCodexDiffLines(diff)
		snapshot.changes = append(snapshot.changes, projected)
	}
	return snapshot, true
}

func localCodexChangePaths(changes []LocalCodexFileChange) []string {
	seen := make(map[string]struct{}, len(changes))
	paths := make([]string, 0, len(changes))
	for _, change := range changes {
		path := change.Path
		if change.MovePath != "" {
			path = change.MovePath
		}
		if _, ok := seen[path]; ok {
			continue
		}
		seen[path] = struct{}{}
		paths = append(paths, path)
	}
	return paths
}

func projectLocalCodexCommandActions(wire []localCodexCommandActionWire) ([]LocalCodexCommandAction, bool) {
	actions := make([]LocalCodexCommandAction, 0, min(len(wire), localCodexMaxActions))
	truncated := len(wire) > localCodexMaxActions
	for index, action := range wire {
		if index >= localCodexMaxActions {
			break
		}
		projected := LocalCodexCommandAction{Type: action.Type}
		valid := true
		switch action.Type {
		case "read":
			valid = validLocalCodexOpaque(action.Name, localCodexMaxThreadName) &&
				validLocalCodexOpaque(action.Path, localCodexMaxPath)
			projected.Name, projected.Path = action.Name, action.Path
		case "listFiles":
			valid = action.Path == "" || validLocalCodexOpaque(action.Path, localCodexMaxPath)
			projected.Path = action.Path
		case "search":
			valid = (action.Path == "" || validLocalCodexOpaque(action.Path, localCodexMaxPath)) &&
				(action.Query == "" || validLocalCodexOpaque(action.Query, localCodexMaxPlanStep))
			projected.Path, projected.Query = action.Path, action.Query
		case "unknown":
		default:
			valid = false
		}
		if !valid {
			truncated = true
			continue
		}
		actions = append(actions, projected)
	}
	return actions, truncated
}

func validLocalCodexPlanText(value string, maxBytes int, empty bool) bool {
	trimmed := strings.TrimSpace(value)
	return len(value) <= maxBytes && utf8.ValidString(value) && !strings.ContainsRune(value, 0) &&
		(empty || trimmed != "")
}

func validLocalCodexSearch(value string) bool {
	return len(value) <= localCodexMaxSearch && utf8.ValidString(value) &&
		!strings.ContainsAny(value, "\r\n\x00")
}

func validLocalCodexThreadName(value string) bool {
	return value != "" && len(value) <= localCodexMaxThreadName && utf8.ValidString(value) &&
		!strings.ContainsAny(value, "\r\n\x00")
}

func projectLocalCodexQuestionRequest(wire localCodexQuestionRequestWire) (LocalCodexQuestionRequest, bool) {
	if !validUUID(wire.ThreadID) || !validLocalCodexOpaque(wire.TurnID, 256) ||
		!validLocalCodexOpaque(wire.ItemID, 256) || len(wire.Questions) == 0 ||
		len(wire.Questions) > localCodexMaxQuestions {
		return LocalCodexQuestionRequest{}, false
	}
	request := LocalCodexQuestionRequest{
		ThreadID: wire.ThreadID, TurnID: wire.TurnID, ItemID: wire.ItemID,
		IsBlocking: wire.IsBlocking, Questions: make([]LocalCodexQuestion, 0, len(wire.Questions)),
	}
	questionIDs := make(map[string]struct{}, len(wire.Questions))
	for _, wireQuestion := range wire.Questions {
		if !validLocalCodexQuestionText(wireQuestion.ID, localCodexMaxQuestionID, false) ||
			!validLocalCodexQuestionText(wireQuestion.Header, localCodexMaxHeader, false) ||
			!validLocalCodexQuestionText(wireQuestion.Question, localCodexMaxQuestion, false) ||
			len(wireQuestion.Options) > localCodexMaxOptions {
			return LocalCodexQuestionRequest{}, false
		}
		if _, duplicate := questionIDs[wireQuestion.ID]; duplicate {
			return LocalCodexQuestionRequest{}, false
		}
		questionIDs[wireQuestion.ID] = struct{}{}
		question := LocalCodexQuestion{
			ID: wireQuestion.ID, Header: strings.TrimSpace(wireQuestion.Header),
			Question: strings.TrimSpace(wireQuestion.Question),
			IsOther:  wireQuestion.IsOther, IsSecret: wireQuestion.IsSecret,
			Options: make([]LocalCodexQuestionOption, 0, len(wireQuestion.Options)),
		}
		optionLabels := make(map[string]struct{}, len(wireQuestion.Options))
		for _, wireOption := range wireQuestion.Options {
			if !validLocalCodexQuestionText(wireOption.Label, localCodexMaxOptionLabel, false) ||
				!validLocalCodexQuestionText(wireOption.Description, localCodexMaxOptionHelp, true) {
				return LocalCodexQuestionRequest{}, false
			}
			if _, duplicate := optionLabels[wireOption.Label]; duplicate {
				return LocalCodexQuestionRequest{}, false
			}
			optionLabels[wireOption.Label] = struct{}{}
			question.Options = append(question.Options, LocalCodexQuestionOption{
				Label: wireOption.Label, Description: strings.TrimSpace(wireOption.Description),
			})
		}
		request.Questions = append(request.Questions, question)
	}
	return request, true
}

func projectLocalCodexQuestionAnswers(
	questions []LocalCodexQuestion,
	answers []LocalCodexQuestionAnswer,
) (map[string]map[string][]string, bool) {
	if len(answers) != len(questions) {
		return nil, false
	}
	byID := make(map[string]LocalCodexQuestionAnswer, len(answers))
	for _, answer := range answers {
		if !validLocalCodexQuestionText(answer.QuestionID, localCodexMaxQuestionID, false) ||
			!validLocalCodexQuestionText(answer.Value, localCodexMaxAnswer, false) {
			return nil, false
		}
		if _, duplicate := byID[answer.QuestionID]; duplicate {
			return nil, false
		}
		byID[answer.QuestionID] = answer
	}
	result := make(map[string]map[string][]string, len(questions))
	for _, question := range questions {
		answer, ok := byID[question.ID]
		if !ok {
			return nil, false
		}
		value := answer.Value
		if answer.Custom {
			if len(question.Options) > 0 && !question.IsOther {
				return nil, false
			}
			value = "user_note: " + value
		} else {
			if len(question.Options) == 0 {
				return nil, false
			}
			matched := false
			for _, option := range question.Options {
				if option.Label == value {
					matched = true
					break
				}
			}
			if !matched {
				return nil, false
			}
		}
		result[question.ID] = map[string][]string{"answers": {value}}
	}
	return result, true
}

func validLocalCodexQuestionText(value string, maxBytes int, empty bool) bool {
	trimmed := strings.TrimSpace(value)
	return len(value) <= maxBytes && utf8.ValidString(value) &&
		!strings.ContainsFunc(value, unicode.IsControl) && (empty || trimmed != "")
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
