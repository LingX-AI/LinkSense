import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

for (const file of ["deploy/nginx/default.conf.template", "deploy/nginx/production-gateway.conf.template", "deploy/release/gateway.conf.template", "deploy/production/host-nginx.example.conf"]) {
  test(`${file} forwards webpage assets before static-file and SPA fallbacks`, async () => {
    const config = await readFile(file, "utf8");
    const begin = config.indexOf("location ^~ /web/");
    assert(begin >= 0);
    const end = config.indexOf("location /api/", begin);
    const block = config.slice(begin, end);
    assert.match(block, /proxy_pass http:/u);
    assert.match(block, /proxy_set_header X-Forwarded-For \$remote_addr;/u);
    // A location-level header also stops inheriting the application shell CSP.
    assert.match(block, /add_header Cache-Control "no-store" always;/u);
    assert.doesNotMatch(block, /add_header (?:Content-Security-Policy|X-Frame-Options)/u);
    assert.doesNotMatch(block, /try_files/u);
    const protectedLocation = block.indexOf("location ^~ /web/_protected/");
    const protectedProxy = block.indexOf("proxy_pass http:", protectedLocation);
    assert(protectedLocation >= 0 && protectedProxy > protectedLocation);
    const protectedOptions = block.slice(protectedLocation, protectedProxy);
    assert.match(protectedOptions, /access_log off;/u);
    assert.match(protectedOptions, /error_log \/dev\/null;/u);
    const target = block.slice(protectedProxy).match(/^proxy_pass (http:[^;]+);/u)?.[1];
    assert(target);
    assert(block.indexOf(`proxy_pass ${target};`, protectedProxy + 1) > protectedProxy);
    if (file.endsWith("production-gateway.conf.template")) assert.match(protectedOptions, /return 503;/u);
    const preview = config.slice(config.indexOf("location ^~ /html-preview/"), begin);
    assert.match(preview, /access_log off;/u);
    assert.match(preview, /proxy_pass http:/u);
    assert.match(preview, /add_header Cache-Control "no-store" always;/u);
    assert.doesNotMatch(preview, /try_files|add_header (?:Content-Security-Policy|X-Frame-Options)/u);
    const appBegin = config.indexOf("location ^~ /app/");
    assert(appBegin >= 0 && appBegin < begin);
    const applications = config.slice(appBegin, begin);
    assert.match(applications, /proxy_pass http:/u);
    assert.match(applications, /proxy_set_header Host \$http_host;/u);
    assert.match(applications, /proxy_set_header X-Forwarded-For \$remote_addr;/u);
    assert.match(applications, /add_header Cache-Control "no-store" always;/u);
    assert.doesNotMatch(applications, /try_files|add_header (?:Content-Security-Policy|X-Frame-Options)/u);
  });
}

test("the old wildcard origin forwards one client IP through all supported gateways", async () => {
  for (const file of ["deploy/nginx/default.conf.template", "deploy/release/gateway.conf.template"]) {
    const config = await readFile(file, "utf8");
    assert.match(config, /map \$uri \$linksense_api_forwarded_for \{[\s\S]*~\^\/api\/v1\/public-app-gateway\/ \$remote_addr;/u);
    assert.match(config, /location \/api\/ \{[\s\S]*proxy_set_header X-Forwarded-For \$linksense_api_forwarded_for;/u);
  }
  for (const file of ["deploy/production/dynamic-apps.nginx.example.conf", "deploy/uat/apps-tls.conf.template"]) {
    const config = await readFile(file, "utf8");
    assert.match(config, /proxy_pass http:.*\/api\/v1\/public-app-gateway/u);
    assert.match(config, /proxy_set_header Host \$http_host;/u);
    assert.match(config, /proxy_set_header X-Real-IP \$remote_addr;/u);
    assert.match(config, /proxy_set_header X-Forwarded-For \$remote_addr;/u);
  }
});

test("the production gateway trusts only the configured proxy peer on public site locations", async () => {
  const [gateway, compose, bootstrap, deploy] = await Promise.all([
    readFile("deploy/nginx/production-gateway.conf.template", "utf8"),
    readFile("deploy/compose/docker-compose.production.yml", "utf8"),
    readFile("deploy/production/bootstrap-production.sh", "utf8"),
    readFile("deploy/production/deploy-production.sh", "utf8"),
  ]);
  assert.match(gateway, /real_ip_header X-Real-IP;/u);
  const publicLocations = ["/app/", "/web/", "/api/v1/public-app-gateway/"];
  assert.equal(gateway.match(/set_real_ip_from /gu)?.length, publicLocations.length);
  for (const route of publicLocations) {
    const start = gateway.indexOf(`  location ^~ ${route} {`);
    assert(start >= 0);
    const location = gateway.slice(start, gateway.indexOf("\n  }", start));
    assert.match(location, /set_real_ip_from \$\{NGINX_PUBLIC_SITE_TRUSTED_PROXY_IP\};/u);
    assert.match(location, /proxy_set_header X-Forwarded-For \$remote_addr;/u);
    assert.match(location, /proxy_set_header Host \$http_host;/u);
    assert.match(location, /if \(-f \/tmp\/linksense-maintenance\)/u);
    assert.match(location, /proxy_intercept_errors off;/u);
  }
  assert.match(gateway, /location \/api\/ \{[\s\S]*?proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;/u);
  assert.match(compose, /NGINX_PUBLIC_SITE_TRUSTED_PROXY_IP: \$\{LINKSENSE_PUBLIC_SITE_TRUSTED_PROXY_IP:-unix:\}/u);
  assert.match(bootstrap, /set_environment_value LINKSENSE_PUBLIC_SITE_TRUSTED_PROXY_IP "\$\{LINKSENSE_PUBLIC_SITE_TRUSTED_PROXY_IP:-unix:\}"/u);
  assert.match(deploy, /environment_value LINKSENSE_PUBLIC_SITE_TRUSTED_PROXY_IP unix:/u);
  assert.match(deploy, /defined_environment_variables="[^"\n]*\\\$\{NGINX_PUBLIC_SITE_TRUSTED_PROXY_IP\}"/u);
});

test("website storage migration only adds isolated tables without foreign keys", async () => {
  const sql = await readFile("prisma/migrations/20260917180000_add_web_sites/migration.sql", "utf8");
  assert.doesNotMatch(sql, /\b(?:DROP|TRUNCATE|DELETE|ALTER|REFERENCES)\b/iu);
  assert.equal([...sql.matchAll(/CREATE TABLE/gu)].length, 4);
  assert.match(sql, /CREATE UNIQUE INDEX "web_sites_slug_key"/u);
  assert.match(sql, /web_sites_owner_updated_idx/u);
});
test("sandbox runtime migration preserves existing application modes", async () => {
  const sql = await readFile("prisma/migrations/20261117180000_add_web_site_backend_runtime_mode/migration.sql", "utf8");
  assert.match(sql, /ADD COLUMN "runtime_mode" VARCHAR\(16\)/u);
  assert.doesNotMatch(sql, /\b(?:DROP|TRUNCATE|DELETE|UPDATE|NOT NULL|DEFAULT)\b/iu);
  assert.match(sql, /"runtime_mode" IS NULL OR "runtime_mode" = 'sandbox'/u);
});
