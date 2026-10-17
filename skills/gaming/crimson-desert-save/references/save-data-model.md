# Crimson Desert save data model (parsed JSON)

`pycrimson parse-serialized-file` emits a top-level **list of blocks**. Repeated block types occur; take the first occurrence per `__pycr_type__` as the singleton.

## Blocks observed

Singleton blocks include: `QuestSaveData`, `TransformSaveData`, `FieldSaveData`, `GameEventSaveData`, `GameData_GimmickPointData`, `KnowledgeSaveData`, `SkillUnlockMarkSaveData`, `InventorySaveData`, `InventoryItemContentsSaveData`, `EquipmentSaveData`, `CharacterStatusSaveData`, `FactionSaveData`, `FriendlySaveData`, `MercenaryClanSaveData`, `RoyalSupplySaveData`, `StoreSaveData`, `PlayGuideSaveData`, `QuestDialogSaveData`, `SubLevelSaveData`, `FogSaveData`, `FieldNPCSaveData`, `ContentsMiscSaveData`, `CustomizationSaveData`, `DiscoveredLevelGimmickSceneObjectSaveData`, `FactionSpawnStageManagerSaveData`, `NPCScheduleStageManagerSaveData`, `GamePlayVariableSaveData`. Lobby parse → `LobbySaveData`.

## QuestSaveData

- `_savedTraceMissionKey` — currently tracked mission (int).
- `_lastCompletedMissionKey`, `_lastCompletedMainQuestKey`.
- `_missionStateList: [{_key, _state, _branchedTime?, _completedTime?, _uiState?, _uiPosition?, _usedTagList, _overlapTargetList, _newAlarm}]`
- `_questStateList: [{_questKey, _state, _branchedTime?, _delayedFromQuestKey?}]`

State enum (community save editor): 0 Unknown, 1 Locked, 2 Available, 3 InProgress, 4 CompletionReady, 5 Completed, 6 RewardReceived.

Readings: `_savedTraceMissionKey` = current pinned objective; `_lastCompletedMissionKey` = most recent player action; `_uiPosition` = marker coords [x,y,z]; `_delayedFromQuestKey` = parent quest this one is gated behind.

## TransformSaveData

`_lastfieldInfoKey` + `_fieldSaveDataList: [{_fieldInfoKey, _fieldTimeRaw, _position:[x,y,z], _rotation:[x,y,z,w]}]`. `_position` = the player's current world position.

## FieldSaveData

One block per field: `_fieldInfoKey`, `_fieldGimmickSaveDataList` (e.g. `_ownerLevelName: "TreasureBoxHernand"` + item reward payloads), `_globalGameEventDataList` (trade price rates).

## Lobby save

`_slotSaveData: {_characterKey, _generatedTime, _level, _slotDisplayNameMissionKey, _slotDisplayNameMainQuestKey, _customDisplayName?}` + `_gameSaveVersion`, `_generateNo` (per-save generation counter). `_slotDisplayNameMissionKey` is what the save-slot screen shows — resolve it via the mission table to label a slot.

## Time units

- Mission/quest times: playtime counter shared across the character's whole history; hours = t / 36000.
- `_generatedTime`: unix-style seconds, but its presentation can look offset — for wall-clock claims use file mtimes and launcher-log timestamps instead.

## Name-table formats (NattKh repo)

- `mission_names.json` / `quest_names.json`: list of `{key:int, name, display}`. `display` is the in-game objective text; some displays are placeholders like `{StaticInfo:Knowledge:...#Text}`.
- `stage_names.json`: dict `{"<key>": "<internal stage name>"}` (different shape from the lists!).
- `all_world_locations.json`: list `{name, region, key, category}`; coordinates (absX/Y/Z) are all 0.0 — unusable for placement.
- `quest_chains.json`: `{chains: {id: {name, sub_quest_keys}}, key_to_chain, total_chains}` — these are technical level-spawn groups, NOT narrative quest order.

## Id conventions

- Mission/quest/stage ids appear in both the 1000xxx range and wrapped 32-bit `4294965xxx`; disambiguate by which table resolves them, not by range.
- Region prefixes: `Dem_` Demeniss, `Her_` Hernand, `Del_` Delesyia, `Kwe_` Pailune, `Crim_` Crimson Desert.
- `Mission_Node_<Region>_...` = region node quest steps; `Quest_Node_<Region>_...` = their quest wrappers; `*_Block_*` = post-liberation variants.
- Keys that resolve only in `stage_names` (weather, `WildAnimal` spawns, `Reward_Item_*`, `WantedChaser_*` rank entries, `LevelSequencerSpawn_*`) are internal bookkeeping, not visible quests.
