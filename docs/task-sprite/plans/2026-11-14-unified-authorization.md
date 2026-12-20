# Unified authorization implementation plan

Goal: replace desktop/miniapp pairing codes with one purchased authorization code shared by all clients. Three computer slots per code; miniapp consumes none. User approved direct implementation in the conversation.

Spec: ../unified-authorization.md. Stack: existing Tauri/SQLite/React desktop, copied Taro miniapp, NestJS/Prisma/PostgreSQL. Preserve original custom_wechat_app and current user data. Do not commit, publish, deploy, or replace a running app during development.

## Review focus
- Concurrent fourth activation must fail without consuming extra slots; repeat same installation stays one slot.
- JWT-to-workspace resolution and account headers must prevent cross-code reads/writes.
- Activating a code must not upload desktop tasks before explicit user consent.
- Switching licenses/users during outstanding sync must preserve prior pending edits without mixing caches.
- Revocation/expiry denies cloud access but leaves local tasks intact; no legacy binding bypass remains.

## 1. Server and shared contract
- [x] Add real database/HTTP tests for no license, invalid/expired/revoked code, same-code two OpenIDs and desktop task visibility, other-code isolation, exact three-slot enforcement and concurrent requests, repeat activation, revoke/free slot, old binding routes absent.
- [x] Run new tests and observe missing behavior.
- [x] Add license hash/status, independent workspace, OpenID membership and installation identity migration; preserve existing task rows. Replace public pairing with activation, JWT claim/current, native status, scoped list/revoke. Keep task sync/conflict payloads unchanged.
- [x] Implement private admin CLI for exactly three high-entropy, one-year test codes, each with three desktop slots. Store plaintext only in explicit owner-readable output, never source/public API/log.
- [x] Run complete API test suite against task_sprite_test, shared contract build and API typecheck/build.

## 2. Desktop (independent consumer of frozen contract)
- [x] Write failing tests for code activation without enabling/upload, explicit enable, pause without deactivation, workspace fence, and 300-second interval.
- [x] Replace native binding/poll commands, renderer UI and types with activate_license/code metadata; persist scoped token in Keychain and stable installation identity in existing SQLite.
- [x] Preserve explicit initial merge consent/backup, task conflicts and local tasks. Add pause and deactivate actions. Never persist raw code in renderer storage.
- [x] Run complete React suite/build and native Rust suite; build current app artifact without replacing the running older app.

## 3. Miniapp (independent consumer of frozen contract)
- [x] Write failing tests for no-license prompt/no task uploads, activation after inline login, workspace-specific cache and late-response protection.
- [x] Replace task-bind content with authorization/device management; remove scene/QR/binding input. Resolve license workspace before cloud sync; use account headers to fence requests.
- [x] Update home/stats/decomposition CTAs and protocols, preserving current green pixel style, enlarged text, bottom sheets and refined consistent nav.
- [x] Run full miniapp suite/typecheck and build with package-size guard.

## 4. Integration and handoff
- [x] Review source and independent review findings; fix material defects.
- [x] Rebuild local Docker API with additive migration, preserving database volume; rerun full validation.
- [x] Generate three codes once into ignored mode600 local file and verify hashes, expiry, device cap and zero occupied slots without printing private codes into tools.
- [x] Verify real local service health, no-license response, removed pairing routes, license-status response and cross-client sync with isolated disposable test license/user (never consume delivered codes).
- [x] Check miniapp authorization screen in WeChat developer tools and frontend visual integration. Clearly distinguish actual native checks from automated fixtures.
- [x] Deliver three codes privately via local file, summary of checks, and explicit note that local-service codes require database/service deployment for outside-user testing. No production payment activation or deployment claim.

Final acceptance evidence: [unified authorization QA](../qa/2026-11-14/unified-authorization.md). Native first-launch/Keychain interaction and production server deployment remain explicitly outside the completed automated/local-HTTP acceptance.
