package main

import "testing"

func TestCodexCompatibilityPinsCurrentStableAndLegacyComputerMCP(t *testing.T) {
	if localCodexMinimumVersion != "0.174.0" {
		t.Fatalf("minimum Codex version = %q", localCodexMinimumVersion)
	}
	if localCodexComputerMCPProtocolVersion != "2025-11-25" {
		t.Fatalf("Computer MCP protocol = %q", localCodexComputerMCPProtocolVersion)
	}
}

func TestRecoveredHistoryInterruptsOnlyTurnsMissingFromTheNewRuntime(t *testing.T) {
	const thread = "11111111-1111-7111-8111-111111111111"
	const turnID = "turn-one"
	client := &localCodexClient{
		activeTurns: make(map[string]localCodexTurnExecution),
	}
	turn := LocalCodexTurn{
		ID: turnID, Status: "inProgress",
		Items: []LocalCodexItem{{ID: "item-one", Kind: "command", Status: "inProgress"}},
	}
	recovered := client.projectRecoveredTurn(thread, turn)
	if recovered.Status != "interrupted" || recovered.Items[0].Status != "failed" {
		t.Fatalf("stale turn remained active: %+v", recovered)
	}
	client.activeTurns[thread] = localCodexTurnExecution{turnID: turnID}
	active := client.projectRecoveredTurn(thread, turn)
	if active.Status != "inProgress" || active.Items[0].Status != "inProgress" {
		t.Fatalf("current runtime turn was interrupted: %+v", active)
	}
}

func TestLocalCodexActiveWorkIncludesTurnsApprovalsAndComputerUse(t *testing.T) {
	client := &localCodexClient{
		activeTurns:   map[string]localCodexTurnExecution{},
		approvals:     map[string]localCodexPendingApproval{},
		computerItems: map[localCodexItemKey]localCodexComputerItem{},
	}
	desktop := &Desktop{}
	desktop.localCodex.run = &desktopLocalCodexRun{client: client}
	if desktop.localCodexHasActiveWork() {
		t.Fatal("idle runtime was reported active")
	}
	client.activeTurns["thread"] = localCodexTurnExecution{turnID: "turn"}
	if !desktop.localCodexHasActiveWork() {
		t.Fatal("active turn was not reported")
	}
	delete(client.activeTurns, "thread")
	client.approvals["approval"] = localCodexPendingApproval{}
	if !desktop.localCodexHasActiveWork() {
		t.Fatal("pending approval was not reported")
	}
	delete(client.approvals, "approval")
	client.questions = map[string]localCodexPendingQuestion{
		"question": {view: LocalCodexQuestionRequest{ID: "question"}},
	}
	if !desktop.localCodexHasActiveWork() {
		t.Fatal("pending question was not reported")
	}
	delete(client.questions, "question")
	client.computerItems[localCodexItemKey{}] = localCodexComputerItem{}
	if !desktop.localCodexHasActiveWork() {
		t.Fatal("active Computer Use item was not reported")
	}
}
