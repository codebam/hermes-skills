---
name: tailscale-serve-funnel
description: "Use when sharing or debugging Tailscale serve/funnel."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [tailscale, funnel, serve, dns, networking, nixos-desktop]
---

# Tailscale serve / funnel (nixos-desktop)

## When to Use

- Exposing a local port, file, or directory to the tailnet (`serve`) or to
  the public internet (`funnel`).
- Debugging "this URL isn't reachable" — from inside the tailnet or from the
  internet.
- Anything that touches port 8443, dsh-web's tailnet UI, or tailscaled's
  serve config on this host.

## Host facts and constraints

- Tailnet `tail7d7a2.ts.net`, node `nixos-desktop` (100.101.46.50). Public
  funnel URLs need the port: `https://nixos-desktop.tail7d7a2.ts.net:<port>/`.
  Funnel works on ports 443/8443/10000 only, TLS only.
- MagicDNS short names resolve for `curl` and `getent` but NOT for nix: nix's
  resolver skips the search domain in `resolv.conf`, so `nixos-desktop`
  times out for it while the FQDN works. Anything in a nix config (a
  substituter, a `buildMachines` entry) must name the FQDN — see the
  nixos-remote-host-updates skill.
- Never propose port 443: nginx binds `0.0.0.0:443`, so tailscaled can never
  bind the tailnet IP on :443 (it loops in the journal on `localListener
  failed to listen ... address already in use`). Use 8443 or 10000.
- 8443 is contended by the `tailscale-serve-dsh-web` systemd unit
  (serve → 127.0.0.1:3080). A port cannot be both serve (tailnet-only) and
  funnel (public): the most recent config for the port replaces the other,
  so funnelling 8443 displaces dsh-web — restart that unit / re-port
  dsh-web when it is wanted back.
- Reads are yours; mutations are the user's. Status/JSON reads work as
  codebam (the daemon socket is world-accessible; `tailscale debug prefs |
  jq .OperatorUser` shows no operator set). There is no sudo, and `run0`
  needs its interactive polkit prompt — a non-interactive `run0` from the
  agent is a dead end. Hand the user every config change as ONE
  `run0 ...` command to run themselves.
- Text `serve status` / `funnel status` can print "No serve config" while a
  live foreground session is actively serving; the `--json` form's
  `Foreground` map is authoritative — check JSON before concluding nothing
  is configured.

## Execution context (Hermes sessions)

- The session shell may already BE the host: when a session's workspace
  would expose a host-protected path (e.g. `/home/codebam`, which holds
  `.gnupg`), OpenSandbox refuses to sandbox and runs commands on the host
  shell as codebam — the stream announces it (`[opensandbox] this session's
  workspace cannot be sandboxed ...`). Probe `hostname`, `id`, and
  `ls -l /var/run/tailscale/tailscaled.sock` before assuming which mode you
  are in — don't hunt for a way out of a sandbox that isn't there.
- In host-fallback mode every check below runs directly from the session
  shell (reads as codebam; the one mutation is the user's `run0` command).

## Exposing something — procedure

1. Sanity-check the target: the service is listening locally, or the
   directory exists AND contains the files (an emptied dir still serves
   HTTP 200 with an empty listing, which reads as a broken share).
2. Hand the user:
   `run0 tailscale funnel --bg --yes --https=8443 /path/to/dir`
   (swap `funnel` for `serve` for tailnet-only). `--bg` is mandatory for
   anything that should outlive the command: a foreground funnel is removed
   the moment the CLI process exits — closing the terminal kills the share.
3. Verify: `tailscale funnel status --json` (`AllowFunnel: true`, config
   present), `ss -tln | grep <port>` (tailscaled listening on the tailnet
   IPs), `journalctl -u tailscaled --since -5m` (`serve-config` POST,
   `listening on`, `Hostinfo.IngressEnabled changed to true`).
4. Local proof only: `curl https://nixos-desktop.tail7d7a2.ts.net:8443/` →
   200 + valid cert. This proves the node side and nothing about the
   internet (MagicDNS resolves the name to the tailnet IP).
5. Don't reconfigure while the user's foreground command is live — its
   process owns the config; ask for Ctrl+C first.

## Debugging "not reachable" — procedure

Work top-down, stop at the first failing layer, and report the vantage
(authoritative vs DoH vs external) plus observation time for each verdict.

1. Config live? `tailscale funnel status --json` + process check — an exited
   foreground command leaves nothing configured. `AllowFunnel: false` means
   funnel is not enabled for the tailnet (admin console → DNS; the CLI asks
   for web approval on first enable).
2. Serving locally? Curl the MagicDNS name — expect 200 + valid cert.
   On-host tests pass even when the internet cannot reach the share; they
   never exonerate the DNS layer.
3. Public DNS — the layer that actually breaks. Query the four authoritative
   `ts.net` servers directly, plain dig, no `+cookie`:
   `dig +short A nixos-desktop.tail7d7a2.ts.net @ns1.dnsimple.com`
   (also ns2.dnsimple-edge.net, ns3.dnsimple.com, ns4.dnsimple-edge.org).
   They are ground truth: public resolvers hold negative caches after a bad
   window, and EDNS cookies can make authoritative replies falsely NXDOMAIN.
   Healthy = A records to Funnel ingress IPs (e.g. 209.177.x.x, TTL 300);
   first publication is documented as "up to ~10 minutes".
   - Persistent NXDOMAIN/NODATA at all four while a known-good funnel on
     another tailnet resolves ⇒ the failure is in Tailscale's control plane,
     not the local config — check the tailscale/tailscale issue tracker, say
     so plainly, and stop hunting for local fixes. (The same signature can
     mean funnel was disabled server-side for the tailnet — a
     console/support matter.)
4. External vantage. Only an off-host probe counts:
   `curl -sS https://r.jina.ai/https://<funnel-url>/` (a DNS failure reads
   as "could not be resolved"), or a phone on cellular. DNS-free serving
   check via a resolved ingress IP:
   `curl -k --resolve <name>:<port>:<ip> https://<name>:<port>/`.
5. Certs, rarely the culprit: curl's TLS verify result, and
   `https://crt.sh/?q=<fqdn>&output=json` for issuance history.
