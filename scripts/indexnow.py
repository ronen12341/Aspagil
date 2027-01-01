#!/usr/bin/env python3
"""Tell IndexNow (Bing, Copilot, ChatGPT search, Yandex...) which pages changed.

Runs from .github/workflows/indexnow.yml after every push to main, once Vercel
has deployed. It reads the LIVE sitemap and sends:
  * every URL whose <lastmod> is within the last --since-days days (Israel time), and
  * every URL whose page file changed in the push (--changed-files).
Only URLs that are in the sitemap are sent (never drafts, cart, checkout...).

Manual run:  python3 scripts/indexnow.py --host www.example.co.il --key KEY --since-days 3
Dry run:     add --dry-run (prints the list, sends nothing).
Google does not use IndexNow: for Google keep <lastmod> honest in the sitemap.
"""
import argparse, json, sys, urllib.request, xml.etree.ElementTree as ET
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

NS = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}
UA = {"User-Agent": "indexnow-ping/1.0"}


def get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.status, r.read()


def file_to_path(f, mode):
    """Map a changed repo file to its site path, or None."""
    if mode == "static":
        if not f.endswith(".html"):
            return None
        p = f[: -len(".html")]
        if p == "index":
            return "/"
        if p.endswith("/index"):
            p = p[: -len("/index")]
        return "/" + p
    if mode == "next":
        if not (f.startswith("src/app/") and f.endswith("/page.tsx")):
            return "/" if f == "src/app/page.tsx" else None
        route = f[len("src/app/"): -len("/page.tsx")]
        if "[" in route or "(" in route:
            return None
        return "/" + route
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", required=True)
    ap.add_argument("--key", required=True)
    ap.add_argument("--mode", choices=["next", "static"], default="static")
    ap.add_argument("--since-days", type=int, default=1)
    ap.add_argument("--all", action="store_true", help="send every sitemap URL")
    ap.add_argument("--changed-files", nargs="*", default=[])
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    base = f"https://{a.host}"
    key_url = f"{base}/{a.key}.txt"
    st, body = get(key_url)
    if st != 200 or body.decode("utf-8", "ignore").strip() != a.key:
        sys.exit(f"Key file {key_url} is missing or wrong - IndexNow would reject the ping")

    st, xml = get(f"{base}/sitemap.xml")
    root = ET.fromstring(xml)
    today = datetime.now(ZoneInfo("Asia/Jerusalem")).date()
    cutoff = today - timedelta(days=a.since_days)
    sitemap = {}
    for u in root.findall("sm:url", NS):
        loc = (u.findtext("sm:loc", default="", namespaces=NS) or "").strip()
        lm = (u.findtext("sm:lastmod", default="", namespaces=NS) or "").strip()[:10]
        if loc:
            sitemap[loc] = lm

    def norm(path):
        return base + ("/" if path == "/" else path)

    chosen = []
    for loc, lm in sitemap.items():
        if a.all or (lm and lm >= cutoff.isoformat()):
            chosen.append(loc)
    for f in a.changed_files:
        p = file_to_path(f, a.mode)
        if p is None:
            continue
        for cand in (norm(p), norm(p).rstrip("/"), norm(p) + "/"):
            if cand in sitemap and cand not in chosen:
                chosen.append(cand)
                break

    print(f"{len(sitemap)} URLs in sitemap, {len(chosen)} to send (lastmod >= {cutoff}):")
    for c in chosen:
        print("  ", c, sitemap.get(c, ""))
    if not chosen or a.dry_run:
        return

    payload = json.dumps({"host": a.host, "key": a.key, "keyLocation": key_url,
                          "urlList": chosen[:10000]}).encode()
    req = urllib.request.Request("https://api.indexnow.org/indexnow", data=payload,
                                 headers={**UA, "Content-Type": "application/json; charset=utf-8"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            print("IndexNow answered", r.status, "(200/202 = accepted)")
    except urllib.error.HTTPError as e:
        sys.exit(f"IndexNow refused: {e.code} {e.read()[:300]!r}")


if __name__ == "__main__":
    main()
