package main

import (
	"cmp"
	"context"
	"errors"
	"io"
	"os"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	localCodexContentQueryLimit   = 128
	localCodexContentSnippetLimit = 256
	localCodexContentByteLimit    = 8 << 20
)

type LocalCodexFileContentMatch struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Text string `json:"text"`
}

type LocalCodexFileContentSearch struct {
	Matches   []LocalCodexFileContentMatch `json:"matches"`
	Truncated bool                         `json:"truncated"`
}

func (d *Desktop) SearchLocalCodexFileContents(ctx context.Context, threadID, query string) (LocalCodexFileContentSearch, error) {
	return withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexFileContentSearch, error) {
		matcher, err := localCodexContentMatcher(query)
		if err != nil {
			return LocalCodexFileContentSearch{}, err
		}
		ctx, cancel := context.WithTimeout(ctx, localCodexFileScanTimeout)
		defer cancel()
		root, err := d.localCodexArtifactRoot(ctx, run, threadID)
		if err != nil {
			return LocalCodexFileContentSearch{}, err
		}
		return searchLocalCodexFileContents(ctx, root, matcher)
	})
}

func localCodexContentMatcher(query string) (*regexp.Regexp, error) {
	if len(query) > localCodexContentQueryLimit*3 || !utf8.ValidString(query) {
		return nil, errLocalCodexArtifact
	}
	query = strings.TrimSpace(query)
	units, visible := 0, 0
	for _, character := range query {
		if unicode.IsControl(character) && character != '\t' {
			return nil, errLocalCodexArtifact
		}
		units += utf16.RuneLen(character)
		if unicode.IsGraphic(character) && !unicode.IsSpace(character) {
			visible++
		}
	}
	if units > localCodexContentQueryLimit || visible < 2 {
		return nil, errLocalCodexArtifact
	}
	return regexp.Compile("(?i)" + regexp.QuoteMeta(query))
}

func searchLocalCodexFileContents(ctx context.Context, root string, matcher *regexp.Regexp) (LocalCodexFileContentSearch, error) {
	if err := ctx.Err(); err != nil {
		return LocalCodexFileContentSearch{}, err
	}
	expected, err := localCodexArtifactParentInfo(root)
	if err != nil || !expected.IsDir() {
		return LocalCodexFileContentSearch{}, errLocalCodexArtifact
	}
	workspace, err := os.OpenRoot(root)
	if err != nil {
		return LocalCodexFileContentSearch{}, errLocalCodexArtifact
	}
	defer workspace.Close()
	actual, err := workspace.Stat(".")
	if err != nil || !os.SameFile(expected, actual) {
		return LocalCodexFileContentSearch{}, errLocalCodexArtifact
	}

	result := LocalCodexFileContentSearch{Matches: make([]LocalCodexFileContentMatch, 0)}
	remainingEntries, remainingBytes := localCodexFileScanLimit, int64(localCodexContentByteLimit)
	stopped := false
	var visit func(*os.Root, string, int) error
	visit = func(dir *os.Root, prefix string, depth int) error {
		directory, err := dir.Open(".")
		if err != nil {
			return errLocalCodexArtifact
		}
		defer directory.Close()
		for remainingEntries > 0 && remainingBytes > 0 && !stopped && ctx.Err() == nil {
			entries, readErr := directory.ReadDir(min(localCodexFileScanBatch, remainingEntries))
			remainingEntries -= len(entries)
			for _, entry := range entries {
				if stopped || remainingBytes == 0 || ctx.Err() != nil {
					result.Truncated = true
					return nil
				}
				name := entry.Name()
				if strings.HasPrefix(name, ".") || entry.Type() != 0 && !entry.IsDir() {
					continue
				}
				relative := prefix + name
				if normalized, err := localCodexArtifactRelativeName(root, relative); err != nil || relative != normalized {
					continue
				}
				info, err := dir.Lstat(name)
				if err != nil {
					result.Truncated = true
					continue
				}
				if excludeLocalCodexContentInfo(info) {
					continue
				}
				switch info.Mode().Type() {
				case os.ModeDir:
					if skipLocalCodexFileSearchDirectory(name) {
						continue
					}
					if depth >= localCodexFileScanDepth || remainingEntries == 0 {
						result.Truncated = true
						continue
					}
					child, err := openLocalCodexFilesDirectory(dir, name)
					if err != nil {
						result.Truncated = true
						continue
					}
					opened, err := child.Stat(".")
					if err != nil || !os.SameFile(info, opened) {
						result.Truncated = true
					} else if !excludeLocalCodexContentInfo(opened) {
						if visit(child, relative+"/", depth+1) != nil {
							result.Truncated = true
						}
					}
					child.Close()
				case 0:
					text, partial := readLocalCodexContentFile(dir, name, info, &remainingBytes)
					result.Truncated = result.Truncated || partial
					if text == "" {
						continue
					}
					first := len(result.Matches)
					overflow := appendLocalCodexContentMatches(ctx, &result, matcher, relative, text)
					if len(result.Matches) > first || overflow {
						current, err := dir.Lstat(name)
						if err != nil || !sameLocalCodexArtifact(info, current) || excludeLocalCodexContentInfo(current) ||
							!localCodexArtifactParentCurrent(root, relative, dir) {
							result.Matches = result.Matches[:first]
							result.Truncated = true
							continue
						}
					}
					stopped = overflow
				}
			}
			if errors.Is(readErr, io.EOF) {
				return nil
			}
			if readErr != nil {
				return errLocalCodexArtifact
			}
		}
		result.Truncated = true
		return nil
	}
	if err := visit(workspace, "", 0); err != nil {
		return LocalCodexFileContentSearch{}, err
	}
	if errors.Is(ctx.Err(), context.Canceled) {
		return LocalCodexFileContentSearch{}, ctx.Err()
	}
	actual, err = localCodexArtifactParentInfo(root)
	if err != nil || !os.SameFile(expected, actual) {
		return LocalCodexFileContentSearch{}, errLocalCodexArtifact
	}
	result.Truncated = result.Truncated || stopped || ctx.Err() != nil
	slices.SortFunc(result.Matches, func(left, right LocalCodexFileContentMatch) int {
		if order := strings.Compare(left.Path, right.Path); order != 0 {
			return order
		}
		return cmp.Compare(left.Line, right.Line)
	})
	return result, nil
}

func readLocalCodexContentFile(dir *os.Root, name string, expected os.FileInfo, remaining *int64) (text string, partial bool) {
	if expected.Size() > localCodexPreviewLimit {
		return "", true
	}
	if expected.Size() == 0 {
		return "", false
	}
	if expected.Size() > *remaining {
		return "", true
	}
	file, info, err := openLocalCodexArtifact(dir, name, false)
	if err != nil {
		return "", true
	}
	defer file.Close()
	if !sameLocalCodexArtifact(expected, info) {
		return "", true
	}
	if _, eligible := localCodexArtifactIdentity(file, info); !eligible || excludeLocalCodexContentInfo(info) {
		return "", false
	}
	limit := min(int64(localCodexPreviewLimit)+1, *remaining)
	reader := &io.LimitedReader{R: file, N: limit}
	data, err := io.ReadAll(reader)
	*remaining -= limit - reader.N
	current, statErr := file.Stat()
	if err != nil || statErr != nil || !sameLocalCodexArtifact(info, current) || int64(len(data)) != current.Size() {
		return "", true
	}
	if _, eligible := localCodexArtifactIdentity(file, current); !eligible || excludeLocalCodexContentInfo(current) {
		return "", false
	}
	text = string(data)
	if !validLocalCodexArtifactText(text) {
		return "", false
	}
	return text, false
}

func appendLocalCodexContentMatches(ctx context.Context, result *LocalCodexFileContentSearch, matcher *regexp.Regexp, path, text string) (overflow bool) {
	for lineNumber := 1; text != "" && ctx.Err() == nil; lineNumber++ {
		line := text
		if newline := strings.IndexAny(text, "\r\n"); newline >= 0 {
			line, text = text[:newline], text[newline:]
			if strings.HasPrefix(text, "\r\n") {
				text = text[2:]
			} else {
				text = text[1:]
			}
		} else {
			text = ""
		}
		match := matcher.FindStringIndex(line)
		if match == nil {
			continue
		}
		if len(result.Matches) == localCodexFileSearchLimit {
			return true
		}
		result.Matches = append(result.Matches, LocalCodexFileContentMatch{
			Path: path, Line: lineNumber, Text: localCodexContentSnippet(line, match[0]),
		})
	}
	return false
}

func localCodexContentSnippet(line string, offset int) string {
	if utf8.RuneCountInString(line) <= localCodexContentSnippetLimit {
		return line
	}
	runes := []rune(line)
	start := max(0, utf8.RuneCountInString(line[:offset])-64)
	end := min(len(runes), start+localCodexContentSnippetLimit-2)
	snippet := string(runes[start:end])
	if start > 0 {
		snippet = "…" + snippet
	}
	if end < len(runes) {
		snippet += "…"
	}
	return snippet
}
