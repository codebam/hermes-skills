# Static scan toolchain: rule validation, pattern shapes, scanner commands

## Rule validation is fixture-first (the fixture is the spec)

Layout: `fixtures/vulnapp/<app.py|vuln.php|vuln.rb|vuln.js|vuln.go>` — every planted
vulnerability line carries `# EXPECT <rule-id>`. Acceptance run:

```sh
nix shell nixpkgs#semgrep -c semgrep --metrics off --disable-version-check \
  --config rules/web-ssrf.yaml --config rules/web-xss.yaml \
  --config rules/sql-injection.yaml --config rules/command-injection.yaml \
  --config rules/deserialization.yaml --config rules/path-traversal.yaml \
  --json --output /tmp/rules-check.json fixtures/vulnapp
jq -c '{n:(.results|length), by_file:(.results|group_by(.path)|map({f:(.[0].path),n:length}))}' /tmp/rules-check.json
```

Reference fixture set below yields 21 rules → 19 findings
(`app.py:5, vuln.php:6, vuln.rb:5, vuln.js:2, vuln.go:1`). If a rule doesn't fire,
fix the pattern — never the fixture. The Python and Ruby path-traversal rules have
no fixture line yet; add one the first time you rely on them.

Notes:

- Multi-`--config` is repeatable; a single YAML file may hold rules for several
  languages (each rule declares its own `languages:` list).
- Keep `--metrics off --disable-version-check`: no telemetry, no update banner
  mid-scan, stable output for assertions.
- In output, a file-passed config prefixes rule ids (`rules.h1-…`); assert on
  substrings, not full ids, in summarizers.

## Per-language pattern shapes (verified to fire)

| Language | Shape that matches | Notes |
|---|---|---|
| Python | `requests.get(request.args.get(...), ...)` | also `request.form[...]`, `urllib.request.urlopen(...)` |
| Python | `os.system(request.form.get(...))` | pair with `os.popen(...)` |
| Python | `pickle.loads(request.args.get(...))`, `yaml.load(request.args.get(...))` | deserialization |
| Python | `$CUR.execute($Q, ...)` + `metavariable-regex` on `$Q` = `(?s).*request\.(args\|form)\b.*` | catches concat/f-string/format chains in one rule; the naive `"..." + request…` pattern does NOT match left-associative concat trees |
| PHP | `file_get_contents($_GET[...])`, `echo $_GET[...];`, `include($_GET[...]);`, `system($_GET[...]);`, `unserialize($_GET[...])` | superglobal tokens work as patterns |
| PHP | `"..." . $_GET[...]` | bare concatenation expression fires wherever it appears |
| Ruby | `'URI.open("...#{$X}...")'`, `'system("...#{$X}...")'`, `'$M.where("...#{$X}...")'` | interpolation metavariables use `#{$X}`; single-quote the whole pattern in YAML |
| Ruby | `raw(params[...])`, `params[...].html_safe`, `Marshal.load(params[...])` | subscript form matches symbol/string keys |
| JS/TS | `fetch(req.query.$A, ...)`, `$EL.innerHTML = location.$A`, `document.write(location.$A)` | property metavariables (`$A`) are fine |
| Go | `exec.Command("sh", "-c", $X)` | keep heuristics coarse; lean on registry packs for depth |

In semgrep patterns, a quoted ellipsis `"..."` matches any string literal — useful
for concat fishing.

## Reference fixture set (create as `fixtures/vulnapp/`)

```python
# app.py — expected 5 findings
from flask import Flask, request
import os, pickle, yaml, requests

app = Flask(__name__)

@app.get("/fetch")
def fetch():
    return requests.get(request.args.get("url"), timeout=5).text  # EXPECT h1-ssrf-python-requests-request-data

@app.post("/run")
def run():
    os.system(request.form.get("cmd"))  # EXPECT h1-rce-python-os-system-request

@app.get("/load")
def load():
    return str(pickle.loads(request.args.get("blob")))  # EXPECT h1-deser-python-pickle-request-data

@app.get("/cfg")
def cfg():
    return str(yaml.load(request.args.get("cfg")))  # EXPECT h1-deser-python-yaml-request-data

@app.get("/report")
def report():
    return cur.execute("SELECT * FROM t WHERE id = '" + request.args.get("id") + "'")  # EXPECT h1-sqli-python-string-built-query
```

```php
<?php
// vuln.php — expected 6 findings
$u = file_get_contents($_GET['url']);              // EXPECT h1-ssrf-php-request-arg-fetch
echo $_GET['name'];                                // EXPECT h1-xss-php-echo-request
$q = "SELECT * FROM t WHERE id = " . $_GET['id'];  // EXPECT h1-sqli-php-string-built-query
system($_GET['cmd']);                              // EXPECT h1-rce-php-system-request
$o = unserialize($_GET['obj']);                    // EXPECT h1-deser-php-unserialize-request
include($_GET['page']);                            // EXPECT h1-traversal-php-include-request
```

```ruby
# vuln.rb — expected 5 findings
require "open-uri"

def fetch
  URI.open("https://example.com/#{params[:url]}")   # EXPECT h1-ssrf-ruby-open-request-params
end

def render
  raw(params[:html])                                 # EXPECT h1-xss-ruby-raw-params
end

def find
  User.where("name = '#{params[:name]}'")            # EXPECT h1-sqli-ruby-string-built-query
end

def run
  system("sh -c #{params[:cmd]}")                    # EXPECT h1-rce-ruby-interp-request
end

def load_blob
  Marshal.load(params[:blob])                        # EXPECT h1-deser-ruby-marshal-request
end
```

```js
// vuln.js — expected 2 findings
app.get("/fetch", async (req, res) => {
  const r = await fetch(req.query.url);              // EXPECT h1-ssrf-js-request-arg-fetch
  res.send(await r.text());
});

app.get("/echo", (req, res) => {
  document.getElementById("out").innerHTML = location.search;  // EXPECT h1-xss-js-innerhtml-location
  res.send("ok");
});
```

```go
// vuln.go — expected 1 finding
package main

import "os/exec"

func run(cmd string) {
	out, _ := exec.Command("sh", "-c", cmd).Output() // EXPECT h1-rce-go-exec-sh-c
	_ = out
}
```

## Scanner commands (sandbox-ready)

semgrep (per target; configs = baseline packs + mentioned-class rule files):

```sh
nix shell nixpkgs#semgrep -c semgrep scan --metrics off --disable-version-check \
  --timeout 30 --max-target-bytes 5MB --jobs "$(nproc)" \
  --config p/security-audit --config p/ruby --config rules/web-ssrf.yaml \
  --exclude .git --exclude node_modules --exclude vendor \
  --json --output results/<slug>/semgrep.json repos/<slug>
```

- `--max-target-bytes 5M` is **rejected** ("invalid representation for a number of
  bytes") — use `5MB` or a plain byte count.
- Findings do not change the exit code without `--error`; parse the JSON, not the
  status.
- Registry packs verified to resolve: `p/security-audit p/golang p/ruby
  p/javascript p/typescript p/php`. A bad pack name fails loudly; fall back to
  `p/default`. A trial run must print `Ran N rules …` with N > 0.

gitleaks:

```sh
nix shell nixpkgs#gitleaks -c gitleaks detect --source repos/<slug> --no-git --redact \
  --report-format json --report-path results/<slug>/gitleaks.json
```

- `--redact` is the point: reports and logs must never carry raw secrets.

osv-scanner (2.x):

```sh
nix shell nixpkgs#osv-scanner -c osv-scanner scan source --recursive --format json \
  --allow-no-lockfiles repos/<slug> > results/<slug>/osv.json
```

- Without `--allow-no-lockfiles` a dir with no manifests exits 128 (guard with
  `|| true` anyway).
- Output can be `{"results": null …}` — read `obj.get("results") or []` before
  `len()`/iteration, or the summarizer dies with
  `TypeError: object of type 'NoneType' has no len()`.

## Scan cost and report shape

- Bound every scan: `--jobs $(nproc)`, `--timeout 30`, `--max-target-bytes 5MB`;
  exclude `.git`, `node_modules`, `vendor`. Multi-GB repos take minutes to tens of
  minutes — run those with background execution + completion notification.
- Depth-1 clone: `git clone --depth 1 --single-branch <url>`; sanity-check with
  `du -sh` (a multi-GB full-history repo should land in tens-to-hundreds of MB).
- Summarizer output: counts line (`semgrep findings: N (severity: …)`, gitleaks
  count, osv count), a top-40 table (file:line, rule, severity, message), the
  gitleaks/osv lists, and an empty **triage table** the human fills in (TP/FP/
  unclear + note). No report is finished while that table is empty.
