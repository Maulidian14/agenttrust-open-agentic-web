import { AgentRuntime } from "./runtime/agent-runtime.js";
import { makePeerActions, loadTasks } from "./site-actions.js";

const $ = (id) => document.getElementById(id);
function onTrace(line) {
  const li = document.createElement("li");
  li.textContent = line;
  $("trace").appendChild(li);
}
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

function confirmAction({ action, description, arguments: args }) {
  return askDialog(`Confirm ${action}?`,
    `${description || ""} This changes the task board and asks first, every time.`,
    JSON.stringify(args || {}, null, 2), `Confirm ${action}`);
}
function consentPeer({ peerOrigin, peerUrl, requestText }) {
  return askDialog("Contact peer site?",
    `Destination: ${peerUrl} (${peerOrigin}). Data leaving this page: ${requestText}. Your API key and sly_data are NOT sent.`,
    `Peer origin: ${peerOrigin}\nOutgoing: ${requestText}`, "Allow peer contact");
}

function renderTasks(tasks) {
  const body = $("task-rows");
  body.innerHTML = "";
  for (const task of tasks) {
    const tr = document.createElement("tr");
    for (const value of [task.id, task.title, task.status]) {
      const td = document.createElement("td");
      td.textContent = value;
      tr.appendChild(td);
    }
    const td = document.createElement("td");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = task.status === "open" ? "Claim" : "Release";
    btn.addEventListener("click", async () => {
      const action = task.status === "open" ? "claim_task" : "release_task";
      const ok = await confirmAction({ action, description: `${btn.textContent} ${task.id}: ${task.title}`, arguments: { task_id: task.id } });
      onTrace(`confirm ${action} ${task.id}: ${ok ? "approved" : "declined, nothing changed"}`);
      if (ok) await actions[action].run({ task_id: task.id });
    });
    td.appendChild(btn);
    tr.appendChild(td);
    body.appendChild(tr);
  }
}
const actions = makePeerActions({ onTrace, onTasks: renderTasks });
renderTasks(loadTasks());
window.addEventListener("storage", () => renderTasks(loadTasks()));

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
  $("settings-status").textContent = `Saved. Router ${s.router}, model ${s.model}, key ${s.apiKey ? "entered (router only)" : "not entered yet"}.`;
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
    div.textContent = `${role === "user" ? "You" : "Peer agent"}: ${text}`;
    $("chat-log").appendChild(div);
  },
});
runtime.load().catch((e) => onTrace(`runtime load failed: ${e.message}. Task board still works.`));

$("chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("chat-input").value.trim();
  if (!text) return;
  $("chat-input").value = "";
  $("chat-send").disabled = true;
  try { await runtime.chat(text); } finally { $("chat-send").disabled = false; }
});
