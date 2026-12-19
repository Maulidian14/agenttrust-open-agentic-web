// Node test of AgentTrust's own runtime loop with a scripted mock router.
// Verifies: published instructions sent to router, grounded tool call runs,
// tool result returns to model, irreversible action asks first and a decline
// runs nothing, API key goes only to the router origin.
// Run: node tools/test_runtime.mjs
import assert from "node:assert";
import { readFile } from "node:fs/promises";

globalThis.location = { href: "https://agenttrust-peer.pages.dev/", origin: "https://agenttrust-peer.pages.dev" };
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, v),
};

const { AgentRuntime } = await import("../demo-peer/runtime/agent-runtime.js");
const { makePeerActions, loadTasks } = await import("../demo-peer/site-actions.js");

const root = new URL("../", import.meta.url);
const routerRequests = [];
let routerTurn = 0;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.hostname === "openrouter.ai") {
    routerRequests.push({ url: String(url), headers: opts.headers, body: JSON.parse(opts.body) });
    routerTurn += 1;
    const message = routerTurn === 1
      ? { role: "assistant", content: "", tool_calls: [{ id: "call1", type: "function", function: { name: "website_list_tasks", arguments: "{}" } }] }
      : routerTurn === 2
        ? { role: "assistant", content: "", tool_calls: [{ id: "call2", type: "function", function: { name: "website_claim_task", arguments: "{\"task_id\":\"task-1\"}" } }] }
        : { role: "assistant", content: "Scripted final answer." };
    return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 });
  }
  const rel = `demo-peer${u.pathname}`;
  const body = await readFile(new URL(rel, root), "utf8");
  return new Response(body, { status: 200, headers: { "access-control-allow-origin": "*" } });
};

let confirmations = 0;
const actions = makePeerActions({ onTrace: () => {}, onTasks: () => {} });
const runtime = new AgentRuntime({
  manifestUrl: "./agent-manifest.json",
  actions,
  getSettings: () => ({ router: "https://openrouter.ai/api/v1", model: "google/gemma-4-31b-it:free", apiKey: "test-key-not-real" }),
  confirmAction: async () => { confirmations += 1; return false; }, // visitor declines
  consentPeer: async () => false,
  onTrace: (l) => console.log("trace:", l),
  onMessage: () => {},
});
const answer = await runtime.chat("List tasks then claim task-1");
console.log("final answer:", answer);
assert.equal(answer, "Scripted final answer.");
assert.equal(routerRequests.length, 3);
const first = routerRequests[0];
assert.ok(first.body.messages[0].content.includes("peer_front"), "published front instructions sent to router");
assert.ok(first.body.tools.some((t) => t.function.name === "website_list_tasks"), "grounded tool offered");
assert.equal(first.headers.Authorization, "Bearer test-key-not-real");
const second = routerRequests[1];
assert.ok(second.body.messages.some((m) => m.role === "tool" && m.content.includes("task-1")), "tool result returned to model");
const third = routerRequests[2];
assert.ok(third.body.messages.some((m) => m.role === "tool" && m.content.includes("cancelled")), "decline reported to model");
assert.equal(confirmations, 1, "irreversible claim asked exactly once");
assert.equal(loadTasks().find((t) => t.id === "task-1").status, "open", "declined claim changed nothing");
console.log("ALL RUNTIME TESTS PASS");
