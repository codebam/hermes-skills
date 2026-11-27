# Shipping a Godot 4 web export to Cloudflare

End-to-end recipe from a working build: WASM on R2, the shell on Pages.

## Build

- The devShell needs `godot_4-export-templates-bin` **and** a symlink to where the
  engine looks: `$XDG_DATA_HOME/godot/export_templates/<version>/`, where
  `<version>` uses dots (`4.7.2.stable`, not `4.7.2-stable`). The store path
  already ends in that name. Create the link in `shellHook` only when the target
  is absent, so a hand-installed set is never shadowed.
- `export_presets.cfg`: `platform="Web"`, `export_filter="all_resources"`,
  `exclude_filter="tools/*, addons/*"`, `script_export_mode=2`, and
  `variant/thread_support=false` — a threaded build needs COOP/COEP headers from
  the host, single-threaded runs anywhere.
- `godot --headless --path . --export-release "Web" build/web/index.html`
- Set `display/window/stretch/aspect="expand"` in `project.godot`: a browser
  window is whatever shape the screen is, and the default `keep` letterboxes it.

## The size wall (this decides the architecture)

- The 4.7 release wasm is ~38 MB. Cloudflare **Pages** and **Workers static
  assets** both reject any single file over 25 MiB.
- Do **not** gzip it onto Pages. Cloudflare strips `Content-Encoding` set via
  `_headers` *and* via a Pages Function, so the browser receives gzip bytes
  labelled `application/wasm` and `WebAssembly.instantiateStreaming` dies with
  `expected magic word 00 61 73 6d, found 1f 8b`. A `curl` without
  `Accept-Encoding` shows the header missing; one that sends
  `Accept-Encoding: gzip` shows it present — neither proves the browser works.
- Working split: wasm, pck and both `index.audio*.worklet.js` on R2; HTML, JS
  and icons on Pages.

## R2

```sh
wrangler r2 bucket create <bucket>
wrangler r2 bucket dev-url enable <bucket>          # prints https://pub-<hash>.r2.dev
wrangler r2 object put <bucket>/index.wasm --file=build/web/index.wasm \
  --content-type=application/wasm --remote
wrangler r2 bucket cors set <bucket> --file=cors.json -y
```

- **`--remote` is not optional.** Without it wrangler writes to a local simulated
  bucket and still prints "Upload complete" — the public URL then 404s and the
  upload looks successful.
- `cors set` *rejects* `--remote` (it prints the help text instead of erroring
  clearly). Omit the flag there and verify instead:
  `curl -H "Origin: https://<pages-host>" -D - <r2-url>/index.wasm` must show
  `Access-Control-Allow-Origin: *`. Without CORS the cross-origin wasm fetch
  fails in the browser with no useful console message.
- Rule used: `{"rules":[{"allowed":{"origins":["*"],"methods":["GET","HEAD"]},
  "exposeHeaders":["ETag","Content-Length","Content-Type"],"maxAgeSeconds":3600}]}`

## Pointing the loader at R2

The shell resolves the engine, the pack and both audio worklets from
`GODOT_CONFIG.executable`, so one rewrite moves all four:

```sh
sed -i "s|\"executable\":\"index\"|\"executable\":\"https://pub-….r2.dev/index\"|" \
  build/web/index.html
```

Miss the worklets and the boot aborts with 404s on `index.audio.worklet.js`
*after* the engine has already compiled — which reads like a code error and is
not one.

## Pages

```sh
wrangler pages project create <project> --production-branch=main
wrangler pages deploy build/pages --project-name=<project> --branch=main --commit-dirty=true
```

Stage the Pages side (`build/pages` = the export minus wasm/pck) instead of
deleting from the export: the build output is the source of truth and a second
`deploy` run must not find its inputs gone.

## D1, for a leaderboard or any small server-side state

```sh
wrangler d1 create <db>                                    # prints database_id
wrangler d1 execute <db> --remote --file=schema.sql
wrangler d1 execute <db> --remote --command="SELECT * FROM scores" --json
```

- `--remote` again: without it you are writing to a local simulated database and
  the deployed Worker sees an empty table. Same trap as the R2 upload, same
  silent success.
- The default output is a truncated JSON blob that hides the rows; add `--json`
  and parse it, or you will be reading `"changes": 0` and guessing.
- Bind it in the Worker's `wrangler.jsonc` under `d1_databases` and import the
  same data file the client uses (`import names from "../../data/names.json"`).
  Validating a submitted value against the client's own closed list, server-side,
  from one shared file is what stops the UI and the API disagreeing about what
  is legal — a UI-only restriction is a suggestion.

## Auth

wrangler prefers `CLOUDFLARE_API_TOKEN` when it is exported. A token scoped for
Workers 403s on Pages and R2 (`Authentication error`), which looks like a
missing product rather than a narrow credential:

```sh
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_API_KEY npx --yes wrangler@4 whoami
```

falls back to the OAuth login in `~/.config/.wrangler` and prints the scopes.
Check both modes before blaming the command.

## Verify the deployment in a real browser

- `tools/webcheck.mjs` (no deps; Node 22 has a global `WebSocket`) attaches to a
  headless Chromium on `:9222` over CDP, navigates, collects
  `Runtime.exceptionThrown` / `Log.entryAdded`, evaluates the DOM, and writes a
  `Page.captureScreenshot`. Optional click coordinates let it press PLAY and
  confirm the game actually starts, not just that the page loads.
- `chromium --headless --screenshot --virtual-time-budget=…` cannot verify this:
  virtual time does not advance the WASM fetch and compile, so every run
  captures the Godot splash no matter how large the budget.
- Good output looks like `Godot Engine v4.7.2 … OpenGL API OpenGL ES 3.0
  (WebGL 2.0 …) - Compatibility`, zero exceptions, canvas matching the window.
- The web build runs the **Compatibility** renderer (WebGL2), not Forward+: no
  glow, no SSAO, so emissive materials read flat. That is a different look, not
  a regression to chase.

## When the HUD draws but the world does not

Symptom: the page is running — clock, kills and ammo all advance — and the
canvas shows only the sky/fog colour behind the HUD. That is a rendering-path
failure, not a logic one, and a single-threaded export has two known causes.

**1. Threaded culling in a no-thread build.** With
`variant/thread_support=false` the engine still takes the threaded culler, and
once the scene passes
`rendering/limits/spatial_indexer/threaded_cull_minimum_instances` (default
1000) every 3D instance stops drawing: background only, no console errors, game
still running, and freeing nodes brings it back. Set that project setting well
above the peak instance count. Count before assuming you are near it — count
during play, not at load, because a horde game adds bodies and pickups as it
goes:

```gdscript
func _count(node: Node) -> int:
	var total := 1 if node is MeshInstance3D else 0
	for child in node.get_children():
		total += _count(child)
	return total
```

**2. Apple's WebGL (ANGLE-Metal).** Every macOS browser translates WebGL
through ANGLE's Metal backend, which has broken directional shadow sampling
(`textureProj`) and multisample resolve. On the Compatibility renderer a failed
path takes the whole 3D pass with it instead of degrading. Turn shadows and
MSAA off when the backend is Metal and leave them on everywhere else — losing
shadows beats losing the scene, and the branch is one `if`.

**`RenderingServer.get_video_adapter_name()` cannot identify the backend in a
browser.** It returns the sanitised `WebKit WebGL` on every browser, so a
`contains("metal")` test silently never fires. Probe through JavaScript for the
unmasked renderer:

```gdscript
static func renderer() -> String:
	return str(JavaScriptBridge.eval("""(() => {
		const c = document.querySelector("canvas");
		const gl = c && (c.getContext("webgl2") || c.getContext("webgl"));
		if (!gl) return "no webgl2";
		const i = gl.getExtension("WEBGL_debug_renderer_info");
		return i ? gl.getParameter(i.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
	})()""", true))
```

- **Reuse Godot's own canvas and cache the result.** `getContext` on a canvas
  that already has a context returns it; a *fresh* canvas allocates another.
  Doing that on a timer burns the browser's context budget, the oldest context
  (Godot's) gets dropped, and the page freezes hard enough that CDP
  `Runtime.evaluate` calls never return — which reads as a hung browser, not a
  bug in your probe. Probe once into a static var.
- Gate on `OS.has_feature("web")`; natively the class exists but the call is
  meaningless.

## Verifying a rendering bug you cannot reproduce

- Run the browser check on **two** backends: `--enable-unsafe-swiftshader` and
  `--use-gl=angle --use-angle=vulkan`. SwiftShader is permissive; ANGLE is the
  strict GLSL ES front-end macOS uses, so a shader that only fails on ANGLE
  fails in the second run and passes in the first. Read
  `WEBGL_debug_renderer_info` to confirm which one you actually got before
  trusting a green result.
- Ship a diagnostic switch instead of guessing: `?debug=1` printing the backend
  string, the player's height, the live mesh count and fps in the HUD. Those
  four separate "meshes are not drawing" from "the camera left the world"
  without devtools, and a screenshot from the affected machine then answers it
  by itself.
- A machine you cannot reach is a reason to instrument, not to guess twice.
  Each blind workaround shipped for an unreproduced bug costs the user a retest.

## Pointer lock

Browsers only grant pointer lock from a user gesture, so capture the mouse in
`start_run()` (what the PLAY button calls) rather than in `_ready`. The click
that starts the run is the gesture; anything earlier is silently ignored.
