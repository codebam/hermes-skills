---
name: steam-remote-play
description: "Use when Steam Remote Play shows wrong colours or faults."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [steam, remote-play, streaming, video, colour, gaming, debugging]
    related_skills: [viewport, systematic-debugging]
---

# Steam Remote Play from this desktop

## When to Use

- A streamed game looks wrong on the client (washed out, hue shift, gamma).
- Streaming is laggy, black, or unstable and the failing stage is unknown.
- Deciding which end (host capture/encode vs client decode) to change.

The host is a NixOS desktop running a Wayland compositor (Viewport or sway);
the usual client is a Steam Deck in SteamOS Game Mode, sometimes the Steam
Link app. Streaming faults are pipeline faults — pinpoint the stage before
changing anything.

## The pipeline, and what each test isolates

    game render → compositor → capture → RGB→YUV + colourspace tag
      → encode → network → client decode → client render / scaler

Partition by substitution, one variable per test:

| Test | If the fault persists, it is NOT in |
|---|---|
| Same stream under a second compositor (sway) | the compositor |
| Host hardware encoding off | the encoder hardware path |
| Same stream to a second client (Steam Link app) | capture, encode, or network |
| Client hardware decoding off | the client's hw-decode path |

The user can run all four cheaply; ask for the ones they have not done
rather than re-running a partition already established.

## Read the host streaming log first

`~/.steam/steam/logs/streaming_log.txt` (the same file appears under
`~/.local/share/Steam/logs/`) records the whole session. The lines that
name the stages:

- `>>> Capture method set to …` — capture + encoder pair
  ("Game Delayed OpenGL NV12 + VAAPI H264"), with `Created encoder
  VAAPI|X264 for codec 4|5` alongside (4 = H.264, 5 = HEVC).
- `>>> Capture colorspace set to …` — the tag stamped on the frames:
  `BT.709 full range`, `BT.601 limited range`, or `RGB`.
- `>>> Client video decoder set to …` and `CLIENT: Color matrix = …`,
  `CLIENT: Video range = …` — what the client says it will interpret.

Compare the capture-side tag against the client-side interpretation: a
disagreement there is the fault, and the log shows it without any
experiment. Grep keys: `Capture method`, `Capture colorspace`, `Color
matrix`, `Video range`.

## Pitfalls

- Game capture is an in-process GL/Vulkan hook ("Game … NV12"); those
  frames never traverse the compositor, so a compositor's colour code
  cannot be the cause for game content. On Wayland the desktop-capture
  fallback may log "Desktop capture unavailable, try running Steam with
  -pipewire" — harmless for game streaming.
- "Disabling host hardware encoding changed nothing" is EXPECTED when the
  fault is in the colourspace tag or conversion stage: that toggle swaps
  only the encoder (VAAPI→x264), while capture method and tag stay the
  same. Do not read it as exonerating capture or conversion.
- A washout that appears on one client but not another (Steam Link app
  fine, Deck wrong) is a client decode/render mismatch, not a stream
  defect — stop testing host-side stages.
- Washed-out with lifted blacks is the limited (16–235) vs full (0–255)
  range mismatch signature. Hue shifts point at the BT.601/BT.709 matrix
  instead; do not chase gamma for either.
- Client updates periodically regress colour-range negotiation between
  capture and decode. When the partition points at a host-tag /
  client-interpretation mismatch, test the current Steam BETA channel on
  both ends before devising workarounds — regressions here are commonly
  fixed in beta first.

## Fixes, in order

1. Beta channel both ends (see pitfall above) — minutes, and often the fix.
2. Client hardware decoding off (Steam Deck: Remote Play client settings);
   costs latency but removes the hw-decode interpretation path.
3. Host hardware encoding off (Steam → Settings → Remote Play → Advanced);
   only helps encoder-stage faults.
4. HEVC off on the client to force H.264 when the fault tracks codec 5.