# Browser E2E verification (agent-browser)

Markers prove what a deploy SHIPS — grep them first — but only a driven browser proves what the
code DOES. Reach for this when the change lives in browser-executed code (an inline UI script,
an upload flow, a viewer page) and "the served page contains the new string" is too weak.

## Setup

- Load the CLI's own guide before scripting it: `agent-browser skills get core`.
- Name a session — the unnamed default is shared with every other agent on the host:
  `export AGENT_BROWSER_SESSION="$(agent-browser session id --scope worktree --prefix <task>)"`.
- Start the app first (local `wrangler dev` on an explicitly free port, or the live origin),
  then `agent-browser open <url>`. The browser persists across CLI invocations, so the flow is
  a sequence of one-shot commands: `open`, `upload`, `eval`, `click`, `wait`, `screenshot`.

## Driving the flow

- Hidden file inputs: `agent-browser upload "#<input-id>" /path/to/file` — CDP sets the files
  even when the input is `hidden`; no need to fake a DataTransfer.
- Assert with `eval` returning JSON, e.g.
  `agent-browser eval "JSON.stringify({ta: document.getElementById('…').value.length})"`;
  when you need a bare string back (a URL from an input), pipe through `| tr -d '"'`.
- Prove "visible without scrolling" claims with geometry: `getBoundingClientRect().top/bottom`
  vs `window.innerHeight`, plus `document.documentElement.scrollHeight` vs the old behavior.
- After a click that reveals UI, `agent-browser wait "#<selector>"` before reading it.
- Read the container the code actually appends to: a status node's INITIAL markup can
  masquerade as a result (a toast div whose default text is some word will "report" that word
  until the code writes to it), and transient alerts expire — read them in the same command
  sequence that triggers them.

## Byte identity — the strongest pass for upload/download flows

1. Hash the source: `sha256sum /path/photo.jpg`.
2. Drive the real UI to upload it; read the resulting URL out of the page.
3. Fetch that URL and hash it: `curl -s <url> -o /tmp/dl.bin && sha256sum /tmp/dl.bin` — the
   two hashes must match, or the pipeline transcoded or corrupted the payload.
4. For client-side-encrypted flows, also fetch the raw container (check its magic/headers),
   decrypt out-of-band with the repo's own CLI, and compare again.

## Against the live edge

- A URL fragment (`#k=…`) never reaches the server — strip it before curl.
- Re-run the SAME browser script against the production origin after deploy; it exercises
  edge + storage, not just local workerd.
- Grep the live page for markers (new ones present, removed ones at 0 via `grep -c`) and `cmp`
  the custom domain's HTML against the workers.dev URL to prove both faces serve one build.
  If the first fetch looks stale, re-request with `Cache-Control: no-cache`.

## Evidence

- Screenshots are written inside the sandbox; copy them under a workspace path (e.g.
  `~/.hermes/cache/`) before delivering via MEDIA or report — the container's own /tmp is not
  guaranteed to be host-visible.
- `vision_analyze` on the saved PNGs re-checks the visual state independently of the string
  assertions (chip present, button on screen, editor empty).
