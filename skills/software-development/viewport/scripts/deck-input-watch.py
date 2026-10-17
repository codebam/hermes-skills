#!/usr/bin/env python3
"""All-device EV_KEY watcher for the Deck (validated on nixos-steamdeck).

Deploy as /tmp/vpinput/watch.py and run:
  systemd-run --user --unit=vpinput-watch python3 /tmp/vpinput/watch.py

Opens every /dev/input/event* it has ACL for (2 s rescan; hotplug devices
show up as "opened" lines), logs EV_KEY records to /tmp/vpinput/watch.log:
  <t> eventN KEYNAME DOWN|UP (devname)
Validate end-to-end with a 0x28de-vendored uinput device kept alive past
one scan interval before trusting a silent log.
"""
import os, glob, select, struct, time, operator
LOGPATH = "/tmp/vpinput/watch.log"
OUT = open(LOGPATH, "a", buffering=1)
def log(s): OUT.write(s + "\n")
NAMES = {1:"ESC",2:"1",3:"2",4:"3",5:"4",6:"5",7:"6",8:"7",9:"8",10:"9",11:"0",14:"BACKSPACE",15:"TAB",16:"Q",17:"W",18:"E",19:"R",20:"T",21:"Y",22:"U",23:"I",24:"O",25:"P",28:"ENTER",29:"LEFT_CTRL",30:"A",31:"S",32:"D",33:"F",34:"G",35:"H",36:"J",37:"K",38:"L",42:"LEFT_SHIFT",43:"BACKSLASH",44:"Z",45:"X",46:"C",47:"V",48:"B",49:"N",50:"M",54:"RIGHT_SHIFT",55:"KP*",56:"LEFT_ALT",57:"SPACE",58:"CAPS",59:"F1",60:"F2",61:"F3",62:"F4",63:"F5",64:"F6",65:"F7",66:"F8",67:"F9",68:"F10",87:"F11",88:"F12",97:"RIGHT_CTRL",98:"KP/",100:"RIGHT_ALT",103:"UP",105:"LEFT",106:"RIGHT",108:"DOWN",113:"MUTE",114:"VOL-DOWN",115:"VOL-UP",125:"LEFT_META",126:"RIGHT_META",127:"MENU",128:"STOP",158:"BACK",159:"FORWARD",163:"NEXT",164:"PLAY",165:"PREV",183:"F13",194:"F24"}
def keyname(c): return NAMES.get(c, f"key{c}")
EVMASK_ERR = select.POLLHUP | select.POLLERR | select.POLLNVAL
_namecache = {}
def devname(path):
    if path in _namecache: return _namecache[path]
    base = os.path.basename(path)
    try:
        with open(f"/sys/class/input/{base}/device/name") as f:
            n = f.read().strip()
    except OSError:
        n = "?"
    _namecache[path] = n
    return n
start = time.time()
fds = {}
poller = select.poll()
def scan():
    for path in sorted(glob.glob("/dev/input/event*")):
        if path in fds: continue
        try:
            fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
        except OSError as e:
            log(f"# {time.time()-start:9.2f} open-FAIL {path} ({devname(path)}): {e}")
            continue
        fds[path] = fd
        poller.register(fd, select.POLLIN)
        log(f"# {time.time()-start:9.2f} opened {path} ({devname(path)})")
log(f"# watcher (re)start {time.ctime()} pid={os.getpid()}")
last_scan = 0.0
while True:
    now = time.time()
    if now - last_scan > 2:
        scan(); last_scan = now
    for fd, evmask in poller.poll(1000):
        path = None
        for p, f in fds.items():
            if f == fd: path = p; break
        if path is None: continue
        if operator.and_(evmask, EVMASK_ERR):
            poller.unregister(fd); os.close(fd); del fds[path]
            log(f"# {time.time()-start:9.2f} closed {path}")
            continue
        try:
            data = os.read(fd, 24*256)
        except OSError:
            continue
        for i in range(0, len(data) - len(data) % 24, 24):
            sec, usec, typ, code, val = struct.unpack('<qqHHi', data[i:i+24])
            if typ == 1:
                t = sec + usec/1e6 - start
                log(f"{time.time()-start:9.3f} [{t:9.3f}] {os.path.basename(path)} {keyname(code):12s} {'DOWN' if val else 'UP'}  ({devname(path)})")
