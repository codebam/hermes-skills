# Antigravity CLI → Hermes Import

Script: `/home/codebam/.hermes/scripts/antigravity-import/run.sh` (`import_antigravity.py`).

## Run

- Dry run (default): `/home/codebam/.hermes/scripts/antigravity-import/run.sh --sessions-only`
- Apply (sync new sessions): `/home/codebam/.hermes/scripts/antigravity-import/run.sh --apply --sessions-only`
- Also import workspaces into `projects.db`: omit `--sessions-only` (or pass `--projects-only`).
- Flags: `--limit N`, `--tool-output-cap N` (default `1500`), `--include-reasoning`, `--dir <path>`.
- Undo: `hermes sessions list --source antigravity` → delete/prune by ID.

## Source Data Model (`~/.gemini/antigravity-cli/`)

- `conversation_summaries.db` (open `mode=ro`):
  - `conversation_summaries`: metadata (`conversation_id`, `title`, `preview`, `step_count`, `last_modified_time`, `workspace_uris` JSON list of `file://` URIs, `parent_conversation_id`, `nesting_depth`, `agent_name`).
  - `conversations_fts`: FTS5 chunks (`chunk_index = -1` holds titles; `chunk_index >= 0` holds `user_body`, `agent_body`, `user_step_byte_offsets`, `agent_step_byte_offsets`).
- `conversations/*.db`: per-conversation SQLite DBs with unencrypted protobuf blobs in `steps(idx, step_type, status, error_details, step_payload)`.
- `conversations/*.pb`: legacy encrypted/obfuscated files. Reconstruct turn-by-turn from `conversations_fts` — `user_step_byte_offsets` and `agent_step_byte_offsets` are UTF-8 JSON arrays of `[step_index, byte_offset]` into the UTF-8 bytes of `user_body` / `agent_body`.

## `.db` Protobuf `step_payload` Field Map

- `f5` (metadata): `f5.f1.f1` = unix timestamp (seconds); `f5.f9` = token usage (`f2` input, `f3` output, `f5` cache_read, `f9` reasoning); `f5.f4` (on tool steps) = `{f1: call_id, f2: tool_name, f3: args_json}`.
- `step_type == 14` (user prompt): `f19.f2` (fallback `f19.f3.f1`).
- `step_type == 101` (inter-agent message): when `f114.f3 == "agent_message"`, `f114.f2.f10.f1` (fallback `f114.f1`) is the subagent's initial task prompt — extract as `role="user"` so child subagent sessions keep their real prompt and title.
- `step_type == 15` (planner/assistant): `f20.f1` (fallback `f20.f8`) = text, `f20.f3` = reasoning, repeated `f20.f7` = tool calls (`f1` call_id, `f2` name, `f3` args_json).
- Tool result steps (matched to `step_type == 15` calls via `f5.f4.f1`):
  - `132` (generic Cortex tool): `f140.f2.f1`
  - `21` (`run_command`): `f28.f21.f1` (+ `f28.f6` exit code if nonzero)
  - `8` (`view_file`): `f14.f4`
  - `7` (`grep_search`): `f13.f3`
  - `33` (`search_web`): `f42.f5`
  - `9` (`list_dir`): repeated `f15.f3` → `f1` entry names
  - `5` (`replace_file_content`): `f10.f26`
  - Fallback on error: string field in `error_details`.
