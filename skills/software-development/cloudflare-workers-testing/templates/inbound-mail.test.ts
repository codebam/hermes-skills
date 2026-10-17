// Starter for testing a Worker's `email()` handler: build a MIME message, deliver it through
// the handler, then assert BOTH what was stored and what a later read of it serves.
//
// Swap: the mailbox/recipient, the binding and DO names, the folder constant, and the route you
// read the stored artifact back through. Keep the two assertions — a delivery can look correct
// while the read that the UI performs against it fails.
//
// Two framing details below are load-bearing, and both fail as an APP bug: each part's headers
// must end with a blank line (the trailing "" in the join is what produces the second CRLF), and
// the body must be followed by CRLF before the closing boundary. Drop either and the attachment
// is stored 0 bytes, or the delimiter's bytes leak into the decoded content.
import {
	SELF,
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../workers/app";

const MAILBOX = "inbound@example.com";
/** A 1x1 transparent PNG — bytes an assertion can recognise. */
const PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** A message with one attachment, as the parser will see it. */
function rawMessage() {
	return [
		"From: Sender <sender@example.org>",
		`To: ${MAILBOX}`,
		"Subject: Received with image",
		"MIME-Version: 1.0",
		'Content-Type: multipart/mixed; boundary="BOUNDARY-1"',
		"",
		"--BOUNDARY-1",
		'Content-Type: text/plain; charset="utf-8"',
		"",
		"See attached",
		"",
		"--BOUNDARY-1",
		'Content-Type: image/png; name="shot.png"',
		"Content-Transfer-Encoding: base64",
		'Content-Disposition: attachment; filename="shot.png"',
		"",
		PNG_BASE64,
		"--BOUNDARY-1--",
		"",
	].join("\r\n");
}

/** Deliver one message through the worker's inbound handler. */
async function deliver() {
	// The mailbox record the request middleware requires.
	await env.BUCKET.put(
		`mailboxes/${MAILBOX}.json`,
		JSON.stringify({ categorization: { enabled: false } }),
	);

	const raw = rawMessage();
	const event = {
		from: "sender@example.org",
		to: MAILBOX,
		raw: new Response(raw).body,
		rawSize: raw.length,
	} as unknown as Parameters<typeof worker.email>[0];

	const ctx = createExecutionContext();
	await worker.email(event, env, ctx);
	// Without this the handler's waitUntil work has not landed yet.
	await waitOnExecutionContext(ctx);
}

describe("inbound mail", () => {
	it("stores the attachment and serves its bytes", async () => {
		await deliver();

		const stub = env.MAILBOX.get(env.MAILBOX.idFromName(MAILBOX));
		const inbox = (await stub.getEmails({ folder: "inbox" })) as { id: string }[];
		const email = (await stub.getEmail(inbox[0]?.id ?? "")) as {
			id: string;
			attachments: { id: string; filename: string; mimetype: string }[];
		} | null;
		const attachment = email?.attachments?.[0];
		if (!email || !attachment) throw new Error("message not delivered");

		// SELF.fetch, never a bare fetch(): only SELF reaches the worker under test.
		const res = await SELF.fetch(
			`http://example.com/api/v1/mailboxes/${MAILBOX}/emails/${email.id}/attachments/${attachment.id}`,
		);
		expect(res.status).toBe(200);
		const bytes = new Uint8Array(await res.arrayBuffer());
		// Byte identity, not just the leading magic bytes: a payload corrupted on the way in
		// keeps its content type, its first bytes and a plausible length, so only the full
		// comparison catches a decoder that drops a byte per line.
		const expected = Uint8Array.from(atob(PNG_BASE64), (c) => c.charCodeAt(0));
		expect(Array.from(bytes)).toEqual(Array.from(expected));
	});
});
