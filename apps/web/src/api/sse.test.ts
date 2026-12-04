import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  connectConversationEvents,
  fetchConversationEventHistory,
  parseSseFrame,
  type ConversationEventHandlers,
} from "@/api/sse"
import {
  beginLoginSession,
  getAccessToken,
  setAccessToken,
} from "@/api/session"

const CONVERSATION_ID = "20000000-0000-4000-8000-000000000001"
const TURN_ID = "30000000-0000-4000-8000-000000000001"

describe("conversation SSE", () => {
  it("ignores foreign conversation frames in an authenticated stream", async () => {
    const foreignId = "20000000-0000-4000-8000-000000000002"
    const foreign = {
      ...completedEvent(10),
      conversation_id: foreignId,
      sse_event_id: `${foreignId}:10`,
    }
    const fetcher = vi.fn<typeof fetch>(
      async () =>
        new Response(
          `data: ${JSON.stringify(foreign)}\n\ndata: ${JSON.stringify(completedEvent(2))}\n\n`,
          { headers: { "content-type": "text/event-stream" } }
        )
    )
    vi.stubGlobal("fetch", fetcher)
    const onEvent = vi.fn()
    const stop = connectConversationEvents(
      CONVERSATION_ID,
      { onEvent },
      { initialEventId: `${CONVERSATION_ID}:0` }
    )
    try {
      await vi.waitFor(() => expect(onEvent).toHaveBeenCalledOnce())
      expect(onEvent.mock.calls[0]?.[0].id).toBe(`${CONVERSATION_ID}:2`)
      const request = fetcher.mock.calls[0]
      expect(String(request?.[0])).toContain(
        `/conversations/${CONVERSATION_ID}/events`
      )
      expect(request?.[1]?.credentials).toBe("include")
      expect(String(request?.[0])).not.toContain("execution_target")
      expect(new Headers(request?.[1]?.headers).get("authorization")).toBe(
        "Bearer access-token"
      )
    } finally {
      stop()
    }
  })
  it.each([403, 404])(
    "resumes a Cloud stream from its verified cursor and stops on HTTP %s",
    async (status) => {
      vi.useFakeTimers()
      const initialCursor = `${CONVERSATION_ID}:8`
      const nextCursor = `${CONVERSATION_ID}:9`
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(`data: ${JSON.stringify(completedEvent(9))}\n\n`)
        )
        .mockResolvedValueOnce(new Response("Access denied", { status }))
      vi.stubGlobal("fetch", fetcher)
      const onEvent = vi.fn()
      const onAccessDenied = vi.fn()
      const stop = connectConversationEvents(
        CONVERSATION_ID,
        { onEvent, onAccessDenied },
        { executionTarget: "cloud", initialEventId: initialCursor }
      )
      try {
        await vi.advanceTimersByTimeAsync(5_000)
        expect(onEvent).toHaveBeenCalledOnce()
        expect(onAccessDenied).toHaveBeenCalledOnce()
        expect(fetcher).toHaveBeenCalledTimes(2)
        expect(
          fetcher.mock.calls.map(([url, init]) => [
            new URL(String(url), window.location.href).searchParams.get(
              "execution_target"
            ),
            new URL(String(url), window.location.href).searchParams.get(
              "last_event_id"
            ),
            new Headers(init?.headers).get("Last-Event-ID"),
          ])
        ).toEqual([
          ["cloud", initialCursor, initialCursor],
          ["cloud", nextCursor, nextCursor],
        ])
        expect(fetcher.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
        expect(
          window.sessionStorage.getItem(
            `linksense.sse.${CONVERSATION_ID}.lastEventId`
          )
        ).toBeNull()
      } finally {
        stop()
      }
    }
  )

  it("uses only the public visitor token, omits cookies and ignores foreign conversation frames", async () => {
    const foreignId = "20000000-0000-4000-8000-000000000002"
    const foreign = {
      ...completedEvent(10),
      conversation_id: foreignId,
      sse_event_id: `${foreignId}:10`,
    }
    const fetcher = vi.fn<typeof fetch>(
      async () =>
        new Response(
          `data: ${JSON.stringify(foreign)}\n\ndata: ${JSON.stringify(completedEvent(2))}\n\n`,
          { headers: { "content-type": "text/event-stream" } }
        )
    )
    vi.stubGlobal("fetch", fetcher)
    const onEvent = vi.fn(),
      onAuthenticationError = vi.fn()
    const stop = connectConversationEvents(
      CONVERSATION_ID,
      { onEvent },
      {
        initialEventId: `${CONVERSATION_ID}:0`,
        publicSession: {
          path: `/public-knowledge/public-application-12345678/conversations/${CONVERSATION_ID}/events`,
          token: "visitor-only-token",
          onAuthenticationError,
        },
      }
    )
    try {
      await vi.waitFor(() => expect(onEvent).toHaveBeenCalledOnce())
      expect(onEvent.mock.calls[0]?.[0].id).toBe(`${CONVERSATION_ID}:2`)
      const request = fetcher.mock.calls[0]
      expect(String(request?.[0])).toContain("/public-knowledge/")
      expect(request?.[1]?.credentials).toBe("omit")
      expect(new Headers(request?.[1]?.headers).get("authorization")).toBe(
        "Bearer visitor-only-token"
      )
      expect(getAccessToken()).toBe("access-token")
    } finally {
      stop()
    }
  })
  it("expires an anonymous stream without refreshing or modifying the signed-in session", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 401 }))
    vi.stubGlobal("fetch", fetcher)
    const expired = vi.fn()
    const stop = connectConversationEvents(
      CONVERSATION_ID,
      { onEvent: vi.fn() },
      {
        publicSession: {
          path: `/public-knowledge/public-application-12345678/conversations/${CONVERSATION_ID}/events`,
          token: "expired-visitor-token",
          onAuthenticationError: expired,
        },
      }
    )
    try {
      await vi.waitFor(() => expect(expired).toHaveBeenCalledOnce())
      expect(fetcher).toHaveBeenCalledOnce()
      expect(getAccessToken()).toBe("access-token")
    } finally {
      stop()
    }
  })
  it("does not reopen an old conversation stream with a new account", async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn<typeof fetch>().mockImplementationOnce(async () => {
      setAccessToken("new-account-token")
      return new Response(null, { status: 401 })
    })
    vi.stubGlobal("fetch", fetchMock)
    const onEvent = vi.fn()
    const stop = connectConversationEvents(CONVERSATION_ID, { onEvent })

    try {
      await vi.advanceTimersByTimeAsync(1_000)
      expect(fetchMock).toHaveBeenCalledOnce()
      expect(getAccessToken()).toBe("new-account-token")
      expect(onEvent).not.toHaveBeenCalled()
    } finally {
      stop()
    }
  })
  it.each([false, true])(
    "yields during event bursts across network chunks (one frame per chunk: %s)",
    async (onePerChunk) => {
      vi.useFakeTimers()
      const delivered: number[] = []
      let inputHandledAfterEvents = -1
      window.setTimeout(() => {
        inputHandledAfterEvents = delivered.length
      }, 0)
      const count = 512
      let started: () => void = () => {}
      const firstDelivery = new Promise<void>((resolve) => {
        started = resolve
      })
      const frames = Array.from(
        { length: count },
        (_, index) => `data: ${JSON.stringify(completedEvent(index + 1))}\n\n`
      )
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of onePerChunk ? frames : [frames.join("")]) {
            controller.enqueue(new TextEncoder().encode(chunk))
          }
        },
      })
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream)))
      const disconnect = connectConversationEvents(CONVERSATION_ID, {
        onEvent: (event) => {
          delivered.push(event.sequence_no)
          started()
        },
      })
      try {
        await firstDelivery
        // A network backlog must leave a task boundary for input, painting and cancellation.
        await Promise.resolve()
        expect(delivered.length).toBeLessThan(count)
        await vi.runAllTimersAsync()
        expect(inputHandledAfterEvents).toBeGreaterThan(0)
        expect(inputHandledAfterEvents).toBeLessThan(count)
        expect(delivered).toEqual(
          Array.from({ length: count }, (_, index) => index + 1)
        )
        expect(
          window.sessionStorage.getItem(
            `linksense.sse.${CONVERSATION_ID}.lastEventId`
          )
        ).toBe(`${CONVERSATION_ID}:${count}`)
      } finally {
        disconnect()
      }
    }
  )

  it("stops a buffered event burst immediately when the page disconnects", async () => {
    vi.useFakeTimers()
    const onEvent = vi.fn()
    let started: () => void = () => {}
    const firstDelivery = new Promise<void>((resolve) => {
      started = resolve
    })
    const frames = Array.from(
      { length: 512 },
      (_, index) => `data: ${JSON.stringify(completedEvent(index + 1))}\n\n`
    ).join("")
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(frames))
            },
          })
        )
      )
    )
    const disconnect = connectConversationEvents(CONVERSATION_ID, {
      onEvent: (event) => {
        onEvent(event)
        started()
      },
    })
    await firstDelivery
    const delivered = onEvent.mock.calls.length
    disconnect()
    await vi.runAllTimersAsync()
    expect(onEvent).toHaveBeenCalledTimes(delivered)
    expect(delivered).toBeLessThan(512)
  })

  beforeEach(() => {
    window.sessionStorage.clear()
    setAccessToken("access-token")
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("accepts a large backlog of individually valid frames without reconnecting", async () => {
    vi.useFakeTimers()
    const received: number[] = []
    let started: () => void = () => {}
    const firstDelivery = new Promise<void>((resolve) => {
      started = resolve
    })
    // SSE comments do not affect event contents. This chunk exceeds the
    // per-frame safety limit in total while every individual frame is small.
    const frames = Array.from(
      { length: 80 },
      (_, index) =>
        `: ${"x".repeat(55_000)}\ndata: ${JSON.stringify(completedEvent(index + 1))}\n\n`
    ).join("")
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(frames))
          },
        })
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    const disconnect = connectConversationEvents(CONVERSATION_ID, {
      onEvent: (event) => {
        received.push(event.sequence_no)
        started()
      },
    })
    try {
      await firstDelivery
      await vi.runAllTimersAsync()
      expect(received).toEqual(
        Array.from({ length: 80 }, (_, index) => index + 1)
      )
      expect(fetchMock).toHaveBeenCalledOnce()
    } finally {
      disconnect()
    }
  })

  it.each(["", "\n\n"])(
    "rejects an oversized individual frame (terminator: %j)",
    async (terminator) => {
      const cancel = vi.fn()
      const onEvent = vi.fn()
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              `data: ${"x".repeat(4_000_001)}${terminator}`
            )
          )
        },
        cancel,
      })
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream)))
      const disconnect = connectConversationEvents(CONVERSATION_ID, { onEvent })
      try {
        await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
        expect(onEvent).not.toHaveBeenCalled()
        expect(
          window.sessionStorage.getItem(
            `linksense.sse.${CONVERSATION_ID}.lastEventId`
          )
        ).toBeNull()
      } finally {
        disconnect()
      }
    }
  )

  it("parses multiline frames, comments, retry, and IDs", () => {
    expect(
      parseSseFrame(
        ': keepalive\nid: event-12\nevent: conversation.completed\nretry: 2500\ndata: {"payload":\ndata: {}}'
      )
    ).toEqual({
      id: "event-12",
      event: "conversation.completed",
      retry: 2500,
      data: '{"payload":\n{}}',
    })
  })

  it("persists the event cursor and sends Last-Event-ID after reconnect", async () => {
    vi.useFakeTimers()
    const firstStream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `id: ${CONVERSATION_ID}:42\nevent: conversation.completed\ndata: ${JSON.stringify(completedEvent(42))}\n\n`
          )
        )
        controller.close()
      },
    })
    const secondStream = new ReadableStream({ start() {} })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(firstStream, { status: 200 }))
      .mockResolvedValueOnce(new Response(secondStream, { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    const onEvent = vi.fn()
    const disconnect = connectConversationEvents(CONVERSATION_ID, { onEvent })

    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(1))
    expect(
      window.sessionStorage.getItem(
        `linksense.sse.${CONVERSATION_ID}.lastEventId`
      )
    ).toBe(`${CONVERSATION_ID}:42`)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    const secondInit = fetchMock.mock.calls[1]?.[1] as RequestInit
    expect(new Headers(secondInit.headers).get("Last-Event-ID")).toBe(
      `${CONVERSATION_ID}:42`
    )
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(
      `last_event_id=${encodeURIComponent(`${CONVERSATION_ID}:42`)}`
    )
    disconnect()
  })

  it("does not persist a deferred event cursor until the consumer commits it", async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `id: ${CONVERSATION_ID}:43\nevent: conversation.completed\ndata: ${JSON.stringify(completedEvent(43))}\n\n`
          )
        )
      },
    })
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(stream, { status: 200 }))
    )
    let commitCursor: (() => void) | undefined
    const onEvent: ConversationEventHandlers["onEvent"] = vi.fn(
      (_event, commit) => {
        commitCursor = commit
        return false as const
      }
    )

    const disconnect = connectConversationEvents(CONVERSATION_ID, { onEvent })
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledOnce())

    expect(
      window.sessionStorage.getItem(
        `linksense.sse.${CONVERSATION_ID}.lastEventId`
      )
    ).toBeNull()
    expect(commitCursor).toBeTypeOf("function")

    commitCursor?.()
    await Promise.resolve()

    expect(
      window.sessionStorage.getItem(
        `linksense.sse.${CONVERSATION_ID}.lastEventId`
      )
    ).toBe(`${CONVERSATION_ID}:43`)
    disconnect()
  })

  it("does not persist a deferred or queued cursor after the login is replaced", async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            [43, 44]
              .map(
                (sequence) =>
                  `data: ${JSON.stringify(completedEvent(sequence))}\n\n`
              )
              .join("")
          )
        )
      },
    })
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(stream, { status: 200 }))
    )
    const commits: Array<() => void> = []
    const onEvent: ConversationEventHandlers["onEvent"] = vi.fn(
      (_event, commit) => {
        if (commit) commits.push(commit)
        return false as const
      }
    )
    const accountBToken = "account-b-access-token".padEnd(48, "x")
    const disconnect = connectConversationEvents(CONVERSATION_ID, { onEvent })
    try {
      await vi.waitFor(() => expect(commits).toHaveLength(2))

      // The first commit happens while A is current and schedules its storage
      // microtask. A replacement login must discard that queued write.
      commits[0]?.()
      beginLoginSession()
      setAccessToken(accountBToken, Date.now() + 60_000)
      // A callback retained by the old event consumer is stale now.
      commits[1]?.()
      await Promise.resolve()

      expect(
        window.sessionStorage.getItem(
          `linksense.sse.${CONVERSATION_ID}.lastEventId`
        )
      ).toBeNull()
      expect(getAccessToken()).toBe(accountBToken)
    } finally {
      disconnect()
    }
    expect(
      window.sessionStorage.getItem(
        `linksense.sse.${CONVERSATION_ID}.lastEventId`
      )
    ).toBeNull()
  })

  it("coalesces cursor writes and never skips an unconsumed event", async () => {
    const commits: Array<() => void> = []
    const write = vi.spyOn(window.sessionStorage, "setItem")
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            [41, 42, 43]
              .map(
                (sequence) =>
                  `data: ${JSON.stringify(completedEvent(sequence))}\n\n`
              )
              .join("")
          )
        )
      },
    })
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream)))
    const disconnect = connectConversationEvents(CONVERSATION_ID, {
      onEvent: (_event, commit) => {
        if (commit) commits.push(commit)
        return false
      },
    })
    await vi.waitFor(() => expect(commits).toHaveLength(3))
    commits[2]?.()
    await Promise.resolve()
    expect(write).not.toHaveBeenCalled()
    commits[0]?.()
    commits[1]?.()
    await Promise.resolve()
    expect(write).toHaveBeenCalledExactlyOnceWith(
      `linksense.sse.${CONVERSATION_ID}.lastEventId`,
      `${CONVERSATION_ID}:43`
    )
    disconnect()
    write.mockRestore()
  })

  it("starts after the latest event already returned by the detail API", async () => {
    const stream = new ReadableStream({ start() {} })
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(stream, { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    const disconnect = connectConversationEvents(
      CONVERSATION_ID,
      { onEvent: vi.fn() },
      { initialEventId: `${CONVERSATION_ID}:18` }
    )

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain(
      `last_event_id=${encodeURIComponent(`${CONVERSATION_ID}:18`)}`
    )
    expect(new Headers(init.headers).get("Last-Event-ID")).toBe(
      `${CONVERSATION_ID}:18`
    )
    expect(
      window.sessionStorage.getItem(
        `linksense.sse.${CONVERSATION_ID}.lastEventId`
      )
    ).toBe(`${CONVERSATION_ID}:18`)
    disconnect()
  })

  it("replays an event after its consumer throws without leaving a permanent cursor gap", async () => {
    vi.useFakeTimers()
    const stream = (sequences: number[], close: boolean) =>
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              sequences
                .map(
                  (sequence) =>
                    `data: ${JSON.stringify(completedEvent(sequence))}\n\n`
                )
                .join("")
            )
          )
          if (close) controller.close()
        },
      })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(stream([42], true)))
      .mockResolvedValueOnce(new Response(stream([42, 43], false)))
    vi.stubGlobal("fetch", fetchMock)
    const onEvent = vi
      .fn<ConversationEventHandlers["onEvent"]>()
      .mockImplementationOnce(() => {
        throw new Error("consumer failed")
      })
    const disconnect = connectConversationEvents(CONVERSATION_ID, { onEvent })
    try {
      await vi.waitFor(() => expect(onEvent).toHaveBeenCalledOnce())
      expect(
        window.sessionStorage.getItem(
          `linksense.sse.${CONVERSATION_ID}.lastEventId`
        )
      ).toBeNull()
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
      expect(
        new Headers(fetchMock.mock.calls[1]?.[1].headers).get("Last-Event-ID")
      ).toBeNull()
      expect(onEvent.mock.calls.map(([event]) => event.sequence_no)).toEqual([
        42, 42, 43,
      ])
      expect(
        window.sessionStorage.getItem(
          `linksense.sse.${CONVERSATION_ID}.lastEventId`
        )
      ).toBe(`${CONVERSATION_ID}:43`)
    } finally {
      disconnect()
    }
  })

  it("starts from the beginning when the detail API provides an empty cursor", async () => {
    window.sessionStorage.setItem(
      `linksense.sse.${CONVERSATION_ID}.lastEventId`,
      `${CONVERSATION_ID}:42`
    )
    const stream = new ReadableStream({ start() {} })
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(stream, { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    const disconnect = connectConversationEvents(
      CONVERSATION_ID,
      { onEvent: vi.fn() },
      { initialEventId: "" }
    )

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).not.toContain("last_event_id")
    expect(new Headers(init.headers).get("Last-Event-ID")).toBeNull()
    disconnect()
  })

  it("loads older events through the bounded REST cursor contract", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            items: [completedEvent(12)],
            next_cursor: `${CONVERSATION_ID}:12`,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    )
    vi.stubGlobal("fetch", fetchMock)

    const page = await fetchConversationEventHistory(CONVERSATION_ID, {
      cursor: `${CONVERSATION_ID}:4`,
      limit: 8,
    })

    expect(page.items).toEqual([
      expect.objectContaining({
        id: `${CONVERSATION_ID}:12`,
        type: "conversation.completed",
      }),
    ])
    expect(page.next_cursor).toBe(`${CONVERSATION_ID}:12`)
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("limit=8")
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      `cursor=${encodeURIComponent(`${CONVERSATION_ID}:4`)}`
    )
  })

  it("does not advance the cursor for a frame whose envelope disagrees with its data", async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `id: ${CONVERSATION_ID}:99\nevent: conversation.completed\ndata: ${JSON.stringify(completedEvent(43))}\n\n`
          )
        )
      },
    })
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(stream, { status: 200 }))
    )
    const onEvent = vi.fn()

    const disconnect = connectConversationEvents(CONVERSATION_ID, { onEvent })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())

    expect(onEvent).not.toHaveBeenCalled()
    expect(
      window.sessionStorage.getItem(
        `linksense.sse.${CONVERSATION_ID}.lastEventId`
      )
    ).toBeNull()
    disconnect()
  })

  it("dispatches a native Codex lifecycle event without translating its method or payload", async () => {
    const native = nativeLifecycleEvent(21)
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `id: ${CONVERSATION_ID}:21\nevent: item/completed\ndata: ${JSON.stringify(native)}\n\n`
          )
        )
      },
    })
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(stream, { status: 200 }))
    )
    const onEvent = vi.fn()

    const disconnect = connectConversationEvents(CONVERSATION_ID, { onEvent })
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledOnce())

    expect(onEvent).toHaveBeenCalledWith(
      {
        id: `${CONVERSATION_ID}:21`,
        type: "item/completed",
        turn_id: TURN_ID,
        sequence_no: 21,
        created_at: "2026-07-11T00:00:00.000Z",
        payload: expect.objectContaining({
          schema_version: 2,
          source: "codex_app_server",
          method: "item/completed",
          params: expect.objectContaining({
            item: expect.objectContaining({
              id: "command-1",
              type: "commandExecution",
            }),
          }),
        }),
      },
      expect.any(Function)
    )
    disconnect()
  })

  it("dispatches a native reasoning summary delta without translating its text", async () => {
    const native = nativeReasoningSummaryEvent(23)
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `id: ${CONVERSATION_ID}:23\nevent: item/reasoning/summaryTextDelta\ndata: ${JSON.stringify(native)}\n\n`
          )
        )
      },
    })
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(stream, { status: 200 }))
    )
    const onEvent = vi.fn()

    const disconnect = connectConversationEvents(CONVERSATION_ID, { onEvent })
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledOnce())

    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: `${CONVERSATION_ID}:23`,
        type: "item/reasoning/summaryTextDelta",
        turn_id: TURN_ID,
        sequence_no: 23,
        payload: expect.objectContaining({
          method: "item/reasoning/summaryTextDelta",
          params: expect.objectContaining({
            itemId: "reasoning-1",
            summaryIndex: 0,
            delta: "Evaluating test timing reliability",
          }),
        }),
      }),
      expect.any(Function)
    )
    disconnect()
  })

  it("does not dispatch or advance the cursor for an unsafe native preview", async () => {
    const native = nativeLifecycleEvent(22, "curl --token=raw-secret-value")
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `id: ${CONVERSATION_ID}:22\nevent: item/completed\ndata: ${JSON.stringify(native)}\n\n`
          )
        )
      },
    })
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(stream, { status: 200 }))
    )
    const onEvent = vi.fn()

    const disconnect = connectConversationEvents(CONVERSATION_ID, { onEvent })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())

    expect(onEvent).not.toHaveBeenCalled()
    expect(
      window.sessionStorage.getItem(
        `linksense.sse.${CONVERSATION_ID}.lastEventId`
      )
    ).toBeNull()
    disconnect()
  })

  it("keeps a verified replacement login when a queued refresh is released after sign-out", async () => {
    const accountAToken = "account-a-access-token".padEnd(48, "x")
    const accountBToken = "account-b-access-token".padEnd(48, "x")
    setAccessToken(accountAToken, Date.now() + 60_000)
    const requestedPaths: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      requestedPaths.push(
        new URL(String(input), window.location.origin).pathname
      )
      return new Response(
        JSON.stringify({ success: false, error_code: "AUTH_SESSION_EXPIRED" }),
        { status: 401, headers: { "content-type": "application/json" } }
      )
    })
    vi.stubGlobal("fetch", fetchMock)
    let releaseLock!: () => void
    const lockGate = new Promise<void>((resolve) => {
      releaseLock = resolve
    })
    const lockRequest = vi.fn(
      (_name: string, callback: () => Promise<unknown>) =>
        lockGate.then(() => callback())
    )
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: lockRequest },
    })
    try {
      const onEvent = vi.fn()
      const disconnect = connectConversationEvents(CONVERSATION_ID, { onEvent })
      await vi.waitFor(() => expect(lockRequest).toHaveBeenCalledOnce())

      // The disconnect abandons the stream while its renewal is still queued
      // for the cross-tab refresh lock. Signing out A and accepting verified B
      // must survive that abandoned refresh.
      disconnect()
      beginLoginSession()
      setAccessToken(null)
      beginLoginSession()
      setAccessToken(accountBToken, Date.now() + 60_000)

      const queuedRefresh = (
        lockRequest.mock.results[0]?.value as Promise<unknown>
      ).catch((error: unknown) => error)
      releaseLock()
      // Drain the superseded refresh continuation before inspecting the session.
      await new Promise((resolve) => window.setTimeout(resolve, 0))

      expect(getAccessToken()).toBe(accountBToken)
      expect(
        JSON.parse(
          window.localStorage.getItem("linksense.auth.access-session") ?? "null"
        )
      ).toMatchObject({ access_token: accountBToken })
      // No /auth/refresh POST and no stream replay with the replacement login.
      expect(requestedPaths).toEqual([
        `/api/v1/conversations/${CONVERSATION_ID}/events`,
      ])
      expect(onEvent).not.toHaveBeenCalled()
      await expect(queuedRefresh).resolves.toMatchObject({
        name: "AbortError",
      })
    } finally {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: undefined,
      })
    }
  })

  it("stops an abandoned stream without refreshing, replaying, or clearing the replacement login when its initial 401 arrives after sign-in", async () => {
    const accountAToken = "account-a-access-token".padEnd(48, "x")
    const accountBToken = "account-b-access-token".padEnd(48, "x")
    setAccessToken(accountAToken, Date.now() + 60_000)
    let resolveInitial!: (response: Response) => void
    const initial = new Promise<Response>((resolve) => {
      resolveInitial = resolve
    })
    let eventRequests = 0
    const eventAuthorizations: Array<string | null> = []
    const requestedPaths: string[] = []
    const fetchMock = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const path = new URL(String(input), window.location.origin).pathname
        requestedPaths.push(path)
        if (path === "/api/v1/auth/refresh") {
          return Promise.resolve(
            authSessionResponse("account-a-refreshed".padEnd(48, "x"))
          )
        }
        if (path === `/api/v1/conversations/${CONVERSATION_ID}/events`) {
          eventRequests += 1
          eventAuthorizations.push(
            new Headers(init?.headers).get("Authorization")
          )
          return eventRequests === 1
            ? initial
            : Promise.resolve(authFailureResponse())
        }
        throw new Error(`unexpected request ${path}`)
      }
    )
    vi.stubGlobal("fetch", fetchMock)
    installImmediateWebLock()
    try {
      const onEvent = vi.fn()
      const disconnect = connectConversationEvents(CONVERSATION_ID, { onEvent })
      await vi.waitFor(() => expect(eventRequests).toBe(1))

      // The initial attempt belongs to login A. Its 401 settles only after the
      // replacement login B owns the session.
      beginLoginSession()
      setAccessToken(accountBToken, Date.now() + 60_000)
      resolveInitial(authFailureResponse())
      await new Promise((resolve) => window.setTimeout(resolve, 0))

      expect(requestedPaths).toEqual([
        `/api/v1/conversations/${CONVERSATION_ID}/events`,
      ])
      expect(eventAuthorizations).toEqual([`Bearer ${accountAToken}`])
      expect(getAccessToken()).toBe(accountBToken)
      expect(onEvent).not.toHaveBeenCalled()
      disconnect()
    } finally {
      restoreWebLocks()
    }
  })

  it("does not clear a replacement login when the previous login's replayed stream is rejected after sign-in", async () => {
    const accountAToken = "account-a-access-token".padEnd(48, "x")
    const accountBToken = "account-b-access-token".padEnd(48, "x")
    const rotatedAToken = "account-a-rotated-token".padEnd(48, "x")
    setAccessToken(accountAToken, Date.now() + 60_000)
    let resolveRetry!: (response: Response) => void
    const retry = new Promise<Response>((resolve) => {
      resolveRetry = resolve
    })
    let eventRequests = 0
    const eventAuthorizations: Array<string | null> = []
    const fetchMock = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const path = new URL(String(input), window.location.origin).pathname
        if (path === "/api/v1/auth/refresh") {
          return Promise.resolve(authSessionResponse(rotatedAToken))
        }
        if (path === `/api/v1/conversations/${CONVERSATION_ID}/events`) {
          eventRequests += 1
          eventAuthorizations.push(
            new Headers(init?.headers).get("Authorization")
          )
          return eventRequests === 1
            ? Promise.resolve(authFailureResponse())
            : retry
        }
        throw new Error(`unexpected request ${path}`)
      }
    )
    vi.stubGlobal("fetch", fetchMock)
    installImmediateWebLock()
    try {
      const disconnect = connectConversationEvents(CONVERSATION_ID, {
        onEvent: vi.fn(),
      })
      // The same-login refresh has already rotated A's token and the replay
      // was sent before the replacement login B appeared.
      await vi.waitFor(() => expect(eventRequests).toBe(2))
      expect(eventAuthorizations).toEqual([
        `Bearer ${accountAToken}`,
        `Bearer ${rotatedAToken}`,
      ])

      beginLoginSession()
      setAccessToken(accountBToken, Date.now() + 60_000)
      resolveRetry(authFailureResponse())
      await new Promise((resolve) => window.setTimeout(resolve, 0))

      expect(getAccessToken()).toBe(accountBToken)
      expect(eventRequests).toBe(2)
      disconnect()
    } finally {
      restoreWebLocks()
    }
  })

  it("does not deliver events from a stream response accepted for a previous login", async () => {
    const accountAToken = "account-a-access-token".padEnd(48, "x")
    const accountBToken = "account-b-access-token".padEnd(48, "x")
    setAccessToken(accountAToken, Date.now() + 60_000)
    let resolveInitial!: (response: Response) => void
    const initial = new Promise<Response>((resolve) => {
      resolveInitial = resolve
    })
    let eventRequests = 0
    const fetchMock = vi.fn(() => {
      eventRequests += 1
      return initial
    })
    vi.stubGlobal("fetch", fetchMock)
    const onEvent = vi.fn()
    const disconnect = connectConversationEvents(CONVERSATION_ID, { onEvent })
    try {
      await vi.waitFor(() => expect(eventRequests).toBe(1))

      beginLoginSession()
      setAccessToken(accountBToken, Date.now() + 60_000)
      resolveInitial(
        new Response(
          `data: ${JSON.stringify(completedEvent(7))}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } }
        )
      )
      await new Promise((resolve) => window.setTimeout(resolve, 0))

      expect(onEvent).not.toHaveBeenCalled()
      expect(eventRequests).toBe(1)
      expect(getAccessToken()).toBe(accountBToken)
    } finally {
      disconnect()
    }
  })

  it("stops a connected authenticated stream that ends after sign-in without notifying or replaying", async () => {
    vi.useFakeTimers()
    const accountAToken = "account-a-access-token".padEnd(48, "x")
    const accountBToken = "account-b-access-token".padEnd(48, "x")
    setAccessToken(accountAToken, Date.now() + 60_000)
    let streamController!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
      },
    })
    const authorizations: Array<string | null> = []
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        authorizations.push(new Headers(init?.headers).get("Authorization"))
        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
    )
    vi.stubGlobal("fetch", fetchMock)
    let signalConnected!: () => void
    const connected = new Promise<void>((resolve) => {
      signalConnected = resolve
    })
    const onConnectionChange = vi.fn((state: "connected" | "reconnecting") => {
      if (state === "connected") signalConnected()
    })
    const onEvent = vi.fn()
    const disconnect = connectConversationEvents(CONVERSATION_ID, {
      onEvent,
      onConnectionChange,
    })
    try {
      await connected

      // The connected stream still belongs to login A. Login B replaces it
      // while the connector is waiting for the next chunk, without the caller
      // disconnecting anything.
      beginLoginSession()
      setAccessToken(accountBToken, Date.now() + 60_000)
      streamController.close()
      await vi.advanceTimersByTimeAsync(5_000)

      expect(fetchMock).toHaveBeenCalledOnce()
      expect(authorizations).toEqual([`Bearer ${accountAToken}`])
      expect(onConnectionChange).not.toHaveBeenCalledWith("reconnecting")
      expect(onEvent).not.toHaveBeenCalled()
      expect(getAccessToken()).toBe(accountBToken)
    } finally {
      disconnect()
    }
  })

  it("stops a connected authenticated stream whose transport fails after sign-in without reconnecting", async () => {
    vi.useFakeTimers()
    const accountAToken = "account-a-access-token".padEnd(48, "x")
    const accountBToken = "account-b-access-token".padEnd(48, "x")
    setAccessToken(accountAToken, Date.now() + 60_000)
    let streamController!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
      },
    })
    const authorizations: Array<string | null> = []
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        authorizations.push(new Headers(init?.headers).get("Authorization"))
        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
    )
    vi.stubGlobal("fetch", fetchMock)
    let signalConnected!: () => void
    const connected = new Promise<void>((resolve) => {
      signalConnected = resolve
    })
    const onConnectionChange = vi.fn((state: "connected" | "reconnecting") => {
      if (state === "connected") signalConnected()
    })
    const disconnect = connectConversationEvents(CONVERSATION_ID, {
      onEvent: vi.fn(),
      onConnectionChange,
    })
    try {
      await connected

      beginLoginSession()
      setAccessToken(accountBToken, Date.now() + 60_000)
      streamController.error(new Error("transport reset"))
      await vi.advanceTimersByTimeAsync(5_000)

      expect(fetchMock).toHaveBeenCalledOnce()
      expect(authorizations).toEqual([`Bearer ${accountAToken}`])
      expect(onConnectionChange).not.toHaveBeenCalledWith("reconnecting")
      expect(getAccessToken()).toBe(accountBToken)
    } finally {
      disconnect()
    }
  })

  it("does not replay with a replacement login after the reconnect delay", async () => {
    vi.useFakeTimers()
    const accountAToken = "account-a-access-token".padEnd(48, "x")
    const accountBToken = "account-b-access-token".padEnd(48, "x")
    setAccessToken(accountAToken, Date.now() + 60_000)
    const authorizations: Array<string | null> = []
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        authorizations.push(new Headers(init?.headers).get("Authorization"))
        return Promise.resolve(
          new Response("", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
    )
    vi.stubGlobal("fetch", fetchMock)
    let signalReconnecting!: () => void
    const reconnecting = new Promise<void>((resolve) => {
      signalReconnecting = resolve
    })
    const onConnectionChange = vi.fn((state: "connected" | "reconnecting") => {
      if (state === "reconnecting") signalReconnecting()
    })
    const disconnect = connectConversationEvents(CONVERSATION_ID, {
      onEvent: vi.fn(),
      onConnectionChange,
    })
    try {
      await reconnecting

      // The stream already closed for login A, so the connector is waiting to
      // reconnect. Login B must not inherit A's cursor or request.
      beginLoginSession()
      setAccessToken(accountBToken, Date.now() + 60_000)
      await vi.advanceTimersByTimeAsync(5_000)

      expect(fetchMock).toHaveBeenCalledOnce()
      expect(authorizations).toEqual([`Bearer ${accountAToken}`])
      expect(getAccessToken()).toBe(accountBToken)
    } finally {
      disconnect()
    }
  })

  it("clears the session when a same-login refresh is definitively rejected", async () => {
    const requestedPaths: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      requestedPaths.push(
        new URL(String(input), window.location.origin).pathname
      )
      return new Response(
        JSON.stringify({ success: false, error_code: "AUTH_SESSION_EXPIRED" }),
        { status: 401, headers: { "content-type": "application/json" } }
      )
    })
    vi.stubGlobal("fetch", fetchMock)
    const lockRequest = vi.fn(
      (_name: string, callback: () => Promise<unknown>) => callback()
    )
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: lockRequest },
    })
    try {
      const disconnect = connectConversationEvents(CONVERSATION_ID, {
        onEvent: vi.fn(),
      })
      await vi.waitFor(() => expect(getAccessToken()).toBeNull())
      expect(requestedPaths).toEqual([
        `/api/v1/conversations/${CONVERSATION_ID}/events`,
        "/api/v1/auth/refresh",
      ])
      disconnect()
    } finally {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: undefined,
      })
    }
  })
})

function authSessionResponse(accessToken: string) {
  return new Response(
    JSON.stringify({
      success: true,
      data: {
        access_token: accessToken,
        access_token_expires_at: "2099-01-01T00:00:00.000Z",
        refresh_session_expires_at: "2099-03-01T00:00:00.000Z",
        user: {
          id: "00000000-0000-4000-8000-000000000001",
          email: "person@example.com",
          name: "Person",
          avatar_object_key: null,
          role: "admin",
          status: "active",
          preferred_locale: "zh-CN",
          running_message_action: "queue",
          last_login_at: "2026-08-31T08:00:00.000Z",
          last_login_method: "password",
          password_updated_at: "2026-08-01T08:00:00.000Z",
          created_at: "2026-08-01T08:00:00.000Z",
          updated_at: "2026-08-31T08:00:00.000Z",
        },
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  )
}

function authFailureResponse() {
  return new Response(
    JSON.stringify({ success: false, error_code: "AUTH_SESSION_EXPIRED" }),
    { status: 401, headers: { "content-type": "application/json" } }
  )
}

function installImmediateWebLock() {
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, callback: () => Promise<unknown>) => callback(),
    },
  })
}

function restoreWebLocks() {
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: undefined,
  })
}

function completedEvent(sequence: number) {
  return {
    id: `60000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    conversation_id: CONVERSATION_ID,
    turn_id: TURN_ID,
    sequence_no: sequence,
    event_type: "conversation.completed",
    visibility: "user_visible",
    payload: {
      schema_version: 1,
      turn_id: TURN_ID,
      codex_turn_id: "native-turn-1",
      status: "completed",
    },
    sse_event_id: `${CONVERSATION_ID}:${sequence}`,
    created_at: "2026-07-11T00:00:00.000Z",
  }
}

function nativeLifecycleEvent(sequence: number, command?: string) {
  return {
    id: `60000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    conversation_id: CONVERSATION_ID,
    turn_id: TURN_ID,
    sequence_no: sequence,
    event_type: "item/completed",
    visibility: "user_collapsed",
    payload: {
      schema_version: 2,
      source: "codex_app_server",
      method: "item/completed",
      params: {
        threadId: "thread-1",
        turnId: TURN_ID,
        item: {
          id: "command-1",
          type: "commandExecution",
          status: "completed",
          commandActions: command ? [{ type: "unknown", command }] : [],
          ...(command ? { command } : {}),
        },
      },
    },
    sse_event_id: `${CONVERSATION_ID}:${sequence}`,
    created_at: "2026-07-11T00:00:00.000Z",
  }
}

function nativeReasoningSummaryEvent(sequence: number) {
  return {
    id: `60000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    conversation_id: CONVERSATION_ID,
    turn_id: TURN_ID,
    sequence_no: sequence,
    event_type: "item/reasoning/summaryTextDelta",
    visibility: "user_collapsed",
    payload: {
      schema_version: 2,
      source: "codex_app_server",
      method: "item/reasoning/summaryTextDelta",
      params: {
        threadId: "thread-1",
        turnId: TURN_ID,
        itemId: "reasoning-1",
        summaryIndex: 0,
        delta: "Evaluating test timing reliability",
      },
    },
    sse_event_id: `${CONVERSATION_ID}:${sequence}`,
    created_at: "2026-07-11T00:00:00.000Z",
  }
}
