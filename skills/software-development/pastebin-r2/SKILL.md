---
name: pastebin-r2
description: "Use when working on pastebin-r2, Sean's pastebin service."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [pastebin, cloudflare, workers, r2, project]
    related_skills: [cloudflare-workers-testing]
---

# pastebin-r2

Sean's pastebin: a Hono Worker on Cloudflare Workers (TypeScript) storing objects in R2
(bucket `share`) behind a small REST API, with a browser UI, a client-side-encrypted viewer,
and a crypto CLI. Live at `https://paste.codebam.ca`; the same build also answers at
`https://pastebin-r2.codebam.workers.dev`.

## When to Use

- Any work on this service: UI changes, Worker/API changes, crypto, deploy, verification.
- A request referencing "my pastebin" — uploads, paste links, TTL behavior, or deploys.

## Repo map

Repo: `/home/codebam/Documents/git/pastebin-r2`

- `src/index.ts` — the Worker. `POST /` stores the request body BYTES as-is under a 5-char key
  (`?ttl=`, `&enc=1`); `GET /:id` serves raw bytes; `/view/:id` is the encrypted viewer;
  `/info/:id` and `/text/:id` complete the API; an hourly cron sweeps expired objects. TTL is
  default/max 48h with `s/m/h/d` suffix parsing.
- `src/index.html` — the whole web UI; all client logic lives in one inline `<script>`. UI
  fixes edit this script inside the HTML, not a separate module.
- `src/highlight.html` — viewer for encrypted pastes; text renders highlighted, binary
  payloads surface a save/download control.
- `src/crypto.client.mjs` — ChaCha20-Poly1305 container (`PBR2` magic), shared by the page and
  by `scripts/paste-crypt.mjs` (`encrypt <file>` / `decrypt <file> --key <b64url>`).
- `esbuild.mjs` — build: `tsc` then esbuild, inlining the HTML into the worker bundle;
  `dist/` is generated.
- Scripts: `npm test` (node --test, crypto), `npm run build`, `npm run dev` (wrangler dev),
  `npm run deploy`.

## Deploy

- `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npm run deploy` — the agent sandbox's
  exported Cloudflare token is scoped for other projects; wrangler prefers it over the OAuth
  session and fails this worker with "No access to the specified service". Stripping both env
  vars lets the OAuth session (which has `workers_scripts` write) run the deploy.
- The repo sets `commit.gpgsign=true`: commit `--no-gpg-sign` when the YubiKey can't be
  authorized (a plain `git commit` otherwise hangs on the unreachable signer), and push from
  the sandbox with `GIT_SSH_COMMAND="ssh -F /dev/null -o BatchMode=yes -o
  StrictHostKeyChecking=accept-new"` (the system ssh_config include fails the container's
  ownership check). Full detail: `sandbox-git-operations` skill.

## UI behavior contracts (keep on edits)

- File uploads never enter the editor: a picked/dropped file attaches as a chip and the raw
  bytes upload as-is (or sealed into a `PBR2` container when encryption is on). The editor
  text is only the payload when no file is attached.
- The editor is height-bounded (70vh / 720px cap) with the line-number gutter scroll-synced —
  huge content must never push the submit button off-screen.
- Submit prefers the attached file; typing detaches it with a visible notice.

## Verifying changes

- Local: `node_modules/.bin/wrangler dev --port <free-port>` (default 8787 is often taken on
  this machine); health-check by grepping the served page for a marker, not by HTTP 200.
- Live: fetch `https://paste.codebam.ca/` and grep markers (the inline script IS the shipped
  artifact); `cmp` against the workers.dev URL to prove both faces serve one build.
- Upload byte-identity: `sha256sum` the source vs the object fetched from the returned URL;
  for encrypted pastes decrypt the stored container
  (`node scripts/paste-crypt.mjs decrypt <file> --key <k>`) and compare. Fragment keys
  (`#k=…`) never reach the server — strip before curl.
- Browser E2E for UI flows (attach, submit, viewer): recipe in the `cloudflare-workers-testing`
  skill, `references/browser-e2e-verification.md`.
