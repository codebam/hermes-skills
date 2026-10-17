// fed-state-probe.mjs — read a PEER server's copy of a room via signed
// federation /state. The decisive diagnostic when a remote join "does
// nothing": shows exactly which state events the peer holds (missing member
// for the joining user = their join never applied).
//
// Usage: node fed-state-probe.mjs <roomId> <eventId> [destServer] [repoDir]
//   eventId must be an event the PEER's copy contains (their own event in the
//   room; out-of-room invite ids 404 as outliers).
//   destServer defaults to matrix.org; repoDir defaults to cwd (for wrangler).
// Prints the peer's state pdus (members highlighted). Never prints secrets.
import { execFileSync } from 'node:child_process';

const [roomId, eventId, dest = 'matrix.org', repo = process.cwd()] = process.argv.slice(2);
if (!roomId || !eventId) {
  console.error('usage: node fed-state-probe.mjs <roomId> <eventId> [destServer] [repoDir]');
  process.exit(1);
}
const ORIGIN = 'matrix.codebam.ca';
const HOST = dest === 'matrix.org' ? 'https://matrix-federation.matrix.org' : `https://${dest}`;

function canonical(x) {
  if (x === null) return 'null';
  if (typeof x === 'number') return String(x);
  if (typeof x === 'string') return JSON.stringify(x);
  if (typeof x === 'boolean') return x ? 'true' : 'false';
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
  const k = Object.keys(x).sort();
  return '{' + k.map((kk) => JSON.stringify(kk) + ':' + canonical(x[kk])).join(',') + '}';
}

function d1(sql) {
  for (let i = 1; i <= 4; i++) {
    try {
      const out = execFileSync(
        'npx',
        ['wrangler', 'd1', 'execute', 'matrix-db', '--remote', '--json', '--command', sql],
        { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      );
      return JSON.parse(out)[0].results;
    } catch (e) {
      if (i === 4) throw e;
      execFileSync('sleep', ['3']);
    }
  }
}

const keyRows = d1(
  'SELECT key_id, private_key_jwk FROM server_keys WHERE key_version = (SELECT MAX(key_version) FROM server_keys)'
);
const jwk = JSON.parse(keyRows[0].private_key_jwk);
const key = await crypto.subtle.importKey('jwk', jwk, { name: 'Ed25519' }, false, ['sign']);

const uri = `/_matrix/federation/v1/state/${encodeURIComponent(roomId)}?event_id=${encodeURIComponent(eventId)}`;
const reqObj = { method: 'GET', uri, origin: ORIGIN, destination: dest };
const sig = Buffer.from(
  await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(canonical(reqObj)))
)
  .toString('base64')
  .replace(/=+$/, '');

const res = await fetch(HOST + uri, {
  headers: {
    Authorization: `X-Matrix origin="${ORIGIN}",destination="${dest}",key="${keyRows[0].key_id}",sig="${sig}"`,
  },
});
const text = await res.text();
let body;
try {
  body = JSON.parse(text);
} catch {
  body = text;
}
console.log(`state probe -> ${HOST} status: ${res.status}`);
if (res.status === 200 && body?.pdus) {
  for (const ev of body.pdus) {
    if (ev.type === 'm.room.member') {
      console.log('MEMBER:', ev.state_key, '->', JSON.stringify(ev.content), '| sender:', ev.sender);
    } else {
      console.log('state:', ev.type, JSON.stringify(ev.content).slice(0, 80));
    }
  }
  console.log('auth_chain events:', (body.auth_chain ?? []).length);
} else {
  console.log('body:', JSON.stringify(body).slice(0, 400));
}
