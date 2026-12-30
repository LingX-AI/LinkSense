# Data security and privacy

The administrator manages organization policy at `/admin/sensitive-data`.
A user sees a summary, local model preferences, personal rules, preview and
activity at `/settings/sensitive-data`. The owner of a task supplies its policy.
The controls cover the task model gateway, managed web search and publication
of task snapshots. Task history, tool results and files retain original content.

## Policy and execution

| State | Task model requests | Search and new public shares |
| --- | --- | --- |
| Disabled (installation default) | Ordinary new turns omit protection from the lease. No personal rules, masking, decision service or activity report. Previously pinned tasks keep their approved local destination. | No privacy inspection. Existing permissions and explicit link access controls still apply. |
| Rule engine only (`rules`) | Check each request. A local-only match or opaque input requires a trusted model. Text-only use can work without a classifier or local model. | Inspect the actual query or frozen share. Reject matches. |
| Local detection model only (`classifier`) | The detector receives unmasked context. It can clear the original content for external processing. Sensitive or uncertain requests require a local task model. | The detector must clear the original query or snapshot. |
| Rule engine and local detection model (`hybrid`, default) | Apply rules first. Send eligible, masked text to the configured detection service. Route uncertain or unreadable content locally. | Explicit clearance is required after the rules pass. |
| Run tasks only on local models (`local`) | Send original content only to approved local task models. Skip rules, masking and the detection service. | Administrators control built-in search and new public shares independently. Both are allowed by default. |

The detection model classifies content. A local task model performs the
actual work. Both `classifier` and `local` leave organization and personal
rules stored but inactive, including credential rules. Personal rule editing
and preview are hidden. Model preferences and activity remain available.
Only `classifier` and `hybrid` use detection prompts.

In `local`, the encrypted policy's `local_disclosure.search` and
`local_disclosure.share` permissions apply even to pinned tasks. **Existing
local policies without these fields now allow both operations.** The system
search service must still be configured and enabled. Allowed search queries
and user-created public snapshots are sent without inspection or masking.
Disabling new shares leaves existing links and their lifetimes unchanged.
The administrator audit record identifies both permissions.

In the three inspection modes, `outbound` controls both operations. A task
waiting for a local model or already pinned to one cannot use either.
Inspection covers the final search query, snapshot title, visible message
text, file names and free-form display metadata. A failed check, a payload
over 256 KiB or a blocked decision prevents the operation. All enabled modes
recheck ownership and policy revision before allowing disclosure. A failed
receipt cannot trigger a retry.

The API reads the global switch and the task routing state before creating
the runtime. A rule-engine lease contains the organization revision, personal
revision, rules and per-user placeholder key. Detector-only and local-only leases contain
the mode, organization revision and a zero revision marker. They omit
personal rules, keys and the personal revision in reports. A routing-only lease for an
existing local pin contains no masking settings or key. An inactive or
prewarmed socket may check routing metadata. Worker reuse, durable sessions
and recovered requests take both revisions into account. Protected requests
and pending selections carrying an obsolete organization revision are
rejected. A running ordinary turn retains its original lease until the next
turn. Authorities cannot recall content already sent.

The shared engine collects organization and personal matches from the same
text. The organization controls credential masking or blocking, terms,
personal information categories and custom rules. Personal exceptions apply
only to personal detections. A block stops dispatch, even if a masking rule
also matches. Masking preserves one registry across both sources. A required
local route triggered by a rule bypasses the classifier and still applies overlapping masks.
Restored tool values are checked again on subsequent protected requests.

New configurations inspect every external request by default. With the
turn-start option, new tool results trigger another semantic check. Other
requests in the same turn may reuse an approval at the current revision.
The rule engine runs on every request in modes that use rules.
The decision service receives the eligible context, so
configure an endpoint in a trusted network. The service address is an
administrator trust decision. The application cannot attest physical locality.

Approved local models are bound to both provider ID and normalized address.
A moved service needs explicit review. Existing pins fail closed if the model
becomes unavailable. Image requests require a capable model. A selection
wait expires after 90 seconds. The client distinguishes an expired choice,
a changed policy and a missing model. The gateway also requires a local
destination for opaque inputs and refuses to redirect provider-held state
that cannot be reconstructed.

## What is masked

The original rules still cover:

- private-key blocks, common API-key shapes (OpenAI, Anthropic, GitHub,
  GitLab, Google, Slack, AWS, Stripe, Hugging Face, Groq, xAI, npm, PyPI,
  DigitalOcean, SendGrid), JWT-shaped tokens;
- passwords in URLs, `Authorization`/`Cookie` values, and
  `password = ...` / `api_key: ...` assignments;
- Chinese, Japanese, and Korean “password/key/token is …” phrases;
- organization terms and the user’s additional literal words.

Cloudflare credentials with the `cfut_`, `cfat_`, and `cfk_` prefixes are
recognized by their published format of 40 alphanumeric characters followed
by eight hex digits. [Cloudflare credential formats](https://developers.cloudflare.com/cloudflare-one/data-loss-prevention/dlp-profiles/predefined-profiles/#credentials-and-secrets)

Administrators and users can enable personal information detection by category.

| Category | What the built-in detector recognizes |
| --- | --- |
| Email | Common ASCII addresses with a dotted domain. |
| Phone | Valid international numbers with `+`; optionally also local numbers for the selected region (CN, US, ES, BR, FR, JP). |
| ID card | 18-character mainland China resident ID format with a valid birth date and check character; not a check of actual issuance. |
| Bank card | 13–19 digits with a valid Luhn checksum and a recognized card label or tool argument field; a bare number is not enough. |

Each rule set supports up to 16 named entries.

- **ID template:** a case-sensitive literal prefix plus 1–19 decimal digits,
  with identifier boundaries (`CUS-` and `6`, for example).
- **Regular expression:** RE2 syntax, up to 160 characters and 256 compiled
  instructions. The full match is protected, not just a capture group.
  Lookarounds and backreferences are not enabled. The engine rejects patterns
  matching the empty input, and fails closed on contextual zero-length matches.

Each personal category or custom rule can replace and restore a match or
block the entire request. Blocking matches are evaluated independently.
Overlapping replacements cover their full combined range.

A personal exception must exactly match the entire value, including case.
Overlapping matches still follow their own rules. Credential protection
applies even to exact personal exceptions. Organization terms are
case-insensitive substrings.

The request walker keeps structural values intact: model ids, message and
tool-call ids, tool names and schemas, tool-choice, `prompt_cache_key`,
encrypted reasoning/signatures, and image data URLs. Tool descriptions are
masked; tool names and parameter schemas are not.

JSON tool arguments are matched on decoded strings, not JSON escapes.
If masking would require renaming an argument key or changing a number,
boolean, or null into a string, the gateway blocks the request rather than
sending the original value or changing the argument type.

## Placeholders

A placeholder is `{{KIND_<16 lowercase hex>}}`, produced by HMAC-SHA256 over
the kind and value with the user's placeholder key. The same value gets the
same placeholder every turn, so the provider's prompt cache prefix stays
valid. Values live only in the runner process's memory, bounded and evicted
oldest-first; a value evicted before its reply arrives stays a placeholder
rather than leaking.

The literal list respects the user's “any case” and “whole word” choices.
The replacement format is not configurable: each distinct value needs its
own placeholder to be restored.

Before sending assistant history back to a provider, the gateway also
masks exact occurrences of previously masked passwords, labeled secrets,
and bank card numbers that appear in a reply without their labels.
When a conversation resumes with a fresh registry, detectable values
from the current request can seed it, including from user messages and
tool output. The masked values that make up an overlap also seed their
individual mappings, so provider-held replies can still use their earlier
placeholders.

## Settings and activity

- `GET/PUT /api/v1/system/sensitive-data-settings` manages the encrypted
  policy for administrators. `GET/PUT /api/v1/me/sensitive-data` handles the
  user's local routing preferences. The personal summary omits organization
  terms, patterns, model keys and classifier instructions.
- `GET/PUT /api/v1/me/privacy-masking-settings` stores personal additions.
  The `/preview` POST checks sample text against the draft and the mandatory
  rules without calling the decision model or saving the sample. A user
  may preview a disabled personal rule while the organization uses the rule engine.
- `GET /api/v1/me/privacy-masking-activity?days=7|30` lists activity. Page with
  `before` and `before_id`. A new record prunes that owner's records older
  than 30 days. Historical count-only records have no inferred decision.
- `POST /internal/runner/privacy-masking` accepts authenticated worker
  receipts. Model reports identify the request, policy versions, action,
  upstream status and hit metadata. Search and share receipts originate
  in the API. Records contain no matched values or placeholders.
- A request can be unsent, rejected, accepted or have an unknown result.
  Acceptance means the upstream accepted the request or the publication
  succeeded. It cannot establish completion of a stream. The user receipt
  and corresponding audit entry share a transaction and an idempotency key.
  Clean accepted forwards appear in personal activity only. Delivery of
  model receipts is best effort. A reporting outage can leave gaps.

## Public links

The owner can choose a lifetime of 1, 7 or 30 days. Leaving the selection
unchanged keeps links open-ended. Existing links remain accessible until
revoked. List active links via `GET /api/v1/conversations/:id/shares` and
revoke one through `POST /api/v1/conversations/:id/shares/revoke`. The
server adds optional expiry and revocation timestamps to the stored
snapshot. It strips user-supplied access metadata. Anonymous reads check
both timestamps and carry `Cache-Control: no-store`. Revocation preserves
the snapshot and cannot remove copies the recipient already saved.

## Streaming restore

The gateway restores:

- whole JSON responses, before usage capture and before writing the reply;
- every SSE event in native, tool-compatible, and Chat Completions bridge
  paths;
- placeholders split between deltas, without reordering interleaved events;
- function and MCP argument strings, with one extra JSON escaping layer so values
  containing quotes, backslashes, or newlines remain valid JSON.

A registered placeholder still resolves if its ASCII letter case changes or
spaces are added just inside its braces. Unknown placeholders are forwarded
exactly as received. A stream holds at most 256 characters of an incomplete
placeholder. If that limit or the event queue budget is exceeded, the gateway
forwards the unresolved text in event order and continues streaming.

## Failure behavior

- Masking enabled and the engine throws → `503 privacy_masking_unavailable`,
  and no request is sent.
- Advanced rules enforce text, match count, and processing budgets. An
  over-budget request fails closed rather than skipping any rules.
- A kind set to `block` is found, or replacement would change the structure
  of JSON arguments → `422 privacy_masking_blocked`, and no request is sent.
- Settings that cannot be decrypted or validated →
  `PRIVACY_MASKING_SETTINGS_UNAVAILABLE`; the turn fails closed instead of
  treating the user as opted out.
- Masking enabled for a conversation disables the Codex Responses WebSocket;
  the gateway rejects an upgrade attempt with 426, and Codex falls back to
  HTTP SSE.

## Deployment and limitations

- Use the current schema and existing encrypted settings, event and activity
  tables. This update requires no database migration or historical rewrite.
  Keep the credential master key stable. Older encrypted organization
  settings use hybrid mode with their saved inspection timing. Users who
  previously enabled masking alone need the administrator to enable
  organization protection. Their saved personal configuration is preserved.
- Deploy API, Controller, Workers and Web as a coordinated release after
  draining older instances. Refresh open tabs. Older workers cannot enforce
  the new policy contract. Older APIs can ignore share access timestamps
  and cannot interpret new activity details. Do not serve these links or
  protected traffic from older instances during rollback.
- Changing a revision can rebuild a runtime and invalidate provider prompt
  caches. Blocking, masking, waiting for a model, or routing to a model
  with different capabilities can change task results. Use synthetic
  samples to evaluate detection errors before rollout.
- Local-only describes model routing. It provides no operating-system
  isolation. Arbitrary tools, MCP, transcription, image generation, public
  knowledge processing and embeddings require separate controls. Title
  generation uses its own local routing check. The visible text and file
  names in a share do not include an inspection of binary attachments.
- Replacement is heuristic. Compaction or eviction can lose the information
  needed to restore an old placeholder. Users should keep real credentials
  out of chat and use managed connections for authenticated operations.

## Focused checks

```bash
pnpm --filter @linksense/shared test
pnpm --filter @linksense/runner exec vitest run test/privacy-masking.test.ts test/model-gateway-privacy-masking.test.ts test/model-gateway.test.ts test/model-gateway-claude.test.ts
pnpm --filter @linksense/api exec vitest run test/sensitive-data.service.test.ts test/sensitive-data-settings.test.ts test/privacy-masking-settings.test.ts test/privacy-masking-activity.test.ts test/conversation-sharing.test.ts test/web-search-settings.test.ts test/audit.routes.test.ts
pnpm --filter @linksense/web exec vitest run src/features/privacy-masking src/features/sensitive-data src/features/conversations/conversation-share src/pages/admin-audit.test.tsx src/i18n.test.ts
```
