# Strawberry (AI Player+ v7.0.1) — Rendering Audit & Validation Report

## 1. Deliverables Produced

- **[Ai_player.mcaddon](file:///workspaces/add-ons/Ai_player.mcaddon)** — Fixed Behavior Pack (`AI_Player_Plus_BP`) + Resource Pack (`AI_Player_Plus_RP`) bumped to version `7.0.1` (no Create add-on files merged or modified).
- **[Ai_player_debug.mcaddon](file:///workspaces/add-ons/Ai_player_debug.mcaddon)** — Standalone 4-probe bisect add-on (`AI_Player_Debug_BP` + `AI_Player_Debug_RP`, version `1.0.1`) with `gurjar_probe:probe_a` through `gurjar_probe:probe_d`.
- **[validation_report.md](file:///workspaces/add-ons/validation_report.md)** — This report.

---

## 2. Root Cause & Static Audit Evidence

### Proven Static Root Causes (Caught by Molang Parser & Mojang Schema Audit)

1. **Corrupted `root.position` keyframe channels in 7 animations (`AI_Player_Plus_RP/animations/gurjar_aiplus_ai_player.animation.json`)**
   - Seven of the 17 animations in [gurjar_aiplus_ai_player.animation.json](file:///workspaces/add-ons/AI_Player_Plus_RP/animations/gurjar_aiplus_ai_player.animation.json) had `bones.root.position` written as a **JSON string containing a Python dict literal** wrapped in `(...)*0.5`, rather than a JSON keyframe object:
     - `animation.gurjar_aiplus.ai_player.dance` (97 keyframes)
     - `animation.gurjar_aiplus.ai_player.cheer` (30 keyframes)
     - `animation.gurjar_aiplus.ai_player.chop_work` (19 keyframes)
     - `animation.gurjar_aiplus.ai_player.mine_work` (19 keyframes)
     - `animation.gurjar_aiplus.ai_player.farm_work` (37 keyframes)
     - `animation.gurjar_aiplus.ai_player.slash_armed` (44 keyframes)
     - `animation.gurjar_aiplus.ai_player.slash_unarmed` (30 keyframes)
   - Example from original file:
     `"position": "({'0.0': [0.0, -2.2, 0.0], '0.0417': [0.0, -1.904, 0.0], ...})*0.5"`
   - **Why it broke silently at JSON lint time:** The outer JSON itself was syntactically valid (a single string value), so `JSON.parse` succeeded. However, Bedrock's animation loader treats a string channel as a uniform Molang expression and runs Molang compilation on it.
   - **Evidence (`molang` parser):** All 7 failed with `Expected token "CURLY_RIGHT" and found "COLON"` because `{ '0.0': ... }` is invalid Molang syntax.
   - **Why it hides both body and name tag:** Because `gurjar_aiplus_ai_player.entity.json` binds `controller_main` (referencing all 17 animations from this file) in `scripts.animate`, failing to compile/load the entity's animation group breaks the client entity's `DataDrivenRenderer` initialization/render pass, preventing both the geometry and name tag from rendering while server-side BP entity logic and `minecraft:endrod` particles continue to run.

2. **Non-existent Molang query `query.attack_time` (`AI_Player_Plus_RP/entity/gurjar_aiplus_ai_player.entity.json`, line 37)**
   - Original `scripts.pre_animation[0]`: `"variable.attack_time = query.attack_time;"`
   - **Evidence (`@minecraft/bedrock-schemas` & Mojang `bedrock-samples`):** `query_attack_time.form.json` does not exist in `@minecraft/bedrock-schemas/forms/molang/`. `query_base_swing_duration.form.json` explicitly documents: *`To access the swing/attack animation progress, use "variable.attack_time" instead.`* All vanilla entities (`player.entity.json`, `goat.entity.json`, `creaking.entity.json`, `warden.animation_controllers.json`) read `variable.attack_time` directly as an engine-populated variable.
   - Calling `query.attack_time` causes an unknown Molang query error in the Content Log and overwrites the native `variable.attack_time` with `0.0`.
   - Additionally, `variable.ph`, `variable.pr`, and `variable.mv` were not initialized in `scripts.initialize`, and `gurjar_aiplus_ai_player.ac.json` read `variable.attack_time > 0.0` without null-coalescing (`(variable.attack_time ?? 0.0) > 0.0`, as used in vanilla `persona.animation_controllers.json`).

3. **Render Controller `format_version` alignment (`AI_Player_Plus_RP/render_controllers/gurjar_aiplus_ai_player.rc.json`)**
   - Original file declared `"format_version": "1.8.0"` while using `"on_fire_color"` alongside `"is_hurt_color"` and `"part_visibility"`. In Mojang `bedrock-samples`, `fireball.render_controllers.json` uses `"format_version": "1.10.0"` for `"on_fire_color"`, and `ender_dragon.render_controllers.json` uses `"1.10.0"` for `"is_hurt_color"`. Updated to `"1.10.0"`.

### Static Proof Scope & Ranked Residual Hypotheses

Because no Android Minecraft Bedrock 26.x runtime exists inside this Linux container, **runtime rendering on Android cannot be executed here**. Statically, the 7 invalid `root.position` Molang strings + invalid `query.attack_time` are **100% confirmed defects**; if any Android-specific quirk remains after fixing them, the 4-probe bisect pack isolates the remaining hypotheses in order of likelihood:

1. **Rank 1 (Primary — Statically Confirmed): Broken animations / Molang (`gurjar_aiplus_ai_player.animation.json` + `query.attack_time`)** — If `probe_a`, `probe_b`, `probe_c`, AND `probe_d` all render with name tags on Android while old v7.0 failed, this confirms 100% that the animation/Molang errors caused the failure.
2. **Rank 2 (Secondary): Render controller (`part_visibility` / `is_hurt_color` / `on_fire_color` under `1.8.0`)** — Isolated if `probe_a`, `probe_b`, `probe_c` render, and **`probe_d` fails first**. (Note: `probe_d` intentionally retains `"1.8.0"` to test the original RC directly; `Ai_player.mcaddon` v7.0.1 upgrades RC to `"1.10.0"`).
3. **Rank 3 (Low): `256x512` HD texture vs `64x128` declared UV space on Android GLES** — Isolated if `probe_a` and `probe_b` render, and **`probe_c` fails first**.
4. **Rank 4 (Low): Custom `1.12.0` geometry (`hat` `inflate: 0.5` or `weapon_sword` sub-cubes)** — Isolated if `probe_a` renders, and **`probe_b` fails first**.
5. **Rank 5 (Very Low): World/pack-level RP/BP binding or Android shader/cache conflict** — Isolated if **`probe_a` fails first** despite vanilla geometry + vanilla texture + vanilla `controller.render.default`.

---

## 3. Exact Diffs Applied

### `AI_Player_Plus_RP/animations/gurjar_aiplus_ai_player.animation.json`
Converted all 7 corrupted `"position": "({...})*0.5"` string channels into valid JSON keyframe objects with each `[x, y, z]` coordinate scaled by `0.5` (preserving all rig bone names: `root`, `waist`, `body`, `head`, `hat`, `rightArm`, `weapon_sword`, `leftArm`, `rightLeg`, `leftLeg`). Example from `dance.root.position`:

```diff
-          "position": "({'0.0': [0.0, -2.2, 0.0], '0.0417': [0.0, -1.904, 0.0], ... '4.0': [0.0, -2.2, 0.0]})*0.5"
+          "position": {
+            "0.0": [0.0, -1.1, 0.0],
+            "0.0417": [0.0, -0.952, 0.0],
+            ...
+            "4.0": [0.0, -1.1, 0.0]
+          }
```
*(Applied identically across `dance`, `cheer`, `chop_work`, `mine_work`, `farm_work`, `slash_armed`, `slash_unarmed` — 276 keyframes total.)*

### `AI_Player_Plus_RP/entity/gurjar_aiplus_ai_player.entity.json`
```diff
       "scripts": {
+        "initialize": [
+          "variable.ph = 0.0;",
+          "variable.pr = 0.0;",
+          "variable.mv = 0.55;"
+        ],
         "pre_animation": [
-          "variable.attack_time = query.attack_time;",
           "variable.ph = query.modified_distance_moved * 38.17;",
           "variable.pr = query.modified_distance_moved * 42.0;",
           "variable.mv = math.clamp(query.modified_move_speed * 1.5, 0.55, 1.0);"
         ],
```

### `AI_Player_Plus_RP/animation_controllers/gurjar_aiplus_ai_player.ac.json`
```diff
-       "attack": "variable.attack_time > 0.0"
+       "attack": "(variable.attack_time ?? 0.0) > 0.0"
```
*(Updated in both `normal` and `running` states.)*

### `AI_Player_Plus_RP/render_controllers/gurjar_aiplus_ai_player.rc.json`
```diff
-  "format_version": "1.8.0",
+  "format_version": "1.10.0",
```

### `AI_Player_Plus_RP/manifest.json`, `AI_Player_Plus_BP/manifest.json`, `AI_Player_Plus_RP/texts/en_US.lang`
- Bumped version `[7, 0, 0]` -> `[7, 0, 1]` on RP header & module, BP header & both modules, and BP's RP dependency (`uuid: e528005b-3fb7-45b2-9bc1-ce6d3a0cc5ee`), keeping all UUIDs, `min_engine_version: [1, 26, 0]` (BP) / `[1, 21, 80]` (RP), `@minecraft/server 2.6.0`, and `@minecraft/server-ui 2.0.0` unchanged.
- Updated `pack.name=Strawberry AI Player+ v7.0.1 by GURJAR` in [en_US.lang](file:///workspaces/add-ons/AI_Player_Plus_RP/texts/en_US.lang).

### `AI_Player_Plus_BP/scripts/main.js`
- Gameplay logic untouched. Added `findAnyCompanion(player)`, `runSelfTest(player)`, and the `ev.id === "aip:selftest"` branch inside the existing `aip:` `scriptEventReceive` listener ([main.js](file:///workspaces/add-ons/AI_Player_Plus_BP/scripts/main.js#L3638-L3729)) so `/scriptevent aip:selftest` prints `visible`, `effects`, `scale`, `variant` (`skin` + `mark_variant`), `mode`, `hp`, `pos`, `nameTag`, and `gurjar_aiplus.rp_status` to chat.

---

## 4. Checks Passed (Verified After Final Edits & Packaging)

| Check | Scope | Result |
|---|---|---|
| `unzip -t` | `Ai_player.mcaddon` (36 entries), `Ai_player_debug.mcaddon` (30 entries) | **PASS** (0 archive errors; 0 Create files) |
| `node --check` | `AI_Player_Plus_BP/scripts/main.js` & `AI_Player_Debug_BP/scripts/main.js` | **PASS** |
| JSON parse | All 12 JSON files in `Ai_player.mcaddon` + 13 JSON files in `Ai_player_debug.mcaddon` | **PASS** |
| `@minecraft/bedrock-schemas` + `ajv` | `bp/entities/index.schema.json` & `rp/entity/index.schema.json` on all 5 entities | **PASS** |
| `molang` parser | Every Molang string across `client_entity`, `render_controllers`, `animation_controllers`, `animations` | **PASS (0 errors)** |
| Official query audit | All `query.*` calls checked against `@minecraft/bedrock-schemas/forms/molang/` | **PASS (`0` unknown queries)** |
| Variable init audit | All `variable.*` reads checked against `scripts.initialize` / `pre_animation` / engine `attack_time` | **PASS (`0` uninitialized reads)** |
| Cross-reference audit | BP<->RP entity IDs, geometry bones vs animation bones, texture paths, RC/AC identifiers, manifest UUID/version match | **PASS** |
| Texture & UV check | `strawberry.png` (`256x512` 8-bit RGBA, opaque pixels on all body/head/hat/arm/leg/sword UV boxes) | **PASS** |

---

## 5. Five-Step Phone Test Procedure (Android Bedrock 26.x)

1. **Clean old cached packs & enable Content Log:**
   - In Minecraft **Settings > Storage > Behavior Packs / Resource Packs / Cached Data**, delete all older `Strawberry AI Player+` (`v7.0` or earlier) packs so Android does not load stale assets.
   - Go to **Settings > Creator** and toggle ON **Content Log GUI** (and **Content Log File**).
   - Import [Ai_player_debug.mcaddon](file:///workspaces/add-ons/Ai_player_debug.mcaddon) and [Ai_player.mcaddon](file:///workspaces/add-ons/Ai_player.mcaddon). Activate `v7.0.1` (and optionally the debug probes `v1.0.1` in a separate test world with cheats ON) alongside **no** modifications to your Create packs.

2. **Run the 4-probe bisect (`Ai_player_debug.mcaddon`) in order:**
   Stand in an open area with cheats ON and run one command at a time (or `/scriptevent aip_debug:summon_all` to spawn all 4 side by side):
   - `/summon gurjar_probe:probe_a ~2 ~ ~2` — vanilla geometry (`geometry.humanoid.custom`) + vanilla texture (`textures/entity/steve`), no animations.
   - `/summon gurjar_probe:probe_b ~4 ~ ~2` — custom geometry (`geometry.gurjar_probe.strawberry`) + vanilla texture, no animations.
   - `/summon gurjar_probe:probe_c ~6 ~ ~2` — vanilla geometry + `strawberry.png`, no animations.
   - `/summon gurjar_probe:probe_d ~8 ~ ~2` — custom geometry + `strawberry.png` + render controller, no animations.
   - **How to read the bisect:** Note **which probe fails first** (no body/name tag or red Content Log error): `probe_a` = client entity/pack pipeline; `probe_b` = custom geometry; `probe_c` = 256x512 PNG; `probe_d` = render controller. If all 4 show a visible body and floating name tag, the base rendering stack is healthy and the original bug was strictly in the animation/Molang layer.

3. **Test the fixed `Ai_player.mcaddon` (`v7.0.1`):**
   - In a world with **Strawberry AI Player+ RP v7.0.1** and **BP v7.0.1** active, check the join message shows the green tick `AI Player+ visuals loaded (Resource Pack active)` and **zero red animation/Molang errors** appear in the Content Log GUI.
   - Spawn her via `/summon gurjar_aiplus:ai_player` or the **AI Player+ Controller** (`[01] Spawn / Come Here`).

4. **Verify visuals, name tag, and emotes:**
   - Confirm Strawberry renders with the galaxy girl skin (`strawberry.png`), a **pink name tag** (`Strawberry [20/20]`), and the **heart-bar second line**.
   - Test an emote that previously had corrupted keyframes (e.g., Controller Menu > Emotes > **Dance**, **Cheer**, or **Work** mode) to verify smooth animation playback without disappearing.

5. **Run the runtime self-check command:**
   - Run `/scriptevent aip:selftest` in chat and verify the chat readout prints `visible: true`, `effects: none` (no `invisibility`), `scale: 1 (default)`, `variant: skin=0, mark_variant=...`, `mode: follow`, `nameTag`, and the green RP status confirmation.
