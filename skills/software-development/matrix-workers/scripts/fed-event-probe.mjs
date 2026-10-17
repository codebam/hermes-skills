// fed-event-probe.mjs — signed s2s probe: ask a remote server for an event.
// 200 = the remote has the event persisted; 404 = it does not (or silently
// dropped it after a staged /send transaction).
//
// Usage: node fed-event-probe.mjs '$eventid1' ['$eventid2' ...]
// Key material is pulled from D1 in memory and never printed.
import { execFileSync } from 'node:child_process';

const REPO = process.env.MATRIX_WORKERS_REPO || '/home/codebam/Documents/git/matrix-workers';
const SERVER = 'matrix.codebam.ca';
// Destination logical name (signing) vs the host we actually fetch:
const DEST_LOGICAL = 'matrix.org';
const DEST_HOST = 'matrix-federation.matrix.org';

function canonical(x) {
  if (x === null) return 'null';
  if (typeof x === 'number') return String(x);
  if (typeof x === 'string') return JSON.stringify(x);
  if (typeof x === 'boolean') return x ? 'true' : 'false';
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
  if (typeof x === 'object') {
    const keys = Object.keys(x).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(x[k])).join(',') + '}';
  }
  throw new Error('cannot canonicalize ' + typeof x);
}

const out = execFileSync(
  'npx',
  ['wrangler', 'd1', 'execute', 'matrix-db', '--remote', '--json', '--command',
   "SELECT key_id, private_key_jwk FROM server_keys WHERE key_version = (SELECT MAX(key_version) FROM server_keys)"],
  { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
);
const row = JSON.parse(out)[0].results[0];
const keyId = row.key_id; // public info
const jwk = JSON.parse(row.private_key_jwk);
const key = await crypto.subtle.importKey('jwk', jwk, { name: 'Ed25519' }, false, ['sign']);

for (const eventId of process.argv.slice(2)) {
  const uri = `/_matrix/federation/v1/event/${encodeURIComponent(eventId)}`;
  const req = { method: 'GET', uri, origin: SERVER, destination: DEST_LOGICAL };
  const sigBytes = await crypto.subtle.sign(
    { name: 'Ed25519' },
    key,
    new TextEncoder().encode(canonical(req))
  );
  const sig = Buffer.from(sigBytes).toString('base64').replace(/=+$/, '');
  // The destination field is REQUIRED in the header (its absence = 401).
  const auth = `X-Matrix origin="${SERVER}",destination="${DEST_LOGICAL}",key="${keyId}",sig="${sig}"`;

  const res = await fetch(`https://${DEST_HOST}${uri}`, { headers: { Authorization: auth } });
  const body = await res.text();
  console.log(`--- ${eventId}`);
  console.log(`HTTP ${res.status}: ${body.slice(0, 400)}`);
}
