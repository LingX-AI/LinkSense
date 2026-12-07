package main

import (
	"testing"
	"time"
)

func TestDesktopPerformanceSnapshotAggregatesOnlyBoundedMetrics(t *testing.T) {
	started := time.Unix(100, 0)
	var performance desktopPerformanceState
	performance.beginLaunch(started)
	performance.noteAppServer(75*time.Millisecond, 125*time.Millisecond)
	performance.noteRuntimeReady()
	performance.noteRuntimeReady()
	performance.noteSubmitStarted("thread", started.Add(200*time.Millisecond))
	performance.noteEvent(LocalCodexEvent{
		Kind: "turnStarted", ThreadID: "thread", TurnID: "turn",
	}, started.Add(220*time.Millisecond))
	performance.noteEvent(LocalCodexEvent{
		Kind: "assistantDelta", ThreadID: "thread", TurnID: "turn",
	}, started.Add(260*time.Millisecond))
	performance.noteEvent(LocalCodexEvent{
		Kind: "commandOutputDelta", ThreadID: "thread", TurnID: "turn", Truncated: true,
	}, started.Add(270*time.Millisecond))
	performance.noteEvent(LocalCodexEvent{
		Kind: "turnCompleted", ThreadID: "thread", TurnID: "turn",
	}, started.Add(620*time.Millisecond))
	memory := uint64(64 << 20)
	if err := performance.mergeRenderer(DesktopPerformanceSample{
		RendererEpoch:               "60000000-0000-4000-8000-000000000001",
		Sequence:                    1,
		Interactive:                 true,
		RendererCommitCount:         12,
		TranscriptItemHighWater:     1000,
		AnimationFrameFallbackCount: 3,
		WebViewMemoryHighWaterBytes: &memory,
	}, started.Add(150*time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	report := performance.snapshot()
	if report.ColdLaunchToInteractiveMs == nil || *report.ColdLaunchToInteractiveMs != 150 ||
		report.AppServerInitializeMs == nil || *report.AppServerInitializeMs != 75 ||
		report.AppServerHandshakeMs == nil || *report.AppServerHandshakeMs != 125 ||
		report.SubmitToFirstDeltaMs == nil || *report.SubmitToFirstDeltaMs != 60 ||
		report.LastTurnDurationMs == nil || *report.LastTurnDurationMs != 400 ||
		report.RuntimeRestartCount != 1 || report.TranscriptItemHighWater != 1000 ||
		report.RendererCommitCount != 12 || report.OutputTruncationCount != 1 ||
		report.AnimationFrameFallbackCount != 3 ||
		report.WebViewMemoryHighWaterBytes == nil || *report.WebViewMemoryHighWaterBytes != memory {
		t.Fatalf("performance report = %+v", report)
	}
}

func TestDesktopPerformanceRendererReportsAreMonotonicAndEpochScoped(t *testing.T) {
	var performance desktopPerformanceState
	epoch := "60000000-0000-4000-8000-000000000001"
	if err := performance.mergeRenderer(DesktopPerformanceSample{
		RendererEpoch: epoch, Sequence: 2, RendererCommitCount: 5,
		AnimationFrameFallbackCount: 2,
	}, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := performance.mergeRenderer(DesktopPerformanceSample{
		RendererEpoch: epoch, Sequence: 1, RendererCommitCount: 1,
		AnimationFrameFallbackCount: 1,
	}, time.Now()); err != nil {
		t.Fatal(err)
	}
	if got := performance.snapshot(); got.RendererCommitCount != 5 || got.AnimationFrameFallbackCount != 2 {
		t.Fatalf("stale renderer report changed metrics: %+v", got)
	}
	if err := performance.mergeRenderer(DesktopPerformanceSample{
		RendererEpoch: epoch, Sequence: 3, RendererCommitCount: 4,
		AnimationFrameFallbackCount: 2,
	}, time.Now()); err == nil {
		t.Fatal("renderer counter regression was accepted")
	}
	if err := performance.mergeRenderer(DesktopPerformanceSample{
		RendererEpoch: "60000000-0000-4000-8000-000000000002",
		Sequence:      1, RendererCommitCount: 7, AnimationFrameFallbackCount: 4,
	}, time.Now()); err != nil {
		t.Fatal(err)
	}
	if got := performance.snapshot(); got.RendererCommitCount != 12 || got.AnimationFrameFallbackCount != 6 {
		t.Fatalf("new renderer epoch was not aggregated: %+v", got)
	}
}

func TestDesktopPerformanceRejectsInvalidOrUnboundedReports(t *testing.T) {
	for _, sample := range []DesktopPerformanceSample{
		{},
		{RendererEpoch: "not-a-uuid", Sequence: 1},
		{RendererEpoch: "60000000-0000-4000-8000-000000000001"},
		{
			RendererEpoch:       "60000000-0000-4000-8000-000000000001",
			Sequence:            1,
			RendererCommitCount: desktopPerformanceMaxCounter + 1,
		},
	} {
		var performance desktopPerformanceState
		if err := performance.mergeRenderer(sample, time.Now()); err == nil {
			t.Fatalf("invalid performance sample was accepted: %+v", sample)
		}
	}
}
