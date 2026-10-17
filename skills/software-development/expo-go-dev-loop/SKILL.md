---
name: expo-go-dev-loop
description: Use when developing an Expo Go app against a phone.
version: 1.0.0
author: Hermes Agent
license: MIT
metadata:
  hermes:
    tags: [expo, react-native, mobile, android, tailscale, e2e]
    related_skills: [sops-v3-decrypt]
---

# Expo Go dev loop (this host)

Running, connecting and verifying stock-Expo-Go React Native apps from this
machine. The rules are ordered by when they bite.

## When to Use

- Starting or debugging an Expo dev server for a phone running Expo Go.
- Verifying an Expo app without a device: bundle exports, dev-bundle fetch check,
  headless UI E2E.
- Any Expo/RN dependency, SDK-version or phone-connectivity question on this host.

## Connect the phone — the plain-LAN path can never work here

- The desktop firewall is deliberately narrow: `networking.firewall.allowedTCPPorts = [];`
  and only trusted interfaces (`tailscale0` & co.) pass it. A phone on Wi-Fi can
  NOT reach `exp://192.168.x.x:PORT` — stop debugging the phone and switch rails.
- The phone (`pixel-10a`) is on the tailnet. Advertise the tailnet address so
  the QR code encodes it:

  ```sh
  EXPO_PACKAGER_HOSTNAME=100.101.46.50 npx expo start --port 8082
  ```

  Or leave any running server as-is and use Expo Go's "Enter URL manually":
  `exp://100.101.46.50:8082` — MagicDNS works too:
  `exp://nixos-desktop.tail7d7a2.ts.net:8082`.
- Mechanism (why no firewall change is needed): the dev server reflects the
  *requesting* host in the manifest (`hostUri`, `launchAsset`), so manifest,
  JS bundle and hot reload all ride `tailscale0`.
- Verify the rails from the host shell before handing over:
  `curl -s http://100.101.46.50:8082/status` → `packager-status:running`, and
  `curl -s -H "expo-platform: android" http://100.101.46.50:8082/` → manifest
  whose `hostUri`/`launchAsset` name the tailnet IP.

## Always pass --port explicitly

- Port 8081 is occupied by SearXNG on localhost. Interactively Expo asks
  "Use port 8082 instead?"; in a non-TTY start (background/automation) it
  prints "Skipping dev server" and exits instead of prompting. Pass
  `--port <n>` in every automated invocation and keep the number stable across
  restarts so the QR/URL you handed out stays valid.
- Startup message `React Native DevTools ... libglib-2.0.so.0` is cosmetic
  (the optional debugger shell); bundling and the app are unaffected.

## Verify without the phone

- Production bundle sanity: `CI=1 npx expo export --platform android --output-dir dist`.
- Prove the dev bundle compiles over the same rails the phone will use:
  `curl -s -o /dev/null -w '%{http_code}' \
  "http://100.101.46.50:<port>/index.bundle?platform=android&dev=true&hot=false"` → 200, multi-MB.
- Pure-JS modules (crypto/protocol code): unit-test with vitest under plain Node
  and assert byte-level parity against ground-truth tools (not snapshots).
  For Expo-specific crypto patterns — randomness polyfill, TextEncoder/TextDecoder
  support per Hermes version — see the `sops-v3-decrypt` skill.
- Full UI E2E with no device: web export + headless Chromium via puppeteer-core;
  recipe in `references/headless-e2e.md`.

## Dependency discipline

- Expo/RN packages: install only via `npx expo install` (SDK-pinned).
- expo-router SDK 56+ vendors react-navigation: never add or import external
  `@react-navigation/*` packages in app code — Metro hard-fails with "expo-router
  is no longer compatible with react-navigation" and refuses to serve the bundle
  (env var EXPO_ROUTER_DISABLE_RN_NAVIGATION_CHECK=1 disables the check, but the
  supported fix is to import from expo-router's own entry points:
  `ThemeProvider`/`DarkTheme`/`useTheme` are re-exported from `expo-router`;
  JS stack/tabs equivalents live under `expo-router/js-*`).
- RN-web: `npx expo install react-dom react-native-web`; version fights after
  hand-editing package.json are resolved by re-pinning through expo install.
- Native-only modules on web are empty shims (`expo-secure-store`'s web build is
  `export default {}`). Give storage layers an in-memory fallback so the web
  preview stays testable; native behavior stays untouched.
- Check installed API surfaces (`node_modules/<pkg>/**/*.d.ts`) before relying
  on remembered APIs — SDK-57-era expo-file-system uses File/Directory/Paths
  classes, for instance.

## Web export notes

- `CI=1 npx expo export --platform web --output-dir dist-web` yields a static
  bundle; client-side routing only — don't reload/deep-link routes, the static
  server has no SPA fallback.
