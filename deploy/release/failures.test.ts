import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { failureAdvice, isFailureCode, isFailureReason } from "./failures.js"
import { resolveLocale, supportedLocales } from "./i18n.js"

const host = readFileSync(new URL("./linksense-host.sh", import.meta.url), "utf8")

test("every allowed shell failure and reason has a cause and a remedy in all six languages", () => {
  for (const kind of ["failure", "reason"]) {
    const block = host.split(`    ${kind}:2)\n`)[1].split("*) return 0")[0]
    const names = [...block.matchAll(/^ +([a-z_|]+)\) ;;/gmu)].flatMap(match => match[1].split("|"))
    assert.ok(names.length > 0)
    if (kind === "failure") names.push("host_changed", "invalid_plan", "unknown")
    for (const name of names) {
      const failure = kind === "failure"
      assert.ok(failure ? isFailureCode(name) : isFailureReason(name), name)
      const command = ["curl", "cmp", "script"].includes(name)
      const code = failure ? name : command ? "required_command" : "invalid_config"
      const written = supportedLocales.map(locale => {
        const advice = failureAdvice(locale, code, failure ? undefined : name)
        assert.equal(advice.length, 2)
        for (const line of advice) assert.ok(line.trim(), name)
        if (!failure) assert.notDeepEqual(advice, failureAdvice(locale, code), name)
        return advice.join("\n")
      })
      assert.equal(new Set(written).size, supportedLocales.length, name)
    }
  }
})

test("configuration errors specify the invalid option and the permitted range without reflecting input", () => {
  for (const locale of supportedLocales) {
    const [cause, remedy] = failureAdvice(locale, "invalid_config", "http_port")
    assert.match(cause, /LINKSENSE_HTTP_PORT/u)
    assert.match(remedy, /1.*65535/u)
    assert.match(failureAdvice(locale, "invalid_config", "public_url").join(" "), /LINKSENSE_PUBLIC_BASE_URL/u)
    for (const name of ["docker", "credential", "docker_context", "docker_unreachable", "docker_api"]) {
      assert.deepEqual(failureAdvice(locale, "invalid_config", name), failureAdvice(locale, name))
    }
    assert.deepEqual(failureAdvice(locale, "engine"), failureAdvice(locale, "docker_api"))
    assert.deepEqual(failureAdvice(locale, "invalid_config", "curl"), failureAdvice(locale, "required_command", "curl"))
    for (const value of ["private.example", "constructor", "__proto__", "toString", "http_port extra"]) {
      assert.equal(isFailureCode(value), false)
      assert.equal(isFailureReason(value), false)
      assert.deepEqual(failureAdvice(locale, "invalid_config", value), failureAdvice(locale, "invalid_config"))
      assert.deepEqual(failureAdvice(locale, value, "http_port"), failureAdvice(locale, "unknown"))
    }
    assert.deepEqual(failureAdvice(locale, "migration_pending", "http_port"), failureAdvice(locale, "migration_pending"))
  }
  assert.deepEqual(failureAdvice(resolveLocale("unknown"), "invalid_plan"), failureAdvice("zh-CN", "invalid_plan"))
})
