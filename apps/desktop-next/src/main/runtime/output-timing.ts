import { outputSampleSchema, type OutputSample } from '../../shared/output-sample.ts'

/** Observe the native output stream without changing request or turn lifecycles. */
export class OutputTiming {
  private firstDelta: number | null = null
  private readonly now: () => number

  constructor(now: () => number = () => performance.now()) {
    this.now = now
  }

  output(): void {
    this.firstDelta ??= this.now()
  }

  reset(): void {
    this.firstDelta = null
  }

  finish(outputTokens: unknown): OutputSample | null {
    const first = this.firstDelta
    this.reset()
    if (first === null) return null
    return outputSampleSchema.safeParse({ outputTokens, decodeMs: this.now() - first }).data ?? null
  }
}
