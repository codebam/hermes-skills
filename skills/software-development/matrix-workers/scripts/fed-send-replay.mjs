// fed-send-replay.mjs — replay our stored event as a signed federation
// transaction, exactly as the Federation DO signs it, and print the remote's
// raw per-PDU result map. Keys for the result map are the DERIVED event ids;
// `{}` per key = staged OK; an empty map = the remote ignored the PDU (parse
// failure on their side, typically a wire-format violation).
//
// Usage: node fed-send-replay.mjs '$eventid'
import { execFileSync } from 'node:child_process';

const REPO = process.env.MATRIX_WORKERS_REPO || '/home/codebam/Documents/git/matrix-workers';
const SERVER = 'matrix.codebam.ca';
const DEST_LOGICAL = 'matrix.org';
const DEST_HOST = 'matrix-federation.matrix.org';
const EVENT_ID = process.argv[2];
if (!EVENT_ID) { console.error('usage: node fed-send-replay.mjs $eventid'); process.exit(1); }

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
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'matrix-db', '--remote', '--json', '--command', sql],
    { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out)[0].results;
}

const rows = d1(`SELECT sender, event_type, state_key, content, origin_server_ts, depth, auth_events, prev_events, hashes, signatures, room_id FROM events WHERE event_id = '${EVENT_ID}'`);
if (!rows.length) { console.error('event not found locally'); process.exit(1); }
const r = rows[0];
const pdu = {
  type: r.event_type,
  room_id: r.room_id,
  sender: r.sender,
  content: JSON.parse(r.content),
  origin_server_ts: r.origin_server_ts,
  depth: r.depth,
  auth_events: JSON.parse(r.auth_events || '[]'),
  prev_events: JSON.parse(r.prev_events || '[]'),
};
if (r.state_key !== null && r.state_key !== undefined) pdu.state_key = r.state_key;
if (r.hashes) pdu.hashes = JSON.parse(r.hashes);
if (r.signatures) pdu.signatures = JSON.parse(r.signatures);

const keyRows = d1("SELECT key_id, private_key_jwk FROM server_keys WHERE key_version = (SELECT MAX(key_version) FROM server_keys)");
const jwk = JSON.parse(keyRows[0].private_key_jwk);
const key = await crypto.subtle.importKey('jwk', jwk, { name: 'Ed25519' }, false, ['sign']);

const txnId = 'replay-' + Date.now();
const uri = `/_matrix/federation/v1/send/${txnId}`;
const content = { pdus: [pdu], edus: [] };
const reqObj = { method: 'PUT', uri, origin: SERVER, destination: DEST_LOGICAL, content };
const sig = Buffer.from(await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(canonical(reqObj)))).toString('base64').replace(/=+$/, '');
const auth = `X-Matrix origin="${SERVER}",destination="${DEST_LOGICAL}",key="${keyRows[0].key_id}",sig="${sig}"`;

const res = await fetch(`https://${DEST_HOST}${uri}`, {
  method: 'PUT',
  headers: { Authorization: auth, 'Content-Type': 'application/json' },
  body: JSON.stringify(content),
});
const body = await res.text();
console.log('HTTP', res.status);
console.log('response:', body.slice(0, 1500));
