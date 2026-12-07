package main

import (
	"context"
	"errors"
	"sync"
	"time"
)

const (
	desktopPerformanceMaxCounter = uint64(1<<53 - 1)
	desktopPerformanceMaxTurns   = 64
)

type DesktopPerformanceSample struct {
	RendererEpoch               string  `json:"rendererEpoch"`
	Sequence                    uint64  `json:"sequence"`
	Interactive                 bool    `json:"interactive"`
	RendererCommitCount         uint64  `json:"rendererCommitCount"`
	TranscriptItemHighWater     uint64  `json:"transcriptItemHighWater"`
	AnimationFrameFallbackCount uint64  `json:"animationFrameFallbackCount"`
	WebViewMemoryHighWaterBytes *uint64 `json:"webViewMemoryHighWaterBytes"`
}

type diagnosticPerformance struct {
	ColdLaunchToInteractiveMs   *int64  `json:"coldLaunchToInteractiveMs"`
	AppServerInitializeMs       *int64  `json:"appServerInitializeMs"`
	AppServerHandshakeMs        *int64  `json:"appServerHandshakeMs"`
	SubmitToFirstDeltaMs        *int64  `json:"submitToFirstDeltaMs"`
	LastTurnDurationMs          *int64  `json:"lastTurnDurationMs"`
	RuntimeRestartCount         uint64  `json:"runtimeRestartCount"`
	TranscriptItemHighWater     uint64  `json:"transcriptItemHighWater"`
	RendererCommitCount         uint64  `json:"rendererCommitCount"`
	OutputTruncationCount       uint64  `json:"outputTruncationCount"`
	AnimationFrameFallbackCount uint64  `json:"animationFrameFallbackCount"`
	WebViewMemoryHighWaterBytes *uint64 `json:"webViewMemoryHighWaterBytes"`
}

type desktopPerformanceState struct {
	mu sync.Mutex

	launchStarted               time.Time
	coldLaunchToInteractive     time.Duration
	appServerInitialize         time.Duration
	appServerHandshake          time.Duration
	submitToFirstDelta          time.Duration
	lastTurnDuration            time.Duration
	coldLaunchMeasured          bool
	appServerMeasured           bool
	submitToFirstDeltaMeasured  bool
	lastTurnDurationMeasured    bool
	runtimeStarts               uint64
	outputTruncationCount       uint64
	pendingSubmitThread         string
	pendingSubmitStarted        time.Time
	turnStarted                 map[string]time.Time
	rendererEpoch               string
	rendererSequence            uint64
	rendererCommitBase          uint64
	rendererCommitCurrent       uint64
	animationFallbackBase       uint64
	animationFallbackCurrent    uint64
	transcriptItemHighWater     uint64
	webViewMemoryHighWaterBytes *uint64
}

func (p *desktopPerformanceState) beginLaunch(started time.Time) {
	p.mu.Lock()
	p.launchStarted = started
	p.mu.Unlock()
}

func (p *desktopPerformanceState) noteAppServer(initialize, handshake time.Duration) {
	if initialize < 0 || handshake < initialize {
		return
	}
	p.mu.Lock()
	p.appServerInitialize = initialize
	p.appServerHandshake = handshake
	p.appServerMeasured = true
	p.mu.Unlock()
}

func (p *desktopPerformanceState) noteRuntimeReady() {
	p.mu.Lock()
	if p.runtimeStarts < desktopPerformanceMaxCounter {
		p.runtimeStarts++
	}
	p.mu.Unlock()
}

func (p *desktopPerformanceState) noteSubmitStarted(threadID string, started time.Time) {
	p.mu.Lock()
	p.pendingSubmitThread = threadID
	p.pendingSubmitStarted = started
	p.mu.Unlock()
}

func (p *desktopPerformanceState) noteSubmitFailed(threadID string) {
	p.mu.Lock()
	if p.pendingSubmitThread == threadID {
		p.pendingSubmitThread = ""
		p.pendingSubmitStarted = time.Time{}
	}
	p.mu.Unlock()
}

func desktopPerformanceTurnKey(event LocalCodexEvent) string {
	return event.ThreadID + "\x00" + event.TurnID
}

func (p *desktopPerformanceState) noteEvent(event LocalCodexEvent, now time.Time) {
	p.mu.Lock()
	defer p.mu.Unlock()

	switch event.Kind {
	case "runtimeClosed":
		p.pendingSubmitThread = ""
		p.pendingSubmitStarted = time.Time{}
		clear(p.turnStarted)
	case "turnStarted":
		if p.turnStarted == nil {
			p.turnStarted = make(map[string]time.Time)
		}
		key := desktopPerformanceTurnKey(event)
		if _, exists := p.turnStarted[key]; !exists && len(p.turnStarted) < desktopPerformanceMaxTurns {
			p.turnStarted[key] = now
		}
	case "turnCompleted":
		key := desktopPerformanceTurnKey(event)
		if started, exists := p.turnStarted[key]; exists {
			delete(p.turnStarted, key)
			if duration := now.Sub(started); duration >= 0 {
				p.lastTurnDuration = duration
				p.lastTurnDurationMeasured = true
			}
		}
		if p.pendingSubmitThread == event.ThreadID {
			p.pendingSubmitThread = ""
			p.pendingSubmitStarted = time.Time{}
		}
	case "assistantDelta":
		if p.pendingSubmitThread == event.ThreadID && !p.pendingSubmitStarted.IsZero() {
			if duration := now.Sub(p.pendingSubmitStarted); duration >= 0 {
				p.submitToFirstDelta = duration
				p.submitToFirstDeltaMeasured = true
			}
			p.pendingSubmitThread = ""
			p.pendingSubmitStarted = time.Time{}
		}
	case "commandOutputDelta":
		if event.Truncated && p.outputTruncationCount < desktopPerformanceMaxCounter {
			p.outputTruncationCount++
		}
	}
}

func validDesktopPerformanceSample(sample DesktopPerformanceSample) bool {
	if !validUUID(sample.RendererEpoch) || sample.Sequence == 0 ||
		sample.Sequence > desktopPerformanceMaxCounter ||
		sample.RendererCommitCount > desktopPerformanceMaxCounter ||
		sample.TranscriptItemHighWater > desktopPerformanceMaxCounter ||
		sample.AnimationFrameFallbackCount > desktopPerformanceMaxCounter {
		return false
	}
	return sample.WebViewMemoryHighWaterBytes == nil ||
		*sample.WebViewMemoryHighWaterBytes <= desktopPerformanceMaxCounter
}

func boundedPerformanceAdd(left, right uint64) uint64 {
	if right > desktopPerformanceMaxCounter-left {
		return desktopPerformanceMaxCounter
	}
	return left + right
}

func (p *desktopPerformanceState) mergeRenderer(sample DesktopPerformanceSample, now time.Time) error {
	if !validDesktopPerformanceSample(sample) {
		return errors.New("VALIDATION_ERROR")
	}
	p.mu.Lock()
	defer p.mu.Unlock()

	if sample.RendererEpoch != p.rendererEpoch {
		p.rendererCommitBase = boundedPerformanceAdd(p.rendererCommitBase, p.rendererCommitCurrent)
		p.animationFallbackBase = boundedPerformanceAdd(p.animationFallbackBase, p.animationFallbackCurrent)
		p.rendererEpoch = sample.RendererEpoch
		p.rendererSequence = 0
		p.rendererCommitCurrent = 0
		p.animationFallbackCurrent = 0
	}
	if sample.Sequence <= p.rendererSequence {
		return nil
	}
	if sample.RendererCommitCount < p.rendererCommitCurrent ||
		sample.AnimationFrameFallbackCount < p.animationFallbackCurrent {
		return errors.New("VALIDATION_ERROR")
	}
	p.rendererSequence = sample.Sequence
	p.rendererCommitCurrent = sample.RendererCommitCount
	p.animationFallbackCurrent = sample.AnimationFrameFallbackCount
	if sample.TranscriptItemHighWater > p.transcriptItemHighWater {
		p.transcriptItemHighWater = sample.TranscriptItemHighWater
	}
	if memory := sample.WebViewMemoryHighWaterBytes; memory != nil &&
		(p.webViewMemoryHighWaterBytes == nil || *memory > *p.webViewMemoryHighWaterBytes) {
		value := *memory
		p.webViewMemoryHighWaterBytes = &value
	}
	if sample.Interactive && !p.coldLaunchMeasured && !p.launchStarted.IsZero() {
		if duration := now.Sub(p.launchStarted); duration >= 0 {
			p.coldLaunchToInteractive = duration
			p.coldLaunchMeasured = true
		}
	}
	return nil
}

func durationMilliseconds(value time.Duration, measured bool) *int64 {
	if !measured {
		return nil
	}
	milliseconds := value.Milliseconds()
	return &milliseconds
}

func (p *desktopPerformanceState) snapshot() diagnosticPerformance {
	p.mu.Lock()
	defer p.mu.Unlock()

	var memory *uint64
	if p.webViewMemoryHighWaterBytes != nil {
		value := *p.webViewMemoryHighWaterBytes
		memory = &value
	}
	restarts := uint64(0)
	if p.runtimeStarts > 1 {
		restarts = p.runtimeStarts - 1
	}
	return diagnosticPerformance{
		ColdLaunchToInteractiveMs:   durationMilliseconds(p.coldLaunchToInteractive, p.coldLaunchMeasured),
		AppServerInitializeMs:       durationMilliseconds(p.appServerInitialize, p.appServerMeasured),
		AppServerHandshakeMs:        durationMilliseconds(p.appServerHandshake, p.appServerMeasured),
		SubmitToFirstDeltaMs:        durationMilliseconds(p.submitToFirstDelta, p.submitToFirstDeltaMeasured),
		LastTurnDurationMs:          durationMilliseconds(p.lastTurnDuration, p.lastTurnDurationMeasured),
		RuntimeRestartCount:         restarts,
		TranscriptItemHighWater:     p.transcriptItemHighWater,
		RendererCommitCount:         boundedPerformanceAdd(p.rendererCommitBase, p.rendererCommitCurrent),
		OutputTruncationCount:       p.outputTruncationCount,
		AnimationFrameFallbackCount: boundedPerformanceAdd(p.animationFallbackBase, p.animationFallbackCurrent),
		WebViewMemoryHighWaterBytes: memory,
	}
}

func (d *Desktop) ReportDesktopPerformance(ctx context.Context, sample DesktopPerformanceSample) error {
	if err := d.checkLocalCodexCaller(ctx); err != nil {
		return err
	}
	return d.performance.mergeRenderer(sample, time.Now())
}
