# Headless Viewport, driver-verified recipe (no GPU session needed)

## Headless instance + screenshots

1. Build in the devshell: `nix develop .#rust -c cargo build -p viewport`.
2. Start a throwaway instance under a PRIVATE runtime dir (e.g.
   `/tmp/vp-smoke`): `XDG_RUNTIME_DIR=/tmp/vp-smoke target/debug/viewport
   --headless -c config.json` — a minimal config (sized 1920x1080 in the
   smoke script's config). The control socket lands in the runtime dir;
   its exact name is in the startup log (`viewport-wayland-1.sock`).
3. Drive it through the trusted binary itself:
   `target/debug/viewport msg --socket <path> -t input.pointer --x 400 --y 300`
   (buttons as numbers, `input.scroll --dx 0 --dy -2`, …).
4. Screenshot with grim (Viewport speaks zwlr-screencopy). The needed mesa
   is the DEVSHELL's — derive it from the devshell's own `LD_LIBRARY_PATH`
   (`nix develop .#rust -c printenv LD_LIBRARY_PATH`, grep `mesa-[0-9.]+/lib$`);
   a `nixpkgs#mesa` eval resolves a DIFFERENT mesa and fails. Then:

   ```
   __EGL_VENDOR_LIBRARY_FILENAMES=<mesa>/share/glvnd/egl_vendor.d/50_mesa.json \
   LIBGL_ALWAYS_SOFTWARE=1 VIEWPORT_RENDERER=gles grim <out.png>
   ```

   Point grim at the instance's Wayland display (the smoke script shows the
   exact env).
5. Kill the instance between runs; leave no stray compositors.

## A fresh build that dies at load is the env, not the build

The invoking shell's `LD_LIBRARY_PATH` can mix two nixpkgs closures and a
freshly built binary then fails on a missing glib/GLib — which reads like
a stale target dir. Diagnose with `env -u LD_LIBRARY_PATH ldd <bin>`
(clean there proves the env; a plain `ldd` shows the mix), and prevent it
by invoking the devshell and every built binary as
`env -u LD_LIBRARY_PATH …`.

## Automation

`~/Documents/git/dsh-tool-viewport/scripts/headless-smoke.sh` automates the
whole battery (throwaway instance, move/click/scroll/type/chord, capture,
cleanup) and `scripts/smoke-e2e.mjs` the plugin-harness path — reuse them
instead of hand-rolling. Run with `TMPDIR=/tmp`.

## Integration suite

Derive the EGL env mechanically and PROVE it landed before running — a
worked invocation:

```
env -u LD_LIBRARY_PATH nix develop .#rust --command bash -c '
export TMPDIR=/tmp
mesa=$(printenv LD_LIBRARY_PATH | tr ":" "\n" | grep -E "[/-]mesa-[0-9.]+/lib$" | head -1)
export __EGL_VENDOR_LIBRARY_FILENAMES="${mesa%/lib}/share/glvnd/egl_vendor.d/50_mesa.json"
export LIBGL_ALWAYS_SOFTWARE=1 VIEWPORT_RENDERER=gles
test -f "$__EGL_VENDOR_LIBRARY_FILENAMES" || { echo "no mesa vendor file"; exit 1; }
bash scripts/integration.sh target/debug/viewport'
```

The `test -f` is load-bearing: an empty derivation prints
`EGL vendor: /share/glvnd/…` and the suite runs normally but reds the whole
capture family (plus `session-lock-crash`) at "a frame arrives" — the exact
signature of a missing EGL env. Store paths read `-mesa-<ver>/lib`, so a
`/mesa-…/lib$` match finds nothing and fails silently. A `nixpkgs#mesa` eval
resolves a DIFFERENT mesa and fails; only the devshell's own
`LD_LIBRARY_PATH` names the right one.

More generally, never resolve a Nix path from INSIDE `nix develop` and trust
the variable. The devshell pins the nixpkgs registry, so an attr newer than
that pin is simply absent — `nix build nixpkgs#X` returns empty under
`2>/dev/null`, the var fills with `""`, and every later step fails like a
missing library instead of a missing attr. Resolve OUTSIDE first
(`nix build --print-out-paths nixpkgs#…`) and pass the literal
`/nix/store/…` paths into the devshell command as env vars. When a harness
must use the game's OWN `libSDL2`, link the runtime tree's copy (Steam:
`~/.local/share/Steam/steamrt64/pv-runtime/…/lib/x86_64-linux-gnu/libSDL2-2.0.so.0.*`)
and put its `libSDL3.so.0` on `LD_LIBRARY_PATH` beside it — nixpkgs' `SDL2`
is a compat shim whose `lib`/`dev`/`sdl3.lib` outputs split across
derivations, and a missing SDL3 soname aborts the client at spawn.

`TMPDIR=/tmp` is not optional: long scratch TMPDIRs overflow `SUN_LEN`
(107 bytes) and the socket-based tests fail for the environment, not the
tree. Known sandboxed-context failures that fail identically on base:
`screencast-restore` (PipeWire daemon cannot start when its LADSPA plugin
paths are missing) and `session-lock-builtin` (a log check).
