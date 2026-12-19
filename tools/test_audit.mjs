// Node tests for AgentTrust's own audit logic with a stub fetch.
// Run: node tools/test_audit.mjs
import { auditNetwork, explainFindings } from "../inspector/site-actions.js";
import assert from "node:assert";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
async function stubFetch(url) {
  const u = new URL(url);
  // Map https://agenttrust-peer.pages.dev/... and .../broken-sample/... to files.
  let rel = u.pathname.replace(/^\//, "");
  if (u.hostname === "agenttrust-peer.pages.dev") rel = `demo-peer/${rel}`;
  else if (u.hostname === "agenttrust-inspector.pages.dev") rel = `inspector/${rel}`;
  else return new Response("not found", { status: 404 });
  try {
    const body = await readFile(new URL(rel, root), "utf8");
    return new Response(body, { status: 200, headers: { "access-control-allow-origin": "*" } });
  } catch {
    return new Response("not found", { status: 404, headers: { "access-control-allow-origin": "*" } });
  }
}

const peer = await auditNetwork("https://agenttrust-peer.pages.dev/", stubFetch);
console.log("demo-peer audit:", peer.score, peer.findings.map((f) => `${f.id}=${f.status}`).join(" "));
assert.equal(peer.ok, true, explainFindings(peer));

const inspector = await auditNetwork("https://agenttrust-inspector.pages.dev/", stubFetch);
console.log("inspector audit:", inspector.score, inspector.findings.map((f) => `${f.id}=${f.status}`).join(" "));
assert.equal(inspector.ok, true, explainFindings(inspector));

const broken = await auditNetwork("https://agenttrust-peer.pages.dev/broken-sample/", stubFetch);
console.log("broken-sample audit:", broken.score, broken.findings.map((f) => `${f.id}=${f.status}`).join(" "));
assert.equal(broken.ok, false);
const failedIds = broken.findings.filter((f) => f.status === "fail").map((f) => f.id);
for (const id of ["router_https", "peer_policy", "front_man", "agent_count", "instructions", "grounded", "sly_data", "no_embedded_key"]) {
  assert.ok(failedIds.includes(id), `broken sample must fail ${id}, got ${failedIds}`);
}
console.log("explain broken:\n" + explainFindings(broken));
console.log("ALL AUDIT TESTS PASS");
