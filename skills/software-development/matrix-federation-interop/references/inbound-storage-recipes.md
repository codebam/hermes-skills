# Inbound storage recipes (matrix-workers fork) + verification

Concrete implementations: `storeInboundInvite` (src/api/federation.ts) and `deliverInboundToDevice` (src/api/to-device.ts). Re-read them before changes — this file records the WHY and the verified semantics.

## Status map (as last inspected — re-verify before trusting)
| Piece | State |
|---|---|
| Inbound transport (/send txns, signing, PDU auth) | works — remotes reach us; `federation_transactions`/`processed_edus` record traffic |
| Inbound invite store (v1+v2 /invite) | implemented |
| Inbound to-device delivery (`m.direct_to_device` EDU) | implemented |
| Inbound PDU processing (/send `pdus[]`, make_join/send_join receivers) | exists |
| Outbound invite / PDU fanout / join push | MISSING |
| Outbound presence + device-list EDUs | exist (FederationDurableObject path) |
| `federation_queue` consumer | dead code — no `queues` block in wrangler.jsonc, zero producers |

## Invite recipe (storeInboundInvite)
1. Room version from the create event in `invite_room_state`, else default `'10'`.
2. `createRoom` ONLY if `getRoom` says missing — remote retries redeliver the same invite.
3. Stripped state events have no event_id: synthesize `$invite_state_<sha256(roomId|type|stateKey|content).slice(0,32)>`; store via `storeEventIdempotent` (depth 0, empty auth/prev).
4. Store the invite event itself idempotently, keeping sender/ts/hashes/signatures when present.
5. `updateMembership(db, roomId, invitee, 'invite', eventId)` — this row plus the stored state is what makes /sync render the invited room.
6. `notifyUserSync(env, invitee, 'events')`.

All of it in try/catch + console.error — best-effort BY DESIGN: the remote is told success the moment the co-signed event is returned, so failing the endpoint over a local storage hiccup would fail the remote's whole room creation; log loudly instead. The idempotent writes above make remote retries safe.

## To-device recipe (deliverInboundToDevice)
- EDU content: `{message_id, sender, type, messages{userId{deviceId: payload}}}`; `deviceId` may be `'*'` → fan out over the user's devices.
- Deliver only to users ending `:<SERVER_NAME>`.
- One `to_device_messages` row per (user, device) matching the local PUT /sendToDevice shape: `event_type` = the EDU's inner `type`, `content` = JSON payload, `stream_position` from the shared `to_device` counter, `message_id` = `"{edu_message_id}_{user}_{device}"`, `ON CONFLICT ... DO NOTHING`.
- `notifyUserSync(env, user, 'to_device')` per recipient.
- Why it matters: encrypted DMs depend on this path (Olm/Megolm key exchange); a record-only stub breaks E2EE silently — `processed_edus` looks healthy while `to_device_messages` stays empty.

## Test-harness semantics (test/federation-api-routes.test.ts)
- Cases belong inside existing describes — they inherit the Ed25519 shim and the module-level `federationOrigin` beforeEach.
- `db.inserts` records every `.run()` ({sql, args}) before dispatch: pin new SQL via `.some(i => i.sql.includes(...))` even for unmodeled SQL. Unknown run() → `{success:true, meta:{changes:1}}`; unknown first() → null (so `?? 1` fallbacks kick in).
- Modeled branches: `INSERT OR IGNORE INTO events` → events map; `INSERT OR REPLACE INTO room_state` → roomState map; room_memberships → memberships array; `SELECT room_id, room_version FROM rooms`.
- `makeEnv()` ships no SYNC stub; `notifyUserSync` swallows its own errors (safe under test) — pass a SYNC stub via extras only when asserting wakes.
- Route code wakes syncs with plain `await notifyUserSync(...)` (self-catching) — `c.executionCtx.waitUntil` throws in the lighter harness.

## Live verification checklist (federated invite arrives)
1. Watch: `npx wrangler tail matrix-worker | tee /tmp/worker-tail.log` in the background; stop it via the process manager — a `pkill -f "wrangler tail ..."` pattern self-matches the invoking shell and kills it along with the tail.
2. Trigger from the remote side; expect `PUT /_matrix/federation/v2/invite/...` and the co-signed 200 — grep for `[federation] Failed to store inbound invite` (the best-effort catch's log line).
3. D1: `rooms` gains the remote room; `room_memberships` has the invitee with membership `invite`; `events` has `$invite_state_*` rows; the invitee's sync wakes and the invite appears client-side.
4. Duplicate invites (remote retries) must change nothing.
