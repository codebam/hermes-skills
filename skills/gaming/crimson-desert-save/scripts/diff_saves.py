#!/usr/bin/env python3
"""Diff two parsed Crimson Desert saves (output of `pycrimson parse-serialized-file`).

Usage:  python3 diff_saves.py OLD.json NEW.json

Prints: trace mission change, last-completed change, newly / no-longer completed
missions, quest state changes, and approximate playtime delta (t/36000 h).
Keys are raw ids — resolve them with the fan name tables (mission_names.json,
quest_names.json, stage_names.json) when reporting to the user.
"""
import json
import sys

STATE = {0: "Unknown", 1: "Locked", 2: "Available", 3: "InProgress",
         4: "CompletionReady", 5: "Completed", 6: "RewardReceived"}


def quest_block(path):
    """First QuestSaveData block of a parsed save."""
    with open(path) as f:
        data = json.load(f)
    for item in data:
        if isinstance(item, dict) and item.get("__pycr_type__") == "QuestSaveData":
            return item
    return {}


def main():
    old = quest_block(sys.argv[1])
    new = quest_block(sys.argv[2])

    print("trace:", old.get("_savedTraceMissionKey"), "->", new.get("_savedTraceMissionKey"))
    print("last completed mission:", old.get("_lastCompletedMissionKey"),
          "->", new.get("_lastCompletedMissionKey"))

    om = {e["_key"]: e for e in old.get("_missionStateList", [])}
    nm = {e["_key"]: e for e in new.get("_missionStateList", [])}
    done_o = {k for k, e in om.items() if e.get("_state") == 5}
    done_n = {k for k, e in nm.items() if e.get("_state") == 5}

    added = sorted(done_n - done_o, key=lambda k: nm[k].get("_completedTime") or 0)
    print(f"\nnewly completed ({len(added)}):")
    for k in added:
        e = nm[k]
        flag = "" if "_branchedTime" in e else "  [no branchedTime - check for internal bookkeeping]"
        print(f"  {k}  t={e.get('_completedTime')}{flag}")

    gone = sorted(done_o - done_n)
    print(f"\nno longer completed ({len(gone)}): {gone[:12]}")

    oq = {e["_questKey"]: e.get("_state") for e in old.get("_questStateList", [])}
    nq = {e["_questKey"]: e.get("_state") for e in new.get("_questStateList", [])}
    changed = [k for k in sorted(set(oq) | set(nq)) if oq.get(k) != nq.get(k)]
    print(f"\nquest state changes ({len(changed)}):")
    for k in changed[:40]:
        o, n = oq.get(k), nq.get(k)
        print(f"  {k}: {STATE.get(o, o)} -> {STATE.get(n, n)}")

    def maxt(q):
        return max([e.get("_completedTime") or 0 for e in q.get("_missionStateList", [])] or [0])

    print(f"\napprox playtime delta: {(maxt(new) - maxt(old)) / 36000:.2f} h")


if __name__ == "__main__":
    main()
