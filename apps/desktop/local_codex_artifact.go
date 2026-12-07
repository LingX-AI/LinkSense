package main

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

const localCodexPreviewLimit = 256 << 10

var (
	errLocalCodexArtifact = errors.New("DESKTOP_CODEX_ARTIFACT_UNAVAILABLE")
	showItemInFolder      = func(path string) { mygo.Shell.ShowItemInFolder(path) }
)

type LocalCodexArtifact struct {
	Name  string `json:"name"`
	State string `json:"state"`
	Text  string `json:"text,omitempty"`
}

func (d *Desktop) localCodexArtifactPath(
	ctx context.Context, run *desktopLocalCodexRun, threadID, path string,
) (string, string, error) {
	thread, err := run.client.Read(ctx, threadID)
	if err != nil {
		return "", "", err
	}
	root, err := d.localCodexWorkspacePath(thread.Cwd)
	if err != nil || root != thread.Cwd {
		return "", "", errLocalCodexArtifact
	}
	name, err := localCodexArtifactName(root, path)
	return root, name, err
}

func localCodexArtifactName(root, path string) (string, error) {
	if len(path) > 4096 || strings.ContainsAny(path, "\r\n\\\x00") {
		return "", errLocalCodexArtifact
	}
	if filepath.IsAbs(path) {
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return "", errLocalCodexArtifact
		}
		path = rel
	}
	if !validLocalRelativePath(path, false) {
		return "", errLocalCodexArtifact
	}
	full := filepath.Join(root, path)
	canonical, err := filepath.EvalSymlinks(full)
	if err != nil || canonical != full {
		return "", errLocalCodexArtifact
	}
	return path, nil
}

func readLocalCodexArtifact(root, name string) (LocalCodexArtifact, error) {
	dir, err := os.OpenRoot(root)
	if err != nil {
		return LocalCodexArtifact{}, errLocalCodexArtifact
	}
	defer dir.Close()
	info, err := dir.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return LocalCodexArtifact{}, errLocalCodexArtifact
	}
	if info.Size() > localCodexPreviewLimit {
		return LocalCodexArtifact{Name: filepath.Base(name), State: "unsupported"}, nil
	}
	file, err := dir.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return LocalCodexArtifact{}, errLocalCodexArtifact
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return LocalCodexArtifact{}, errLocalCodexArtifact
	}
	data, err := io.ReadAll(io.LimitReader(file, localCodexPreviewLimit+1))
	if err != nil {
		return LocalCodexArtifact{}, errLocalCodexArtifact
	}
	if len(data) > localCodexPreviewLimit || !utf8.Valid(data) || strings.ContainsRune(string(data), 0) {
		return LocalCodexArtifact{Name: filepath.Base(name), State: "unsupported"}, nil
	}
	return LocalCodexArtifact{Name: filepath.Base(name), State: "text", Text: string(data)}, nil
}

func (d *Desktop) ReadLocalCodexArtifact(ctx context.Context, threadID, path string) (LocalCodexArtifact, error) {
	return withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexArtifact, error) {
		root, name, err := d.localCodexArtifactPath(ctx, run, threadID, path)
		if err != nil {
			return LocalCodexArtifact{}, err
		}
		return readLocalCodexArtifact(root, name)
	})
}

func (d *Desktop) RevealLocalCodexArtifact(ctx context.Context, threadID, path string) error {
	_, err := withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (struct{}, error) {
		root, name, err := d.localCodexArtifactPath(ctx, run, threadID, path)
		if err != nil {
			return struct{}{}, err
		}
		result := error(errLocalCodexArtifact)
		mygo.RunOnMain(func() {
			if _, err := localCodexArtifactName(root, name); err != nil {
				result = err
				return
			}
			full := filepath.Join(root, name)
			info, err := os.Lstat(full)
			if err != nil || !info.Mode().IsRegular() {
				return
			}
			if d.checkCaller(ctx) != nil {
				result = errAccountRequired
				return
			}
			session := d.localCodexSession(run.lease, true)
			if session == nil {
				result = errAccountRequired
				return
			}
			result = d.account.withLocalLease(run.lease, true, func() error {
				if ctx.Err() != nil || !session.active() || session.signOutPending.Load() {
					return errAccountRequired
				}
				showItemInFolder(full)
				return nil
			})
		})
		return struct{}{}, result
	})
	return err
}
