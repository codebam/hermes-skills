# Tool-Surface Contracts

An app with two tool surfaces (an in-app agent and an MCP server) drifts: a tool lands on one,
the other keeps the old list, and nothing fails. Pin both lists with a test — they are the
contract clients and the model see, and a rename is a breaking change.

## MCP surface: drive the real endpoint

`tools/list` is static registration, so no mailbox or resource has to exist first. The transport
is Streamable HTTP: initialize, send the initialized notification, then list — carrying the
`mcp-session-id` header the initialize response returned. Responses arrive as SSE, so parse the
`data:` lines rather than calling `res.json()`.

```ts
const init = await SELF.fetch("http://example.com/mcp", {
	method: "POST",
	headers: {
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
	},
	body: JSON.stringify({
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "test", version: "1" },
		},
	}),
});
expect(init.status).toBe(200);
const session = init.headers.get("mcp-session-id") ?? "";
const headers = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
	...(session ? { "mcp-session-id": session } : {}),
};
await SELF.fetch("http://example.com/mcp", {
	method: "POST",
	headers,
	body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
});
const list = await SELF.fetch("http://example.com/mcp", {
	method: "POST",
	headers,
	body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
});
const messages = (await list.text())
	.split("\n")
	.filter((line) => line.startsWith("data:"))
	.map((line) => JSON.parse(line.slice(5).trim()) as Record<string, unknown>);
const tools =
	(messages[0]?.result as { tools?: { name: string }[] } | undefined)?.tools ?? [];
expect(tools.map((tool) => tool.name).sort()).toEqual(EXPECTED_TOOL_NAMES);
```

Assert the FULL sorted list, not `arrayContaining`: an addition or a rename is the drift you are
guarding against, and editing the constant is then the deliberate act. Do not assert on tool
descriptions — they are prose and churn.

## Agent surface: export the factory

When an agent builds its tools in a factory (`createEmailTools(env, mailboxId | null)`), export
that factory and assert the key set per scope. This covers the mode-dependent surface (a global
chat vs a chat scoped to one resource) without booting a model or a websocket:

```ts
import { createEmailTools } from "../workers/agent/index";

const SCOPED = ["create_rule", "delete_email", /* ... */];
const GLOBAL_ONLY = ["list_mailboxes", "search_all_mailboxes"];

expect(Object.keys(createEmailTools(env, "scoped@example.com")).sort()).toEqual(SCOPED);
expect(Object.keys(createEmailTools(env, null)).sort()).toEqual(
	[...SCOPED, ...GLOBAL_ONLY].sort(),
);
```

Importing the agent module from a test is fine — it is the same module the worker already loads,
and building the tool objects is pure (no DO, no model).

## Keeping the two surfaces honest

- Both surfaces should call the same shared tool implementations, with the deliberate
difference (an agent that drafts but never sends; MCP clients that do both) expressed as two
named constants in one test file.
- The test catches drift after the fact; the grep explains which side is missing it:
  `grep -nE ': defineTool' <agent file>` and `grep -nA3 'this.server.tool(' <mcp file>`.

## Verifying the DEPLOYED surface from a host shell

The pool proves what the CODE registers; it cannot prove what the last deploy serves. After a
surface deploy, speak the same handshake to the live origin — initialize →
`notifications/initialized` → `tools/list`, carrying the `mcp-session-id` header — with the
host's wrangler OAuth token as the bearer (the operator credential `/mcp` accepts; strip the
host's `CLOUDFLARE_*` env credentials first so wrangler answers as OAuth):

```bash
T=$(env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_API_KEY npx wrangler auth token | tail -1)
SID=$(curl -sS -D - -o /dev/null -X POST https://<host>/mcp \
  -H "Authorization: Bearer $T" -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1"}}}' \
  | grep -i '^mcp-session-id:' | tr -d '\r' | awk '{print $2}')
curl -sS -X POST https://<host>/mcp -H "Authorization: Bearer $T" -H "mcp-session-id: $SID" \
  -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","method":"notifications/initialized"}' > /dev/null
curl -sS -X POST https://<host>/mcp -H "Authorization: Bearer $T" -H "mcp-session-id: $SID" \
  -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | sed -n 's/^data: //p' | tail -1 | jq -r '.result.tools[].name' | sort
```

The status codes localize failures: a **302** to the Access team domain means the path has no
machine bypass; a bare **401** JSON means the request reached the Worker and the credential is
what it rejected. Compare the returned names against the same EXPECTED list the pool test pins —
the live list is what the surface actually serves, so run it before reporting a surface deploy
as live (a marker count proves the code shipped; `tools/list` proves the surface answers).
