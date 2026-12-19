#!/usr/bin/env python3
"""Serve one AgentTrust site locally with the CORS/CSP headers from _headers.

Usage: python3 tools/serve_local.py inspector 8080
       python3 tools/serve_local.py demo-peer 8081
Local only (127.0.0.1). This mimics Cloudflare Pages _headers closely enough
for local audit/sandbox testing; it is not the official conformance checker.
"""
import fnmatch
import http.server
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def parse_headers(site: pathlib.Path):
    rules = []
    current = None
    for line in (site / "_headers").read_text().splitlines():
        if not line.strip():
            continue
        if not line.startswith((" ", "\t")):
            current = line.strip()
            rules.append((current, []))
        elif current:
            name, _, value = line.strip().partition(":")
            rules[-1][1].append((name.strip(), value.strip()))
    return rules


def main():
    site = ROOT / sys.argv[1]
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 8080
    rules = parse_headers(site)

    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=str(site), **kw)

        def end_headers(self):
            path = self.path.split("?")[0]
            for pattern, headers in rules:
                if fnmatch.fnmatch(path, pattern):
                    for name, value in headers:
                        self.send_header(name, value)
            super().end_headers()

        def log_message(self, fmt, *args):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    print(f"Serving {site} at http://127.0.0.1:{port}/ (Ctrl+C to stop)")
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
