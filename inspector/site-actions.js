// AgentTrust Inspector site actions: deterministic, grounded checks over a
// target site's public agent files. The LLM only explains these findings;
// it never invents them. No API key or sly_data is ever sent to a target/peer.

export const KEY_PATTERNS = [
  /sk-or-v1-[A-Za-z0-9_-]{8,}/,
  /sk-ant-[A-Za-z0-9_-]{8,}/,
  /sk-proj-[A-Za-z0-9_-]{8,}/,
  /sk-[A-Za-z0-9]{20,}/,
  /AIza[A-Za-z0-9_-]{20,}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /"authorization"\s*:\s*"Bearer\s+[A-Za-z0-9._-]{12,}"/i,
  /"(?:example_)?leaked_key[^"]*"\s*:\s*"[^"]+"/i,
];

export function manifestUrlFor(target) {
  const url = new URL(target);
  if (/agent-manifest\.json$/.test(url.pathname)) return url;
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  url.pathname += "agent-manifest.json";
  url.search = "";
  url.hash = "";
  return url;
}

function check(id, label, pass, detail, fix) {
  return { id, label, status: pass ? "pass" : "fail", detail, fix: pass ? "" : fix };
}

export async function fetchJson(url, fetchImpl) {
  const res = await fetchImpl(url.toString(), { headers: { Accept: "application/json" } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* reported by caller */ }
  return {
    ok: res.ok,
    status: res.status,
    text,
    json,
    cors: res.headers && typeof res.headers.get === "function"
      ? res.headers.get("access-control-allow-origin")
      : null,
  };
}

export async function auditNetwork(target, fetchImpl = fetch) {
  const findings = [];
  const trace = [];
  let manifestUrl;
  try {
    manifestUrl = manifestUrlFor(target);
  } catch {
    return { ok: false, target, findings: [check("url", "Target URL is valid", false, String(target), "Paste a full https URL of an agent site.")], trace };
  }
  trace.push(`GET ${manifestUrl} (public file only; no key, no sly_data sent)`);
  let m;
  try {
    m = await fetchJson(manifestUrl, fetchImpl);
  } catch (e) {
    findings.push(check("manifest_fetch", "Manifest can be fetched cross-origin (CORS)", false,
      `Fetch failed: ${e.message || e}. From a browser this usually means missing Access-Control-Allow-Origin or the site is down.`,
      "Serve agent-manifest.json with Access-Control-Allow-Origin: * over HTTPS."));
    return { ok: false, target, manifestUrl: manifestUrl.toString(), findings, trace };
  }
  findings.push(check("manifest_fetch", "Manifest is reachable", m.ok && !!m.json,
    `HTTP ${m.status}${m.json ? ", JSON parsed" : ", body is not JSON"}`,
    "Publish agent-manifest.json as a JSON object at the site folder."));
  const sameOrigin = typeof location !== "undefined" && manifestUrl.origin === location.origin;
  findings.push(check("cors", "CORS allows other sites to read agent files",
    sameOrigin || m.cors === "*" || m.cors === (typeof location !== "undefined" ? location.origin : ""),
    sameOrigin ? "Same origin as this inspector; CORS not needed for this read, still required for other peers."
      : `Access-Control-Allow-Origin: ${m.cors || "(missing)"}`,
    "Add Access-Control-Allow-Origin: * for agent-manifest.json, *.network.json, links.json and agent-mcp.json (Cloudflare Pages: _headers)."));
  if (!m.json) return { ok: false, target, manifestUrl: manifestUrl.toString(), findings, trace };

  const manifest = m.json;
  const networks = Array.isArray(manifest.networks) ? manifest.networks : [];
  findings.push(check("networks", "Manifest lists at least one network with name/front_man/hocon",
    networks.length >= 1 && networks.every((n) => n.name && n.front_man && n.hocon),
    `${networks.length} network(s): ${networks.map((n) => n.name || "?").join(", ") || "none"}`,
    "Add networks[] entries with name, front_man and hocon pointing to the resolved .network.json."));
  const router = manifest.llm_router || {};
  const routerUrl = router.byok_router || router.base_url || "";
  findings.push(check("router_https", "Router is HTTPS (BYOK path exists)",
    /^https:\/\//.test(routerUrl),
    routerUrl || "(no llm_router base_url/byok_router)",
    "Set llm_router.base_url and byok_router to an https OpenAI-compatible router, e.g. https://openrouter.ai/api/v1."));
  findings.push(check("peer_policy", "Peer policy is declared",
    !!manifest.peer_policy || Array.isArray(manifest.allowed_peers),
    manifest.peer_policy ? `mode=${manifest.peer_policy.mode || "?"} allowed_peers=${JSON.stringify(manifest.allowed_peers || [])}`
      : (Array.isArray(manifest.allowed_peers) ? `allowed_peers=${JSON.stringify(manifest.allowed_peers)}` : "missing"),
    "Declare peer_policy (e.g. mode closed) and allowed_peers with exact peer origins."));

  const net = networks[0];
  let network = null;
  let networkText = "";
  if (net && net.hocon) {
    const nUrl = new URL(net.hocon, manifestUrl);
    trace.push(`GET ${nUrl} (public file only)`);
    try {
      const n = await fetchJson(nUrl, fetchImpl);
      network = n.json;
      networkText = n.text;
      findings.push(check("network_fetch", "Network file is reachable JSON", n.ok && !!n.json,
        `HTTP ${n.status}${n.json ? ", JSON parsed" : ", not JSON"} (${nUrl})`,
        "Publish the resolved .network.json (data-only JSON) next to the manifest."));
    } catch (e) {
      findings.push(check("network_fetch", "Network file is reachable JSON", false,
        `Fetch failed: ${e.message || e}`,
        "Serve the .network.json over HTTPS with Access-Control-Allow-Origin: *."));
    }
  }
  const agents = network && Array.isArray(network.tools)
    ? network.tools.filter((a) => a && a.name && !a.class && !a.toolbox)
    : [];
  const names = agents.map((a) => a.name);
  findings.push(check("front_man", "front_man is an agent in the network",
    !!net && names.includes(net.front_man),
    `front_man=${net ? net.front_man : "?"} agents=${names.join(", ") || "none"}`,
    "Make front_man exactly match one agent name in the network tools list."));
  findings.push(check("agent_count", "At least 2 agents", agents.length >= 2,
    `${agents.length} agent(s)`,
    "Publish at least a front agent plus one specialist agent."));
  findings.push(check("unique_agents", "Agent names are unique",
    new Set(names).size === names.length && names.length > 0,
    names.join(", ") || "none",
    "Rename duplicate agents; every agent name must be unique."));
  const withInstructions = agents.filter((a) => typeof a.instructions === "string" && a.instructions.trim());
  findings.push(check("instructions", "Agents carry published instructions",
    withInstructions.length >= 1 && (!net || withInstructions.some((a) => a.name === net.front_man)),
    `${withInstructions.length}/${agents.length} agents have instructions`,
    "Give the front agent (and each LLM agent) explicit instructions in the network file."));
  const actionNames = (manifest.actions && manifest.actions.agentTools) || [];
  const groundedRefs = agents.flatMap((a) => a.tools || []).filter((t) =>
    typeof t === "string" && (t.startsWith("website_") || /^https?:\/\//.test(t)));
  findings.push(check("grounded", "Grounded capability is declared (site actions / MCP / peer)",
    actionNames.length > 0 || groundedRefs.length > 0,
    `actions.agentTools=${JSON.stringify(actionNames)} grounded tool refs=${groundedRefs.length}`,
    "Expose real site actions as website_* tools and list them in manifest actions.agentTools."));
  // sly_data: every allow rule must name fields; true / "*" fails.
  let slyOk = true;
  const slyFields = [];
  for (const a of agents) {
    const allow = a.allow || {};
    for (const dir of ["to_downstream", "to_upstream", "from_downstream"]) {
      const rule = allow[dir] && allow[dir].sly_data;
      if (rule === undefined) continue;
      if (rule === false) continue;
      if (Array.isArray(rule)) {
        if (rule.includes("*")) slyOk = false;
        slyFields.push(...rule.filter((x) => typeof x === "string"));
      } else if (rule && typeof rule === "object") {
        if (Object.keys(rule).includes("*")) slyOk = false;
        slyFields.push(...Object.keys(rule));
      } else {
        slyOk = false;
      }
    }
  }
  findings.push(check("sly_data", "sly_data is deny-by-default with named fields only",
    slyOk,
    !slyOk ? "an allow rule passes sly_data without naming fields (true or \"*\")"
      : slyFields.length ? `named fields: ${[...new Set(slyFields)].join(", ")}` : "no sly_data fields are passed",
    "Replace sly_data true/\"*\" with an explicit list of named fields, or false to pass none."));
  const allText = `${m.text}\n${networkText}`;
  const leaked = KEY_PATTERNS.some((re) => re.test(allText));
  findings.push(check("no_embedded_key", "No API key embedded in public agent files",
    !leaked,
    leaked ? "A key-shaped string was found in manifest/network (value not shown)." : "No key-shaped string found.",
    "Revoke the exposed key, remove it from published files, and use visitor BYOK instead."));
  const dataOnly = !/\$\{[^}]+\}/.test(allText) && !/^\s*include\s/m.test(networkText);
  findings.push(check("data_only", "Network is resolved data-only (no ${} substitutions/includes)",
    dataOnly,
    dataOnly ? "No unresolved substitutions found." : "Found ${...} substitution or include directive.",
    "Publish the fully resolved .network.json without env substitutions, includes or local paths."));

  const passed = findings.filter((f) => f.status === "pass").length;
  return {
    ok: passed === findings.length,
    target,
    manifestUrl: manifestUrl.toString(),
    score: `${passed}/${findings.length}`,
    findings,
    trace,
    manifestSummary: {
      networks: networks.map((n) => ({ name: n.name, front_man: n.front_man })),
      router: routerUrl,
      agents: names,
    },
  };
}

export function explainFindings(audit) {
  if (!audit || !Array.isArray(audit.findings)) return "No audit result yet. Run audit_network first.";
  const fails = audit.findings.filter((f) => f.status === "fail");
  if (!fails.length) {
    return `All ${audit.findings.length} deterministic checks pass for ${audit.target}. This is a companion explanation, not the official conformance validator.`;
  }
  const lines = fails.map((f, i) => `${i + 1}. ${f.label}: ${f.detail} Fix: ${f.fix}`);
  return `${fails.length} problem(s) found for ${audit.target} (score ${audit.score || "?"}):\n${lines.join("\n")}`;
}

export function reportMarkdown(audit) {
  const rows = (audit.findings || []).map((f) =>
    `| ${f.status === "pass" ? "PASS" : "FAIL"} | ${f.label} | ${String(f.detail).replace(/\|/g, "/")} | ${String(f.fix || "-").replace(/\|/g, "/")} |`);
  return `# AgentTrust audit report\n\nTarget: ${audit.target}\nManifest: ${audit.manifestUrl || "-"}\nScore: ${audit.score || "-"}\nGenerated: ${new Date().toISOString()}\n\n| Result | Check | Detail | Fix |\n|---|---|---|---|\n${rows.join("\n")}\n\nNotes: deterministic checks over public files only. No API key or sly_data was sent to the target. This does not replace the official conformance validator.\n`;
}

// Bridge client for the peer sandbox: talks postMessage to the peer origin's
// bridge page. Only the approved request/task id crosses; never the API key.
export function bridgeCall(peerBase, message, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    frame.src = new URL("bridge/action-bridge.html", peerBase).toString();
    const id = `at-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timer = setTimeout(() => { cleanup(); reject(new Error("Peer bridge timed out.")); }, timeoutMs);
    function cleanup() { clearTimeout(timer); window.removeEventListener("message", onMsg); frame.remove(); }
    function onMsg(event) {
      if (event.origin !== new URL(peerBase).origin) return;
      if (!event.data || event.data.id !== id) return;
      cleanup();
      resolve(event.data.result);
    }
    window.addEventListener("message", onMsg);
    frame.onload = () => {
      frame.contentWindow.postMessage({ id, ...message }, new URL(peerBase).origin);
    };
    document.body.appendChild(frame);
  });
}

export function makeInspectorActions(state) {
  // state: {lastAudit, onAudit(audit), onTrace(line), consentPeer, confirmAction, peerBase()}
  return {
    fetch_manifest: {
      description: "Fetch a target site's public agent-manifest.json and return its summary. Read-only; sends no key or private data.",
      effect: "read",
      parameters: {
        type: "object",
        properties: { url: { type: "string", description: "Target site URL or manifest URL." } },
        required: ["url"],
      },
      async run({ url }) {
        const manifestUrl = manifestUrlFor(url);
        state.onTrace(`fetch_manifest: GET ${manifestUrl}`);
        const m = await fetchJson(manifestUrl, fetch);
        return { ok: m.ok && !!m.json, status: m.ok ? "succeeded" : "failed", http: m.status, cors: m.cors, manifest: m.json };
      },
    },
    audit_network: {
      description: "Run deterministic AgentTrust checks on a target agent site: manifest, CORS, front_man, at least 2 agents, instructions, grounded capability, sly_data named fields, HTTPS router, embedded API key leak, peer policy, data-only network. Read-only.",
      effect: "read",
      parameters: {
        type: "object",
        properties: { url: { type: "string", description: "Target site URL to audit." } },
        required: ["url"],
      },
      async run({ url }) {
        const audit = await auditNetwork(url);
        state.lastAudit = audit;
        state.onAudit(audit);
        audit.trace.forEach((t) => state.onTrace(`audit: ${t}`));
        return { ok: true, status: "succeeded", score: audit.score, findings: audit.findings };
      },
    },
    explain_findings: {
      description: "Explain the most recent audit findings and the exact fix for each failure. Read-only, grounded in the last audit_network result.",
      effect: "read",
      parameters: { type: "object", properties: {} },
      async run() {
        return { ok: true, status: "succeeded", explanation: explainFindings(state.lastAudit) };
      },
    },
    run_peer_sandbox: {
      description: "Test live peer delegation to the AgentTrust Demo Peer: asks visitor consent showing destination and outgoing data, lists peer tasks through its bridge, and optionally claims one task after a separate confirmation. Never sends the API key or sly_data to the peer.",
      effect: "read",
      parameters: {
        type: "object",
        properties: {
          peer_url: { type: "string", description: "Demo Peer base URL. Defaults to the configured peer." },
          claim_task_id: { type: "string", description: "Optional task id to claim after confirmation." },
        },
      },
      async run({ peer_url, claim_task_id }) {
        const peerBase = peer_url || state.peerBase();
        const outgoing = `list_tasks, then claim_task ${claim_task_id || "(first open task)"} (only after your confirmation)`;
        const consent = await state.consentPeer({
          peerOrigin: new URL(peerBase).origin,
          peerUrl: peerBase,
          requestText: outgoing,
        });
        state.onTrace(`sandbox consent: ${peerBase} ${consent ? "approved" : "declined, peer not contacted"}`);
        if (!consent) return { ok: false, status: "cancelled", reason: "Visitor declined. Peer was not contacted." };
        state.onTrace(`sandbox: bridge list_tasks -> ${peerBase} (data out: ${outgoing}; API key and sly_data NOT sent)`);
        const listed = await bridgeCall(peerBase, { action: "list_tasks", arguments: {} });
        let claimed = null;
        if (!claim_task_id) { const open = listed && listed.tasks && listed.tasks.find((x) => x.status === "open"); if (open) claim_task_id = open.id; }
        if (claim_task_id) {
          const ok = await state.confirmAction({
            action: "claim_task",
            description: `Claim task ${claim_task_id} on the Demo Peer (${peerBase}). This changes peer state.`,
            arguments: { task_id: claim_task_id },
          });
          state.onTrace(`sandbox confirm claim_task ${claim_task_id}: ${ok ? "approved" : "declined, nothing claimed"}`);
          if (!ok) return { ok: false, status: "cancelled", reason: "Visitor declined the claim.", tasks: listed };
          claimed = await bridgeCall(peerBase, { action: "claim_task", arguments: { task_id: claim_task_id, confirmed: true } });
          state.onTrace(`sandbox: bridge claim_task result ok=${claimed && claimed.ok}`);
        }
        return { ok: true, status: "succeeded", peer: peerBase, tasks: listed, claimed };
      },
    },
    export_report: {
      description: "Download the most recent audit as a Markdown report file. Irreversible local write: the visitor confirms before the download starts.",
      effect: "irreversible",
      parameters: { type: "object", properties: {} },
      async run() {
        if (!state.lastAudit) return { ok: false, status: "refused", reason: "No audit yet. Run audit_network first." };
        const md = reportMarkdown(state.lastAudit);
        const blob = new Blob([md], { type: "text/markdown" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "agenttrust-audit-report.md";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        state.onTrace("export_report: downloaded agenttrust-audit-report.md after confirmation");
        return { ok: true, status: "succeeded", file: "agenttrust-audit-report.md", bytes: md.length };
      },
    },
  };
}
