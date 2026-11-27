---
name: godot-mcp-project
description: Use when building a Godot 4 game with an MCP server.
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [godot, mcp, gdscript, nix, game-dev]
    related_skills: [declarative-hermes-config, nixos-mcp-server-wiring]
---

# Godot 4 project + Coding-Solo MCP, project-local

Worked example: `~/Documents/git/bloodtide` (2026-10-26). A Godot game whose
whole toolchain lives in a project flake, with
[Coding-Solo/godot-mcp](https://github.com/Coding-Solo/godot-mcp) as the MCP
server. Read the repo before copying shapes; the comments carry the why.

## When to use

- Standing up a Godot 4 project an agent is expected to build and verify.
- Wiring `godot-mcp` without touching the host's NixOS/Hermes configuration.
- Debugging "the MCP server says no active Godot process" or "Identifier not
  found: Game" in a headless run.

## Order of work

1. **Prove the toolchain, then the MCP, then build.** When the user names an MCP
   server, wiring and demonstrating it is part of the request, not a chore for
   after the game exists. Get to `node tools/mcp.mjs list` returning the tool
   list, then one `run_project` → `get_debug_output` → `stop_project` sequence
   against the real project, and only then start writing game code. Building
   first and mentioning MCP later reads as ignoring the instruction.
2. **Use the server the user named**, even when another one looks stronger on
   paper (more tools, in-editor transport, nicer docs). Their pick is the
   requirement; evaluating alternatives is not what was asked for.
3. **Keep the toolchain project-local unless told otherwise.** A project flake
   (`nix develop`) beats adding the engine to the host's system configuration;
   it also keeps the engine version travelling with the game. Ask before
   touching a declarative host config.

## Shape that works

1. **Flake, not host config.** `flake.nix` with `nixpkgs` only, devShell
   providing `godot_4`, `gdtoolkit_4`, `nodejs_22`, and `GODOT_PATH` set to
   `${pkgs.godot_4}/bin/godot`. The server resolves `GODOT_PATH` first and
   otherwise falls back to `/usr/bin/godot`, which on NixOS never exists.
2. **Pin the server, commit the lockfile.** `.tooling/package.json` with an
   exact `@coding-solo/godot-mcp` version and `.tooling/package-lock.json`
   committed; gitignore only `.tooling/node_modules/`. Install with
   `npm --prefix .tooling ci`. Do not `npx` it: an unpinned npx resolves
   whatever npm serves that day, and the resolved path is what a client config
   has to name.
3. **Client script.** `tools/mcp.mjs` (~150 lines, no deps) spawns
   `node <repo>/.tooling/node_modules/@coding-solo/godot-mcp/build/index.js`,
   does `initialize` → `notifications/initialized` → `tools/list`/`tools/call`
   over **newline-delimited JSON-RPC** (no Content-Length headers), prints
   `result.content[].text`, and exits non-zero on `isError`. It is the same
   server a harness would spawn, so results are identical.

## Input map: one action, both devices

`project.godot`'s `[input]` section is the whole binding layer, and every
gameplay action carries a keyboard entry *and* a pad entry in the same action:
movement on the left stick, look on the right, `JOY_AXIS_TRIGGER_RIGHT` for
fire, face buttons for jump/reload, `JOY_BUTTON_START` for restart. Standard
mapping covers Xbox/PlayStation/Switch pads alike — no per-device code, no
`SDL_GAMECONTROLLERCONFIG`.

- A stick has no events to wait for, so poll it every tick
  (`Input.get_vector(...)` in `_physics_process`) and feed the same pitch the
  mouse writes from `_unhandled_input`. Mouse stays event-driven; only the
  stick needs sampling.
- Verify with the **event kinds**, not the count. A count of `1` passes with the
  keyboard binding alone while the pad is silently missing. Print
  `event.get_class()` per action and require `Key, JoypadMotion` or
  `Key, JoypadButton` on every gameplay action.
- Godot rewrites `[input]` into its verbose `Object(InputEventKey, ...)` form on
  first save. Write it in that shape (or edit through the editor) rather than
  a compact form you expect it to preserve.

## The stateful-tool trap

The server keeps the spawned Godot process in memory. A one-shot client that
spawns a fresh server per call therefore gets "No active Godot process" from
`get_debug_output` right after `run_project` reported success — the engine
child died with the previous server. Either run a sequence against ONE process
(`tools/mcp.mjs seq '[["run_project",{...}],["__wait",4000],["get_debug_output"],["stop_project"]]'`)
or hold the server open. `launch_editor`/`run_project` open real windows; they
are not headless tools.

## Godot pitfalls that cost the most cycles

- **`--script` compiles before autoloads exist.** A file run with
  `godot --headless --script foo.gd` cannot reference an autoload by name
  (`Identifier not found: Game`), and every scene script it loads fails the
  same way. Put assertions in a **scene** (`tools/smoke.tscn` whose root
  instantiates the real main scene) and run
  `godot --headless --path . tools/smoke.tscn`. That path registers autoloads
  normally, so the same code compiles.
- **`SceneTree._initialize()` is not dispatched to a GDScript subclass.** Use
  `func _init() -> void: _run.call_deferred()` for a custom `SceneTree`
  script; `_init()` alone runs before `root` is usable.
- **gdlint does not resolve identifiers.** A script that fails to compile
  still passes gdlint and still loads as a class; calls into it then fail at
  runtime as `Nonexistent function 'x' in base 'GDScript'`, aborting the
  caller halfway (damage applied, body never freed). Treat any such error as
  a compile error in the callee and read its file end to end. Static helper
  classes (`class_name Fx` + `static func`) must define every local inside
  each function — a variable introduced in one static func is not visible in
  another.
- **Headless cannot render.** `--headless` runs logic and physics only, so
  screenshots come back blank or fail. Capture frames from a scene run with a
  real display driver (`godot --path . tools/shot.tscn`) that awaits
  `RenderingServer.frame_post_draw` before
  `get_viewport().get_texture().get_image().save_png(path)`. On a Wayland host
  the session socket (`WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR`) must be exported to
  the process.
- **HUD alive but the world missing is a rendering path, not a logic bug.** If
  the clock, kills and ammo advance while the canvas shows only background, the
  3D pass is dropping instances — on web that is the no-thread culled-instance
  limit or Apple's ANGLE-Metal shadows/MSAA, and both are covered in
  `references/web-export-hosting.md`. Do not go hunting for a scene-tree or
  camera bug first; check the mesh count and the GL backend.
- **Never capture the mouse on launch.** An FPS that sets
  `Input.mouse_mode = CAPTURED` in `_ready` hijacks the desktop the moment any
  agent runs it. Gate capture behind the first left click and release it on
  `ui_cancel`. On the web the capture must happen *inside a user gesture* —
  browsers ignore it otherwise — so put it in a `start_run()` that the PLAY
  button calls and leave `_ready` with the cursor free.
- **Kill processes by exact pattern.** `pkill -f godot` matches the shell
  command line that contains the word and kills the agent's own session.
- **A new `class_name` is invisible until the project is reimported.**
  `Could not find type "X" in the current scope` after adding `class_name X`
  means `.godot/global_script_class_cache.cfg` is stale, not that the script is
  wrong. Run `godot --headless --path . --import` once; it rewrites the cache.
  A fresh clone has no cache at all, so `--import` is the first command after
  `nix develop` (or open the editor once) before trusting any headless run.
- **A paused tree hangs a headless probe.** Level-up and death screens pause the
  SceneTree and await a UI choice, so a bot or probe loop waiting on
  `physics_frame` stalls forever while the run clock stops. Any long-running
  probe must stand in for the player: on `get_tree().paused` with the choice
  overlay visible, emit the choice signal, then continue the loop.
- **View-space effects must not start at the camera.** A tracer or muzzle mesh
  whose near end sits inside the near plane renders as a screen-filling wedge
  rather than a line — push its origin about a metre forward. Related: an
  auto-aim that reaches 360 degrees will draw beams straight across the view,
  so gate the *visual* by a forward cone while leaving *targeting* unrestricted.
- **A modal that opens while a button is held will eat a misclick.** Any
  choice UI that can appear mid-action — a level-up hand during full-auto fire
  — must start inert: create its buttons `disabled`, arm them after a delay
  (~1.5 s), and gate the keyboard path and the handler on the same flag. The
  greying is the honest cue that it is not live yet. The click that opened the
  modal is still in flight; spending a choice on a mispick is worse than the
  wait.
- **The patch tool's fuzzy matching will rewrite an identifier you just
  renamed.** After a rename, a patch whose `old_string` still carries the old
  name can match the new text and write the old one back — silently, reporting
  success. Grep or read the exact current line before patching a symbol you
  renamed earlier in the session, and run the parser after a batch of edits:
  gdlint and `--import` catch a stale symbol immediately, and nothing else
  will.

## Verification ladder

```sh
godot --headless --path . --script tools/check_project.gd   # project.godot, input map, layers
godot --headless --path . tools/smoke.tscn                  # gameplay assertions, exit code
gdlint scripts tools                                        # style only, not semantics
godot --path . tools/shot.tscn -- --shot /tmp/x.png         # 3 rendered frames to eyeball
node tools/mcp.mjs list                                     # server up, tools registered
godot --headless --path . tools/difficulty.tscn             # bot run: prints the difficulty curve
```

The smoke scene should assert behaviour, not loading: bodies spawned, a
weapon kill, a pickup dropped, the level-up pause applying its multiplier,
and the death overlay. That is what catches the static-helper compile break
above.

**Rendered frames are part of the gate, not a nicety.** The defects this class
of work produces are invisible to every headless assertion and obvious in one
frame: a tracer whose near end sits in the camera, emissive materials blown out
into featureless blobs by bloom, a damage overlay so strong it covers the fight
(cap a vignette near 0.45 alpha — under steady damage anything higher is most
of what you can see), HUD text laid across another panel, a body capsule inside
the camera.
Load the frame with vision and look at it after any change to lighting,
materials, HUD layout or weapon visuals — then fix what it shows.

Three topics have their own notes, all distilled from a full build:
`references/infinite-arena.md` (streaming an unbounded playfield without seams),
`references/difficulty-tuning.md` (why a survivors-like curve stalls, and the
levers that actually move it), and `references/web-export-hosting.md` (WASM
build, the 25 MiB wall, R2 + Pages split, verifying a deployment in a real
browser over CDP, and what a HUD-only canvas means).

## Handing it to a harness

The server is stdio-only, so native tools need a config entry:

```json
{"mcpServers":{"godot":{"command":"node","args":["<repo>/.tooling/node_modules/@coding-solo/godot-mcp/build/index.js"],"env":{"GODOT_PATH":"<store path>/bin/godot"}}}}
```

On this host that is a `home/hermes.nix` row (see
`nixos-mcp-server-wiring`), which needs a switch and an app relaunch before
`mcp__godot__*` appears. Until then `tools/mcp.mjs` gives the same tools from
a shell.
