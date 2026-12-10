---
name: hermes-session-import
description: "Use when importing external agent history into Hermes."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux, macos]
metadata:
  hermes:
    tags: [hermes, migration, sessions, sqlite, import, antigravity]
    related_skills: [hermes-agent, opencode-to-hermes-import]
---

# Importing External Agent History into Hermes

Procedure for migrating or syncing conversation history from external coding agents (Antigravity CLI, etc.) into Hermes `state.db` and `projects.db`.

For Antigravity CLI specifics (script path, protobuf `step_type` map, legacy `.pb` FTS reconstruction), read `references/antigravity.md`.

## Procedure

1. **Inspect source stores read-only.** Always open source SQLite databases with `sqlite3.connect(f"file:{path}?mode=ro", uri=True)` — a live agent server or daemon may hold locks.
2. **Run under the Hermes-bundled Python on the host filesystem.**
   - Resolve `HERMES_PYTHON` from `readlink -f $(command -v hermes)` (`export HERMES_PYTHON='...'`), or run inside `execute_code` (which uses the Hermes-bundled Python with host access).
   - Do not run DB-writing imports inside a bubblewrap-jailed `terminal` call — the synthetic `$HOME` isolates writes from `~/.hermes/state.db`.
3. **Write through `persistence_assembly`, never raw SQL `INSERT` on `messages`.**
   ```python
   import persistence_assembly
   from persistence.conversation.sessions import NewSession
   from persistence.conversation.messages import NewMessage

   p = persistence_assembly.open_persistence(persistence_assembly.profile_scope())
   store_path = Path(p.sessions._store.store_path)  # bind lazily via p.sessions._store, not p._store
   holder = p.sessions._store.holder()
   ```
   - Create sessions with `p.sessions.create(NewSession(session_id=..., source=..., cwd=..., parent_session_id=..., origin={"imported_from": {...}}))`.
   - Batch-insert messages with `p.messages.append_batch(new_id, new_msgs, chunk_rows=200)` so FTS5 triggers index automatically.
   - Set titles with `p.sessions.set_title(new_id, title)` (deduplicate against existing titles with `" #N"` because Hermes enforces unique titles).
   - Backfill historical `started_at`, `ended_at`, `end_reason='imported'`, token counts, and `last_activity_at` via `holder._execute_write(lambda conn: conn.execute("UPDATE sessions SET ... WHERE id=?", ...))`.
4. **Dry-run first, then apply, then verify.**
   - Default scripts to dry-run (`--apply` to write) and print planned session/message/tool counts and sample titles.
   - After applying, verify with `session_search` and re-run dry-run to confirm idempotency (`planned: 0`).

## Mapping & Invariants

- **Idempotency:** Record `origin_json.imported_from.foreign_session_id` on every imported session and skip any ID already present in `state.db`.
- **Replay-valid OpenAI tool shape:** Emit every assistant `tool_calls` message immediately followed by one `role='tool'` row per `tool_call_id` (index tool results by `call_id` in a first pass if the source interleaves async/background steps). Cap large tool outputs (default 1500 chars) to keep `state.db` FTS indexes compact.
- **Role alternation:** Merge consecutive same-role plain-text messages; never merge `tool_calls` or `tool` rows. Skip synthetic mid-stream placeholders (`"(imported conversation begins mid-stream)"`) when deriving fallback titles.
- **Parent-before-child ordering:** Sort sessions by hierarchy depth so `parent_session_id` foreign keys always resolve.
- **Projects hygiene:** Default to `--sessions-only` unless the user asks for Projects; when importing workspaces into `projects.db`, skip root, `$HOME`, generic parent dirs (`~/Documents`, `~/Documents/git`), ephemeral `worktrees/`, and paths already covered by `projects_db.find_by_primary_path`.

## Pitfalls

- **Do not use `hermes_state_registry.acquire()` or `hermes_state_ids` for new importers** — `SessionDB.append_messages_batch` and `hermes_state_ids` were removed in favor of `persistence_assembly.open_persistence(profile_scope())`.
- **Access `p.sessions._store`, never `p._store` directly** — `Persistence._store` is `None` until lazily bound through a repository attribute like `p.sessions`.
- **Skip reasoning by default (`--include-reasoning` opt-in)** — reasoning text is excluded from FTS and roughly doubles `state.db` size.
