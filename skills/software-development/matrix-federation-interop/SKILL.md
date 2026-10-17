---
name: matrix-federation-interop
description: Use when Matrix federation messaging fails or is unbuilt.
version: 1.0.0
author: Hermes Agent
license: MIT
metadata:
  hermes:
    tags: [matrix, federation, server-server, cloudflare-workers]
    related_skills: [matrix-workers, cloudflare-workers-testing]
---

# Matrix federation interop (server-server)

Debugging and implementing cross-homeserver event flow — invites, room events, to-device EDUs. Written against the matrix-workers fork (matrix.codebam.ca); the diagnostic method is homeserver-general, the recipes are that codebase's.

## When to Use
- "Federated messages don't arrive" / "I invited a matrix.org user and nothing happened" / "sending and receiving don't work".
- Implementing an inbound or outbound federation half (invite storage, to-device delivery, PDU fanout, join handshake).
- Auditing what a homeserver does with inbound federation traffic before blaming connectivity.

## Diagnosis first (before any code)
1. Separate "app broken" from "federation unimplemented": run a two-account LOCAL repro (create room → invite → join → send both ways → verify via raw /sync). From a client, both failure modes look identical.
2. Sending side: is there a SENDER at all? Grep outbound call sites to remote origins and queue producers. An empty outbound queue/ledger with zero code writers means the feature was never wired. (In this fork: only presence + device-list EDUs have senders; `federation_queue`/`handleFederationQueue` is dead code — no `queues` block in wrangler.jsonc.)
3. Receiving side: is the event STORED or only validated? Find the store step behind every accept path.
4. Re-probe live state (tables, tail) before asserting a gap — any status map is historical until re-verified.

## The signature federation bug: "accepted but not delivered"
An endpoint that validates, signs, and returns 200 WITHOUT storing the event silently drops it — and the remote never retries (200 = success). A handler stub that only records to a ledger looks healthy in that ledger.
- A 2xx from your endpoint is a promise: either you handled it, or the remote will treat it as handled. Never return success from an accept path whose storage may have silently failed — but never fail an endpoint over your own best-effort local storage either (see recipes).
- `processed_*` ledger rows ≠ delivery. Check the DELIVERY table (e.g. `to_device_messages` for EDUs).

## Remote joins that roll back or "do nothing"
A join our side RECEIVED and stored (countersigned, membership row = join) is not proof the peer applied it — the peer processes the send_join response afterward and can roll back; their client shows "Joining…"/failure while our D1 looks fine. Check D1 for what actually happened before mutating anything.
- **Never replace a member state without checking the current membership first.** An invite authored AFTER a join for the same target violates the invite auth rule ("the target's current membership must not be join/ban") and fails the receiver's state-dependent auth checks — it breaks the very join it was meant to unblock. Forcing a FRESH invite event (to refresh a stale invite display) requires deleting the invitee's membership row first (the idempotent re-invite path re-federates the SAME event) — only ever when the target is NOT joined.
- **Read the peer's copy of the room** with a signed `GET /_matrix/federation/v1/state/{roomId}?event_id={id}` (the event id must be one the peer holds — their own events resolve; out-of-room invite ids 404 as outliers; the query param is REQUIRED). A member entry missing for the joining user = their join never applied; a partial state set (create/PL/join_rules with no member events) = the room is wedged on their side.
- Wedged peer state is NOT repairable from our side. Recovery = a fresh room + fresh invite (a fresh invite is a fresh server-side join flow, bypassing the wedged room). Verify invite delivery (HTTP 200 in the tail) and the make_join template BEFORE asking the user to accept, and set a distinctive `name` in the createRoom body so the user can pick it among stale invites. Also have them hard-refresh their client — one stuck in "Joining…" no-ops further clicks.
- Invite display: `invite_room_state` is a SNAPSHOT built at send time — renaming the room later does not update the invitee's display. Stale invites look identical in clients; only the create-time `name` distinguishes them.
- Element console `maybeAcceptKeyBundle(…): No key bundle found for user` during an invite/join is optional DM auto-verify — it does NOT block joining; verify serving with a self-origin POST `/user/keys/query` before chasing it.
Full probe/repair recipes: `references/remote-join-debugging.md`; re-runnable peer-state probe: `scripts/fed-state-probe.mjs`.

## Implementation rules
- Idempotency is mandatory: remotes retry transactions for hours. Rooms: create only if missing. Events: idempotent inserts. Memberships: replace/last-write-wins. A duplicated delivery must change nothing.
- Stripped state (`invite_room_state`) carries NO event_id — synthesize a deterministic id from content (sha256 of roomId|type|stateKey|content) so redelivery maps to the same event.
- Mirror the local row shapes for federated input (a federated to-device message must produce exactly what the local PUT path produces) — clients then need no special-casing.
- Any write a client waits on must wake its sync loop (notify helper), or it is discovered only at long-poll timeout.
- Inbound-accept endpoints whose storage is additive should store best-effort (try/catch + log): the remote was already told success when you return the co-signed event, and a local hiccup must not fail the remote's room creation upstream.

## Outbound checklist
- Invite send when a local user invites a remote user: signed POST to the remote's `/_matrix/federation/v2/invite/...`, merge the co-signed response.
- PDU fanout to the servers of remote members (messages/state/join/leave), batched per destination, with retry — or wire the existing queue consumer (Queues binding currently absent).
- Join handshake: push our join PDU after a local accept in a remote-invited room.
- Transport: use the project's federation fetch wrapper (carries allowlist-excluded ports over raw TLS); matrix.org federation SRV aims at 8443.

## Testing rules
- Fake-DB route harnesses: add cases INSIDE existing describes to inherit per-describe shims (crypto shim + auth-origin beforeEach); a standalone describe must re-establish both.
- Assert new SQL through the harness's query recorder (every `.run()` recorded before dispatch) so pins work for SQL the fake doesn't model; unmodeled run() returns success, unmodeled first() returns null.
- Wake helpers self-catch: call them as plain `await` in route code; `c.executionCtx.waitUntil` throws in lighter test harnesses.

## Live verification
Watch with `npx wrangler tail <worker> | tee <file>` in the background (stop via the process manager — a `pkill -f "wrangler tail ..."` pattern self-matches the invoking shell; the bracket trick avoids it: `ps -eo pid,args | grep "[w]rangler tail" | awk '{print $1}' | xargs -r kill`). Tails die silently leaving stale logs — check the log file's mtime and restart before trusting a quiet log (the tail also drops lines under volume; D1 is authoritative for whether events actually arrived). `wrangler d1 execute` intermittently fails (APIError 7500) — retry 3-4 times with a short sleep before concluding anything. Then trigger from the remote side and confirm the full chain — request logged + signed 200, room/state/membership rows stored, sync woken, event visible client-side, duplicate delivery inert. Full checklist + exact row expectations and storage recipes: `references/inbound-storage-recipes.md`.
