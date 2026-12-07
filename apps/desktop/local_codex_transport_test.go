package main

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

type crashComputerSession struct {
	admissionClosed chan struct{}
}

func (*crashComputerSession) prepare(
	context.Context,
	context.Context,
	localCodexComputerScope,
	localCodexComputerItem,
) (string, error) {
	return "", nil
}

func (*crashComputerSession) review(localCodexComputerScope) (LocalCodexComputerStatus, string) {
	return LocalCodexComputerStatus{State: "idle"}, ""
}

func (*crashComputerSession) execute(
	context.Context,
	localCodexComputerScope,
	string,
	localCodexComputerItem,
) m1bComputerResult {
	return m1bComputerResult{}
}

func (*crashComputerSession) status(string) LocalCodexComputerStatus {
	return LocalCodexComputerStatus{State: "idle"}
}

func (*crashComputerSession) stop(localCodexComputerScope, bool) <-chan struct{} {
	done := make(chan struct{})
	close(done)
	return done
}

func (*crashComputerSession) busy() bool { return false }

func (s *crashComputerSession) closeAdmission() {
	select {
	case <-s.admissionClosed:
	default:
		close(s.admissionClosed)
	}
}

func (*crashComputerSession) close() {}

func transportTestClient(t *testing.T, output *os.File, computer *localCodexComputer) *localCodexClient {
	t.Helper()
	input, err := os.CreateTemp(t.TempDir(), "input")
	if err != nil {
		t.Fatal(err)
	}
	return &localCodexClient{
		input: input, output: output, stopProcess: func() {}, computer: computer,
		done: make(chan struct{}), waiting: make(map[uint64]chan localCodexRPCFrame),
		approvals:     make(map[string]localCodexPendingApproval),
		questions:     make(map[string]localCodexPendingQuestion),
		submissions:   make(map[string]localCodexSubmissionExecution),
		fileChanges:   make(map[localCodexItemKey]localCodexChangeSnapshot),
		turnDiffs:     make(map[localCodexTurnKey]localCodexDiffSnapshot),
		activeTurns:   make(map[string]localCodexTurnExecution),
		computerItems: make(map[localCodexItemKey]localCodexComputerItem),
	}
}

func awaitTransportClosed(t *testing.T, client *localCodexClient) {
	t.Helper()
	select {
	case <-client.Done():
	case <-time.After(time.Second):
		t.Fatal("App Server transport did not close")
	}
}

func TestLocalCodexTransportClosesOnBlockedWrite(t *testing.T) {
	input, peerInput, err := localCodexStdioPipe(true)
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	defer peerInput.Close()
	output, peerOutput, err := localCodexStdioPipe(false)
	if err != nil {
		t.Fatal(err)
	}
	defer output.Close()
	defer peerOutput.Close()
	stopped := make(chan struct{})
	client := &localCodexClient{
		input: input, output: output, stopProcess: func() { close(stopped) },
		writeLock: make(chan struct{}, 1), done: make(chan struct{}),
	}
	go client.readMessages()
	if err := client.write(t.Context(), map[string]string{"method": "initialized"}); err != nil {
		t.Fatalf("small write into the peer pipe failed: %v", err)
	}

	result := make(chan error, 1)
	deadline := time.Now().Add(250 * time.Millisecond)
	ctx, cancel := context.WithDeadline(t.Context(), deadline)
	defer cancel()
	go func() {
		result <- client.write(ctx, map[string]string{"params": strings.Repeat("x", localCodexMaxRequest/2)})
	}()
	select {
	case err := <-result:
		if !errors.Is(err, errLocalCodexUnavailable) || time.Now().Before(deadline) {
			t.Fatalf("write to the unresponsive peer returned before the expected timeout: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("write to the unresponsive peer exceeded the transport deadline")
	}
	awaitTransportClosed(t, client)
	select {
	case <-stopped:
	default:
		t.Fatal("the transport closed without stopping the process")
	}
}

func TestLocalCodexSubmissionReconcilesOnlyAfterAttemptingAWrite(t *testing.T) {
	input, peerInput, err := localCodexStdioPipe(true)
	if err != nil {
		t.Fatal(err)
	}
	defer peerInput.Close()
	output, peerOutput, err := localCodexStdioPipe(false)
	if err != nil {
		_ = input.Close()
		t.Fatal(err)
	}
	defer peerOutput.Close()
	client := &localCodexClient{
		input: input, output: output, stopProcess: func() {},
		writeLock: make(chan struct{}, 1), done: make(chan struct{}),
		waiting: make(map[uint64]chan localCodexRPCFrame), activeTurns: make(map[string]localCodexTurnExecution),
	}
	defer client.terminate()

	const clientID = "60000000-0000-4000-8000-000000000034"
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	_, uncertain, err := client.StartTurnWithClientID(
		canceled, localCodexFixtureThread, "fixture", "", "Canceled before writing", clientID, localCodexApprovalOnRequest,
	)
	if uncertain || !errors.Is(err, errLocalCodexTimeout) {
		t.Fatalf("canceled before write: uncertain=%t, err=%v", uncertain, err)
	}
	select {
	case <-client.Done():
		t.Fatal("pre-write cancellation closed the transport")
	default:
	}

	if err := peerInput.Close(); err != nil {
		t.Fatal(err)
	}
	_, uncertain, err = client.StartTurnWithClientID(
		t.Context(), localCodexFixtureThread, "fixture", "", "Write with no peer acknowledgment", clientID, localCodexApprovalOnRequest,
	)
	if !uncertain || err != nil {
		t.Fatalf("failed pipe write did not require reconciliation: uncertain=%t, err=%v", uncertain, err)
	}
	awaitTransportClosed(t, client)
}

func TestLocalCodexTransportBoundsReadFromStalledPeer(t *testing.T) {
	output, peerOutput, err := localCodexStdioPipe(false)
	if err != nil {
		t.Fatal(err)
	}
	defer output.Close()
	defer peerOutput.Close()
	if err := output.SetReadDeadline(time.Now().Add(50 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	result := make(chan error, 1)
	go func() {
		var buffer [1]byte
		_, err := output.Read(buffer[:])
		result <- err
	}()
	select {
	case err := <-result:
		if !errors.Is(err, os.ErrDeadlineExceeded) {
			t.Fatalf("read from the stalled peer returned %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("read from the stalled peer exceeded the transport deadline")
	}
}

func TestLocalCodexTransportIgnoresUnknownNotifications(t *testing.T) {
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	client := transportTestClient(t, reader, nil)
	go client.readMessages()
	if _, err := writer.WriteString(`{"method":"future/notification","params":{"value":1}}` + "\n"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-client.Done():
		t.Fatal("an unknown notification closed the transport")
	case <-time.After(50 * time.Millisecond):
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	awaitTransportClosed(t, client)
}

func TestLocalCodexTransportFailsClosedOnMalformedKnownNotifications(t *testing.T) {
	for _, frame := range []string{
		`{"method":"turn/started","params":{"threadId":"invalid","turn":{"id":"turn","status":"inProgress","items":[]}}}`,
		`{"method":"turn/completed","params":{"threadId":"11111111-1111-7111-8111-111111111111","turn":{"id":"turn","status":"inProgress","items":[]}}}`,
		`{"method":"item/started","params":{"threadId":"11111111-1111-7111-8111-111111111111","turnId":"turn","item":{"id":"item","type":"futureRequiredItem"}}}`,
		`{"method":"item/agentMessage/delta","params":{"threadId":"11111111-1111-7111-8111-111111111111","turnId":"turn","itemId":"item","delta":""}}`,
	} {
		reader, writer, err := os.Pipe()
		if err != nil {
			t.Fatal(err)
		}
		client := transportTestClient(t, reader, nil)
		go client.readMessages()
		if _, err := writer.WriteString(frame + "\n"); err != nil {
			t.Fatal(err)
		}
		awaitTransportClosed(t, client)
		if !client.protocolInvalid.Load() {
			t.Fatalf("known malformed notification did not record a protocol failure: %s", frame)
		}
		_ = writer.Close()
	}
}

func TestLocalCodexTransportFailsClosedOnPartialAndOversizedFrames(t *testing.T) {
	for _, test := range []struct {
		name    string
		prepare func(*os.File) error
	}{
		{
			name: "partial JSON",
			prepare: func(file *os.File) error {
				_, err := file.WriteString(`{"method":"turn/started"`)
				return err
			},
		},
		{
			name: "oversized frame",
			prepare: func(file *os.File) error {
				return file.Truncate(int64(localCodexMaxFrame + 1))
			},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			output, err := os.CreateTemp(t.TempDir(), "output")
			if err != nil {
				t.Fatal(err)
			}
			if err := test.prepare(output); err != nil {
				t.Fatal(err)
			}
			if _, err := output.Seek(0, 0); err != nil {
				t.Fatal(err)
			}
			client := transportTestClient(t, output, nil)
			go client.readMessages()
			awaitTransportClosed(t, client)
		})
	}
}

func TestLocalCodexTransportCrashClearsPendingStateAndComputerAdmission(t *testing.T) {
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	session := &crashComputerSession{admissionClosed: make(chan struct{})}
	computer := &localCodexComputer{session: session}
	client := transportTestClient(t, reader, computer)
	computer.client.Store(client)
	computerCanceled := make(chan struct{})
	client.approvals["approval"] = localCodexPendingApproval{}
	client.questions["question"] = localCodexPendingQuestion{}
	client.submissions["submission"] = localCodexSubmissionExecution{}
	client.fileChanges[localCodexItemKey{}] = localCodexChangeSnapshot{}
	client.turnDiffs[localCodexTurnKey{}] = localCodexDiffSnapshot{}
	client.activeTurns["thread"] = localCodexTurnExecution{
		turnID: "turn",
		cancelComputer: func() {
			select {
			case <-computerCanceled:
			default:
				close(computerCanceled)
			}
		},
	}
	client.computerItems[localCodexItemKey{}] = localCodexComputerItem{}
	go client.readMessages()
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	awaitTransportClosed(t, client)
	select {
	case <-session.admissionClosed:
	default:
		t.Fatal("transport crash left Computer Use admission open")
	}
	select {
	case <-computerCanceled:
	default:
		t.Fatal("transport crash left the Computer Use turn context active")
	}
	client.mu.Lock()
	defer client.mu.Unlock()
	if len(client.waiting) != 0 || len(client.approvals) != 0 ||
		len(client.questions) != 0 || len(client.submissions) != 0 ||
		len(client.fileChanges) != 0 || len(client.turnDiffs) != 0 ||
		len(client.activeTurns) != 0 || len(client.computerItems) != 0 {
		t.Fatalf("transport crash retained runtime state: %+v", client)
	}
}
