import { AgentRuntime } from "./runtime/agent-runtime.js";
import { makeInspectorActions, explainFindings } from "./site-actions.js";

const $ = (id) => document.getElementById(id);
const traceEl = $("trace");
function onTrace(line) {
  const li = document.createElement("li");
  li.textContent = line;
  traceEl.appendChild(li);
}

// One shared confirmation/consent dialog. Escape or "No" declines.
let dialogResolve = null;
function askDialog(title, text, details, yesLabel) {
  return new Promise((resolve) => {
    dialogResolve = resolve;
    $("confirm-title").textContent = title;
    $("confirm-text").textContent = text;
    $("confirm-details").textContent = details || "";
    $("confirm-yes").textContent = yesLabel;
    $("confirm-dialog").showModal();
  });
}
function settleDialog(value) {
  if ($("confirm-dialog").open) $("confirm-dialog").close();
  if (dialogResolve) { dialogResolve(value); dialogResolve = null; }
}
$("confirm-yes").addEventListener("click", () => settleDialog(true));
$("confirm-no").addEventListener("click", () => settleDialog(false));
$("confirm-dialog").addEventListener("cancel", (e) => { e.preventDefault(); settleDialog(false); });

export function confirmAction({ action, description, arguments: args }) {
  return askDialog(
    `Confirm ${action}?`,
    `${description || ""} This action changes state and cannot be undone automatically.`,
    JSON.stringify(args || {}, null, 2),
    `Confirm ${action}`,
  );
}
export function consentPeer({ peerOrigin, peerUrl, requestText }) {
  return askDialog(
    "Contact peer site?",
    `Destination: ${peerUrl} (${peerOrigin}). Data leaving this page: ${requestText}. Your API key and sly_data private fields are NOT sent to the peer.`,
    `Peer origin: ${peerOrigin}\nOutgoing: ${requestText}\nNot sent: API key, sly_data`,
    "Allow peer contact",
  );
}

const state = {
  lastAudit: null,
  onTrace,
  confirmAction,
  consentPeer,
  peerBase: () => $("peer-url").value.trim(),
  onAudit(audit) {
    $("audit-status").textContent = `Audit of ${audit.target}: score ${audit.score || "?"} (${audit.ok ? "all checks pass" : "failures found"}).`;
    const list = $("checklist");
    list.innerHTML = "";
    for (const f of audit.findings) {
      const li = document.createElement("li");
      li.className = f.status;
      const mark = document.createElement("span");
      mark.className = "mark";
      mark.textContent = f.status === "pass" ? "✓ PASS " : "✗ FAIL ";
      li.append(mark, document.createTextNode(f.label));
      const small = document.createElement("small");
      small.textContent = f.fix ? `${f.detail} Fix: ${f.fix}` : f.detail;
      li.appendChild(small);
      list.appendChild(li);
    }
    $("explanation").textContent = explainFindings(audit);
  },
};
const actions = makeInspectorActions(state);

function getSettings() {
  return {
    router: $("router-url").value.trim() || "https://openrouter.ai/api/v1",
    model: $("model-name").value.trim() || "google/gemma-4-31b-it:free",
    apiKey: $("api-key").value.trim(),
  };
}
$("save-settings").addEventListener("click", () => {
  const s = getSettings();
  sessionStorage.setItem("agenttrust-router", s.router);
  sessionStorage.setItem("agenttrust-model", s.model);
  if (s.apiKey) sessionStorage.setItem("agenttrust-key", s.apiKey);
  $("settings-status").textContent = `Saved. Router ${s.router}, model ${s.model}, key ${s.apiKey ? "entered (sent only to router)" : "not entered yet"}.`;
  onTrace(`settings: router=${s.router} model=${s.model} key=${s.apiKey ? "entered" : "none"}`);
});
for (const [id, key] of [["router-url", "agenttrust-router"], ["model-name", "agenttrust-model"], ["api-key", "agenttrust-key"]]) {
  const saved = sessionStorage.getItem(key);
  if (saved) $(id).value = saved;
}

const runtime = new AgentRuntime({
  manifestUrl: "./agent-manifest.json",
  actions,
  getSettings,
  confirmAction,
  consentPeer,
  onTrace,
  onMessage(role, text) {
    const div = document.createElement("div");
    div.className = role;
    div.textContent = `${role === "user" ? "You" : "Inspector agent"}: ${text}`;
    $("chat-log").appendChild(div);
  },
});
runtime.load().catch((e) => onTrace(`runtime load failed: ${e.message}. Deterministic audit still works.`));

$("chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("chat-input").value.trim();
  if (!text) return;
  $("chat-input").value = "";
  $("chat-send").disabled = true;
  try { await runtime.chat(text); } finally { $("chat-send").disabled = false; }
});

async function runAudit(url) {
  if (!url) { $("audit-status").textContent = "Enter a target URL first."; return; }
  $("target-url").value = url;
  $("audit-status").textContent = `Auditing ${url} …`;
  await actions.audit_network.run({ url });
}
$("audit-btn").addEventListener("click", () => runAudit($("target-url").value.trim()));
$("broken-btn").addEventListener("click", () => {
  const peer = $("peer-url").value.trim().replace(/\/?$/, "/");
  runAudit(`${peer}broken-sample/`);
});
$("peer-btn").addEventListener("click", () => runAudit($("peer-url").value.trim()));
$("sandbox-btn").addEventListener("click", async () => {
  const result = await actions.run_peer_sandbox.run({ peer_url: $("peer-url").value.trim() });
  $("explanation").textContent = JSON.stringify(result, null, 2);
});
$("export-btn").addEventListener("click", async () => {
  if (!state.lastAudit) { $("audit-status").textContent = "Run an audit before exporting."; return; }
  const ok = await confirmAction({
    action: "export_report",
    description: "Download the audit report as agenttrust-audit-report.md.",
    arguments: { target: state.lastAudit.target },
  });
  if (!ok) { onTrace("export_report declined by visitor, nothing downloaded"); return; }
  await actions.export_report.run({});
});
