'use strict';
/* Run the REAL game inside an instrumented nested compositor.
 * The nested instance = installed binary + tree shell + scrolling layout,
 * with ipc/xwm/apply debug logging, isolated XDG config/state. The game is
 * launched through the same Steam -> reaper -> runtime -> proton chain Steam
 * uses, with DISPLAY pointed at the nested Xwayland. Samples every 2s: the
 * game's X11 windows (geometry, _NET_WM_STATE), the nested log's fullscreen/
 * xwm/view lines, view.added events, screenshots. Auto-cleans. */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');

const viewportBin = '/nix/store/l58div4xgha74iw0kiivk9mp8nx7b241-viewport-cef-0.3.0/bin/viewport';
const shellDir = '/home/codebam/Documents/git/Viewport/data/shell';
const layout = 'scrolling';
const label = `vp-game-${process.pid}`;
const sock = `/tmp/${label}.sock`;
const logPath = `/tmp/${label}.log`;
const eventsPath = `/tmp/${label}-events.jsonl`;
const gameLogPath = `/tmp/${label}-game.log`;
const samplesPath = `/tmp/${label}-samples.log`;
const home = `/tmp/${label}-home`;
fs.mkdirSync(`${home}/viewport`, { recursive: true });
fs.writeFileSync(`${home}/viewport/config.json`, JSON.stringify({ layout }));
const logfd = fs.openSync(logPath, 'w');
const gamefd = fs.openSync(gameLogPath, 'w');

const children = [];
function reap() {
  for (const c of children.splice(0)) {
    try { process.kill(-c.pid, 'SIGTERM'); } catch {}
    try { c.kill('SIGTERM'); } catch {}
  }
}
process.on('exit', reap);

const env = { ...process.env, VIEWPORT_SHELL_URL: `file://${shellDir}/index.html`,
  VIEWPORT_LOG: 'info,viewport::ipc=debug,smithay::xwayland::xwm=debug,viewport::handlers::xwayland=debug,viewport::apply=debug',
  XDG_CONFIG_HOME: home, XDG_STATE_HOME: home };
delete env.VIEWPORT_SOCKET;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logtext = () => { try { return fs.readFileSync(logPath, 'utf8'); } catch { return ''; } };

async function waitLog(needle, what, ms = 45000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (logtext().includes(needle)) return;
    if (children[0] && children[0].exitCode !== null) throw new Error(`compositor exited before ${what}`);
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${what}`);
}

const XPROP = '/nix/store/y24jll2rxc2ahvkxnq4bvcdaypvdb8lr-xprop-1.2.8/bin/xprop';
const XWININFO = '/nix/store/rnk4qlqc05p0v42019vc408xc56jdsdx-xwininfo-1.1.6/bin/xwininfo';

const samples = fs.openSync(samplesPath, 'w');
const say = (s) => fs.writeSync(samples, s + '\n');

async function main() {
  const child = spawn(viewportBin, ['--socket', sock, '--layout', layout], { env, stdio: ['ignore', logfd, logfd] });
  children.push(child);
  await waitLog('shell is talking to us', 'the shell');
  await waitLog('Xwayland ready on :', 'Xwayland');
  await waitLog('first frame,', 'shell first frame');
  await sleep(800);

  const display = (logtext().match(/Xwayland ready on (:\d+)/) || [])[1];
  console.log('nested display:', display, '| log:', logPath);

  const events = fs.openSync(eventsPath, 'w');
  const sub = spawn(viewportBin, ['msg', '--socket', sock, '--timeout', '0', '-t', 'subscribe', 'view.added'],
    { env: process.env, stdio: ['ignore', events, events] });
  children.push(sub);
  await sleep(400);

  const run = (args, timeout = 5000) => {
    try {
      return execFileSync(args[0], args.slice(1),
        { env: { ...process.env, DISPLAY: display }, encoding: 'utf8', timeout });
    } catch (e) { return `(failed: ${String(e.stderr || e.message).slice(0, 160)})`; }
  };

  // The game, launched exactly as Steam does (command line from console_log).
  const genv = { ...process.env, DISPLAY: display,
    STEAM_COMPAT_CLIENT_INSTALL_PATH: '/home/codebam/.local/share/Steam',
    STEAM_COMPAT_DATA_PATH: '/home/codebam/ffxvi-nested-compat',
    STEAM_COMPAT_INSTALL_PATH: '/games/SteamLibrary/steamapps/common/FINAL FANTASY XVI',
    SteamAppId: '2515020', SteamGameId: '2515020', SteamOverlayGameId: '2515020',
    WINEDEBUG: '-all,+x11drv' };
  delete genv.WAYLAND_DISPLAY;
  delete genv.VIEWPORT_SOCKET;
  const game = spawn('/run/current-system/sw/bin/steam-run',
    ['/nix/store/9a536dxyj7ajmihaifr6nbml68s1fwpw-proton-cachyos/proton',
      'waitforexitandrun',
      '/games/SteamLibrary/steamapps/common/FINAL FANTASY XVI/ffxvi.exe',
      '/graphics', 'dx12'],
    { env: genv, cwd: '/games/SteamLibrary/steamapps/common/FINAL FANTASY XVI', detached: true, stdio: ['ignore', gamefd, gamefd] });
  game.on('error', (e) => { say(`# game spawn error: ${e.code} ${e.message}`); });
  children.push(game);
  say(`# game launched, pid ${game.pid}`);

  const seen = {};
  for (let t = 2; t <= 90; t += 2) {
    await sleep(2000);
    const tree = run([XWININFO, '-root', '-tree']);
    for (const line of tree.split('\n')) {
      if (!/0x[0-9a-f]+/.test(line)) continue;
      if (!/steam|wine|FANTASY|ffxvi|2515020|Square|Screen|Game|D3D|DX|EA /i.test(line)) continue;
      const id = (line.match(/^(0x[0-9a-f]+)/) || [])[1];
      if (!id) continue;
      const geo = (line.match(/\)\s+([0-9]+x[0-9]+[+-][0-9]+[+-][0-9]+)/) || [])[1] || '?';
      const state = run([XPROP, '-id', id, '_NET_WM_STATE'], 3000).trim();
      const val = `${geo} | ${state}`;
      if (seen[id] !== val) {
        seen[id] = val;
        say(`t=${t}s ${id} ${line.trim().slice(0, 180)}`);
        say(`     geo ${geo}`);
        say(`     state ${state}`);
      }
    }
    if (t % 20 === 0) { try { execFileSync('grim', [`/tmp/${label}-t${t}.png`], { timeout: 8000 }); } catch {} }
    if (t % 20 === 0) {
      const interesting = logtext().split('\n')
        .filter((l) => /fullscreen|Fullscreen|FULLSCREEN|_NET_WM_STATE|xwm|X11:/.test(l));
      if (interesting.length) say(`# log@${t}s (last fullscreen/xwm lines):\n${interesting.slice(-10).map((l) => '    ' + l.trim().slice(0, 260)).join('\n')}`);
      try { say(`# game log@${t}s tail:\n    ` + fs.readFileSync(gameLogPath, 'utf8').trim().split('\n').slice(-6).join('\n    ').slice(0, 900)); } catch {}
    }
  }

  say('\n# === view.added events ===');
  try { say(fs.readFileSync(eventsPath, 'utf8')); } catch {}
  say('\n# === all from-shell ViewLayout lines ===');
  for (const line of logtext().split('\n')) {
    if (/from \d+: .*view\.layout/i.test(line)) say('    ' + line.trim().slice(0, 420));
  }
  say('\n# === every fullscreen/xwm/state line in the nested log ===');
  for (const line of logtext().split('\n')) {
    if (/fullscreen|Fullscreen|FULLSCREEN|_NET_WM_STATE|xwm: .*X11:/.test(line)) say('    ' + line.trim().slice(0, 420));
  }
  say('\n# === game stderr: window/fullscreen-ish lines ===');
  try {
    const gl = fs.readFileSync(gameLogPath, 'utf8');
    for (const line of gl.split('\n')) {
      if (/fullscreen|Fullscreen|SetWindowPos|Changing |window|mode/i.test(line) && !/trace:x11drv:(GetWindow|Enum)/.test(line)) {
        say('    ' + line.slice(0, 260));
      }
    }
  } catch {}
  console.log('samples:', samplesPath, '| game log:', gameLogPath, '| events:', eventsPath);
}

main().then(() => { reap(); setTimeout(() => process.exit(0), 800); })
  .catch((e) => { console.error('FAIL:', e.message); console.log(logtext().slice(-3000)); reap(); setTimeout(() => process.exit(1), 800); });
