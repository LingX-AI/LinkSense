import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { mergeCloudPage, preserveManualCloudTitle } from './taskStart'
import type { LinkSenseCloudConversation, LinkSenseConnectionState } from '../../shared/linksense'

export function cloudAccount(connection: LinkSenseConnectionState | null): string | null {
  if (!connection?.signedIn || !connection.user || !connection.origin) return null
  return JSON.stringify([connection.origin, connection.instance?.id, connection.user.id])
}

export function useCloudHistory(account: string | null, search: string) {
  const [items, setItems] = useState<LinkSenseCloudConversation[]>([])
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const query = useRef({ account, search, cursor: null as string | null })
  const generation = useRef(0)
  const paged = useRef(false)

  // Stable callbacks keep the active event stream independent of list searches.
  const refresh = useCallback(async (append = false) => {
    const current = query.current
    if (!current.account || (append && !current.cursor)) return
    const attempt = ++generation.current
    setLoading(true)
    setFailed(false)
    try {
      const result = await window.linksense.linksenseCloudList({
        limit: 50,
        ...(current.search && { search: current.search }),
        ...(append && current.cursor && { cursor: current.cursor }),
      })
      if (attempt !== generation.current) return
      const keepPages = paged.current && !append && !!result.nextCursor
      if (!keepPages) {
        current.cursor = result.nextCursor
        paged.current = append
        setHasMore(!!current.cursor)
      }
      setItems(previous => mergeCloudPage(previous, result.items, append, keepPages))
    } catch {
      if (attempt === generation.current) setFailed(true)
    } finally {
      if (attempt === generation.current) setLoading(false)
    }
  }, [])

  useLayoutEffect(() => {
    query.current = { account, search, cursor: null }
    paged.current = false
    setItems([])
    setHasMore(false)
    setFailed(false)
    setLoading(!!account)
    if (!account) return
    const timer = window.setTimeout(() => void refresh(), search ? 180 : 0)
    return () => {
      ++generation.current
      window.clearTimeout(timer)
    }
  }, [account, search, refresh])

  useEffect(() => {
    if (!account) return
    const onFocus = () => { if (!document.hidden) void refresh() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh, account])

  const updateSummary = useCallback((id: string, patch: Partial<LinkSenseCloudConversation>) => {
    if (!account || query.current.account !== account) return
    setItems(previous => previous.map(item => item.id === id ? preserveManualCloudTitle({ ...item, ...patch }, item) : item))
  }, [account])

  const add = useCallback((task: LinkSenseCloudConversation) => {
    if (!account || query.current.account !== account || query.current.search) return
    setItems(previous => [task, ...previous.filter(item => item.id !== task.id)])
  }, [account])

  return { items, hasMore, loading, failed, refresh, add, updateSummary }
}

export type CloudHistory = ReturnType<typeof useCloudHistory>
