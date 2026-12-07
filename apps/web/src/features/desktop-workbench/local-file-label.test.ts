import { describe, expect, it } from "vitest"

import { localFileLabel } from "./local-file-label"

describe("localFileLabel", () => {
  it("formats POSIX and Windows paths without exposing the full path", () => {
    expect(localFileLabel("/Users/example/project/result.txt")).toBe(
      "result.txt"
    )
    expect(
      localFileLabel(
        "C:\\Users\\example\\project\\result.txt",
        "C:\\Users\\example\\project"
      )
    ).toBe("result.txt")
  })
})
