package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"
)

func TestLocalCodexUpdateAdmissionFencesSubmittingAndNativeTurns(t *testing.T) {
	d := &Desktop{desktopWorkbench: true}
	d.localCodex.acquireKeepRunning = func() func() { return func() {} }
	t.Cleanup(d.releaseLocalCodexKeepRunning)
	client := &localCodexClient{done: make(chan struct{}), activeTurns: make(map[string]localCodexTurnExecution)}
	run := &desktopLocalCodexRun{ctx: t.Context(), client: client}
	d.localCodex.run = run
	acquire := newDesktopUpdates(d).acquire
	end, err := d.beginLocalCodexSubmit(run)
	if err != nil {
		t.Fatal(err)
	}
	if lease, err := acquire(t.Context()); lease != nil || !errors.Is(err, errUpdateAdmissionBusy) {
		t.Fatalf("a pending submission admitted install: %v %v", lease, err)
	}
	end()

	const thread = "11111111-1111-7111-8111-111111111111"
	const turn = "22222222-2222-7222-8222-222222222222"
	client.mu.Lock()
	client.activeTurns[thread] = localCodexTurnExecution{requestID: 1}
	client.mu.Unlock()
	if lease, err := acquire(t.Context()); lease != nil || !errors.Is(err, errUpdateAdmissionBusy) {
		t.Fatalf("an unresolved native start admitted install: %v %v", lease, err)
	}
	client.handleNotification("turn/started", json.RawMessage(`{"threadId":"`+thread+`","turn":{"id":"`+turn+`","status":"inProgress"}}`))
	if lease, err := acquire(t.Context()); lease != nil || !errors.Is(err, errUpdateAdmissionBusy) {
		t.Fatalf("an active native turn admitted install: %v %v", lease, err)
	}
	client.handleNotification("turn/completed", json.RawMessage(`{"threadId":"`+thread+`","turn":{"id":"`+turn+`","status":"completed"}}`))
	lease, err := acquire(t.Context())
	if err != nil || lease == nil {
		t.Fatalf("the completed turn still blocks update admission: %v", err)
	}
	if _, err := d.beginLocalCodexSubmit(run); !errors.Is(err, errLocalCodexBusy) {
		t.Fatalf("install admission still permits new submissions: %v", err)
	}
	lease.release()
	lease, err = acquire(t.Context())
	if err != nil || lease == nil {
		t.Fatalf("the released guard blocks the next update: %v", err)
	}
	lease.release()
}

func TestLocalCodexUpdateAdmissionBlocksFutureRuntimeAndPreservesLegacy(t *testing.T) {
	d := &Desktop{desktopWorkbench: true}
	acquire := newDesktopUpdates(d).acquire
	lease, err := acquire(t.Context())
	if err != nil || lease == nil {
		t.Fatalf("absent Codex blocks app update: %v", err)
	}
	if attempt, err := acquire(t.Context()); attempt != nil || !errors.Is(err, errUpdateAdmissionBusy) {
		t.Fatalf("a held no-Codex admission was replaced: %v %v", attempt, err)
	}
	if _, err := d.beginLocalCodexSubmit(&desktopLocalCodexRun{}); !errors.Is(err, errLocalCodexBusy) {
		t.Fatalf("the no-Codex update allowed submission: %v", err)
	}
	lease.release()
	run := &desktopLocalCodexRun{ctx: t.Context()}
	d.localCodex.run = run
	if lease, err := acquire(t.Context()); lease != nil || !errors.Is(err, errUpdateAdmissionBusy) {
		t.Fatalf("an app-server launch admitted install before its handshake: %v %v", lease, err)
	}
	stopped := make(chan struct{})
	close(stopped)
	run.client = &localCodexClient{done: stopped}
	if lease, err := acquire(t.Context()); lease != nil || !errors.Is(err, errUpdateAdmissionBusy) {
		t.Fatalf("transport exit admitted install before host cleanup: %v %v", lease, err)
	}
	d.localCodex.run = nil
	if lease, err := acquire(t.Context()); lease == nil || err != nil {
		t.Fatalf("host cleanup did not release update admission: %v %v", lease, err)
	} else {
		lease.release()
	}
	legacy := &Desktop{}
	if lease, err := newDesktopUpdates(legacy).acquire(t.Context()); err != nil || lease == nil {
		t.Fatalf("legacy no-runtime update admission changed: %v", err)
	} else {
		lease.release()
	}
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	if lease, err := acquire(canceled); lease != nil || !errors.Is(err, errUpdateAdmissionUnavailable) {
		t.Fatalf("canceled update admitted: %v %v", lease, err)
	}
}

func TestServerSwitchFencesLateLocalCodexSubmission(t *testing.T) {
	d := &Desktop{}
	newRun := func() *desktopLocalCodexRun {
		ctx, cancel := context.WithCancel(t.Context())
		t.Cleanup(cancel)
		// No process is running behind this admission fixture.
		done := make(chan struct{})
		close(done)
		return &desktopLocalCodexRun{
			ctx: ctx, cancel: cancel, done: done, client: &localCodexClient{done: make(chan struct{})},
		}
	}
	d.localCodex.run = newRun()
	releaseOld, err := d.beginLocalCodexSubmit(d.localCodex.run)
	if err != nil {
		t.Fatal(err)
	}
	d.deactivateServerForChange()
	d.configure(testServerProfile("https://new.example.test"), &memoryCredentialStore{}, t.TempDir())
	d.localCodex.run = newRun()
	releaseNew, err := d.beginLocalCodexSubmit(d.localCodex.run)
	if err != nil {
		t.Fatal(err)
	}
	defer releaseNew()

	releaseOld()
	if lease, err := d.acquireLocalCodexUpdate(t.Context()); lease != nil || !errors.Is(err, errUpdateAdmissionBusy) {
		t.Fatalf("late submission cleanup cleared the new server's admission guard: %v, %v", lease, err)
	}
}

func TestServerSwitchFencesLateLocalCodexUpdateRelease(t *testing.T) {
	d := &Desktop{}
	oldLease, err := d.acquireLocalCodexUpdate(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	d.deactivateServerForChange()
	d.configure(testServerProfile("https://new.example.test"), &memoryCredentialStore{}, t.TempDir())
	newLease, err := d.acquireLocalCodexUpdate(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer newLease.release()

	oldLease.release()
	if lease, err := d.acquireLocalCodexUpdate(t.Context()); lease != nil || !errors.Is(err, errUpdateAdmissionBusy) {
		t.Fatalf("late update cleanup cleared the new server's update guard: %v, %v", lease, err)
	}
}

func TestLocalCodexUpdateAdmissionFencesLateNativeStartReply(t *testing.T) {
	for _, reject := range []bool{false, true} {
		t.Run(fmt.Sprintf("native-reject-%t", reject), func(t *testing.T) {
			clientInput, peerInput, err := localCodexStdioPipe(true)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = peerInput.Close(); _ = clientInput.Close() })
			clientOutput, peerOutput, err := localCodexStdioPipe(false)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = clientOutput.Close(); _ = peerOutput.Close() })
			events := make(chan LocalCodexEvent, 2)
			d := &Desktop{desktopWorkbench: true}
			scheduled := make(chan func(), 2)
			holds := 0
			d.localCodex.dispatchActivity = func(fn func()) { scheduled <- fn }
			d.localCodex.acquireKeepRunning = func() func() {
				holds++
				return func() { holds-- }
			}
			client := &localCodexClient{
				input: clientInput, output: clientOutput, stopProcess: func() {},
				writeLock: make(chan struct{}, 1), done: make(chan struct{}),
				waiting: make(map[uint64]chan localCodexRPCFrame), activeTurns: make(map[string]localCodexTurnExecution),
				activityChanged: d.scheduleLocalCodexActivitySync,
			}
			run := &desktopLocalCodexRun{ctx: t.Context(), client: client}
			d.localCodex.run = run
			client.publish = func(event LocalCodexEvent) {
				d.emitLocalCodexEvent(run, event)
				events <- event
			}
			go client.readMessages()
			t.Cleanup(client.terminate)
			acquire := newDesktopUpdates(d).acquire
			const thread = "11111111-1111-7111-8111-111111111111"
			const turn = "22222222-2222-7222-8222-222222222222"
			end, err := d.beginLocalCodexSubmit(run)
			if err != nil {
				t.Fatal(err)
			}
			reconcile := func() {
				t.Helper()
				select {
				case fn := <-scheduled:
					fn()
				default:
					t.Fatal("activity transition did not schedule a power reconciliation")
				}
			}
			caller, cancel := context.WithCancel(t.Context())
			defer cancel()
			returned := make(chan error, 1)
			go func() {
				_, err := client.StartTurn(caller, thread, "fixture-model", "", "Synthetic prompt")
				returned <- err
			}()
			requests := make(chan localCodexRPCFrame, 1)
			go func() {
				var request localCodexRPCFrame
				if err := json.NewDecoder(peerInput).Decode(&request); err == nil {
					requests <- request
				}
				close(requests)
			}()
			var request localCodexRPCFrame
			select {
			case request = <-requests:
				if request.Method != "turn/start" {
					t.Fatalf("expected actual native start frame: %s", request.Method)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("peer did not receive the start request")
			}
			cancel()
			select {
			case err := <-returned:
				if !errors.Is(err, errLocalCodexTimeout) {
					t.Fatalf("canceled caller returned %v", err)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("canceled caller still waits for the native reply")
			}
			end()
			reconcile()
			if holds != 1 {
				t.Fatalf("pending native reply holds = %d, want 1", holds)
			}
			if lease, err := acquire(t.Context()); lease != nil || !errors.Is(err, errUpdateAdmissionBusy) {
				t.Fatalf("a sent start with no caller or reply admitted install: %v %v", lease, err)
			}
			reply := fmt.Sprintf(`{"id":%s,"result":{"turn":{"id":%q,"status":"inProgress"}}}`, request.ID, turn)
			if reject {
				reply = fmt.Sprintf(`{"id":%s,"error":{"code":-32602,"message":"Fixture rejected turn"}}`, request.ID)
			}
			if _, err := fmt.Fprintln(peerOutput, reply); err != nil {
				t.Fatal(err)
			}
			// An event on the same stdio stream fences all prior frames.
			if _, err := fmt.Fprintf(peerOutput, `{"method":"item/agentMessage/delta","params":{"threadId":%q,"turnId":%q,"itemId":"fence","delta":"fixture"}}`+"\n", thread, turn); err != nil {
				t.Fatal(err)
			}
			select {
			case <-events:
			case <-time.After(3 * time.Second):
				t.Fatal("the native reader did not reach the fence")
			}
			if !reject {
				if len(scheduled) != 0 {
					t.Fatal("an assistant delta scheduled a power reconciliation")
				}
				if lease, err := acquire(t.Context()); lease != nil || !errors.Is(err, errUpdateAdmissionBusy) {
					t.Fatalf("the late correlated start reply admitted install: %v %v", lease, err)
				}
				if _, err := fmt.Fprintf(peerOutput, `{"method":"turn/completed","params":{"threadId":%q,"turn":{"id":%q,"status":"completed"}}}`+"\n", thread, turn); err != nil {
					t.Fatal(err)
				}
				select {
				case <-events:
				case <-time.After(3 * time.Second):
					t.Fatal("the native reader did not observe completion")
				}
			}
			reconcile()
			if holds != 0 {
				t.Fatalf("terminal native result holds = %d, want 0", holds)
			}
			if lease, err := acquire(t.Context()); lease == nil || err != nil {
				t.Fatalf("terminal native result did not release update admission: %v %v", lease, err)
			} else {
				lease.release()
			}
		})
	}
}
