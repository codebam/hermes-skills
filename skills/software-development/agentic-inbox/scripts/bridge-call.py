#!/usr/bin/env python3
"""Drive the agentic-inbox stdio bridge for ONE MCP tool call.

Use when the in-session MCP tools cannot reach the mailbox you need (a scoped
session sees only its token's mailbox) or when you want the raw tool payload.

  python3 scripts/bridge-call.py <tool> '<json-args>' [--url URL] [--repo DIR]

Examples:
  python3 scripts/bridge-call.py list_mailboxes '{}'
  python3 scripts/bridge-call.py get_thread '{"mailboxId":"codebam@codebam.ca","threadId":"..."}'

Credential: MCP_AUTH_TOKEN is popped from the environment so the bridge falls
back to `wrangler auth token` (the operator credential, all mailboxes).
READ-ONLY by convention: never call send_email/send_reply without the
operator's explicit authorization for that exact message.

Output: the tool result's text content (capped to stdout) plus two files —
  /tmp/bridge-call-<tool>.json          the raw JSON-RPC response line
  /tmp/bridge-call-<tool>-payload.json  the parsed content[0].text payload

Pitfalls baked in (each cost a run):
  * bufsize=1 line buffering on the pipes;
  * the result text is a JSON *string* needing a second parse;
  * get_thread's payload key is `messages` (a .get("emails", []) silently
    yields zero messages from a good response);
  * never re-run the bridge just to retry a parse — the raw line is saved first.
"""
import json
import os
import select
import subprocess
import sys
import time


def main() -> int:
    args = sys.argv[1:]
    if len(args) < 2:
        print(__doc__)
        return 2
    tool = args[0]
    try:
        tool_args = json.loads(args[1])
    except json.JSONDecodeError as exc:
        print(f"args are not valid JSON: {exc}")
        return 2

    url = "https://email.codebam.ca/mcp"
    repo = os.getcwd()
    i = 2
    while i < len(args):
        if args[i] == "--url":
            url = args[i + 1]; i += 2
        elif args[i] == "--repo":
            repo = args[i + 1]; i += 2
        else:
            print(f"unknown arg: {args[i]}")
            return 2

    bridge = os.path.join(repo, "scripts", "mcp-bridge.mjs")
    if not os.path.exists(bridge):
        print(f"bridge not found at {bridge}; pass --repo <agentic-inbox repo> or run from the repo root")
        return 2

    env = dict(os.environ)
    env.pop("MCP_AUTH_TOKEN", None)  # fall back to the wrangler operator credential
    p = subprocess.Popen(
        ["node", bridge, "--url", url],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, bufsize=1, cwd=repo, env=env,
    )

    def w(obj):
        p.stdin.write(json.dumps(obj) + "\n")
        p.stdin.flush()

    try:
        w({"jsonrpc": "2.0", "id": 1, "method": "initialize",
           "params": {"protocolVersion": "2025-03-26", "capabilities": {},
                      "clientInfo": {"name": "bridge-call", "version": "0"}}})
        time.sleep(5)  # let initialize round-trip before the call
        w({"jsonrpc": "2.0", "method": "notifications/initialized"})
        w({"jsonrpc": "2.0", "id": 2, "method": "tools/call",
           "params": {"name": tool, "arguments": tool_args}})
    except BrokenPipeError:
        print("bridge closed stdin early (check --url and node availability)")
        return 1

    got = []
    deadline = time.time() + 90
    while time.time() < deadline:
        r, _, _ = select.select([p.stdout], [], [], 2)
        if r:
            line = p.stdout.readline()
            if not line:
                break
            got.append(line)
            if '"id":2' in line.replace(" ", ""):
                time.sleep(0.5)
                break
    try:
        p.kill()
    except Exception:
        pass

    raw_path = f"/tmp/bridge-call-{tool}.json"
    cand = [ln for ln in got if '"id":2' in ln.replace(" ", "")]
    big = cand[-1] if cand else (got[-1] if got else "")
    if not big:
        err = ""
        try:
            err = (p.stderr.read() or "")[-400:]
        except Exception:
            pass
        print(f"no response captured. bridge stderr tail: {err.strip()}")
        return 1
    with open(raw_path, "w") as fh:
        fh.write(big)

    try:
        resp = json.loads(big)
        txt = resp["result"]["content"][0]["text"]
    except Exception as exc:
        print(f"could not parse nested payload ({exc}); raw response saved")
        print(f"-- raw: {raw_path}")
        print(big[:2000])
        return 1

    payload_path = f"/tmp/bridge-call-{tool}-payload.json"
    with open(payload_path, "w") as fh:
        fh.write(txt)
    print(txt[:8000])
    print(f"\n-- raw: {raw_path}\n-- payload: {payload_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
