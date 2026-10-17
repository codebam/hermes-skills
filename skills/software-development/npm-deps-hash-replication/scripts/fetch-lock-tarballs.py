#!/usr/bin/env python3
"""
Phase 1 of prefetch-npm-deps output replication: fetch every lockfile tarball
into a content-addressed cache directory, resumable (skips files already
present, verifies sha512, retries). Run repeatedly until "ALL FETCHED".

Usage: fetch-lock-tarballs.py <package-lock.json> <cache-dir>
"""
import base64
import hashlib
import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.request import Request, urlopen

SCHEME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.\-]*:")
RANK = {"sha1": 1, "sha512": 2}


def sri_split(sri):
    algo, b64 = sri.split("-", 1)
    return algo, base64.b64decode(b64)


def best_sri(integrity):
    best = None
    for sri in integrity.split():
        algo = sri.split("-", 1)[0]
        if algo not in RANK:
            raise SystemExit(f"unsupported hash algorithm {algo!r}")
        if best is None or RANK[algo] > RANK[best.split("-", 1)[0]]:
            best = sri
    return best


def load_entries(lock_path):
    with open(lock_path, "rb") as f:
        d = json.load(f)
    cand = []
    for key, p in d.get("packages", {}).items():
        if not key:
            continue
        resolved = p.get("resolved")
        integrity = p.get("integrity")
        if not isinstance(resolved, str) or not SCHEME_RE.match(resolved):
            continue
        if resolved.startswith(("git+", "git:", "ssh:")):
            raise SystemExit(f"git dependency present ({key})")
        if resolved.startswith("file:"):
            continue
        if not integrity:
            raise SystemExit(f"registry entry without integrity: {key}")
        cand.append((resolved, best_sri(integrity)))
    best = {}
    for r, i in cand:
        if r not in best or RANK[i.split("-", 1)[0]] > RANK[best[r].split("-", 1)[0]]:
            best[r] = i
    return sorted(best.items())


def fetch_one(url, integrity, cache_dir):
    algo, want = sri_split(integrity)
    name = f"{algo}-{want.hex()}"
    dest = os.path.join(cache_dir, name)
    if os.path.exists(dest):
        return (url, dest, "cached")
    last = None
    for attempt in range(4):
        try:
            req = Request(url, headers={"User-Agent": "prefetch-npm-deps-replication"})
            with urlopen(req, timeout=300) as r:
                data = r.read()
            got = hashlib.new(algo, data).digest()
            if got != want:
                raise RuntimeError(f"integrity mismatch on {url}")
            tmp = dest + ".tmp"
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, dest)
            return (url, dest, f"ok {len(data)}")
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2**attempt)
    raise RuntimeError(f"failed {url}: {last}")


def main():
    lock_path, cache_dir = sys.argv[1], sys.argv[2]
    os.makedirs(cache_dir, exist_ok=True)
    entries = load_entries(lock_path)
    todo = []
    for url, integ in entries:
        algo, want = sri_split(integ)
        dest = os.path.join(cache_dir, f"{algo}-{want.hex()}")
        if not os.path.exists(dest):
            todo.append((url, integ))
    print(f"entries: {len(entries)}, already cached: {len(entries)-len(todo)}, to fetch: {len(todo)}", flush=True)
    done = 0
    with ThreadPoolExecutor(max_workers=8) as ex:
        futs = [ex.submit(fetch_one, url, integ, cache_dir) for url, integ in todo]
        for fut in futs:
            url, dest, status = fut.result()
            done += 1
            size = os.path.getsize(dest) if os.path.exists(dest) else 0
            print(f"[{done}/{len(todo)}] {status} {size/1e6:.1f}MB {url.rsplit('/',1)[-1]}", flush=True)
    missing = [u for u, i in entries if not os.path.exists(os.path.join(cache_dir, f"{sri_split(i)[0]}-{sri_split(i)[1].hex()}"))]
    if missing:
        print(f"STILL MISSING {len(missing)}", flush=True)
        raise SystemExit(1)
    print("ALL FETCHED", flush=True)


if __name__ == "__main__":
    main()
