// AgentTrust Demo Peer site actions: a small grounded community task board.
// State lives in this origin's localStorage so the main page and the bridge
// page (same origin) share it. Writes require visitor confirmation.
const KEY = "agenttrust-demo-tasks-v1";
const SEED = [
  { id: "task-1", title: "Review a newcomer's agent-manifest.json", status: "open", claimed_by: null },
  { id: "task-2", title: "Test CORS headers on a peer site", status: "open", claimed_by: null },
  { id: "task-3", title: "Write a sly_data checklist for publishers", status: "open", claimed_by: null },
];

export function loadTasks(storage = localStorage) {
  try {
    const raw = storage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* fall through to seed */ }
  storage.setItem(KEY, JSON.stringify(SEED));
  return structuredClone(SEED);
}

export function saveTasks(tasks, storage = localStorage) {
  storage.setItem(KEY, JSON.stringify(tasks));
}

export function listTasks() {
  return { ok: true, status: "succeeded", tasks: loadTasks() };
}

export function claimTask(taskId, claimedBy = "visitor") {
  const tasks = loadTasks();
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return { ok: false, status: "refused", reason: `No task ${taskId}.` };
  if (task.status !== "open") return { ok: false, status: "refused", reason: `Task ${taskId} is ${task.status}, not open.` };
  task.status = "claimed";
  task.claimed_by = claimedBy;
  saveTasks(tasks);
  return { ok: true, status: "succeeded", task };
}

export function releaseTask(taskId) {
  const tasks = loadTasks();
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return { ok: false, status: "refused", reason: `No task ${taskId}.` };
  if (task.status !== "claimed") return { ok: false, status: "refused", reason: `Task ${taskId} is ${task.status}, not claimed.` };
  task.status = "open";
  task.claimed_by = null;
  saveTasks(tasks);
  return { ok: true, status: "succeeded", task };
}

export function makePeerActions(state) {
  return {
    list_tasks: {
      description: "List the Demo Peer community tasks with id, title and status. Read-only grounded state.",
      effect: "read",
      parameters: { type: "object", properties: {} },
      async run() {
        const result = listTasks();
        state.onTrace(`list_tasks: ${result.tasks.length} tasks`);
        state.onTasks(result.tasks);
        return result;
      },
    },
    claim_task: {
      description: "Claim one open Demo Peer task by id. Irreversible write: the visitor confirms before it runs.",
      effect: "irreversible",
      parameters: {
        type: "object",
        properties: { task_id: { type: "string", description: "Task id, e.g. task-1." } },
        required: ["task_id"],
      },
      async run({ task_id }) {
        const result = claimTask(task_id);
        state.onTrace(`claim_task ${task_id}: ok=${result.ok}${result.reason ? " " + result.reason : ""}`);
        state.onTasks(loadTasks());
        return result;
      },
    },
    release_task: {
      description: "Release one claimed Demo Peer task back to open. Irreversible write: the visitor confirms before it runs.",
      effect: "irreversible",
      parameters: {
        type: "object",
        properties: { task_id: { type: "string", description: "Task id, e.g. task-1." } },
        required: ["task_id"],
      },
      async run({ task_id }) {
        const result = releaseTask(task_id);
        state.onTrace(`release_task ${task_id}: ok=${result.ok}${result.reason ? " " + result.reason : ""}`);
        state.onTasks(loadTasks());
        return result;
      },
    },
  };
}
