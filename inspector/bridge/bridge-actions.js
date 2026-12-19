// Inspector bridge: shares read-only audit actions with peer origins via
// postMessage. Writes are never shared. No API key/sly_data is accepted.
import { auditNetwork, explainFindings } from "../site-actions.js";

window.addEventListener("message", async (event) => {
  const { id, action, arguments: args } = event.data || {};
  if (!id || !action) return;
  let result;
  try {
    if (action === "audit_network") {
      const audit = await auditNetwork(args.url);
      result = { ok: true, score: audit.score, findings: audit.findings, explanation: explainFindings(audit) };
    } else {
      result = { ok: false, status: "refused", reason: `Bridge does not share ${action}.` };
    }
  } catch (e) {
    result = { ok: false, status: "failed", reason: String(e.message || e) };
  }
  event.source.postMessage({ id, result }, event.origin);
});
