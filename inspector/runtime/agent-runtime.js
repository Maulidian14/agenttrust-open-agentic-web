// AgentTrust original browser runtime (Stage 1 local build).
// Written for this project: an OpenAI-compatible BYOK agent loop that runs a
// published Neuro SAN-style network (agent-manifest.json + *.network.json),
// offers website_* site actions as tools, delegates to specialist agents,
// and asks the visitor before irreversible actions and before contacting a
// peer origin. The visitor's API key is sent only to the configured router.
export const MAX_STEPS = 8;

export function toolNameFor(entry) {
  if (entry.startsWith("website_")) return entry;
  if (/^https?:\/\//.test(entry)) return "peer_network";
  return entry;
}

export class AgentRuntime {
  constructor({ manifestUrl, actions, getSettings, confirmAction, consentPeer, onTrace, onMessage }) {
    this.manifestUrl = new URL(manifestUrl, location.href);
    this.actions = actions; // {name: {description, parameters, effect, run(args, ctx)}}
    this.getSettings = getSettings;
    this.confirmAction = confirmAction;
    this.consentPeer = consentPeer;
    this.onTrace = onTrace || (() => {});
    this.onMessage = onMessage || (() => {});
    this.manifest = null;
    this.network = null;
    this.agents = new Map();
    this.front = null;
    this.history = [];
  }

  async load() {
    const mRes = await fetch(this.manifestUrl);
    if (!mRes.ok) throw new Error(`agent-manifest.json HTTP ${mRes.status}`);
    this.manifest = await mRes.json();
    const net = this.manifest.networks[0];
    const nRes = await fetch(new URL(net.hocon, this.manifestUrl));
    if (!nRes.ok) throw new Error(`network file HTTP ${nRes.status}`);
    this.network = await nRes.json();
    for (const a of this.network.tools || []) {
      if (a && a.name && !a.class && !a.toolbox) this.agents.set(a.name, a);
    }
    this.front = this.agents.get(net.front_man);
    if (!this.front) throw new Error(`front_man ${net.front_man} not in network`);
    this.onTrace(`runtime: loaded network ${net.name}, front agent ${net.front_man}, ${this.agents.size} agents`);
    return this.manifest;
  }

  toolsFor(agent) {
    const tools = [];
    // Grounded site actions first, then specialist delegation, then peers.
    const entries = [...(agent.tools || [])].sort((a, b) => {
      const rank = (e) => (e.startsWith("website_") ? 0 : /^https?:\/\//.test(e) ? 2 : 1);
      return rank(a) - rank(b);
    });
    for (const entry of entries) {
      if (entry.startsWith("website_")) {
        const name = entry.slice("website_".length);
        const action = this.actions[name];
        if (!action) continue;
        tools.push({
          type: "function",
          function: { name: entry, description: action.description, parameters: action.parameters },
          _entry: entry,
        });
      } else if (/^https?:\/\//.test(entry)) {
        tools.push({
          type: "function",
          function: {
            name: "peer_network",
            description: `Ask the peer agent network at ${entry}. The visitor is asked for consent before any contact; never include private data or API keys in the request.`,
            parameters: {
              type: "object",
              properties: { request: { type: "string", description: "What to ask the peer network." } },
              required: ["request"],
            },
          },
          _entry: entry,
        });
      } else if (this.agents.has(entry)) {
        const sub = this.agents.get(entry);
        tools.push({
          type: "function",
          function: {
            name: entry,
            description: (sub.function && sub.function.description) || `Delegate to ${entry}.`,
            parameters: (sub.function && sub.function.parameters) || {
              type: "object",
              properties: { request: { type: "string" } },
              required: ["request"],
            },
          },
          _entry: entry,
        });
      }
    }
    return tools;
  }

  async callModel(messages, tools) {
    const { router, model, apiKey } = this.getSettings();
    const base = router.replace(/\/+$/, "");
    if (!/^https:\/\//.test(base) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(base)) {
      throw new Error("Router must be an https URL (http is allowed only for a local model server).");
    }
    const headers = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`; // key goes only to the router
    const body = {
      model,
      messages,
      stream: false,
    };
    if (tools.length) {
      body.tools = tools.map(({ _entry, ...t }) => t);
      body.tool_choice = "auto";
    }
    this.onTrace(`model: POST ${base}/chat/completions model=${model} tools=${tools.length} key=${apiKey ? "sent to router only" : "none entered"}`);
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Router HTTP ${res.status}: ${text.slice(0, 300)}`);
    let data;
    try { data = JSON.parse(text); } catch { throw new Error("Router returned non-JSON."); }
    const msg = data.choices && data.choices[0] && data.choices[0].message;
    if (!msg) throw new Error("Router returned no message.");
    return msg;
  }

  async executeTool(agent, toolCall, depth) {
    const name = toolCall.function.name;
    let args = {};
    try { args = JSON.parse(toolCall.function.arguments || "{}"); } catch { args = {}; }
    const tools = this.toolsFor(agent);
    const tool = tools.find((t) => t.function.name === name);
    if (!tool) return { ok: false, status: "refused", reason: `Unknown tool ${name}` };
    const entry = tool._entry;
    this.onTrace(`tool: ${agent.name} -> ${name} ${JSON.stringify(args).slice(0, 200)}`);
    if (entry.startsWith("website_")) {
      const actionName = entry.slice("website_".length);
      const action = this.actions[actionName];
      if (action.effect === "irreversible") {
        const ok = await this.confirmAction({ action: actionName, description: action.description, arguments: args });
        this.onTrace(`confirm: ${actionName} ${ok ? "approved by visitor" : "declined by visitor, nothing ran"}`);
        if (!ok) return { ok: false, status: "cancelled", reason: "The visitor declined. Nothing ran." };
      }
      try {
        const result = await action.run(args, { runtime: this, confirmed: action.effect === "irreversible" });
        this.onTrace(`tool result: ${name} ok=${result && result.ok !== false}`);
        return result;
      } catch (e) {
        return { ok: false, status: "unknown", reason: String(e && e.message || e) };
      }
    }
    if (/^https?:\/\//.test(entry)) {
      return this.callPeer(entry, args.request || "");
    }
    // Specialist delegation: run the sub-agent on the same visitor router.
    const sub = this.agents.get(entry);
    const answer = await this.runAgent(sub, args.request || "", depth + 1);
    return { ok: true, status: "succeeded", agent: entry, answer };
  }

  async callPeer(networkUrl, request) {
    const url = new URL(networkUrl);
    const origin = url.origin;
    const allowed = this.manifest.allowed_peers || [];
    const open = this.manifest.peer_policy && this.manifest.peer_policy.mode === "open";
    if (!open && allowed.length && !allowed.includes(origin)) {
      this.onTrace(`peer: ${origin} not in allowed_peers, refused before contact`);
      return { ok: false, status: "refused", reason: `${origin} is not in this site's allowed_peers.` };
    }
    const consent = await this.consentPeer({ peerOrigin: origin, peerUrl: networkUrl, requestText: request });
    this.onTrace(`peer consent: ${origin} ${consent ? "approved" : "declined, peer not contacted"}`);
    if (!consent) return { ok: false, status: "cancelled", reason: "The visitor declined peer contact. The peer was not contacted." };
    // Fetch the peer's public manifest + network (CORS), then run its front
    // agent on the visitor's router. No API key and no sly_data go to the peer:
    // the only peer-bound data is the request text the visitor approved.
    const folder = networkUrl.replace(/[^/]+$/, "");
    const mRes = await fetch(new URL("agent-manifest.json", folder));
    if (!mRes.ok) return { ok: false, status: "failed", reason: `Peer manifest HTTP ${mRes.status}` };
    const manifest = await mRes.json();
    const net = (manifest.networks || [])[0];
    if (!net) return { ok: false, status: "failed", reason: "Peer manifest has no networks." };
    const nRes = await fetch(new URL(net.hocon, new URL("agent-manifest.json", folder)));
    if (!nRes.ok) return { ok: false, status: "failed", reason: `Peer network HTTP ${nRes.status}` };
    const network = await nRes.json();
    const peerAgents = new Map((network.tools || []).filter((a) => a && a.name).map((a) => [a.name, a]));
    const peerFront = peerAgents.get(net.front_man);
    if (!peerFront) return { ok: false, status: "failed", reason: "Peer front_man not in its network." };
    this.onTrace(`peer: running ${net.front_man} from ${origin} on visitor router; data sent to peer origin: manifest/network GET only, request text stays in model call`);
    const messages = [
      { role: "system", content: peerFront.instructions || "" },
      { role: "user", content: request },
    ];
    const msg = await this.callModel(messages, []);
    return { ok: true, status: "succeeded", peer: origin, agent: net.front_man, answer: msg.content || "" };
  }

  async runAgent(agent, userText, depth = 0) {
    if (depth > 2) return "Delegation depth limit reached; stopped.";
    const messages = [
      { role: "system", content: agent.instructions || "" },
      { role: "user", content: userText },
    ];
    const tools = this.toolsFor(agent);
    for (let step = 0; step < MAX_STEPS; step++) {
      const msg = await this.callModel(messages, tools);
      const calls = msg.tool_calls || [];
      if (!calls.length) return msg.content || "";
      messages.push({ role: "assistant", content: msg.content || "", tool_calls: calls });
      for (const call of calls) {
        const result = await this.executeTool(agent, call, depth);
        messages.push({
          role: "tool",
          tool_call_id: call.id || call.function.name,
          content: JSON.stringify(result).slice(0, 6000),
        });
      }
    }
    return "Step limit reached; stopped without further tool calls.";
  }

  async chat(userText) {
    if (!this.front) await this.load();
    this.onMessage("user", userText);
    try {
      const answer = await this.runAgent(this.front, userText, 0);
      this.onMessage("assistant", answer);
      return answer;
    } catch (e) {
      const text = `Error: ${e.message || e}. Check the router, model and your API key in AI model settings. The deterministic tools on this page still work without a model.`;
      this.onMessage("assistant", text);
      return text;
    }
  }
}
