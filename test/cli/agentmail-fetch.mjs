// Preload in the CLI subprocess before any application code can reach the network.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const fixture = (name) =>
  JSON.parse(readFileSync(new URL("../core/fixtures/" + name + ".json", import.meta.url), "utf8"));
const list = fixture("i-agentmail-list-inboxes");
const create = fixture("i-agentmail-create-inbox");
const send = fixture("i-agentmail-send");
const finished = fixture("r0-agentmail-list-inboxes");
const inboxId = "sender@example.com";
globalThis.fetch = async (url, init) => {
  const req = JSON.parse(init.body);
  assert.equal(req.provider, "agentmail");
  const tool = [list, create, send].find((item) => item.endpoint === req.endpoint);
  assert.ok(tool);
  if (url.endsWith("/inspect")) return Response.json(tool);
  assert.ok(url.endsWith("/run"));
  assert.ok(init.headers["idempotency-key"]);
  assert.equal(req.maxCost, tool.price.amount.value);
  if (tool === list) {
    const output = process.env.INBOX_READY ? { count: 1, inboxes: [{ inboxId, state: "ACTIVE" }] } : finished.output;
    return Response.json({ ...finished, output, runId: randomUUID() });
  }
  assert.equal(tool.endpoint, process.env.ALLOWED_ACTION);
  if (tool === create) assert.deepEqual(req.input, { body: { displayName: "Do Anything" } });
  if (tool === send)
    assert.deepEqual(req.input, { body: { inboxId, to: "owner@example.com", subject: "Report", text: "Done" } });
  return Response.json({
    ...finished,
    runId: randomUUID(),
    endpoint: tool.endpoint,
    price: tool.price,
    output: tool === create ? { email: inboxId } : {},
    billing: { reportedCost: { ...finished.billing.reportedCost, value: tool === create ? 1000000 : 1000 } },
  });
};
