package main

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
)

func stubArtifactDiscardDialog(t *testing.T, action func(mygo.MessageOptions) int) {
	t.Helper()
	previous := showArtifactDiscardDialog
	showArtifactDiscardDialog = func(opts mygo.MessageOptions) (mygo.MessageResult, error) {
		return mygo.MessageResult{Button: action(opts)}, nil
	}
	t.Cleanup(func() { showArtifactDiscardDialog = previous })
}

func TestLocalCodexArtifactEditorWindowCloseHidesOrConfirmsOnce(t *testing.T) {
	d := &Desktop{closeToTray: true}
	d.localCodex.setArtifactEditorStateLocked(artifactEditorDirty, accountLease{})
	calls := 0
	choice := 0
	stubArtifactDiscardDialog(t, func(opts mygo.MessageOptions) int {
		calls++
		if opts.DefaultButton != 0 || opts.CancelButton != 0 ||
			!slices.Equal(opts.DestructiveButtons, []int{1}) || len(opts.Buttons) != 2 {
			t.Errorf("discard prompt did not make Cancel the default: %+v", opts)
		}
		if err := d.confirmArtifactEditorDeparture(nil); !errors.Is(err, errArtifactEditorCanceled) {
			t.Errorf("a nested close did not stop at the open prompt: %v", err)
		}
		return choice
	})
	hidden := 0
	hide := func() { hidden++ }
	event := &mygo.CloseEvent{}
	d.closeMainWindow(event, hide)
	if !event.DefaultPrevented() || hidden != 1 || calls != 0 {
		t.Fatalf("tray close changed the window or prompted: prevented=%v hides=%d prompts=%d", event.DefaultPrevented(), hidden, calls)
	}
	if editor, _ := d.artifactEditorState(); editor != artifactEditorDirty {
		t.Fatalf("hiding cleared the draft marker: %v", editor)
	}

	d.closeToTray = false
	event = &mygo.CloseEvent{}
	d.closeMainWindow(event, hide)
	if !event.DefaultPrevented() || calls != 1 {
		t.Fatalf("canceling did not keep the workbench open: prevented=%v prompts=%d", event.DefaultPrevented(), calls)
	}
	choice = 1
	event = &mygo.CloseEvent{}
	d.closeMainWindow(event, hide)
	if event.DefaultPrevented() || calls != 2 || hidden != 1 {
		t.Fatalf("confirmed discard did not allow destruction: prevented=%v prompts=%d hides=%d", event.DefaultPrevented(), calls, hidden)
	}
}

func TestLocalCodexArtifactEditorKeepsProtectionWhileDiscardPromptIsOpen(t *testing.T) {
	d := &Desktop{session: &sessionTransport{}}
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	lease, _ := d.account.lease()
	if err := d.reportArtifactEditorState(d.session, artifactEditorEditing, lease); err != nil {
		t.Fatal(err)
	}
	choice := 0
	stubArtifactDiscardDialog(t, func(mygo.MessageOptions) int {
		before, revision := d.artifactEditorState()
		for _, editor := range []localCodexArtifactEditorState{artifactEditorDirty, artifactEditorSaving} {
			if err := d.reportArtifactEditorState(d.session, editor, lease); !errors.Is(err, errLocalCodexBusy) {
				t.Errorf("a discard prompt accepted the state %s: %v", editor, err)
			}
		}
		if got, latest := d.artifactEditorState(); got != before || latest != revision {
			t.Errorf("a rejected state changed the editor guard: %s (%d) to %s (%d)", before, revision, got, latest)
		}
		return choice
	})
	if err := d.confirmArtifactEditorDeparture(nil); !errors.Is(err, errArtifactEditorCanceled) {
		t.Fatalf("discard cancellation allowed departure: %v", err)
	}
	if editor, _ := d.artifactEditorState(); editor != artifactEditorEditing {
		t.Fatalf("discard cancellation removed the edit guard: %s", editor)
	}
	if err := d.reportArtifactEditorState(d.session, artifactEditorDirty, lease); err != nil {
		t.Fatalf("the editor could not report changes after cancellation: %v", err)
	}
	choice = 1
	if err := d.confirmArtifactEditorDeparture(nil); err != nil {
		t.Fatalf("discard confirmation did not allow departure: %v", err)
	}
	if editor, _ := d.artifactEditorState(); editor != artifactEditorDirty {
		t.Fatalf("discard confirmation removed protection before departure committed: %s", editor)
	}
}

func TestLocalCodexArtifactEditorQuitAndStagedRestart(t *testing.T) {
	for _, scenario := range []struct {
		name          string
		state         localCodexArtifactEditorState
		actualSave    bool
		sessionEnding bool
		restarting    bool
		choice        int
		prevented     bool
		prompts       int
	}{
		{name: "dirty cancel", state: artifactEditorDirty, prevented: true, prompts: 1},
		{name: "dirty confirm", state: artifactEditorDirty, choice: 1, prompts: 1},
		{name: "first edit admission", state: artifactEditorEditing, prevented: true, prompts: 1},
		{name: "reported save", state: artifactEditorSaving, prevented: true},
		{name: "native save even with a clean report", actualSave: true, prevented: true},
		{name: "OS session end", state: artifactEditorDirty, actualSave: true, sessionEnding: true},
		{name: "late draft before staged restart", state: artifactEditorDirty, restarting: true, prevented: true, prompts: 1},
		{name: "confirmed staged restart", state: artifactEditorDirty, restarting: true, choice: 1, prompts: 1},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			d := &Desktop{}
			d.localCodex.artifactSaving = scenario.actualSave
			d.localCodex.setArtifactEditorStateLocked(scenario.state, accountLease{})
			if scenario.restarting {
				d.updates = newDesktopUpdates(d)
				d.updates.restarting = true
			}
			prompts := 0
			stubArtifactDiscardDialog(t, func(mygo.MessageOptions) int {
				prompts++
				return scenario.choice
			})
			event := &mygo.QuitEvent{SessionEnding: scenario.sessionEnding}
			d.beforeQuit(event)
			if event.DefaultPrevented() != scenario.prevented || prompts != scenario.prompts || d.quitting.Load() == scenario.prevented {
				t.Fatalf("quit prevented=%v, prompts=%d, quitting=%v", event.DefaultPrevented(), prompts, d.quitting.Load())
			}
			if scenario.prevented && scenario.restarting {
				d.updateQuitCanceled()
				if d.updates.restartingForQuit() {
					t.Fatal("canceling made the staged update impossible to retry")
				}
			}
		})
	}
}

func TestLocalCodexArtifactEditorServerChangeRequiresClosingTheEditor(t *testing.T) {
	d := &Desktop{}
	root := t.TempDir()
	old := testServerProfile("https://old.example.test")
	next := testServerProfile("https://new.example.test")
	profiles := newServerProfileStore(root)
	if err := profiles.Save(old); err != nil {
		t.Fatal(err)
	}
	credentials := &memoryCredentialStore{}
	d.configure(old, credentials, root)
	current := d.session
	seedRefreshSession(t, current, strings.Repeat("a", 64), time.Now().Add(time.Hour))
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	lease, _ := d.account.lease()
	d.localCodex.setArtifactEditorStateLocked(artifactEditorDirty, lease)
	stubArtifactDiscardDialog(t, func(mygo.MessageOptions) int {
		t.Error("changing servers prompted while the old workbench was still editable")
		return 0
	})
	if previous, err := d.beginServerChange(next); previous != nil || err == nil || err.Error() != "DESKTOP_ARTIFACT_EDITOR_OPEN" {
		t.Fatalf("the open editor did not block the server change: %p, %v", previous, err)
	}
	if stored, err := profiles.Load(); err != nil || *stored != old {
		t.Fatalf("canceling replaced the saved profile: %v, %v", stored, err)
	}
	if d.session != current || current.signOutPending.Load() ||
		!storeHasSession(credentials) || !d.localCodexLeaseAuthorized(lease, true) {
		t.Fatal("canceling invalidated the prior sign-in")
	}
	if editor, _ := d.artifactEditorState(); editor != artifactEditorDirty {
		t.Fatal("canceling cleared the draft marker")
	}

	d.localCodex.artifactSaving = true
	if previous, err := d.beginServerChange(next); previous != nil || !errors.Is(err, errArtifactEditorSaving) {
		t.Fatalf("native save permitted switching: %p, %v", previous, err)
	}
	d.localCodex.artifactSaving = false
	d.localCodex.setArtifactEditorStateLocked(artifactEditorClean, accountLease{})
	if previous, err := d.beginServerChange(next); previous != current || err != nil || !current.signOutPending.Load() {
		t.Fatalf("closing the editor did not allow a server change: %p, %v", previous, err)
	}
}

func TestLocalCodexArtifactEditorFencesUpdateAndNativeSaveInBothOrders(t *testing.T) {
	d := &Desktop{session: &sessionTransport{}}
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	lease, _ := d.account.lease()
	run := &desktopLocalCodexRun{lease: lease, ctx: t.Context(), client: &localCodexClient{done: make(chan struct{})}}
	d.localCodex.run = run

	endSave, err := d.beginLocalCodexMutation(run, true)
	if err != nil {
		t.Fatal(err)
	}
	if update, err := d.acquireLocalCodexUpdate(t.Context()); update != nil || !errors.Is(err, errUpdateAdmissionBusy) {
		t.Fatalf("an in-flight save admitted staging: %v, %v", update, err)
	}
	event := &mygo.CloseEvent{}
	d.closeMainWindow(event, func() { t.Error("window was hidden with the tray disabled") })
	if !event.DefaultPrevented() {
		t.Fatal("an in-flight save allowed the window to be destroyed")
	}
	endSave()

	for _, editor := range []localCodexArtifactEditorState{artifactEditorEditing, artifactEditorDirty} {
		if err := d.reportArtifactEditorState(d.session, editor, lease); err != nil {
			t.Fatal(err)
		}
		if update, err := d.acquireLocalCodexUpdate(t.Context()); update != nil || !errors.Is(err, errUpdateAdmissionBusy) {
			t.Fatalf("an admitted %s editor let staging start: %v, %v", editor, update, err)
		}
	}
	d.localCodex.setArtifactEditorStateLocked(artifactEditorClean, accountLease{})

	update, err := d.acquireLocalCodexUpdate(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer update.release()
	if end, err := d.beginLocalCodexMutation(run, true); end != nil || !errors.Is(err, errLocalCodexBusy) {
		t.Fatalf("an admitted update allowed a native save: %v", err)
	}
	for _, editor := range []localCodexArtifactEditorState{artifactEditorEditing, artifactEditorDirty} {
		if err := d.reportArtifactEditorState(d.session, editor, lease); !errors.Is(err, errLocalCodexBusy) {
			t.Fatalf("an admitted update let a %s editor accept input: %v", editor, err)
		}
	}
}

func TestLocalCodexArtifactSaveReleasesItsGuardWhenTheRuntimeEnds(t *testing.T) {
	d := &Desktop{session: &sessionTransport{}}
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	lease, _ := d.account.lease()
	ctx, cancel := context.WithCancel(t.Context())
	input, childInput, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	childOutput, output, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	client := &localCodexClient{
		input: childInput, output: output, stopProcess: func() {},
		writeLock: make(chan struct{}, 1), done: make(chan struct{}), reaped: make(chan struct{}),
		waiting: make(map[uint64]chan localCodexRPCFrame), approvals: make(map[string]localCodexPendingApproval),
		questions: make(map[string]localCodexPendingQuestion), submissions: make(map[string]localCodexSubmissionExecution),
		fileChanges:   make(map[localCodexItemKey]localCodexChangeSnapshot),
		turnDiffs:     make(map[localCodexTurnKey]localCodexDiffSnapshot),
		activeTurns:   make(map[string]localCodexTurnExecution),
		computerItems: make(map[localCodexItemKey]localCodexComputerItem),
	}
	go client.readMessages()
	go func() {
		close(client.reaped)
		_ = childInput.Close()
		_ = childOutput.Close()
	}()
	run := &desktopLocalCodexRun{lease: lease, ctx: ctx, cancel: cancel, done: make(chan struct{}), client: client}
	d.localCodex.run = run
	if _, err := d.beginLocalCodexMutation(run, true); err != nil {
		t.Fatal(err)
	}
	cancel()
	d.watchLocalCodex(run, nil)
	_ = input.Close()
	_ = output.Close()

	if update, err := d.acquireLocalCodexUpdate(t.Context()); update == nil || err != nil {
		t.Fatalf("the ended runtime kept update admission blocked: %v, %v", update, err)
	} else {
		update.release()
	}
	next := &desktopLocalCodexRun{lease: lease, ctx: t.Context(), client: &localCodexClient{done: make(chan struct{})}}
	d.localCodex.run = next
	end, err := d.beginLocalCodexMutation(next, true)
	if err != nil {
		t.Fatalf("the ended runtime kept later saves blocked: %v", err)
	}
	end()
}

func TestLocalCodexArtifactEditorRetriesAfterCredentialDeletionFails(t *testing.T) {
	d := &Desktop{}
	root := t.TempDir()
	old := testServerProfile("https://old.example.test")
	next := testServerProfile("https://new.example.test")
	profiles := newServerProfileStore(root)
	if err := profiles.Save(old); err != nil {
		t.Fatal(err)
	}
	credentials := &memoryCredentialStore{}
	deleting, resume := make(chan struct{}), make(chan struct{})
	d.configure(old, serverSwitchObservingStore{
		credentialStore: credentials,
		beforeDelete: func() {
			close(deleting)
			<-resume
		},
	}, root)
	seedRefreshSession(t, d.session, strings.Repeat("a", 64), time.Now().Add(time.Hour))
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	lease, _ := d.account.lease()
	credentials.fail = true
	previous, err := d.beginServerChange(next)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- saveServerChange(root, next, previous) }()
	select {
	case <-deleting:
	case <-time.After(5 * time.Second):
		close(resume)
		t.Fatal("server switch did not begin deleting the old credential")
	}

	for _, editor := range []localCodexArtifactEditorState{artifactEditorEditing, artifactEditorDirty} {
		if err := d.reportArtifactEditorState(previous, editor, lease); !errors.Is(err, errAccountRequired) {
			t.Errorf("credential deletion allowed a %s editor to accept input: %v", editor, err)
		}
	}
	close(resume)
	if err := <-done; !errors.Is(err, errDesktopCredentialStoreUnavailable) {
		t.Fatalf("credential deletion error = %v", err)
	}
	credentials.fail = false
	if err := d.reportArtifactEditorState(previous, artifactEditorEditing, lease); err != nil {
		t.Fatalf("failed credential deletion blocked edit admission on the old server: %v", err)
	}
	if stored, err := profiles.Load(); err != nil || stored == nil || *stored != old ||
		!storeHasSession(credentials) || !d.localCodexLeaseAuthorized(lease, true) {
		t.Fatalf("failed credential deletion changed the old server or login: %+v, %v", stored, err)
	}
}

func TestLocalCodexArtifactEditorRejectsAnEarlierAccountGeneration(t *testing.T) {
	d := &Desktop{session: &sessionTransport{}}
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	previous, _ := d.account.lease()
	d.account.clear()
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	current, _ := d.account.lease()
	for _, editor := range []localCodexArtifactEditorState{artifactEditorEditing, artifactEditorDirty} {
		if err := d.reportArtifactEditorState(d.session, editor, previous); !errors.Is(err, errAccountRequired) {
			t.Errorf("previous login admitted a %s editor: %v", editor, err)
		}
	}
	if err := d.reportArtifactEditorState(d.session, artifactEditorEditing, current); err != nil {
		t.Fatalf("current login could not edit: %v", err)
	}
}

func TestLocalCodexArtifactEditorRejectsUnboundAndUnknownReports(t *testing.T) {
	d := &Desktop{desktopWorkbench: true, session: &sessionTransport{}, dataRoot: t.TempDir()}
	if err := d.SetLocalCodexArtifactEditorState(t.Context(), "dirty"); err == nil {
		t.Fatal("state report from another caller was admitted")
	}
	if err := d.SetLocalCodexArtifactEditorState(t.Context(), "busy"); err == nil || err.Error() != "VALIDATION_ERROR" {
		t.Fatalf("unknown state = %v", err)
	}
	if err := d.ReloadPage(t.Context()); err == nil || err.Error() != "DESKTOP_CALLER_FORBIDDEN" {
		t.Fatalf("reload from an unbound caller = %v", err)
	}
}

func TestMainContextMenuRetainsEditingWithoutUnguardedNavigation(t *testing.T) {
	navigation := []string{mygo.ContextMenuReload, mygo.ContextMenuBack, mygo.ContextMenuForward}
	editing := []string{mygo.ContextMenuCut, mygo.ContextMenuCopy, mygo.ContextMenuPaste}
	menu := mygo.NewMenu(nil)
	for _, id := range slices.Concat(navigation, editing) {
		menu.Append(&mygo.MenuItem{ID: id, Label: id})
	}
	removeUnguardedContextMenuNavigation(&mygo.ContextMenuEvent{Menu: menu})
	for _, id := range navigation {
		if menu.ItemByID(id) != nil {
			t.Errorf("unguarded context-menu item %q remains", id)
		}
	}
	for _, id := range editing {
		if menu.ItemByID(id) == nil {
			t.Errorf("editing context-menu item %q was removed", id)
		}
	}
}

func TestLocalCodexArtifactEditorNativeCopyCoversEveryLocale(t *testing.T) {
	for _, tag := range []string{"zh-CN", "en-US", "es-ES", "pt-BR", "fr-FR", "ja-JP"} {
		for _, key := range []string{"artifactUnsavedTitle", "artifactEditorOpenTitle", "artifactUnsavedDetail", "artifactDiscardChanges", "artifactSaveInProgress", "artifactHistoryBlocked", "artifactServerSwitchBlocked", "reloadPage", "forceReloadPage"} {
			if _, lang, ok := locales.Catalog.Message(tag, key); !ok || lang != tag {
				t.Errorf("%s/%s resolved to %q", tag, key, lang)
			}
		}
	}
}
