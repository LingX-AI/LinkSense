package main

import (
	"cmp"
	"context"
	"errors"
	"io"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	localCodexFileBrowseLimit = 256
	localCodexFileSearchLimit = 100
	localCodexFileScanLimit   = 10_000
	localCodexFileScanDepth   = 32
	localCodexFileScanBatch   = 64
	localCodexFileScanTimeout = 2 * time.Second
)

type LocalCodexFileEntry struct {
	Path string `json:"path"`
	Kind string `json:"kind"`
}

type LocalCodexFileListing struct {
	Entries   []LocalCodexFileEntry `json:"entries"`
	Truncated bool                  `json:"truncated"`
}

func (d *Desktop) BrowseLocalCodexFiles(ctx context.Context, threadID, directory, search string) (LocalCodexFileListing, error) {
	return withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexFileListing, error) {
		ctx, cancel := context.WithTimeout(ctx, localCodexFileScanTimeout)
		defer cancel()
		root, err := d.localCodexArtifactRoot(ctx, run, threadID)
		if err != nil {
			return LocalCodexFileListing{}, err
		}
		return browseLocalCodexFiles(ctx, root, directory, search)
	})
}

func browseLocalCodexFiles(ctx context.Context, root, directory, search string) (LocalCodexFileListing, error) {
	if err := ctx.Err(); err != nil {
		return LocalCodexFileListing{}, err
	}
	if directory != "" {
		name, err := localCodexArtifactRelativeName(root, directory)
		if err != nil || name != directory {
			return LocalCodexFileListing{}, errLocalCodexArtifact
		}
	}
	if len(search) > 4096 {
		return LocalCodexFileListing{}, errLocalCodexArtifact
	}
	query := strings.ToLower(strings.TrimSpace(search))

	expected, err := localCodexArtifactParentInfo(root)
	if err != nil || expected.Mode().Type() != os.ModeDir {
		return LocalCodexFileListing{}, errLocalCodexArtifact
	}
	workspace, err := os.OpenRoot(root)
	if err != nil {
		return LocalCodexFileListing{}, errLocalCodexArtifact
	}
	defer workspace.Close()
	actual, err := workspace.Stat(".")
	if err != nil || !os.SameFile(expected, actual) {
		return LocalCodexFileListing{}, errLocalCodexArtifact
	}

	current := workspace
	var directoryInfo os.FileInfo
	var directoryPath string
	defer func() {
		if current != workspace {
			current.Close()
		}
	}()
	if directory != "" {
		for segment := range strings.SplitSeq(directory, "/") {
			if err := ctx.Err(); err != nil {
				return LocalCodexFileListing{}, err
			}
			next, err := openLocalCodexFilesDirectory(current, segment)
			if err != nil {
				return LocalCodexFileListing{}, err
			}
			if current != workspace {
				current.Close()
			}
			current = next
		}
		directoryPath = filepath.Join(root, filepath.FromSlash(directory))
		// Resolve the requested path too, so a Windows short name cannot
		// bypass the checks on the on-disk name.
		directoryInfo, err = localCodexArtifactParentInfo(directoryPath)
		actual, statErr := current.Stat(".")
		if err != nil || statErr != nil || !os.SameFile(directoryInfo, actual) {
			return LocalCodexFileListing{}, errLocalCodexArtifact
		}
	}

	type rankedEntry struct {
		entry LocalCodexFileEntry
		rank  int
	}
	var matches []rankedEntry
	truncated := false
	remaining := localCodexFileScanLimit
	var visit func(*os.Root, string, int) error
	visit = func(dir *os.Root, prefix string, depth int) error {
		if remaining == 0 || ctx.Err() != nil {
			truncated = true
			return nil
		}
		file, err := dir.Open(".")
		if err != nil {
			return errLocalCodexArtifact
		}
		defer file.Close()
		for remaining > 0 && ctx.Err() == nil {
			entries, err := file.ReadDir(min(localCodexFileScanBatch, remaining))
			remaining -= len(entries)
			for _, entry := range entries {
				if ctx.Err() != nil {
					truncated = true
					return nil
				}
				name := entry.Name()
				relative := name
				if prefix != "" {
					relative = prefix + "/" + name
				}
				if normalized, err := localCodexArtifactRelativeName(root, relative); err != nil || relative != normalized {
					continue
				}
				switch entry.Type() {
				case os.ModeDir:
					if query == "" {
						matches = append(matches, rankedEntry{LocalCodexFileEntry{Path: relative, Kind: "directory"}, 0})
						continue
					}
					if skipLocalCodexFileSearchDirectory(name) {
						continue
					}
					if depth >= localCodexFileScanDepth || remaining == 0 {
						truncated = true
						continue
					}
					child, err := openLocalCodexFilesDirectory(dir, name)
					if err != nil {
						truncated = true
						continue
					}
					err = visit(child, relative, depth+1)
					child.Close()
					if err != nil {
						truncated = true
					}
				case 0:
					rank := 1
					if query != "" {
						rank = localCodexFileSearchRank(relative, query)
					}
					if rank >= 0 {
						matches = append(matches, rankedEntry{LocalCodexFileEntry{Path: relative, Kind: "file"}, rank})
					}
				}
			}
			if errors.Is(err, io.EOF) {
				return nil
			}
			if err != nil {
				return errLocalCodexArtifact
			}
		}
		truncated = true
		return nil
	}
	if err := visit(current, directory, 0); err != nil {
		return LocalCodexFileListing{}, err
	}
	if errors.Is(ctx.Err(), context.Canceled) {
		return LocalCodexFileListing{}, ctx.Err()
	}
	// Check that the authorized workspace still names the directory we scanned.
	actual, err = localCodexArtifactParentInfo(root)
	if err != nil || !os.SameFile(expected, actual) {
		return LocalCodexFileListing{}, errLocalCodexArtifact
	}
	if directoryInfo != nil {
		actual, err = localCodexArtifactParentInfo(directoryPath)
		if err != nil || !os.SameFile(directoryInfo, actual) {
			return LocalCodexFileListing{}, errLocalCodexArtifact
		}
	}
	slices.SortFunc(matches, func(left, right rankedEntry) int {
		if order := cmp.Compare(left.rank, right.rank); order != 0 {
			return order
		}
		return strings.Compare(left.entry.Path, right.entry.Path)
	})
	limit := localCodexFileBrowseLimit
	if query != "" {
		limit = localCodexFileSearchLimit
	}
	result := LocalCodexFileListing{
		Entries: make([]LocalCodexFileEntry, 0, min(len(matches), limit)), Truncated: truncated || len(matches) > limit,
	}
	for _, match := range matches[:min(len(matches), limit)] {
		result.Entries = append(result.Entries, match.entry)
	}
	return result, nil
}

func openLocalCodexFilesDirectory(parent *os.Root, name string) (*os.Root, error) {
	expected, err := parent.Lstat(name)
	// Windows junctions and other reparse links have a non-directory type.
	if err != nil || expected.Mode().Type() != os.ModeDir {
		return nil, errLocalCodexArtifact
	}
	child, err := parent.OpenRoot(name)
	if err != nil {
		return nil, errLocalCodexArtifact
	}
	actual, err := child.Stat(".")
	if err != nil || !os.SameFile(expected, actual) {
		child.Close()
		return nil, errLocalCodexArtifact
	}
	return child, nil
}

func skipLocalCodexFileSearchDirectory(name string) bool {
	switch strings.ToLower(name) {
	case "node_modules", "dist", "build", "coverage", ".vite", ".turbo", ".next", ".venv", "__pycache__":
		return true
	default:
		return false
	}
}

func localCodexFileSearchRank(relative, query string) int {
	folded := strings.ToLower(relative)
	base := path.Base(folded)
	switch {
	case base == query || folded == query:
		return 0
	case strings.Contains(base, query):
		return 1
	case strings.Contains(folded, query):
		return 2
	default:
		return -1
	}
}
