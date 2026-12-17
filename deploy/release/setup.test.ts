import assert from "node:assert/strict"
import test from "node:test"
import { desktopSetup, dockerDownload } from "./setup.js"
import { screenCopy, supportedLocales } from "./i18n.js"

test("prefer launching Docker Desktop to installing it, even when the CLI is missing", () => {
  const home = "/Users/test"
  for (const app of ["/Applications/Docker.app", home + "/Applications/Docker.app"]) {
    const exists = (file: string) => file === app
    for (const code of ["docker_missing", "docker_unreachable"]) {
      assert.deepEqual(desktopSetup(code, home, exists), { kind: "open", app })
    }
  }
})

test("missing Desktop always uses the official build for this CPU, regardless of other tools", () => {
  assert.deepEqual(desktopSetup("docker_missing", "", () => false), { kind: "download" })
  assert.equal(dockerDownload("arm64"), "https://desktop.docker.com/mac/main/arm64/Docker.dmg")
  assert.equal(dockerDownload("x64"), "https://desktop.docker.com/mac/main/amd64/Docker.dmg")
  for (const code of ["docker_unreachable", "docker_context", "memory", "unknown"]) {
    assert.equal(desktopSetup(code, "", () => false), undefined)
  }
})

test("edition selection and setup steps are translated in each locale", () => {
  for (const key of ["editionTitle", "coreDetail", "fullDetail", "recheck", "openDocker", "installDocker", "downloadDocker",
    "dockerWait", "dockerTimeout", "engineFailed", "startEngine", "engineMissing", "engineStopped", "startingEngine", "openFailed", "manualDocker", "stable"] as const) {
    const values = supportedLocales.map(locale => screenCopy(locale)[key])
    assert.ok(values.every(value => value?.trim()), key)
    assert.equal(new Set(values).size, supportedLocales.length, key)
  }
})
