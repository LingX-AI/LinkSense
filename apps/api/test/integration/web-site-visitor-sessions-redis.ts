import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Redis } from "ioredis";
import { encryptJson } from "../../src/lib/crypto.js";
import { WebSiteVisitorSessions, visitorIngressRateLimit, visitorSessionSeconds } from "../../src/modules/web-site-backends/visitor-sessions.js";
import { testConfig } from "../test-config.js";

// A dedicated Unix-socket Redis process; no configured application Redis is read or modified.
const root = await mkdtemp("/tmp/linksense-app-redis-");
const socket = join(root, "redis.sock");
const server = spawn("redis-server", ["--port", "0", "--unixsocket", socket, "--save", "", "--appendonly", "no", "--dir", root], { stdio: "ignore" });
const client = new Redis({ path: socket, lazyConnect: true, maxRetriesPerRequest: 1, enableOfflineQueue: false, retryStrategy: () => null });
try {
  await new Promise<void>((resolve, reject) => { server.once("spawn", resolve); server.once("error", reject); });
  for (let attempt = 0; ; attempt++) {
    if (await stat(socket).then(() => true, () => false)) break;
    assert(attempt < 100, "Isolated Redis did not become ready");
    await delay(25);
  }
  await client.connect();
  const config = testConfig(), first = new WebSiteVisitorSessions(client, config), second = new WebSiteVisitorSessions(client, config);
  const a = randomUUID(), b = randomUUID(), visitor = randomUUID(), site = randomUUID();
  const visitorDigest = createHash("sha256").update(visitor).digest("hex");
  const sessionKey = `linksense:public-app:session:${a}:${visitorDigest}`;
  const session = encryptJson({ cookie: "a_session_test=private-session" },
    config.credentialMasterKey, config.credentialKeyId, sessionKey);
  // Seed a session written in the previous API revision's storage format.
  await client.set(sessionKey, session, "EX", visitorSessionSeconds - 60);
  const original = await first.read(a, visitor);
  assert.deepEqual(original, { cookie: "a_session_test=private-session", version: session });
  await first.save(a, visitor, original, "a_session_test=refreshed");
  assert.equal((await second.read(a, visitor)).cookie, "a_session_test=refreshed");
  await assert.rejects(second.save(a, visitor, original, "stale-login"), { code: "CONFLICT" });
  assert.equal((await first.read(b, visitor)).cookie, "");
  assert.equal((await first.read(a, randomUUID())).cookie, "");
  const capability = encryptJson({ backendId: a, siteId: site, visitor: visitorDigest, expires: Date.now() + 60000 },
    config.credentialMasterKey, config.credentialKeyId, "public-app-capability");
  const expired = encryptJson({ backendId: a, siteId: site, visitor: visitorDigest, expires: Date.now() - 1 },
    config.credentialMasterKey, config.credentialKeyId, "public-app-capability");
  second.authorize(capability, a, site, visitor);
  assert.throws(() => second.authorize(expired, a, site, visitor), { code: "FORBIDDEN" });
  assert.throws(() => second.authorize(capability, b, site, visitor), { code: "FORBIDDEN" });
  assert.throws(() => second.authorize(capability, a, site, randomUUID()), { code: "FORBIDDEN" });
  assert.deepEqual(await client.keys("linksense:public-app:session:*"), [sessionKey]);
  assert(!(await client.get(sessionKey))!.includes("refreshed"));
  const sessionTtl = await client.ttl(sessionKey);
  assert(sessionTtl > 0 && sessionTtl <= visitorSessionSeconds);
  await second.save(a, visitor, await second.read(a, visitor), "");
  assert.equal((await first.read(a, visitor)).cookie, "");
  const backendRateKey = `linksense:public-app:rate:${a}:${createHash("sha256").update("fixture-ip").digest("hex")}`;
  // A counter established by the previous API revision remains in effect across workers.
  await client.set(backendRateKey, "179", "EX", 30);
  await first.admit(a, "fixture-ip");
  await assert.rejects(second.admit(a, "fixture-ip"), { code: "APPLICATION_EXTERNAL_RATE_LIMITED" });
  assert.equal(await client.get(backendRateKey), "181");
  const backendRateTtl = await client.ttl(backendRateKey);
  assert(backendRateTtl > 0 && backendRateTtl <= 30);

  for (let index = 0; index < visitorIngressRateLimit; index++) await first.incrementIngress("2001:db8::1");
  assert.equal((await second.incrementIngress("2001:DB8::2")).current, visitorIngressRateLimit + 1);
  assert.equal((await second.incrementIngress("2001:db8:0:1::1")).current, 1);
  await second.admit(b, "2001:db8::1");
  const ingressKeys = await client.keys("linksense:public-app:ingress-rate:*");
  assert.equal(ingressKeys.length, 2);
  for (const ingressKey of ingressKeys) {
    const ttl = await client.ttl(ingressKey);
    assert(ttl > 0 && ttl <= 60);
  }
  console.log("PASS: real Redis session isolation, existing capability and quota compatibility, and distributed normalized-IP ingress limits.");
} finally {
  client.disconnect();
  const exited = new Promise<void>(resolve => server.once("exit", () => resolve()));
  if (server.exitCode === null && server.kill("SIGTERM")) await exited;
  await rm(root, { recursive: true, force: true });
}
