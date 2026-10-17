---
name: crimson-desert-save
description: Use when reading Crimson Desert saves for progress advice.
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [Gaming, Save-Files, Crimson-Desert, Steam, Proton]
---

# Crimson Desert (Enhanced) save reading

Answer progress questions ("where am I", "what should I do next") from the user's real save file — never from memory of the game. The save lives under a Steam Proton prefix on this host and decrypts with a public tool (static key derivation; no game files needed).

## When to Use

- "What should I do next" / "Where am I" / "Am I missing content" in Crimson Desert (Enhanced)
- Reading, decrypting, or diffing the saves on this host (e.g. a progress check after the user plays)
- Any question whose ground truth lives in the save file

## Locate the saves

- Steam app: **3321460** ("Crimson Desert Enhanced"), library at `/games/SteamLibrary`.
- Save root: `/games/SteamLibrary/steamapps/compatdata/3321460/pfx/drive_c/users/steamuser/AppData/Local/Pearl Abyss/CD/save/104366009/` (trailing number = Steam user id).
- Slots: `slot0`, `slot1`, `slot2`, `slot100` — each holds `lobby.save` (small) and `save.save` (MBs). The user rotates slots across saves; **the newest mtime is the live one, not necessarily slot100**.
- Game logs at `.../Pearl Abyss/log/Launcher_<date>.log` record `Start Load SaveSlotNNN`, `GameVersion`, and `saveRootPath` — use them to confirm which slot was loaded and to discover paths for other Steam games (`compatdata/<appid>/pfx/...`; find the appid via `grep -l "<name>" /games/SteamLibrary/steamapps/appmanifest_*.acf`).

## Step 0 — check whether the game is running, and re-check before answering

`ps -eo pid,etime,cmd | grep -i CrimsonDesert` and `stat -c "%y %n" <slotdir>/*.save`.

- If the game is running, saves can be written **while you work** (the user plays mid-analysis). Re-stat right before finalizing; if a file changed after your decrypt, re-decrypt. State the save's timestamp in your answer.
- Read-only, always: never write into the game prefix while the game runs.

## Toolchain (pycrimson)

Format: `SAVE` magic + 128-byte header; body = ChaCha20 + HMAC + LZ4. Public tool: `github.com/LukeFZ/pycrimson`.

Build (hosts with no pip on PATH — everything through the system Python):

```sh
nix shell nixpkgs#gcc -c 'bash -lc "
  /etc/profiles/per-user/codebam/bin/python3 -m venv venv &&
  ./venv/bin/pip install git+https://github.com/LukeFZ/pycrimson
"'
```

- Pitfall: build in a **plain venv from the system Python**. Under `uv`, the `bier` C-extension picks up mismatched Python headers and the build fails.
- Subcommands are **hyphenated** (`decrypt-save`, `parse-serialized-file`); the space-separated form exits 1.

Run, per slot (both files):

```sh
./venv/bin/pycrimson decrypt-save "<slot>/save.save" out.dec
./venv/bin/pycrimson decrypt-save "<slot>/lobby.save" out.lobby.dec
./venv/bin/pycrimson parse-serialized-file out.dec out.json   # ~27 MB JSON
```

Work with the JSON in Python (`json.load`); it is far too large to eyeball. Scratch dirs are ephemeral — re-run the recipe when needed; it takes minutes.

## Reading the state — essentials

Field-level map: `references/save-data-model.md`. Short version:

- `QuestSaveData._savedTraceMissionKey` = **the objective the game currently tracks** — the player is usually parked at or near it.
- Mission/quest **state enum**: 1 Locked, 2 Available, 3 InProgress, 4 CompletionReady, 5 Completed, 6 RewardReceived. `2` means registered but not started — never report it as "in progress".
- Playtime counter: hours = t / 36000 (`_completedTime` etc.). It is a counter, not a wall clock — use file mtimes and logs for wall time.
- `TransformSaveData._position` = player [x,y,z]; a mission's `_uiPosition` = its marker — compare the two to say "you're standing at the objective".
- Lobby: `_customDisplayName` = character name; `_slotDisplayNameMainQuestKey` = current main quest.

To summarize recent progress, diff two parsed saves with `scripts/diff_saves.py` (e.g. an older slot vs the newest live save).

## Resolving opaque keys → names

Fetch the fan tables from `github.com/NattKh/CRIMSON-DESERT-SAVE-EDITOR-AND-GAME-MODS` — locate exact paths via the GitHub API tree (`api.github.com/repos/.../git/trees/main?recursive=1`), then fetch raw URLs. Files include `mission_names.json`, `quest_names.json`, `stage_names.json`, `all_world_locations.json`, `quest_chains.json`; the editor's parser also documents the quest-state enum.

Pitfalls:

- File shapes differ: `mission_names` / `quest_names` are **lists** of `{key,name,display}`; `stage_names` is a **dict** `{"<key>": "<name>"}`. A loader that assumes one shape crashes (`string indices must be integers`).
- `all_world_locations.json` has `name`/`region`/`category` but its coordinates are all zeroed — use it for name↔region, never for placement.
- Key prefixes name the region: `Dem_` Demeniss, `Her_` Hernand, `Del_` Delesyia, `Kwe_` Pailune, `Crim_` Crimson Desert.
- Keys ≥ ~4.2B (e.g. `4294965xxx`) are wrapped 32-bit ids; both ranges mix in the same lists.
- A batch of entries completed at one identical timestamp **with no `_branchedTime`**, whose keys resolve only in `stage_names` (weather states, wildlife spawns, reward grants, rank-ups), is internal bookkeeping — do not present it as player achievements.

## Answer shape

- Ground everything in the newest save; say which save/time it is ("as of the save written HH:MM").
- Order the answer: (1) the tracked objective (`_savedTraceMissionKey`) — finish/pursue it; (2) the main-story milestone; (3) notable open threads (in-progress quests, unlocked-but-unstarted content).
- Cross-check quest chains against public walkthroughs (PowerPyx, Game8) before giving boss/quest advice.
- Offer follow-ups preemptively: snapshot backups of the slots, a re-diff after the next save, a gear/consumables check before a boss.

## Support files

- `references/save-data-model.md` — block list, field names, state enum, time units, name-table formats.
- `scripts/diff_saves.py` — diff two parsed saves: `python3 diff_saves.py old.json new.json`.
