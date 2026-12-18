export function pendingResponse(): {
  promise: Promise<Response>
  resolve: (response: Response) => void
} {
  let finish: (response: Response) => void
  const promise = new Promise<Response>((resolve) => {
    finish = resolve
  })
  return { promise, resolve: (response) => finish(response) }
}
