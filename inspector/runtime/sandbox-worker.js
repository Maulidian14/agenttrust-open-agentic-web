// AgentTrust sandbox worker placeholder (original). Served with a restrictive
// CSP (see _headers): no network, no nested workers. It only echoes a ping so
// the page can prove the worker boundary exists; agent code never runs here.
self.onmessage = (event) => {
  if (event.data && event.data.type === "ping") self.postMessage({ type: "pong" });
};
