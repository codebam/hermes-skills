// fed-keys-probe.mjs — signed federation key queries, exactly as the server
// issues them for remote users:
//   1. POST /_matrix/federation/v1/user/keys/query  (their devices + identities)
//   2. POST /_matrix/federation/v1/user/keys/claim  (one OTK for one device)
// Usage: node fed-keys-probe.mjs [destLogical=matrix.org] [targetUser=@codebam:matrix.org]
import { execFileSync } from 'node:child_process';

const REPO = process.env.MATRIX_WORKERS_REPO || '/home/codebam/Documents/git/matrix-workers';
const SERVER = 'matrix.codebam.ca';
const DEST_LOGICAL = process.argv[2] ?? 'matrix.org';
const TARGET_USER = process.argv[3] ?? '@codebam:matrix.org';
const DEST_HOST = DEST_LOGICAL === 'matrix.org' ? 'matrix-federation.matrix.org' : DEST_LOGICAL;

function canonical(x) {
  if (x === null) return 'null';
  if (typeof x === 'number') return String(x);
  if (typeof x === 'string') return JSON.stringify(x);
  if (typeof x === 'boolean') return x ? 'true' : 'false';
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
  const k = Object.keys(x).sort();
  return '{' + k.map((kk) => JSON.stringify(kk) + ':' + canonical(x[kk])).join(',') + '}';
}

const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'matrix-db', '--remote', '--json', '--command',
  "SELECT key_id, private_key_jwk FROM server_keys WHERE key_version = (SELECT MAX(key_version) FROM server_keys)"],
  { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const row = JSON.parse(out)[0].results[0];
const key = await crypto.subtle.importKey('jwk', JSON.parse(row.private_key_jwk), { name: 'Ed25519' }, false, ['sign']);

async function fedPost(uri, content) {
  const reqObj = { method: 'POST', uri, origin: SERVER, destination: DEST_LOGICAL, content };
  const sig = Buffer.from(await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(canonical(reqObj)))).toString('base64').replace(/=+$/, '');
  const auth = `X-Matrix origin="${SERVER}",destination="${DEST_LOGICAL}",key="${row.key_id}",sig="${sig}"`;
  return fetch(`https://${DEST_HOST}${uri}`, {
    method: 'POST',
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(content),
  });
}

const queryUri = '/_matrix/federation/v1/user/keys/query';
const qRes = await fedPost(queryUri, { device_keys: { [TARGET_USER]: [] } });
const qBody = await qRes.json();
console.log('query:', qRes.status);
const devices = Object.keys(qBody.device_keys?.[TARGET_USER] ?? {});
console.log('devices:', devices.length ? devices : '(none)');
for (const d of devices.slice(0, 3)) {
  const k = qBody.device_keys[TARGET_USER][d];
  console.log(`  ${d} keys:`, Object.keys(k.keys ?? {}).join(','));
}
console.log('master_key:', qBody.master_keys?.[TARGET_USER] ? 'present' : 'absent');

if (devices.length) {
  const dev = devices[0];
  const claimUri = '/_matrix/federation/v1/user/keys/claim';
  const cRes = await fedPost(claimUri, { one_time_keys: { [TARGET_USER]: { [dev]: 'signed_curve25519' } } });
  const cBody = await cRes.json();
  const claimed = Object.keys(cBody.one_time_keys?.[TARGET_USER]?.[dev] ?? {});
  console.log('claim:', cRes.status, '->', claimed.length ? `got ${claimed[0]}` : '(none)');
}
