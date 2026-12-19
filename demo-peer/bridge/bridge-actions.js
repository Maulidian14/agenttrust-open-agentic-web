// Demo Peer bridge: postMessage actions for peer origins.
// list_tasks is a public read. claim_task runs only when the calling page
// sends confirmed:true, which it may do only after its own visitor
// confirmation dialog. No API key or sly_data is accepted or returned.
import { listTasks, claimTask } from "../site-actions.js";

window.addEventListener("message", (event) => {
  const { id, action, arguments: args } = event.data || {};
  if (!id || !action) return;
  let result;
  if (action === "list_tasks") {
    result = listTasks();
  } else if (action === "claim_task") {
    if (!args || args.confirmed !== true) {
      result = { ok: false, status: "refused", reason: "claim_task via bridge requires visitor confirmation on the calling page first." };
    } else {
      result = claimTask(args.task_id, "peer-sandbox");
    }
  } else {
    result = { ok: false, status: "refused", reason: `Bridge does not share ${action}.` };
  }
  event.source.postMessage({ id, result }, event.origin);
});
