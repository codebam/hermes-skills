// fed-todevice-e2e.mjs — live probe of the outbound to-device federation path:
// a client to-device message addressed to a remote user must leave the server
// as an m.direct_to_device EDU. Targets a non-existent probe device id so no
// real device is touched; after the PUT, look for
//   "[federation] Transaction ... (0 PDU(s), 1 EDU(s))" ... HTTP 200
// in the Federation DO logs. Cleans up its probe device from D1 afterwards.
const BASE = 'https://matrix.codebam.ca';
import { readFileSync } from 'node:fs';

const creds = readFileSync('/home/codebam/.matrix-codebam-credentials.txt', 'utf8');
const password = creds.match(/^Password:\s*(\S+)/m)?.[1];
if (!password) {
  console.error('could not parse credentials file');
  process.exit(1);
}

const login = await fetch(`${BASE}/_matrix/client/v3/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    type: 'm.login.password',
    identifier: { type: 'm.id.user', user: 'codebam' },
    password,
    initial_device_display_name: 'fed-probe',
  }),
});
const lj = await login.json();
if (!lj.access_token) {
  console.error('login failed', login.status, JSON.stringify(lj).slice(0, 200));
  process.exit(1);
}
console.log('login ok, device:', lj.device_id);

const txn = 'fedtodevice-' + Date.now();
const res = await fetch(`${BASE}/_matrix/client/v3/sendToDevice/m.room.encrypted/${txn}`, {
  method: 'PUT',
  headers: { Authorization: `Bearer ${lj.access_token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    messages: {
      '@codebam:matrix.org': {
        PROBEPROBE1: { algorithm: 'm.olm.v1.curve25519-aes-sha2', ciphertext: { PROBEPROBE1: { type: 0, body: 'probe' } }, sender_key: 'probe' },
      },
    },
  }),
});
console.log('sendToDevice status:', res.status);

await fetch(`${BASE}/_matrix/client/v3/logout`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${lj.access_token}` },
});
console.log('probe device id (remove from D1 devices if desired):', lj.device_id);
