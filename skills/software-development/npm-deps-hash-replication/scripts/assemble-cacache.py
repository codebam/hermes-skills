#!/usr/bin/env python3
"""
Phase 2 of prefetch-npm-deps output replication: assemble the cache tree from
tarballs fetched by fetch-lock-tarballs.py. Byte-format mirrors
prefetch-npm-deps 0.1.0 (fetcherVersion=1); validate the result against a
realized *-npm-deps FOD (byte-for-byte) before trusting the hash.

Usage: assemble-cacache.py <package-lock.json> <cache-dir> <outdir>
"""
import base64
import hashlib
import json
import os
import re
import sys
import shutil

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


def main():
    lock_path, cache_dir, out = sys.argv[1], sys.argv[2], sys.argv[3]
    with open(lock_path, "rb") as f:
        lock_bytes = f.read()
    entries = load_entries(lock_path)
    os.makedirs(out, exist_ok=True)

    for url, integrity in entries:
        algo, want = sri_split(integrity)
        src = os.path.join(cache_dir, f"{algo}-{want.hex()}")
        hx = want.hex()
        cpath = os.path.join(out, "_cacache", "content-v2", algo, hx[:2], hx[2:4], hx[4:])
        os.makedirs(os.path.dirname(cpath), exist_ok=True)

        # stream copy + verify
        h = hashlib.new(algo)
        size = 0
        with open(src, "rb") as fi, open(cpath, "wb") as fo:
            while True:
                chunk = fi.read(1 << 20)
                if not chunk:
                    break
                h.update(chunk)
                size += len(chunk)
                fo.write(chunk)
        if h.digest() != want:
            os.remove(cpath)
            raise SystemExit(f"cached tarball corrupt: {src}")

        key = "make-fetch-happen:request-cache:" + url
        entry = {
            "key": key,
            "integrity": integrity,
            "time": 0,
            "size": size,
            "metadata": {"url": url, "options": {"compress": True}},
        }
        payload = json.dumps(entry, separators=(",", ":"), ensure_ascii=False)
        s = hashlib.sha256(key.encode()).hexdigest()
        ipath = os.path.join(out, "_cacache", "index-v5", s[:2], s[2:4], s[4:])
        os.makedirs(os.path.dirname(ipath), exist_ok=True)
        line = hashlib.sha1(payload.encode()).hexdigest() + "\t" + payload
        append = os.path.exists(ipath) and os.path.getsize(ipath) > 0
        with open(ipath, "a", encoding="utf-8", newline="") as f:
            if append:
                f.write("\n")
            f.write(line)

    with open(os.path.join(out, "package-lock.json"), "wb") as f:
        f.write(lock_bytes)

    n = sum(len(fs) for _, _, fs in os.walk(out))
    total = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(out) for f in fs)
    print(f"assembled {len(entries)} entries, {n} files, {total/1e6:.1f} MB into {out}", flush=True)


if __name__ == "__main__":
    main()
