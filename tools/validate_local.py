#!/usr/bin/env python3
"""Deterministic local validation for both AgentTrust sites.

Mirrors the Stage 1 file checks described in the public spec/README
(manifest, CORS headers config, networks, router, peer policy, network
agents/front/instructions/references/grounded/sly_data, data-only, secrets)
plus local HTTP serving with _headers applied. It is NOT the official
conformance/check_site.mjs and does not claim an official PASS.
"""
import fnmatch
import http.client
import http.server
import json
import pathlib
import re
import threading

ROOT = pathlib.Path(__file__).resolve().parent.parent
KEY_RE = re.compile(r"(sk-or-v1-[A-Za-z0-9_-]{8,}|sk-ant-[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,})")
results = []


def check(site, cid, ok, detail):
    results.append((site, cid, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'} [{site}] {cid}: {detail}")


def parse_headers(site_dir):
    rules, current = [], None
    for line in (site_dir / "_headers").read_text().splitlines():
        if not line.strip():
            continue
        if not line.startswith((" ", "\t")):
            current = line.strip()
            rules.append((current, []))
        elif current:
            name, _, value = line.strip().partition(":")
            rules[-1][1].append((name.strip(), value.strip()))
    return rules


def serve(site_dir):
    rules = parse_headers(site_dir)

    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=str(site_dir), **kw)

        def end_headers(self):
            path = self.path.split("?")[0]
            for pattern, headers in rules:
                if fnmatch.fnmatch(path, pattern):
                    for name, value in headers:
                        self.send_header(name, value)
            super().end_headers()

        def log_message(self, *a):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, server.server_address[1]


def get(port, path):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    conn.request("GET", path, headers={"Origin": "https://caller.example"})
    res = conn.getresponse()
    body = res.read().decode("utf-8", "replace")
    headers = {k.lower(): v for k, v in res.getheaders()}
    conn.close()
    return res.status, headers, body


def validate(site):
    site_dir = ROOT / site
    manifest = json.loads((site_dir / "agent-manifest.json").read_text())
    nets = manifest.get("networks") or []
    check(site, "M1 manifest.read", isinstance(manifest, dict), "manifest is a JSON object")
    check(site, "M3 manifest.networks",
          1 <= len(nets) <= 20 and all(n.get("name") and n.get("front_man") and n.get("hocon") for n in nets)
          and len({n["name"] for n in nets}) == len(nets),
          f"{len(nets)} network(s): {[n['name'] for n in nets]}")
    router = manifest.get("llm_router") or {}
    check(site, "M4 manifest.router",
          str(router.get("byok_router", "")).startswith("https://") and str(router.get("base_url", "")).startswith("https://"),
          f"base_url={router.get('base_url')} byok_router={router.get('byok_router')}")
    check(site, "M5 manifest.peer_policy",
          bool(manifest.get("peer_policy")) and isinstance(manifest.get("allowed_peers"), list),
          f"peer_policy={manifest.get('peer_policy')} allowed_peers={manifest.get('allowed_peers')}")
    net = nets[0]
    network_text = (site_dir / net["hocon"].removeprefix("./")).read_text()
    network = json.loads(network_text)
    agents = [a for a in network.get("tools", []) if a.get("name") and not a.get("class") and not a.get("toolbox")]
    names = [a["name"] for a in agents]
    check(site, "N3 network.parse", isinstance(network, dict), "network is a JSON object")
    check(site, "N4 network.data_only", "${" not in network_text and not re.search(r"^\s*include\s", network_text, re.M),
          "no ${} substitutions or includes")
    check(site, "N5 network.agents", len(agents) >= 2 and len(set(names)) == len(names),
          f"{len(agents)} agents: {names}")
    check(site, "N6 network.front_agent", net["front_man"] in names, f"front_man={net['front_man']}")
    check(site, "N7 network.model",
          any(a.get("instructions") for a in agents) and any(a["name"] == net["front_man"] and a.get("instructions") for a in agents),
          f"{sum(1 for a in agents if a.get('instructions'))}/{len(agents)} agents have instructions")
    action_tools = (manifest.get("actions") or {}).get("agentTools") or []
    refs = [t for a in agents for t in (a.get("tools") or [])]
    def resolvable(t):
        return (t in names or t.startswith("https://")
                or (t.startswith("website_") and t.removeprefix("website_") in action_tools))
    check(site, "N8 network.references", all(resolvable(t) for t in refs), f"refs={refs}")
    peers = [t for t in refs if t.startswith("http")]
    check(site, "N9 network.peers", all(t.startswith("https://") and not t.endswith("/") for t in peers),
          f"peer refs={peers or 'none'}")
    check(site, "N10 network.grounded", bool(action_tools) and any(t.startswith("website_") for t in refs),
          f"actions.agentTools={action_tools}")
    sly_ok, sly_fields = True, []
    for a in agents:
        for direction in ("to_downstream", "to_upstream", "from_downstream"):
            rule = ((a.get("allow") or {}).get(direction) or {}).get("sly_data", None)
            if rule is None or rule is False:
                continue
            if isinstance(rule, list) and "*" not in rule:
                sly_fields += rule
            elif isinstance(rule, dict) and "*" not in rule:
                sly_fields += list(rule)
            else:
                sly_ok = False
    check(site, "N11 network.private_context", sly_ok, f"named sly_data fields={sorted(set(sly_fields)) or 'none passed'}")
    check(site, "N12 network.coded_tools", not any(a.get("class") for a in network.get("tools", [])),
          "no coded tools, no bundle needed")
    links = json.loads((site_dir / "links.json").read_text())
    mcp = json.loads((site_dir / "agent-mcp.json").read_text())
    check(site, "L1 links.read", isinstance(links, dict), f"links.json networks={list((links.get('networks') or {}).keys())}")
    check(site, "agent-mcp", mcp.get("network") == net["name"] and mcp.get("front_man") == net["front_man"],
          f"agent-mcp.json network={mcp.get('network')} available={mcp.get('available')}")
    # Secret scan over published site files (broken-sample is a labelled teaching example, excluded and reported).
    leaks = []
    for path in site_dir.rglob("*"):
        if path.is_file() and "broken-sample" not in path.parts and path.suffix in {".json", ".js", ".html", ".css"}:
            if KEY_RE.search(path.read_text(errors="replace")):
                leaks.append(str(path.relative_to(site_dir)))
    check(site, "F1 files.secrets", not leaks, f"key-shaped strings in published files: {leaks or 'none'}")
    headers_text = (site_dir / "_headers").read_text()
    check(site, "_headers.cors",
          all(p in headers_text for p in ["/agent-manifest.json", "/*.network.json", "/links.json", "/agent-mcp.json"])
          and headers_text.count("Access-Control-Allow-Origin: *") >= 4,
          "CORS * rules for manifest/network/links/agent-mcp present")
    check(site, "_headers.sandbox_csp",
          "/runtime/sandbox-worker.js" in headers_text and "Content-Security-Policy: default-src 'none'" in headers_text,
          "sandbox-worker CSP present")
    check(site, "_headers.bridge_frame", "X-Frame-Options" not in headers_text,
          "no X-Frame-Options anywhere (bridge stays frameable by peers)")
    # Local HTTP behaviour with _headers applied.
    server, port = serve(site_dir)
    try:
        for path in ["/agent-manifest.json", "/" + net["hocon"].removeprefix("./"), "/links.json", "/agent-mcp.json"]:
            status, headers, _ = get(port, path)
            check(site, f"http.cors {path}", status == 200 and headers.get("access-control-allow-origin") == "*",
                  f"HTTP {status} ACAO={headers.get('access-control-allow-origin')}")
        status, headers, body = get(port, "/")
        check(site, "http.page", status == 200 and 'data-agent-check="input"' in body and 'data-agent-check="send"' in body,
              f"HTTP {status}, chat input/send marks present")
        status, headers, _ = get(port, "/runtime/sandbox-worker.js")
        check(site, "http.sandbox_csp", status == 200 and "default-src 'none'" in headers.get("content-security-policy", ""),
              f"HTTP {status} CSP={headers.get('content-security-policy')}")
        status, headers, _ = get(port, "/bridge/action-bridge.html")
        check(site, "http.bridge", status == 200 and "x-frame-options" not in headers,
              f"HTTP {status}, no X-Frame-Options on bridge")
    finally:
        server.shutdown()


def main():
    for site in ("inspector", "demo-peer"):
        print(f"=== {site} ===")
        validate(site)
    failed = [r for r in results if not r[2]]
    print(f"=== SUMMARY: {len(results) - len(failed)}/{len(results)} local checks PASS, {len(failed)} FAIL ===")
    for site, cid, _, detail in failed:
        print(f"FAILED [{site}] {cid}: {detail}")
    raise SystemExit(1 if failed else 0)


if __name__ == "__main__":
    main()
