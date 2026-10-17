# Remote-join debugging recipes

Read a peer server's copy of a room, diagnose a wedged remote join, and
repair our side safely. Probes are read-only unless marked; sign with the
server's own key (read `server_keys.private_key_jwk` via wrangler — never
print secret values).

## Signed probe basics
- Header: `X-Matrix origin="<server>",destination="<server>",key="<key_id>",sig="<b64>"`.
- Signed object = canonical JSON (sorted keys, no whitespace) of
  `{method, uri, origin, destination}` — and for POST/PUT bodies ALSO
  `{content: <body>}` (mirror `signFederationRequest`, src/services/federation-keys.ts).
  GET probes sign WITHOUT `content`.
- Self-origin probes (origin == destination == our server) verify against the
  local key store; the first call that forces a self key fetch may 401 once,
  the next identical call succeeds.

## Read what a PEER believes about a room (the decisive diagnostic)
`GET https://<peer-federation-host>/_matrix/federation/v1/state/{roomId}?event_id={id}`
with `destination` = the peer's SERVER NAME (e.g. `matrix.org`), sent to its
federation host (matrix.org → `matrix-federation.matrix.org`; use
`scripts/fed-state-probe.mjs`).
- `event_id` is REQUIRED (400 "missing field `event_id`" without it) and must
  be an event the peer's copy of the room actually contains: their own join
  event resolves (200); out-of-room invite events (delivered via PUT /invite)
  are stored as outliers and 404 ("Could not find event").
- The 200 body's `pdus` = exactly the state the peer has (members, PL, name…).
  A member entry missing for the joining user = their join never applied; a
  partial set (create/PL/join_rules with no member events) = their send_join
  processing rolled back and the room is wedged on their side.

## "User clicks join but nothing happens" decision tree
1. Check BOTH the tail (make_join/send_join lines) and D1 (`events` count /
   latest row) — the tail drops lines and can die leaving a stale log; check
   the log file's mtime and restart the tail before trusting silence.
2. No traffic + unchanged D1 despite repeated clicks → the peer's join flow
   never starts (client stuck in "Joining…" or their server state wedged).
   Read their copy with the /state probe above.
3. If their copy is partial/wedged: the room is not repairable from our side.
   Recovery = a FRESH room + fresh invite; verify invite delivery and the
   make_join template before involving the user (see SKILL.md section).
4. Client-side unsticking also helps: hard refresh the client or use a second
   one; a client showing "Joining…" often no-ops further clicks.

## Invite display / naming
- `invite_room_state` (stripped state) is built from CURRENT room state at
  send time — the invitee's displayed name is a SNAPSHOT. Renaming the room
  later does NOT update their invite; set `name` in the createRoom body or
  re-invite.
- The idempotent re-invite path re-federates the SAME invite event — display
  does not refresh. A FRESH invite event requires deleting the invitee's
  membership row first — only ever when the invitee is NOT joined
  (invite-after-join is an auth violation; see SKILL.md).
- Stale invites look identical in Element; a distinctive `name` set at room
  creation is the reliable way for the user to pick the right one.

## Repair recipe: undo a bad member-state replacement
Only after confirming nothing references the bad event:
1. `SELECT event_id FROM events WHERE room_id=? AND (auth_events LIKE '%<bad>%' OR prev_events LIKE '%<bad>%')` — must be empty.
2. `DELETE FROM events WHERE event_id='<bad>'`
3. `UPDATE room_state SET event_id='<their stored join>' WHERE room_id=? AND event_type='m.room.member' AND state_key='<user>'`
4. `UPDATE room_memberships SET membership='join', event_id='<their stored join>' WHERE room_id=? AND user_id='<user>'`
Verify after: latest event by depth (= the make_join template's `prev`),
the membership row, and a make_join template probe.

## E2EE checks that are NOT blockers
- Element console `maybeAcceptKeyBundle(…): No key bundle found for user`
  during an invite/join = optional DM auto-verify; it does NOT block joining.
  Verify serving with a self-origin POST `/_matrix/federation/v1/user/keys/query`
  (`{"device_keys":{"<user>":[]}}`): expect `master_keys` and
  `self_signing_keys` present WITH `signatures`, and per-device cross-signing
  signatures merged from `cross_signing_signatures`.

## Ops hygiene
- `wrangler tail` processes accumulate across watches; a dead tail leaves a
  stale log whose silence is misleading. Kill stale tails (bracket trick
  avoids self-match): `ps -eo pid,args | grep "[w]rangler tail" | awk '{print $1}' | xargs -r kill`
  then start ONE fresh background tail per watch; check its mtime before
  trusting quiet.
- `wrangler d1 execute` intermittently fails with APIError 7500 — wrap calls
  in a 3-4 attempt retry with a short sleep; treat a JSON parse failure as
  retryable, not as "no rows".
- D1 is authoritative over the tail for federation outcomes (drops under
  volume; DO instances can serve stale code across deploys).
