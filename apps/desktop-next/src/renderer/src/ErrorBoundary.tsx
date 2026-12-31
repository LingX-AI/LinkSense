import { Component, type ErrorInfo, type ReactNode } from 'react'

type ErrorFallback = ReactNode | ((error: Error, reset: () => void) => ReactNode)

interface Props {
  children: ReactNode
  fallback: ErrorFallback
  onReset?: () => void
  onError?: (error: Error, info: ErrorInfo) => void
  /** When any entry changes identity, a caught error clears so the surface can retry. */
  resetKeys?: readonly unknown[]
}

interface State {
  error: Error | null
}

/**
 * Surface-level error boundary. One broken preview or render path should not
 * take down the shell: the fallback offers a reset, and the rest keeps running.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info)
  }

  componentDidUpdate(previous: Props): void {
    if (!this.state.error || !this.props.resetKeys || !previous.resetKeys) return
    const changed = this.props.resetKeys.length !== previous.resetKeys.length
      || this.props.resetKeys.some((value, index) => !Object.is(value, previous.resetKeys?.[index]))
    if (changed) this.reset()
  }

  reset = (): void => {
    this.props.onReset?.()
    this.setState({ error: null })
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return typeof this.props.fallback === 'function' ? this.props.fallback(error, this.reset) : this.props.fallback
  }
}