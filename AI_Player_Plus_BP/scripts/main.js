/**
 * AI Player+ — Version 7.0.0 (Strawberry Survival Edition)
 * v7.0: Strawberry skin/name/heart bar, survival start, crafting planner (vanilla + Create), base + chests,
 *   hunger & hunting, tool tiers, respawn at base, blueprint builder (metals farm), Groq/LLM command interface.
 * v6.0 (previous): Create Edition
 * v6.0 NEW: real mining with true block loot (incl. Create Zinc), tunnelling miner, safe progressive builder,
 *   Create Hub (scan / zinc / power generators via create_compat API / place machines), no more attacking Create
 *   entities, auto-unhide on join, locator sparkle, Script API 2.x ready.
 * v5.0 (previous):
 * v5.0 NEW: character model rebuilt at real player size with a clean render controller (no zero-scale bones, no scale script),
 *   nametag + chat in the same style as the reference screenshot ("AI Player+ [100/100 HP]"), live HP on the nametag,
 *   uses only stable Script API modules and no experimental toggles -> achievements stay ON.
 * v4.0 NEW: Visibility fixes (resource pack no longer depends on the behavior pack, clean client entity,
 *   in-game "visuals loaded" check on join, [Fix Visibility] button in the Hide/Dismiss menu), memory clean-up
 *   when an AI Player+ dies / is removed.
 * v3.0: Smooth walk + real running gait, work swings (chop / mine / farm), 3-hit sword combo,
 *   unarmed jab combo, hello wave, sit down, happy dance, victory cheer, bow, idle emotes + Emote Menu (option 25)
 * v2.0 FIXES: AI Player+ no longer turns invisible when used together with other add-ons
 *   - Unique namespace (gurjar_aiplus:*) for entity, item, model, textures & render controller
 *   - Removed fake "player" family so other add-ons can't apply their player effects to him
 *   - Visibility Guardian: clears any stray Invisibility effect unless you chose [Hide]
 * Creator / Author: GURJAR
 * Target Engine: Minecraft Bedrock Edition 1.21.80 to Latest (1.21.13x / 1.26+)
 * Features:
 * - Single Smart AI Player+ Companion (Cyan Slime White Creeper-Hoodie 3D Character)
 * - 25 Working Survival & Emote Functions in Real Minecraft Font with Rich Color Styling
 * - Rename AI Player+ to ANY Custom Name Anytime (Direct Top-Level Option)
 * - Bare Hands (4 DMG) by default; 3D Sword appears & deals up to 18 DMG when given a Weapon!
 * - Zombies & Monsters react to AI Player+ like a real player
 * - Reliable Ground Item Pickup + Tap-to-Give + Cursor "Open AI Player+ Menu" button
 * - Wood Chopping, Stone/Coal Mining, Ore Finder, Crop Farming, Land Clearing, Auto-Torches,
 *   4-in-1 Structure Builder, Medic Support Heal, Monster Shockwave Knockback, Explorer Buffs,
 *   27-Slot Backpack, 8-Recipe Auto-Crafter, 1-Click Loot Drop & Temporary Hide (Vanish)
 */

import * as mc from "@minecraft/server";
const { world, system, ItemStack, BlockPermutation, BlockTypes } = mc;
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";

const COMPANION_ID = "gurjar_aiplus:ai_player";
const COMMUNICATOR_ID = "gurjar_aiplus:controller";

// Dynamic Property Keys stored on the AI Player+ entity
const PROP_OWNER_ID    = "gurjar:owner_id";
const PROP_OWNER_NAME  = "gurjar:owner_name";
const PROP_CUSTOM_NAME = "gurjar:custom_name";
const PROP_HAS_WEAPON  = "gurjar:has_weapon";  // boolean (false = Bare Hands, true = Sword Equipped)
const PROP_WEAPON_NAME = "gurjar:weapon_name"; // "Bare Hands" or Sword name
const PROP_ATK_DAMAGE  = "gurjar:atk_damage";  // 4 (Bare Hands) or 8..18 (Weapon)
const PROP_MODE        = "gurjar:mode";        // follow | stay | explore | fly | gather | mine | farm | clear | hidden
const PROP_COMBAT      = "gurjar:combat";      // boolean
const PROP_SPEED_BOOST = "gurjar:speed_boost"; // boolean
const PROP_AUTO_TORCH  = "gurjar:auto_torch";  // boolean
const PROP_LOOT_MAGNET = "gurjar:loot_magnet"; // boolean

// Player-saved properties (persisted even when AI Player+ is hidden/dismissed)
const P_SAVED_NAME     = "gurjar:saved_name";
const P_SAVED_HAS_WEP  = "gurjar:saved_has_wep";
const P_SAVED_WEP_NAME = "gurjar:saved_wep_name";
const P_SAVED_WEP_DMG  = "gurjar:saved_wep_dmg";

const HOSTILE_FAMILIES = [
  "monster", "zombie", "undead", "skeleton", "spider", "arthropod",
  "creeper", "illager", "witch", "slime", "blaze"
];

const HOSTILE_TYPE_KEYWORDS = [
  "zombie", "husk", "drowned", "skeleton", "stray", "bogged", "wither_skeleton",
  "spider", "creeper", "pillager", "vindicator", "evoker", "ravager", "vex",
  "witch", "slime", "magma_cube", "phantom", "blaze", "ghast", "hoglin",
  "zoglin", "piglin_brute", "silverfish", "guardian", "breeze"
];

// Runtime maps
const activeTasks = new Map();
const combatTargets = new Map();
const menuCooldowns = new Map();
let loopStep = 0;

// ============================================================================
// v3.0 ANIMATION DIRECTOR (variant numbers must match the BP component groups
// and the animation controller states in the resource pack)
// ============================================================================
const PROP_IDLE_EMOTE = "gurjar:idle_emote"; // boolean (default ON)
const ANIM = {
  normal: 0, work: 1, sit: 2, fly: 3, wave: 4, dance: 5,
  cheer: 6, bow: 7, chop: 8, farm: 9, slash: 10, run: 11
};
const animLock = new Map();   // ai.id -> tick until which an emote may not be interrupted
const hurryTick = new Map();  // ai.id -> last tick the AI moved fast (run gait)
const lastAtkTick = new Map(); // ai.id -> last tick of a melee hit
const idleTicks = new Map();  // ai.id -> ticks spent standing still
const lastPos = new Map();    // ai.id -> last sampled horizontal position

// name -> [event, hold ticks, chat line]
const EMOTES = {
  wave:  ["gurjar:anim_wave",  60,  "Hello! Waving at you!"],
  dance: ["gurjar:anim_dance", 160, "Dance time! Watch my moves!"],
  cheer: ["gurjar:anim_cheer", 72,  "Yay! Woohoo!"],
  bow:   ["gurjar:anim_bow",   44,  "At your service!"],
  sit:   ["gurjar:anim_sit",   300, "Taking a little rest..."]
};

function getVariant(ai) {
  try {
    const v = ai.getComponent("minecraft:mark_variant");
    return v ? Number(v.value) : 0;
  } catch {
    return 0;
  }
}

function setAnim(ai, name) {
  if (!isEntityValid(ai) || ANIM[name] === undefined) return;
  if (getVariant(ai) === ANIM[name]) return;
  try { ai.triggerEvent(`gurjar:anim_${name}`); } catch {}
}

function taskAnimForMode(mode) {
  if (mode === "gather") return "chop";
  if (mode === "farm" || mode === "clear") return "farm";
  return "work";
}

function taskAnimForType(type) {
  if (type === "gather_wood") return "chop";
  if (type === "harvest_crops" || type === "clear_land") return "farm";
  return "work";
}

function restingAnim(ai, mode) {
  if (mode === "stay") return "sit";
  if (mode === "fly") return "fly";
  if (activeTasks.has(ai.id)) return taskAnimForMode(mode);
  return "normal";
}

function isEmoteLocked(ai) {
  const until = animLock.get(ai.id);
  return until !== undefined && system.currentTick < until;
}

function startEmote(ai, name) {
  const def = EMOTES[name];
  if (!def || !isEntityValid(ai)) return false;
  try { ai.triggerEvent(def[0]); } catch { return false; }
  animLock.set(ai.id, system.currentTick + def[1]);
  idleTicks.set(ai.id, 0);
  return true;
}

// 8 Validated Survival Auto-Crafting Recipes
const CRAFT_RECIPES = [
  {
    id: "oak_planks",
    name: "Oak Planks (x4)",
    requires: [{ typeId: "minecraft:oak_log", amount: 1 }],
    produces: { typeId: "minecraft:oak_planks", amount: 4 }
  },
  {
    id: "sticks",
    name: "Sticks (x4)",
    requires: [{ typeId: "minecraft:oak_planks", amount: 2 }],
    produces: { typeId: "minecraft:stick", amount: 4 }
  },
  {
    id: "torches",
    name: "Torches (x4)",
    requires: [
      { typeId: "minecraft:coal", amount: 1 },
      { typeId: "minecraft:stick", amount: 1 }
    ],
    produces: { typeId: "minecraft:torch", amount: 4 }
  },
  {
    id: "bread",
    name: "Bread (x1)",
    requires: [{ typeId: "minecraft:wheat", amount: 3 }],
    produces: { typeId: "minecraft:bread", amount: 1 }
  },
  {
    id: "iron_sword",
    name: "Iron Sword (x1)",
    requires: [
      { typeId: "minecraft:iron_ingot", amount: 2 },
      { typeId: "minecraft:stick", amount: 1 }
    ],
    produces: { typeId: "minecraft:iron_sword", amount: 1 }
  },
  {
    id: "iron_pickaxe",
    name: "Iron Pickaxe (x1)",
    requires: [
      { typeId: "minecraft:iron_ingot", amount: 3 },
      { typeId: "minecraft:stick", amount: 2 }
    ],
    produces: { typeId: "minecraft:iron_pickaxe", amount: 1 }
  },
  {
    id: "shield",
    name: "Shield (x1)",
    requires: [
      { typeId: "minecraft:iron_ingot", amount: 1 },
      { typeId: "minecraft:oak_planks", amount: 6 }
    ],
    produces: { typeId: "minecraft:shield", amount: 1 }
  },
  {
    id: "golden_apple",
    name: "Golden Apple (x1)",
    requires: [
      { typeId: "minecraft:gold_ingot", amount: 8 },
      { typeId: "minecraft:apple", amount: 1 }
    ],
    produces: { typeId: "minecraft:golden_apple", amount: 1 }
  }
];

function isEntityValid(ent) {
  if (!ent) return false;
  try {
    return typeof ent.isValid === "function" ? ent.isValid() : Boolean(ent.isValid);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// v2.0 SAFE COMMAND / EFFECT HELPERS
// ---------------------------------------------------------------------------
function runCmd(source, command) {
  try {
    if (typeof source.runCommandAsync === "function") {
      const r = source.runCommandAsync(command);
      if (r && typeof r.catch === "function") r.catch(() => {});
      return;
    }
    if (typeof source.runCommand === "function") source.runCommand(command);
  } catch {}
}

function safeRemoveEffect(ent, effectId) {
  try {
    if (ent.getEffect(effectId)) ent.removeEffect(effectId);
  } catch {
    runCmd(ent, `effect @s ${effectId} 0`);
  }
}

// Makes AI Player+ fully visible again (used on spawn, recall, show & every mode change)
function forceVisible(ai, alsoClearHideResistance = false) {
  if (!isEntityValid(ai)) return;
  safeRemoveEffect(ai, "invisibility");
  if (alsoClearHideResistance) safeRemoveEffect(ai, "resistance");
}

function showFormSafely(player, form, onResult, retries = 12) {
  system.run(() => {
    form
      .show(player)
      .then((res) => {
        if (res.canceled && res.cancelationReason === "UserBusy" && retries > 0) {
          system.runTimeout(() => {
            showFormSafely(player, form, onResult, retries - 1);
          }, 2);
          return;
        }
        if (!res.canceled && onResult) {
          onResult(res);
        }
      })
      .catch(() => {});
  });
}

function getCompanionName(ai, ownerPlayer = null) {
  if (isEntityValid(ai)) {
    const n = ai.getDynamicProperty(PROP_CUSTOM_NAME);
    if (n) return String(n);
  }
  if (ownerPlayer) {
    const saved = ownerPlayer.getDynamicProperty(P_SAVED_NAME);
    if (saved) return String(saved);
  }
  return "Strawberry";
}

function aiSay(ai, player, message) {
  if (!player) return;
  player.sendMessage(`§b${getCompanionName(ai, player)}§f> §f${message}`);
}

function ensureInitialized(ai, ownerPlayer = null) {
  if (!isEntityValid(ai)) return;

  const defaultName = ownerPlayer ? (ownerPlayer.getDynamicProperty(P_SAVED_NAME) || "Strawberry") : "Strawberry";
  if (ai.getDynamicProperty(PROP_CUSTOM_NAME) === undefined) {
    ai.setDynamicProperty(PROP_CUSTOM_NAME, defaultName);
  }
  if (ai.getDynamicProperty(PROP_CUSTOM_NAME) === "AI Player+") ai.setDynamicProperty(PROP_CUSTOM_NAME, "Strawberry");
  if (ai.getDynamicProperty(PROP_MODE) === undefined) {
    ai.setDynamicProperty(PROP_MODE, "follow");
  }
  if (ai.getDynamicProperty(PROP_COMBAT) === undefined) {
    ai.setDynamicProperty(PROP_COMBAT, true);
  }
  if (ai.getDynamicProperty(PROP_LOOT_MAGNET) === undefined) {
    ai.setDynamicProperty(PROP_LOOT_MAGNET, true);
  }
  if (ai.getDynamicProperty(PROP_HAS_WEAPON) === undefined) {
    const savedHasWep = ownerPlayer ? Boolean(ownerPlayer.getDynamicProperty(P_SAVED_HAS_WEP)) : false;
    const savedWepName = ownerPlayer ? String(ownerPlayer.getDynamicProperty(P_SAVED_WEP_NAME) || "Bare Hands") : "Bare Hands";
    const savedDmg = ownerPlayer ? Number(ownerPlayer.getDynamicProperty(P_SAVED_WEP_DMG) || 1) : 1;
    ai.setDynamicProperty(PROP_HAS_WEAPON, savedHasWep);
    ai.setDynamicProperty(PROP_WEAPON_NAME, savedWepName);
    ai.setDynamicProperty(PROP_ATK_DAMAGE, savedDmg);
    try {
      ai.triggerEvent(savedHasWep ? "gurjar:equip_weapon" : "gurjar:unequip_weapon");
    } catch {}
  }

  if (ownerPlayer && !ai.getDynamicProperty(PROP_OWNER_ID)) {
    ai.setDynamicProperty(PROP_OWNER_ID, ownerPlayer.id);
    ai.setDynamicProperty(PROP_OWNER_NAME, ownerPlayer.name);
    updateNametag(ai);
  }
}

function updateNametag(ai) {
  if (!isEntityValid(ai)) return;
  const mode = String(ai.getDynamicProperty(PROP_MODE) || "follow");
  if (mode === "hidden") {
    ai.nameTag = "";
    return;
  }
  const cname = getCompanionName(ai);
  let hp = 20, mx = 20;
  try {
    const h = ai.getComponent("minecraft:health");
    if (h) { hp = Math.max(0, Math.ceil(h.currentValue)); mx = Math.max(1, Math.ceil(h.effectiveMax)); }
  } catch {}
  const full = Math.max(0, Math.min(10, Math.ceil((hp / mx) * 10)));
  ai.nameTag = `§d${cname} §a[${hp}/${mx}]§r\n§c${"\u2665".repeat(full)}§8${"\u2665".repeat(10 - full)}`;
}

// Get the single active AI Player+ belonging to this player
function getPlayerAI(player) {
  try {
    const entities = player.dimension.getEntities({ type: COMPANION_ID });
    let found = null;
    for (const ent of entities) {
      if (!isEntityValid(ent)) continue;
      const ownerId = ent.getDynamicProperty(PROP_OWNER_ID);
      if (ownerId === player.id) {
        if (!found) {
          found = ent;
        } else {
          // Enforce strictly 1 AI Player+ per player
          ent.remove();
        }
      } else if (!ownerId && !found) {
        ensureInitialized(ent, player);
        found = ent;
      }
    }
    return found;
  } catch {
    return null;
  }
}

// Spawn or recall the single AI Player+ companion
function spawnOrRecallAIPlayer(player) {
  let ai = getPlayerAI(player);
  const view = player.getViewDirection();
  const spawnPos = {
    x: player.location.x + view.x * 2.0,
    y: player.location.y + 0.1,
    z: player.location.z + view.z * 2.0
  };

  if (isEntityValid(ai)) {
    try {
      forceVisible(ai, true);
    } catch {}
    ai.teleport(spawnPos, { dimension: player.dimension });
    setAIMode(ai, player, "follow");
    aiSay(ai, player, "Teleported right to your side!");
    return ai;
  }

  ai = player.dimension.spawnEntity(COMPANION_ID, spawnPos);
  ensureInitialized(ai, player);
  forceVisible(ai, true);

  const savedHasWep = Boolean(player.getDynamicProperty(P_SAVED_HAS_WEP));
  try {
    ai.triggerEvent("gurjar:set_skin_0");
    ai.triggerEvent(savedHasWep ? "gurjar:equip_weapon" : "gurjar:unequip_weapon");
    ai.triggerEvent("gurjar:set_follow");
    ai.triggerEvent("gurjar:enable_combat");
  } catch {}
  startEmote(ai, "wave");
  updateNametag(ai);
  startLocator(ai, 10);

  aiSay(
    ai,
    player,
    `Hi §e${player.name}§f! I'm §d${getCompanionName(ai, player)}§f — I start with nothing, just like you. Open the §bSurvival Hub§f (menu option 27) and turn on Survival Autonomy, and I'll gather, craft, build a base and look after myself!`
  );
  return ai;
}

function setAIMode(ai, player, mode, taskConfig = null) {
  if (!isEntityValid(ai)) return;
  ensureInitialized(ai, player);
  activeTasks.delete(ai.id);
  animLock.delete(ai.id);
  if (mode !== "follow" && mode !== "auto") combatTargets.delete(ai.id);
  ai.setDynamicProperty(PROP_MODE, mode);
  if (mode !== "hidden") forceVisible(ai, true);
  updateNametag(ai);

  try {
    if (mode === "stay") {
      ai.triggerEvent("gurjar:set_stay");
      aiSay(ai, player, "Staying here and guarding this spot!");
    } else if (mode === "explore") {
      ai.triggerEvent("gurjar:set_explore");
      aiSay(ai, player, "Patrolling and scouting the area around you!");
    } else if (mode === "fly") {
      ai.triggerEvent("gurjar:set_fly");
      aiSay(ai, player, "Fly / Hover mode ENABLED!");
    } else if (mode === "gather" || mode === "mine" || mode === "farm" || mode === "clear") {
      ai.triggerEvent("gurjar:set_follow");
      ai.triggerEvent(`gurjar:anim_${taskAnimForMode(mode)}`);
    } else {
      ai.triggerEvent("gurjar:set_follow");
    }
  } catch {}

  if (taskConfig) {
    activeTasks.set(ai.id, {
      ...taskConfig,
      ownerId: player.id,
      startedTick: system.currentTick,
      timeoutTicks: taskConfig.timeoutTicks ?? (TASK_DEFS[taskConfig.type]?.timeout ?? 1200),
      retries: 0,
      maxRetries: 18,
      progress: 0,
      cache: [],
      bad: new Set(),
      target: null,
      moveTicks: 0,
      noneReported: false
    });
  }
}

// ============================================================================
// WEAPON EQUIPPING (BARE HANDS VS 3D SWORD) & ITEM PICKUP
// ============================================================================

function evaluateWeaponItem(typeId) {
  const id = typeId.toLowerCase();
  const m = id.replace("minecraft:", "").split("_")[0];
  const sw = { wooden: 4, golden: 4, stone: 5, iron: 6, diamond: 7, netherite: 8 };
  const ax = { wooden: 3, golden: 3, stone: 4, iron: 5, diamond: 6, netherite: 7 };
  if (id.endsWith("_sword") && sw[m]) return { isWeapon: true, dmg: sw[m], label: m + " sword" };
  if (id.endsWith("_axe") && ax[m]) return { isWeapon: true, dmg: ax[m], label: m + " axe" };
  if (id.includes("trident")) return { isWeapon: true, dmg: 9, label: "Trident" };
  if (id.includes("mace")) return { isWeapon: true, dmg: 10, label: "Mace" };
  return { isWeapon: false, dmg: 1, label: "Bare Hands" };
}

function isFoodItem(typeId) {
  const id = typeId.toLowerCase();
  return (
    id.includes("apple") || id.includes("bread") || id.includes("beef") ||
    id.includes("porkchop") || id.includes("chicken") || id.includes("mutton") ||
    id.includes("carrot") || id.includes("potato") || id.includes("steak") ||
    id.includes("berries") || id.includes("cookie") || id.includes("stew")
  );
}

function giveItemStackToAI(ai, player, stack) {
  if (!isEntityValid(ai) || !stack) return false;
  const shortName = stack.typeId.replace("minecraft:", "");

  const wep = evaluateWeaponItem(stack.typeId);
  if (wep.isWeapon) {
    ai.setDynamicProperty(PROP_HAS_WEAPON, true);
    ai.setDynamicProperty(PROP_WEAPON_NAME, wep.label);
    ai.setDynamicProperty(PROP_ATK_DAMAGE, wep.dmg);
    if (player) {
      player.setDynamicProperty(P_SAVED_HAS_WEP, true);
      player.setDynamicProperty(P_SAVED_WEP_NAME, wep.label);
      player.setDynamicProperty(P_SAVED_WEP_DMG, wep.dmg);
    }
    try { ai.triggerEvent("gurjar:equip_weapon"); } catch {}
    updateNametag(ai);
  }

  if (isFoodItem(stack.typeId)) {
    try {
      const hp = ai.getComponent("minecraft:health");
      if (hp) hp.resetToMaxValue();
      ai.dimension.spawnParticle("minecraft:heart_particle", ai.location);
    } catch {}
  }

  const inv = ai.getComponent("minecraft:inventory")?.container;
  if (inv) {
    const leftover = inv.addItem(stack);
    if (leftover && leftover.amount === stack.amount) return false;
  }

  try {
    runCmd(ai.dimension, `playsound random.pop @a ${ai.location.x} ${ai.location.y} ${ai.location.z} 0.9 1.2`);
  } catch {}

  if (wep.isWeapon) {
    aiSay(ai, player, `Equipped §e${wep.label}§f! My attack power is now §a${wep.dmg} DMG§f!`);
  } else {
    aiSay(ai, player, `Collected §a${shortName} x${stack.amount}§f into my 27-slot backpack!`);
  }
  return true;
}

function addItemToAIOrDrop(ai, typeId, amount = 1) {
  if (!isEntityValid(ai)) return;
  try {
    const stack = new ItemStack(typeId, amount);
    const inv = ai.getComponent("minecraft:inventory")?.container;
    if (inv) {
      const rem = inv.addItem(stack);
      if (rem) ai.dimension.spawnItem(rem, ai.location);
    } else {
      ai.dimension.spawnItem(stack, ai.location);
    }
  } catch {}
}

function countItemInContainer(container, typeId) {
  if (!container) return 0;
  let total = 0;
  for (let i = 0; i < container.size; i++) {
    const it = container.getItem(i);
    if (it && it.typeId === typeId) total += it.amount;
  }
  return total;
}

// ============================================================================
// SMOOTH MOVEMENT, NATURAL WANDERING, ITEM PICKUP & ZOMBIE COMBAT ENGINE
// ============================================================================

function rotateTowards(ai, targetLoc) {
  const dx = targetLoc.x - ai.location.x;
  const dy = (targetLoc.y + 1.0) - (ai.location.y + 1.2);
  const dz = targetLoc.z - ai.location.z;
  const horiz = Math.sqrt(dx * dx + dz * dz);
  const yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
  const pitch = (Math.atan2(-dy, Math.max(0.1, horiz)) * 180) / Math.PI;
  try {
    ai.setRotation({ x: Math.max(-35, Math.min(35, pitch)), y: yaw });
  } catch {}
}

function moveStepTowards(ai, targetLoc, speed = 0.25, isFlying = false) {
  const dx = targetLoc.x - ai.location.x;
  const dy = targetLoc.y - ai.location.y;
  const dz = targetLoc.z - ai.location.z;
  const distHoriz = Math.sqrt(dx * dx + dz * dz);
  if (distHoriz < 0.05) return;

  rotateTowards(ai, targetLoc);
  if (speed >= 0.33) hurryTick.set(ai.id, system.currentTick);
  const nx = dx / distHoriz;
  const nz = dz / distHoriz;

  let verticalBoost = 0.0;
  if (!isFlying) {
    const frontPos = {
      x: Math.floor(ai.location.x + nx * 0.85),
      y: Math.floor(ai.location.y),
      z: Math.floor(ai.location.z + nz * 0.85)
    };
    const headPos = { x: frontPos.x, y: frontPos.y + 1, z: frontPos.z };
    try {
      const frontBlock = ai.dimension.getBlock(frontPos);
      const aboveBlock = ai.dimension.getBlock(headPos);
      if (frontBlock && !frontBlock.isAir && !frontBlock.isLiquid && (!aboveBlock || aboveBlock.isAir)) {
        verticalBoost = 0.35;
      }
    } catch {}
  } else {
    verticalBoost = Math.max(-0.2, Math.min(0.25, (dy + 1.2) * 0.15));
  }

  pushEntity(ai, nx, nz, speed, verticalBoost);
}

function isHostileMob(ent) {
  if (!isEntityValid(ent)) return false;
  const tid = ent.typeId.toLowerCase();
  if (tid === COMPANION_ID || tid === "minecraft:player" || tid === "minecraft:item" || tid === "minecraft:xp_orb") {
    return false;
  }
  // v6.0: never treat Create (or own) entities as monsters (e.g. create:blaze_burner_flame)
  if (tid.startsWith("create:") || tid.startsWith("gurjar_aiplus:")) return false;
  for (const kw of HOSTILE_TYPE_KEYWORDS) {
    if (tid.includes(kw)) return true;
  }
  try {
    const tf = ent.getComponent("minecraft:type_family");
    if (tf) {
      for (const fam of HOSTILE_FAMILIES) {
        if (tf.hasTypeFamily(fam)) return true;
      }
    }
  } catch {}
  return false;
}

function findNearestHostileTarget(ai) {
  const locked = combatTargets.get(ai.id);
  if (isEntityValid(locked)) {
    const dx = locked.location.x - ai.location.x;
    const dz = locked.location.z - ai.location.z;
    if (dx * dx + dz * dz < 484) return locked;
  }
  combatTargets.delete(ai.id);

  try {
    const candidates = ai.dimension.getEntities({
      location: ai.location,
      maxDistance: 16
    });
    let best = null;
    let bestDistSq = 999999;
    for (const ent of candidates) {
      if (isHostileMob(ent)) {
        const dx = ent.location.x - ai.location.x;
        const dy = ent.location.y - ai.location.y;
        const dz = ent.location.z - ai.location.z;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          best = ent;
        }
      }
    }
    if (best) {
      combatTargets.set(ai.id, best);
      return best;
    }
  } catch {}
  return null;
}

// Fast 4-Tick (0.2s) Main AI Loop
system.runInterval(() => {
  loopStep++;
  for (const player of world.getAllPlayers()) {
    const ai = getPlayerAI(player);
    if (!isEntityValid(ai)) continue;

    const mode = ai.getDynamicProperty(PROP_MODE) ?? "follow";
    if (mode === "hidden" || mode === "stay") continue;

    // Speed II & Parkour Jump Boost if enabled
    const speedBoost = Boolean(ai.getDynamicProperty(PROP_SPEED_BOOST));
    if (speedBoost && loopStep % 15 === 0) {
      try {
        runCmd(ai, "effect @s speed 10 1 true");
        runCmd(ai, "effect @s jump_boost 10 1 true");
      } catch {}
    }

    // Auto-Place Torches in dark caves/night if enabled
    if (Boolean(ai.getDynamicProperty(PROP_AUTO_TORCH)) && loopStep % 30 === 0) {
      try {
        const bx = Math.floor(ai.location.x);
        const by = Math.floor(ai.location.y);
        const bz = Math.floor(ai.location.z);
        const footBlk = ai.dimension.getBlock({ x: bx, y: by, z: bz });
        const underBlk = ai.dimension.getBlock({ x: bx, y: by - 1, z: bz });
        if (footBlk && footBlk.isAir && underBlk && !underBlk.isAir && !underBlk.isLiquid) {
          footBlk.setType("minecraft:torch");
        }
      } catch {}
    }

    const combatOn = Boolean(ai.getDynamicProperty(PROP_COMBAT) ?? true);

    // 1. ZOMBIE / MONSTER COMBAT (3D Sword if Armed, Bare Hands if Unarmed!)
    if (combatOn) {
      const target = findNearestHostileTarget(ai);
      if (isEntityValid(target)) {
        const dx = target.location.x - ai.location.x;
        const dy = target.location.y - ai.location.y;
        const dz = target.location.z - ai.location.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

        rotateTowards(ai, target.location);
        animLock.delete(ai.id);
        if (dist > 2.5) {
          moveStepTowards(ai, target.location, speedBoost ? 0.42 : 0.34, mode === "fly");
        } else if (loopStep % 3 === 0) {
          lastAtkTick.set(ai.id, system.currentTick);
          setAnim(ai, "slash");
          const hasWep = Boolean(ai.getDynamicProperty(PROP_HAS_WEAPON));
          const dmg = hasWep ? Number(ai.getDynamicProperty(PROP_ATK_DAMAGE) ?? 4) : 1;
          try {
            target.applyDamage(dmg, { cause: "entityAttack", damagingEntity: ai });
            const horiz = Math.max(0.1, Math.sqrt(dx * dx + dz * dz));
            pushEntity(target, dx / horiz, dz / horiz, hasWep ? 0.48 : 0.25, 0.24);
            const snd = hasWep ? "game.player.attack.strong" : "game.player.attack.nodamage";
            runCmd(ai.dimension, 
              `playsound ${snd} @a ${ai.location.x} ${ai.location.y} ${ai.location.z} 0.9 1.0`
            );
            if (hasWep) {
              ai.dimension.spawnParticle("minecraft:crit_emitter", {
                x: target.location.x,
                y: target.location.y + 1.0,
                z: target.location.z
              });
            }
          } catch {}
        }
        continue;
      }
    }

    // v3.0: do not wander off while an emote (dance / bow / sit...) is playing
    if (isEmoteLocked(ai)) continue;

    // 2. RELIABLE GROUND ITEM PICKUP (Loot Magnet)
    if (ai.getDynamicProperty(PROP_LOOT_MAGNET) !== false && loopStep % 2 === 0) {
      try {
        const droppedItems = ai.dimension.getEntities({
          type: "minecraft:item",
          location: ai.location,
          maxDistance: 8.0
        });
        if (droppedItems.length > 0) {
          const itemEnt = droppedItems[0];
          if (isEntityValid(itemEnt)) {
            const ix = itemEnt.location.x - ai.location.x;
            const iy = itemEnt.location.y - ai.location.y;
            const iz = itemEnt.location.z - ai.location.z;
            const iDist = Math.sqrt(ix * ix + iy * iy + iz * iz);
            if (iDist > 2.4) {
              moveStepTowards(ai, itemEnt.location, 0.28, mode === "fly");
              continue;
            } else {
              const itemComp = itemEnt.getComponent("minecraft:item");
              const stack = itemComp?.itemStack;
              if (stack && giveItemStackToAI(ai, player, stack)) {
                itemEnt.remove();
                continue;
              }
            }
          }
        }
      } catch {}
    }

    // 3. NATURAL NEARBY WANDERING & FOLLOWING
    const dx = player.location.x - ai.location.x;
    const dy = player.location.y - ai.location.y;
    const dz = player.location.z - ai.location.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

    if (dist > 30 && (mode === "follow" || mode === "fly")) {
      ai.teleport(
        { x: player.location.x + 1.5, y: player.location.y + 0.1, z: player.location.z + 1.5 },
        { dimension: player.dimension }
      );
      continue;
    }

    if (!activeTasks.has(ai.id)) {
      if (mode === "follow" && dist > 6.2) {
        moveStepTowards(ai, player.location, dist > 10 ? 0.36 : 0.26, false);
      } else if (mode === "fly" && dist > 3.5) {
        moveStepTowards(ai, player.location, 0.30, true);
      }
    }
  }
}, 4);

// v3.0 Animation Monitor (every 0.2s): run/walk gait, slash cool-down, emote expiry, idle emotes
system.runInterval(() => {
  const now = system.currentTick;
  for (const player of world.getAllPlayers()) {
    const ai = getPlayerAI(player);
    if (!isEntityValid(ai)) continue;
    const mode = ai.getDynamicProperty(PROP_MODE) ?? "follow";
    if (mode === "hidden") continue;
    const v = getVariant(ai);

    const until = animLock.get(ai.id);
    if (until !== undefined) {
      if (now >= until) {
        animLock.delete(ai.id);
        setAnim(ai, restingAnim(ai, mode));
      }
      continue;
    }

    if (v === ANIM.slash) {
      if (now - (lastAtkTick.get(ai.id) ?? 0) > 28) setAnim(ai, restingAnim(ai, mode));
      continue;
    }

    if ((mode === "follow" || mode === "explore" || mode === "auto") && (v === ANIM.normal || v === ANIM.run)) {
      const hurry = now - (hurryTick.get(ai.id) ?? -999) <= 8;
      setAnim(ai, hurry ? "run" : "normal");

      // Occasional idle emotes when standing still near the player
      const loc = ai.location;
      const last = lastPos.get(ai.id);
      const moved = last ? Math.hypot(loc.x - last.x, loc.z - last.z) : 1;
      lastPos.set(ai.id, { x: loc.x, z: loc.z });
      idleTicks.set(ai.id, moved < 0.08 && !hurry ? (idleTicks.get(ai.id) ?? 0) + 4 : 0);
      if (
        ai.getDynamicProperty(PROP_IDLE_EMOTE) !== false &&
        !activeTasks.has(ai.id) &&
        (idleTicks.get(ai.id) ?? 0) >= 240 &&
        Math.random() < 0.012
      ) {
        const dx = player.location.x - loc.x;
        const dz = player.location.z - loc.z;
        const near = Math.hypot(dx, dz) < 9;
        const roll = Math.random();
        if (near && roll < 0.5) startEmote(ai, "wave");
        else if (roll < 0.8) startEmote(ai, "dance");
        else startEmote(ai, "cheer");
      }
    }
  }
}, 4);

// 15-Tick (0.75s) Task Worker Loop (Wood, Stone, Ores, Farming, Land Clearing)
system.runInterval(() => {
  for (const player of world.getAllPlayers()) {
    const ai = getPlayerAI(player);
    if (!isEntityValid(ai)) continue;

    const task = activeTasks.get(ai.id);
    if (!task) continue;

    if (system.currentTick - task.startedTick > task.timeoutTicks) {
      activeTasks.delete(ai.id);
      setAIMode(ai, player, svResumeMode(ai));
      aiSay(ai, player, `Finished time limit for "${task.type}" (${task.progress}/${task.goal} completed).`);
      continue;
    }

    const worked = executeTaskStepWithEffects(ai, player, task);
    if (!worked) {
      task.retries++;
      if (task.retries > task.maxRetries) {
        activeTasks.delete(ai.id);
        setAIMode(ai, player, svResumeMode(ai));
        aiSay(ai, player, `Finished scanning area for "${task.type}" (${task.progress}/${task.goal} completed).`);
      }
    } else {
      task.retries = 0;
      try {
        player.onScreenDisplay.setActionBar(
          `§b§l[${getCompanionName(ai, player)}]§r §e${task.type.toUpperCase()}: §a${task.progress}/${task.goal}§r`
        );
      } catch {}

      if (task.progress >= task.goal) {
        activeTasks.delete(ai.id);
        setAIMode(ai, player, svResumeMode(ai));
        startEmote(ai, "cheer");
        aiSay(ai, player, `Task complete! Collected §a${task.progress}/${task.goal}§f items into my backpack!`);
      }
    }
  }
}, 15);

// ============================================================================
// 25-OPTION COLORFUL REAL-MINECRAFT-FONT CONTROL DASHBOARD
// ============================================================================

function openMainDashboard(player) {
  let ai = getPlayerAI(player);

  // Automatically spawn AI Player+ right in front of the player if not yet in the world!
  if (!isEntityValid(ai)) {
    ai = spawnOrRecallAIPlayer(player);
  }

  ensureInitialized(ai, player);
  const cname = getCompanionName(ai, player);
  const hp = ai.getComponent("minecraft:health");
  const curHp = hp ? Math.round(hp.currentValue) : 100;
  const maxHp = hp ? Math.round(hp.effectiveMax) : 100;
  const mode = String(ai.getDynamicProperty(PROP_MODE) ?? "follow").toUpperCase();
  const wep = String(ai.getDynamicProperty(PROP_WEAPON_NAME) || "Bare Hands");
  const dmg = Number(ai.getDynamicProperty(PROP_ATK_DAMAGE) ?? 4);
  const combatOn = Boolean(ai.getDynamicProperty(PROP_COMBAT) ?? true) ? "ON" : "OFF";
  const speedOn = Boolean(ai.getDynamicProperty(PROP_SPEED_BOOST)) ? "ON" : "OFF";
  const torchOn = Boolean(ai.getDynamicProperty(PROP_AUTO_TORCH)) ? "ON" : "OFF";

  const hiddenNote = String(ai.getDynamicProperty(PROP_MODE) ?? "follow") === "hidden"
    ? "§c§l[HIDDEN] §r§cHe is vanished! Press 01 to bring him back.\n" : "";
  const form = new ActionFormData()
    .title("* AI Player+ | Creator: GURJAR *")
    .body(
      hiddenNote +
      `§eCreator / Author: §bGURJAR§r
` +
      `§dAI Player Name: §f${cname}  §7|  §aHP: §f${curHp}/${maxHp}
` +
      `§6Combat Style: §f${wep} (${dmg} DMG)  §7|  §bMode: §a${mode}
` +
      `§eAuto-Defense: §a${combatOn}  §7|  §bSpeed Boost: §a${speedOn}  §7|  §6Cave Torches: §a${torchOn}`
    )
    .button(">> 01. Spawn / Teleport AI Player+ To Me")
    .button(">> 02. Rename AI Player+ (Any Custom Name)")
    .button(">> 03. Give Held Sword / Weapon / Tool")
    .button(">> 04. Switch to Bare Hands (Unequip Weapon)")
    .button(">> 05. Attack Nearest Zombie / Monster Now")
    .button(`>> 06. Auto-Combat Defense: [ ${combatOn} ]`)
    .button(">> 07. Follow & Wander Naturally Near Me")
    .button(">> 08. Stay Here / Guard Spot (Sit Pose)")
    .button(">> 09. Patrol & Explore Surrounding Area")
    .button(">> 10. Fly / Hover Mode (Toggle ON/OFF)")
    .button(`>> 11. Speed II & Parkour Boost: [ ${speedOn} ]`)
    .button(">> 12. Task: Chop Nearby Wood Logs (x12)")
    .button(">> 13. Task: Mine Stone & Coal (x16)")
    .button(">> 14. Task: Find & Mine Ores (+Create Zinc)")
    .button(">> 15. Task: Farm & Replant Mature Crops")
    .button(">> 16. Task: Clear Tall Grass, Flowers & Land")
    .button(`>> 17. Task: Auto-Place Cave Torches: [ ${torchOn} ]`)
    .button(">> 18. Task: Build Hut / Bunker / Bridge / Fire")
    .button(">> 19. Medic Support: Heal & Buff Me Now")
    .button(">> 20. Shockwave: Knockback Nearby Monsters")
    .button(">> 21. Explorer Buff: Night Vision + Water Breath")
    .button(">> 22. Open 27-Slot Backpack & Auto-Crafter")
    .button(">> 23. Drop All Collected Backpack Loot To Me")
    .button(">> 24. Temporarily Hide (Vanish) / Show / Dismiss")
    .button(">> 25. Emotes: Wave, Dance, Cheer, Bow, Sit")
    .button(">> 26. §bCREATE HUB: Scan, Zinc, Machines, Power")
    .button(">> 27. §dSURVIVAL HUB: Strawberry plays for herself");

  showFormSafely(player, form, (res) => {
    if (!isEntityValid(ai)) {
      ai = spawnOrRecallAIPlayer(player);
    }
    if (!isEntityValid(ai)) return;
    switch (res.selection) {
      case 0: {
        try { forceVisible(ai, true); } catch {}
        ai.teleport(
          { x: player.location.x + 1.5, y: player.location.y + 0.1, z: player.location.z + 1.5 },
          { dimension: player.dimension }
        );
        setAIMode(ai, player, "follow");
        aiSay(ai, player, "Teleported right to your side!");
        break;
      }
      case 1:
        openRenameModal(ai, player);
        break;
      case 2: {
        const pInv = player.getComponent("minecraft:inventory")?.container;
        const slot = player.selectedSlotIndex ?? 0;
        const held = pInv?.getItem(slot);
        if (!held || held.typeId === COMMUNICATOR_ID) {
          aiSay(ai, player, "Hold a Sword, Axe, Pickaxe, or Item in your hand first (or simply tap me while holding it)!");
          return;
        }
        if (giveItemStackToAI(ai, player, held)) {
          pInv.setItem(slot, undefined);
        }
        break;
      }
      case 3:
        ai.setDynamicProperty(PROP_HAS_WEAPON, false);
        ai.setDynamicProperty(PROP_WEAPON_NAME, "Bare Hands");
        ai.setDynamicProperty(PROP_ATK_DAMAGE, 4);
        player.setDynamicProperty(P_SAVED_HAS_WEP, false);
        player.setDynamicProperty(P_SAVED_WEP_NAME, "Bare Hands");
        player.setDynamicProperty(P_SAVED_WEP_DMG, 4);
        try { ai.triggerEvent("gurjar:unequip_weapon"); } catch {}
        updateNametag(ai);
        aiSay(ai, player, "Switched back to §eBare Hands (4 DMG)§f!");
        break;
      case 4: {
        ai.setDynamicProperty(PROP_COMBAT, true);
        try { ai.triggerEvent("gurjar:enable_combat"); } catch {}
        const target = findNearestHostileTarget(ai);
        if (isEntityValid(target)) {
          aiSay(ai, player, `Charging and attacking §c${target.typeId.replace("minecraft:", "")}§f with ${ai.getDynamicProperty(PROP_WEAPON_NAME)}!`);
        } else {
          aiSay(ai, player, "No Zombies or Monsters within 16 blocks right now — I am on guard!");
        }
        break;
      }
      case 5: {
        const nextCombat = !Boolean(ai.getDynamicProperty(PROP_COMBAT) ?? true);
        ai.setDynamicProperty(PROP_COMBAT, nextCombat);
        try {
          ai.triggerEvent(nextCombat ? "gurjar:enable_combat" : "gurjar:disable_combat");
        } catch {}
        aiSay(ai, player, `Auto-Combat Defense is now §e${nextCombat ? "ON" : "OFF"}§f!`);
        break;
      }
      case 6:
        setAIMode(ai, player, "follow");
        aiSay(ai, player, "Following you and wandering around naturally!");
        break;
      case 7:
        setAIMode(ai, player, "stay");
        break;
      case 8:
        setAIMode(ai, player, "explore");
        break;
      case 9: {
        const curMode = ai.getDynamicProperty(PROP_MODE);
        if (curMode === "fly") setAIMode(ai, player, "follow");
        else setAIMode(ai, player, "fly");
        break;
      }
      case 10: {
        const nextSpd = !Boolean(ai.getDynamicProperty(PROP_SPEED_BOOST));
        ai.setDynamicProperty(PROP_SPEED_BOOST, nextSpd);
        aiSay(ai, player, `Speed II & Parkour Jump Boost: §a${nextSpd ? "ON" : "OFF"}§f!`);
        break;
      }
      case 11:
        setAIMode(ai, player, "gather", { type: "gather_wood", goal: 12, explore: true });
        aiSay(ai, player, "Task started: Chopping up to 12 nearby wood logs into my backpack!");
        break;
      case 12:
        setAIMode(ai, player, "mine", { type: "mine_stone", goal: 16 });
        aiSay(ai, player, "Task started: Mining 16 Stone & Coal blocks into my backpack!");
        break;
      case 13:
        setAIMode(ai, player, "mine", { type: "find_ores", goal: 12, explore: true });
        aiSay(ai, player, "Task started: Scanning for Iron, Gold, Copper, Emerald & Diamond Ores!");
        break;
      case 14:
        setAIMode(ai, player, "farm", { type: "harvest_crops", goal: 14 });
        aiSay(ai, player, "Task started: Harvesting and replanting mature crops!");
        break;
      case 15:
        setAIMode(ai, player, "clear", { type: "clear_land", goal: 20 });
        aiSay(ai, player, "Task started: Clearing tall grass, bushes & flowers around you!");
        break;
      case 16: {
        const nextTorch = !Boolean(ai.getDynamicProperty(PROP_AUTO_TORCH));
        ai.setDynamicProperty(PROP_AUTO_TORCH, nextTorch);
        aiSay(ai, player, `Auto-Place Cave Torches Mode: §a${nextTorch ? "ON" : "OFF"}§f!`);
        break;
      }
      case 17:
        openBuildMenu(ai, player);
        break;
      case 18: {
        try {
          runCmd(player, "effect @s regeneration 15 1 true");
          runCmd(player, "effect @s absorption 60 1 true");
          runCmd(player, "effect @s fire_resistance 60 0 true");
          ai.getComponent("minecraft:health")?.resetToMaxValue();
          player.dimension.spawnParticle("minecraft:heart_particle", player.location);
        } catch {}
        aiSay(ai, player, "Medic Support! Gave you §aRegeneration II, Absorption Hearts & Fire Resistance§f!");
        break;
      }
      case 19: {
        let hitCount = 0;
        try {
          const nearby = ai.dimension.getEntities({ location: player.location, maxDistance: 9 });
          for (const e of nearby) {
            if (isHostileMob(e)) {
              const dx = e.location.x - player.location.x;
              const dz = e.location.z - player.location.z;
              const d = Math.max(0.1, Math.sqrt(dx * dx + dz * dz));
              e.applyDamage(8, { cause: "entityAttack", damagingEntity: ai });
              pushEntity(e, dx / d, dz / d, 1.4, 0.45);
              hitCount++;
            }
          }
          runCmd(ai.dimension, `playsound random.explode @a ${player.location.x} ${player.location.y} ${player.location.z} 0.7 1.3`);
        } catch {}
        aiSay(ai, player, `Unleashed Bodyguard Shockwave! Blasted back §e${hitCount} monster(s)§f around you!`);
        break;
      }
      case 20: {
        try {
          runCmd(player, "effect @s night_vision 180 0 true");
          runCmd(player, "effect @s water_breathing 180 0 true");
        } catch {}
        aiSay(ai, player, "Shared §bNight Vision & Water Breathing (3 Minutes)§f with you!");
        break;
      }
      case 21:
        openInventoryMenu(ai, player);
        break;
      case 22:
        dropAllBackpackLoot(ai, player);
        break;
      case 23:
        openHideDismissMenu(ai, player);
        break;
      case 24:
        openEmoteMenu(ai, player);
        break;
      case 25:
        openCreateHub(ai, player);
        break;
      case 26:
        openSurvivalHub(ai, player);
        break;
    }
  });
}

// Option [25]: v3.0 Emote Menu
function openEmoteMenu(ai, player) {
  const idleOn = ai.getDynamicProperty(PROP_IDLE_EMOTE) !== false;
  const form = new ActionFormData()
    .title("* Emotes & Animations | By GURJAR *")
    .body("§eMake AI Player+ show off a smooth animation:")
    .button(">> [01] §bHello Wave")
    .button(">> [02] §dHappy Dance (spin finish)")
    .button(">> [03] §aVictory Cheer Jump")
    .button(">> [04] §6Polite Bow")
    .button(">> [05] §eSit Down & Rest (15 sec)")
    .button(`>> [06] §3Random Idle Emotes: [ ${idleOn ? "ON" : "OFF"} ]`)
    .button(">> [07] §4Back to Main Dashboard");

  showFormSafely(player, form, (res) => {
    if (res.canceled || !isEntityValid(ai)) return;
    const sel = res.selection;
    if (sel === 6) {
      openMainDashboard(player);
      return;
    }
    if (sel === 5) {
      const next = !(ai.getDynamicProperty(PROP_IDLE_EMOTE) !== false);
      ai.setDynamicProperty(PROP_IDLE_EMOTE, next);
      aiSay(ai, player, `Random Idle Emotes: §a${next ? "ON" : "OFF"}§f!`);
      return;
    }
    const names = ["wave", "dance", "cheer", "bow", "sit"];
    const name = names[sel];
    if (!name) return;
    const mode = String(ai.getDynamicProperty(PROP_MODE) ?? "follow");
    if (activeTasks.has(ai.id)) {
      aiSay(ai, player, "I am busy with a task right now! Ask me again when I am done.");
      return;
    }
    if (mode === "fly") {
      aiSay(ai, player, "Turn off Fly / Hover mode first, then I can do that emote!");
      return;
    }
    if (mode === "hidden") return;
    try { rotateTowards(ai, player.location); } catch {}
    if (startEmote(ai, name)) {
      aiSay(ai, player, EMOTES[name][2]);
    }
  });
}

// Option [02]: Rename AI Player+ to ANY Custom Name!
function openRenameModal(ai, player) {
  const curName = getCompanionName(ai, player);
  const modal = new ModalFormData().title("* Rename AI Player+ | By GURJAR *");
  addTextField(modal, "§eType ANY Custom Name for your AI Player+ Companion:\n§7(Or leave blank to use the preset below)", "Type any name here...", curName);
  addDropdown(modal, "§bOr Pick a Quick Preset GamerTag:", ["Keep Typed Custom Name Above", "Strawberry", "Gurjar_Pro", "SlimeBro_MC", "ShadowKnight", "DiamondHunter"], 0);
  addToggle(modal, "§aPlay Greeting Wave Animation?", true);

  showFormSafely(player, modal, (res) => {
    if (!res.formValues) return;
    const typed = String(res.formValues[0] || "").trim().slice(0, 24);
    const presetIdx = Number(res.formValues[1] ?? 0);
    const doWave = Boolean(res.formValues[2]);

    const presets = ["", "Strawberry", "Gurjar_Pro", "SlimeBro_MC", "ShadowKnight", "DiamondHunter"];
    const finalName = (presetIdx > 0 ? presets[presetIdx] : typed) || "Strawberry";

    player.setDynamicProperty(P_SAVED_NAME, finalName);
    if (isEntityValid(ai)) {
      ai.setDynamicProperty(PROP_CUSTOM_NAME, finalName);
      updateNametag(ai);
      if (doWave) {
        startEmote(ai, "wave");
      }
      aiSay(ai, player, `My name is now set to §e§l${finalName}§r!`);
    } else {
      player.sendMessage(`§b§l[AI Player+]§r §fSaved custom name as §e§l${finalName}§r!`);
    }
  });
}

// Option [22]: 27-Slot Backpack & 8-Recipe Auto-Crafter
function openInventoryMenu(ai, player) {
  const inv = ai.getComponent("minecraft:inventory")?.container;
  const lines = [];
  if (inv) {
    for (let i = 0; i < inv.size; i++) {
      const it = inv.getItem(i);
      if (it) lines.push(`§bSlot ${i + 1}:§r §f${it.typeId.replace("minecraft:", "")} x${it.amount}`);
    }
  }
  const summary = lines.length > 0 ? lines.slice(0, 12).join("\n") : "§7(Backpack is currently empty)";

  const form = new ActionFormData()
    .title(`* ${getCompanionName(ai, player)} Backpack | By GURJAR *`)
    .body(`§eStored Items (${lines.length}/27 Stacks):§r\n${summary}`)
    .button(">> [01] §2Take All Items Into My Inventory")
    .button(">> [02] §1Store My Held Item Into Backpack")
    .button(">> [03] §1Auto-Craft Items (8 Survival Recipes)")
    .button(">> [04] §4Back to Main Dashboard");

  showFormSafely(player, form, (res) => {
    if (!isEntityValid(ai)) return;
    if (res.selection === 0) {
      dropAllBackpackLoot(ai, player);
    } else if (res.selection === 1) {
      const pInv = player.getComponent("minecraft:inventory")?.container;
      const slot = player.selectedSlotIndex ?? 0;
      const held = pInv?.getItem(slot);
      if (!held || held.typeId === COMMUNICATOR_ID) {
        aiSay(ai, player, "Hold an item (other than the Controller) to store in my backpack!");
        return;
      }
      if (giveItemStackToAI(ai, player, held)) {
        pInv.setItem(slot, undefined);
      }
    } else if (res.selection === 2) {
      openCraftingMenu(ai, player);
    } else if (res.selection === 3) {
      openMainDashboard(player);
    }
  });
}

function dropAllBackpackLoot(ai, player) {
  if (!isEntityValid(ai)) return;
  const inv = ai.getComponent("minecraft:inventory")?.container;
  const pInv = player.getComponent("minecraft:inventory")?.container;
  if (!inv || !pInv) return;

  let moved = 0;
  for (let i = 0; i < inv.size; i++) {
    const it = inv.getItem(i);
    if (!it) continue;
    const rem = pInv.addItem(it);
    if (rem) player.dimension.spawnItem(rem, player.location);
    inv.setItem(i, undefined);
    moved++;
  }
  aiSay(ai, player, moved > 0 ? `Transferred §a${moved} item stack(s)§f from my backpack to you!` : "My 27-slot backpack is currently empty!");
}

function openCraftingMenu(ai, player) {
  const form = new ActionFormData()
    .title("* Auto-Crafter | By GURJAR *")
    .body("§eSelect a recipe to craft using items from your inventory or AI Player+'s backpack:");

  for (let i = 0; i < CRAFT_RECIPES.length; i++) {
    const r = CRAFT_RECIPES[i];
    const reqText = r.requires.map((q) => `${q.amount}x ${q.typeId.replace("minecraft:", "")}`).join(" + ");
    form.button(`§l§2[0${i + 1}] §1${r.name}\n§8Needs: ${reqText}`);
  }
  form.button(">> [Back] §4Return to Backpack Menu");

  showFormSafely(player, form, (res) => {
    if (!isEntityValid(ai)) return;
    if (res.selection >= CRAFT_RECIPES.length) {
      openInventoryMenu(ai, player);
      return;
    }
    const recipe = CRAFT_RECIPES[res.selection];
    const lInv = ai.getComponent("minecraft:inventory")?.container;
    const pInv = player.getComponent("minecraft:inventory")?.container;

    for (const req of recipe.requires) {
      const total = countItemInContainer(lInv, req.typeId) + countItemInContainer(pInv, req.typeId);
      if (total < req.amount) {
        aiSay(ai, player, `Need §c${req.amount - total} more ${req.typeId.replace("minecraft:", "")}§f to craft ${recipe.name}.`);
        return;
      }
    }

    for (const req of recipe.requires) {
      let rem = req.amount;
      rem = consumeFromContainer(lInv, req.typeId, rem);
      if (rem > 0) consumeFromContainer(pInv, req.typeId, rem);
    }

    addItemToAIOrDrop(ai, recipe.produces.typeId, recipe.produces.amount);
    dropAllBackpackLoot(ai, player);
    aiSay(ai, player, `Crafted §a${recipe.name}§f and placed it in your inventory!`);
  });
}

function consumeFromContainer(container, typeId, amount) {
  if (!container) return amount;
  let rem = amount;
  for (let i = 0; i < container.size && rem > 0; i++) {
    const it = container.getItem(i);
    if (!it || it.typeId !== typeId) continue;
    if (it.amount <= rem) {
      rem -= it.amount;
      container.setItem(i, undefined);
    } else {
      it.amount -= rem;
      rem = 0;
      container.setItem(i, it);
    }
  }
  return rem;
}

// Option [24]: Temporarily Hide (Vanish) / Show / Dismiss Sub-Menu
function openHideDismissMenu(ai, player) {
  const cname = getCompanionName(ai, player);
  const form = new ActionFormData()
    .title(`* Manage ${cname} | By GURJAR *`)
    .body("§eChoose whether to temporarily vanish AI Player+ or dismiss him safely:")
    .button(">> [01] §1Temporarily Hide AI Player+ (Vanish)")
    .button(">> [02] §2Show / Bring Back AI Player+ Now")
    .button(">> [03] §4Dismiss & Drop All Backpack Items")
    .button(">> [04] §bFix Visibility (if you cannot see him)")
    .button(">> [05] §1Back to Main Dashboard");

  showFormSafely(player, form, (res) => {
    if (!isEntityValid(ai)) return;
    if (res.selection === 0) {
      activeTasks.delete(ai.id);
      combatTargets.delete(ai.id);
      ai.setDynamicProperty(PROP_MODE, "hidden");
      try {
        ai.triggerEvent("gurjar:set_stay");
        runCmd(ai, "effect @s invisibility 99999 1 true");
        runCmd(ai, "effect @s resistance 99999 4 true");
      } catch {}
      updateNametag(ai);
      player.sendMessage(`§b§l[AI Player+]§r §fTemporarily hid §e${cname}§f! Tap §a[01] Come Here§f in the Controller anytime to unhide him.`);
    } else if (res.selection === 1) {
      try { forceVisible(ai, true); } catch {}
      ai.teleport(
        { x: player.location.x + 1.5, y: player.location.y + 0.1, z: player.location.z + 1.5 },
        { dimension: player.dimension }
      );
      setAIMode(ai, player, "follow");
      aiSay(ai, player, "I am visible and right beside you again!");
    } else if (res.selection === 2) {
      dropAllBackpackLoot(ai, player);
      activeTasks.delete(ai.id);
      combatTargets.delete(ai.id);
      ai.remove();
      player.sendMessage(`§b§l[AI Player+]§r §fDismissed §e${cname}§f safely. Use the §bAI Player+ Controller§f anytime to spawn him again!`);
    } else if (res.selection === 3) {
      repairVisibility(ai, player);
    } else if (res.selection === 4) {
      openMainDashboard(player);
    }
  });
}

// v4.0 [Fix Visibility]: clears Invisibility, resets mode / animation, brings him next to you.
function repairVisibility(ai, player) {
  if (!isEntityValid(ai)) return;
  startLocator(ai, 20);
  try { ai.setDynamicProperty(PROP_MODE, "follow"); } catch {}
  forceVisible(ai, true);
  try {
    ai.triggerEvent("gurjar:anim_normal");
    ai.triggerEvent("gurjar:set_follow");
  } catch {}
  try {
    ai.teleport(
      { x: player.location.x + 1.5, y: player.location.y + 0.1, z: player.location.z + 1.5 },
      { dimension: player.dimension }
    );
  } catch {}
  updateNametag(ai);
  player.sendMessage({
    rawtext: [
      { text: "§b§l[AI Player+]§r §fVisibility repaired. Model check: " },
      { translate: "gurjar_aiplus.rp_status" },
      { text: "\n§7If you still see only the name tag (or the raw text 'gurjar_aiplus.rp_status'), enable the Resource Pack 'AI Player+ RP' in World > Resource Packs." }
    ]
  });
}

// ============================================================================
// EVENT LISTENERS (AIR TAP, GROUND TAP, CURSOR INTERACT, COMBAT & SPAWN)
// ============================================================================

function triggerDashboardWithDebounce(player) {
  if (!player || player.typeId !== "minecraft:player") return;
  const lastTick = menuCooldowns.get(player.id) ?? -100;
  if (system.currentTick - lastTick < 10) return;
  menuCooldowns.set(player.id, system.currentTick);
  openMainDashboard(player);
}

// 1. Air Tap / Right-Click with AI Player+ Controller
world.afterEvents.itemUse.subscribe((ev) => {
  if (ev.itemStack?.typeId === COMMUNICATOR_ID) {
    triggerDashboardWithDebounce(ev.source);
  }
});

// 2. Ground Tap with AI Player+ Controller on Mobile
if (world.afterEvents.itemUseOn) {
  world.afterEvents.itemUseOn.subscribe((ev) => {
    if (ev.itemStack?.typeId === COMMUNICATOR_ID) {
      triggerDashboardWithDebounce(ev.source);
    }
  });
}

// 3. Pointing Cursor at AI Player+ & Tapping "Open AI Player+ Menu":
//  - If holding a Sword / Pickaxe / Item -> Gives it directly to him!
//  - Otherwise -> Opens the 25-Option Control Dashboard!
if (world.afterEvents.playerInteractWithEntity) {
  world.afterEvents.playerInteractWithEntity.subscribe((ev) => {
    const { player, target } = ev;
    if (!player || target?.typeId !== COMPANION_ID) return;
    ensureInitialized(target, player);

    const lastTick = menuCooldowns.get(player.id) ?? -100;
    if (system.currentTick - lastTick < 10) return;
    menuCooldowns.set(player.id, system.currentTick);

    system.run(() => {
      const pInv = player.getComponent("minecraft:inventory")?.container;
      const slot = player.selectedSlotIndex ?? 0;
      const held = pInv?.getItem(slot);

      if (held && held.typeId !== COMMUNICATOR_ID && !player.isSneaking) {
        if (giveItemStackToAI(target, player, held)) {
          pInv.setItem(slot, undefined);
          return;
        }
      }
      openMainDashboard(player);
    });
  });
}

// 4. Owner Attacked / Zombie Combat Listener
if (world.afterEvents.entityHurt) {
  world.afterEvents.entityHurt.subscribe((ev) => {
    const { hurtEntity, damageSource } = ev;
    const attacker = damageSource?.damagingEntity;
    if (!isEntityValid(hurtEntity) || !isEntityValid(attacker)) return;

    if (hurtEntity.typeId === "minecraft:player" && attacker.typeId !== COMPANION_ID) {
      const ai = getPlayerAI(hurtEntity);
      if (isEntityValid(ai) && ai.getDynamicProperty(PROP_MODE) !== "hidden" && ai.getDynamicProperty(PROP_COMBAT)) {
        combatTargets.set(ai.id, attacker);
      }
    }

    if (attacker.typeId === "minecraft:player" && hurtEntity.typeId !== COMPANION_ID) {
      const ai = getPlayerAI(attacker);
      if (isEntityValid(ai) && ai.getDynamicProperty(PROP_MODE) !== "hidden" && ai.getDynamicProperty(PROP_COMBAT)) {
        combatTargets.set(ai.id, hurtEntity);
      }
    }

    if (hurtEntity.typeId === COMPANION_ID) {
      const ownerId = hurtEntity.getDynamicProperty(PROP_OWNER_ID);
      if (attacker.id === ownerId) {
        try {
          hurtEntity.getComponent("minecraft:health")?.resetToMaxValue();
        } catch {}
        const pInv = attacker.getComponent("minecraft:inventory")?.container;
        const slot = attacker.selectedSlotIndex ?? 0;
        const held = pInv?.getItem(slot);
        if (held && held.typeId !== COMMUNICATOR_ID && !attacker.isSneaking) {
          if (giveItemStackToAI(hurtEntity, attacker, held)) {
            pInv.setItem(slot, undefined);
            return;
          }
        }
        openMainDashboard(attacker);
      } else {
        combatTargets.set(hurtEntity.id, attacker);
      }
    }
  });
}

// 5. Auto-Give AI Player+ Controller on World Join
world.afterEvents.playerSpawn.subscribe((ev) => {
  if (!ev.initialSpawn) return;
  const player = ev.player;
  system.runTimeout(() => {
    try {
      const inv = player.getComponent("minecraft:inventory")?.container;
      if (inv && countItemInContainer(inv, COMMUNICATOR_ID) === 0) {
        inv.addItem(new ItemStack(COMMUNICATOR_ID, 1));
      }
      const aiJoin = getPlayerAI(player);
      if (isEntityValid(aiJoin) && String(aiJoin.getDynamicProperty(PROP_MODE) ?? "follow") === "hidden") {
        setAIMode(aiJoin, player, "follow");
        startLocator(aiJoin, 15);
        player.sendMessage("§b§l[AI Player+]§r §fHe was hidden last session, so I brought him back into view.");
      }
      player.sendMessage(
        "§b§l[ AI Player+ v6.0 | Create Edition | By GURJAR ]§r\n" +
        "§a>> Hold §b[ AI Player+ Controller ]§a and Tap / Right-Click to open the 25-Option Menu!\n" +
        "§e>> New: option 26 = CREATE HUB (scan, mine zinc, power machines). He now really mines & builds!"
      );
      // v4.0 VISUALS CHECK: this key lives in the Resource Pack. If the pack is active you read a green tick,
      // if it is NOT active Minecraft prints the raw key text instead -> then enable "AI Player+ RP" for this world.
      player.sendMessage({
        rawtext: [
          { text: "§7[AI Player+ visuals] " },
          { translate: "gurjar_aiplus.rp_status" },
          { text: "\n§8(If you see 'gurjar_aiplus.rp_status' above, the Resource Pack is OFF: World > Resource Packs > activate 'AI Player+ RP')" }
        ]
      });
    } catch {}
  }, 20);
});

// ============================================================================
// 6. v2.0 VISIBILITY GUARDIAN (fixes "AI Player+ is invisible" with other add-ons)
// ============================================================================
// Any Invisibility effect that did NOT come from the [Hide / Vanish] option
// (potions, witches, other add-ons' scripts/commands, old saved worlds...) is
// removed automatically every second, and the nametag is restored.
const AIPP_DIMENSIONS = ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"];

system.runInterval(() => {
  for (const dimId of AIPP_DIMENSIONS) {
    let list = [];
    try {
      list = world.getDimension(dimId).getEntities({ type: COMPANION_ID });
    } catch {
      continue;
    }
    for (const ai of list) {
      if (!isEntityValid(ai)) continue;
      const mode = String(ai.getDynamicProperty(PROP_MODE) ?? "follow");
      if (mode === "hidden") continue;
      forceVisible(ai, false);
      try {
        updateNametag(ai);
      } catch {}
    }
  }
}, 20);

// AI Player+ spawned from Spawn Egg / summon command -> always visible with nametag
if (world.afterEvents.entitySpawn) {
  world.afterEvents.entitySpawn.subscribe((ev) => {
    const ent = ev.entity;
    if (!isEntityValid(ent) || ent.typeId !== COMPANION_ID) return;
    system.runTimeout(() => {
      if (!isEntityValid(ent)) return;
      try {
        if (ent.getDynamicProperty(PROP_MODE) === "hidden") ent.setDynamicProperty(PROP_MODE, "follow");
      } catch {}
      forceVisible(ent, true);
      updateNametag(ent);
    }, 2);
  });
}

// v4.0 MEMORY CLEAN-UP: forget per-entity data when an AI Player+ dies or is removed
function forgetAI(id, keepTask) {
  const maps = [combatTargets, animLock, hurryTick, lastAtkTick, idleTicks, lastPos];
  if (!keepTask) maps.push(activeTasks);
  for (const m of maps) {
    try { m.delete(id); } catch {}
  }
}
if (world.afterEvents.entityDie) {
  world.afterEvents.entityDie.subscribe((ev) => {
    try {
      const e = ev.deadEntity;
      if (e && e.typeId === COMPANION_ID) forgetAI(e.id);
    } catch {}
  });
}
if (world.afterEvents.entityRemove) {
  world.afterEvents.entityRemove.subscribe((ev) => {
    try { forgetAI(ev.removedEntityId, true); } catch {}
  });
}

// ============================================================================
// ============================================================================
//  v6.0  —  CREATE EDITION  (real mining, safe progressive building, Create hub)
// ============================================================================
// ============================================================================

// ---------------------------------------------------------------------------
// v6.0 compatibility helpers (work on Script API 1.x and 2.x)
// ---------------------------------------------------------------------------
function pushEntity(ent, dx, dz, horiz, vert) {
  try { ent.applyKnockback({ x: dx * horiz, z: dz * horiz }, vert); return true; } catch {}
  try { ent.applyKnockback(dx, dz, horiz, vert); return true; } catch {}
  try { ent.applyImpulse({ x: dx * horiz * 0.5, y: vert, z: dz * horiz * 0.5 }); return true; } catch {}
  return false;
}

function addTextField(form, label, placeholder, def) {
  try { form.textField(label, placeholder, { defaultValue: def }); } catch { form.textField(label, placeholder, def); }
}
function addDropdown(form, label, items, defIdx) {
  try { form.dropdown(label, items, { defaultValueIndex: defIdx }); } catch { form.dropdown(label, items, defIdx); }
}
function addToggle(form, label, def) {
  try { form.toggle(label, { defaultValue: def }); } catch { form.toggle(label, def); }
}

function dist3(a, b) {
  const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}
function posKey(p) { return `${p.x},${p.y},${p.z}`; }
function safeGetBlock(dim, p) { try { return dim.getBlock(p); } catch { return undefined; } }
function isLiquidBlock(b) {
  try { return b.isLiquid === true || /^minecraft:(flowing_)?(lava|water)$/.test(b.typeId); } catch { return false; }
}
const NEIGH6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
function hasLiquidNear(dim, p) {
  for (const [dx, dy, dz] of NEIGH6) {
    const b = safeGetBlock(dim, { x: p.x + dx, y: p.y + dy, z: p.z + dz });
    if (b && isLiquidBlock(b)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Create add-on knowledge (ids verified against create_addon.mcaddon)
// ---------------------------------------------------------------------------
const CREATE_ORES = ["create:zinc_ore", "create:deepslate_zinc_ore"];
const CREATE_STONES = ["create:asurine", "create:crimsite", "create:limestone", "create:ochrum", "create:veridium"];
const CREATE_NATURAL = new Set([...CREATE_ORES, ...CREATE_STONES]);
const CREATE_FALLBACK_DROP = {
  "create:zinc_ore": "create:raw_zinc",
  "create:deepslate_zinc_ore": "create:raw_zinc"
};

let createDetected = null;
function isCreateInstalled() {
  if (createDetected !== null) return createDetected;
  try { createDetected = Boolean(BlockTypes.get("create:zinc_ore")); } catch { createDetected = false; }
  return createDetected;
}

const CREATE_CATEGORIES = [
  ["Generators", ["hand_crank", "creative_motor", "water_wheel", "large_water_wheel", "furnace_engine", "steam_engine", "windmill_bearing"]],
  ["Transmission", ["shaft", "cogwheel", "large_cogwheel", "gearbox", "vertical_gearbox", "clutch", "gearshift", "sequenced_gearshift", "rotation_speed_controller", "speedometer", "stressometer", "mechanical_belt"]],
  ["Machines", ["mechanical_press", "mechanical_drill", "mechanical_saw", "mechanical_harvester", "mechanical_mixer", "millstone", "crushing_wheel", "deployer", "mechanical_arm", "mechanical_crafter", "encased_fan", "mechanical_bearing", "blaze_burner", "weighted_ejector", "portable_storage_interface"]],
  ["Logistics & Fluids", ["depot", "basin", "chute", "chute_smart", "andesite_funnel", "brass_funnel", "andesite_tunnel", "brass_tunnel", "vault", "item_drain", "spout", "fluid_tank", "creative_fluid_tank", "glass_pipe", "pipe", "smart_fluid_pipe", "mechanical_pump", "hose_pulley", "nozzle"]]
];
const CREATE_GENERATOR_POWERABLE = ["create:hand_crank", "create:creative_motor"];

// ---------------------------------------------------------------------------
// Block safety: what the AI may / may never break
// ---------------------------------------------------------------------------
const PROTECTED_EXACT = new Set([
  "minecraft:bedrock", "minecraft:barrier", "minecraft:structure_block", "minecraft:structure_void",
  "minecraft:jigsaw", "minecraft:end_portal_frame", "minecraft:end_portal", "minecraft:portal",
  "minecraft:mob_spawner", "minecraft:chest", "minecraft:trapped_chest", "minecraft:ender_chest",
  "minecraft:barrel", "minecraft:furnace", "minecraft:blast_furnace", "minecraft:smoker",
  "minecraft:hopper", "minecraft:dropper", "minecraft:dispenser", "minecraft:crafting_table",
  "minecraft:anvil", "minecraft:enchanting_table", "minecraft:brewing_stand", "minecraft:beacon",
  "minecraft:lectern", "minecraft:bell", "minecraft:lodestone", "minecraft:respawn_anchor",
  "minecraft:obsidian", "minecraft:crying_obsidian", "minecraft:reinforced_deepslate",
  "minecraft:conduit", "minecraft:jukebox", "minecraft:note_block", "minecraft:lever",
  "minecraft:redstone_wire", "minecraft:unpowered_repeater", "minecraft:powered_repeater",
  "minecraft:unpowered_comparator", "minecraft:powered_comparator", "minecraft:observer",
  "minecraft:piston", "minecraft:sticky_piston", "minecraft:piston_arm_collision",
  "minecraft:sticky_piston_arm_collision", "minecraft:redstone_lamp", "minecraft:lit_redstone_lamp",
  "minecraft:command_block", "minecraft:repeating_command_block", "minecraft:chain_command_block",
  "minecraft:decorated_pot", "minecraft:trial_spawner", "minecraft:vault", "minecraft:campfire",
  "minecraft:soul_campfire", "minecraft:flower_pot", "minecraft:cauldron", "minecraft:bed"
]);
const PROTECTED_SUFFIX = [
  "_door", "_sign", "_hanging_sign", "_bed", "_shulker_box", "_banner", "_head", "_skull",
  "_button", "_pressure_plate", "_trapdoor", "_fence_gate", "_rail", "_command_block", "_glazed_terracotta_nope"
];
function isProtectedBlock(id) {
  if (id.startsWith("create:")) return !CREATE_NATURAL.has(id);
  if (!id.startsWith("minecraft:")) return true; // blocks of other add-ons are never touched
  if (PROTECTED_EXACT.has(id)) return true;
  for (const s of PROTECTED_SUFFIX) if (id.endsWith(s)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Real block breaking: block loot tables are used (so Create's zinc really gives
// Raw Zinc, ores give their own drops). If the game produced no drop at all the
// AI gets a sensible fallback so a task never ends with an empty backpack.
// ---------------------------------------------------------------------------
function fallbackDrop(id, taskType) {
  if (CREATE_FALLBACK_DROP[id]) return { item: CREATE_FALLBACK_DROP[id], count: 1 };
  if (CREATE_NATURAL.has(id)) return { item: id, count: 1 };
  if (taskType === "clear_land") return null;
  if (taskType === "gather_wood") return { item: id, count: 1 };
  if (taskType === "harvest_crops") {
    const m = {
      "minecraft:wheat": "minecraft:wheat", "minecraft:carrots": "minecraft:carrot",
      "minecraft:potatoes": "minecraft:potato", "minecraft:beetroot": "minecraft:beetroot"
    };
    return m[id] ? { item: m[id], count: 2 } : null;
  }
  const base = id.replace("minecraft:deepslate_", "minecraft:");
  const map = {
    "minecraft:stone": "minecraft:cobblestone", "minecraft:deepslate": "minecraft:cobbled_deepslate",
    "minecraft:coal_ore": "minecraft:coal", "minecraft:iron_ore": "minecraft:raw_iron",
    "minecraft:copper_ore": "minecraft:raw_copper", "minecraft:gold_ore": "minecraft:raw_gold",
    "minecraft:diamond_ore": "minecraft:diamond", "minecraft:emerald_ore": "minecraft:emerald",
    "minecraft:lapis_ore": "minecraft:lapis_lazuli", "minecraft:redstone_ore": "minecraft:redstone",
    "minecraft:lit_redstone_ore": "minecraft:redstone", "minecraft:quartz_ore": "minecraft:quartz",
    "minecraft:nether_gold_ore": "minecraft:gold_nugget"
  };
  if (map[base]) return { item: map[base], count: 1 };
  return { item: id, count: 1 };
}

function addStackToAI(ai, stack) {
  try {
    const inv = ai.getComponent("minecraft:inventory")?.container;
    if (!inv) return false;
    const left = inv.addItem(stack);
    return !left; // true only when everything fitted
  } catch { return false; }
}

function itemIdsNear(dim, loc) {
  const ids = new Set();
  try {
    for (const it of dim.getEntities({
      type: "minecraft:item",
      location: { x: loc.x + 0.5, y: loc.y + 0.5, z: loc.z + 0.5 },
      maxDistance: 2.6
    })) ids.add(it.id);
  } catch {}
  return ids;
}

// Picks up only the drops that appeared AFTER the break (so older stone lying around
// can never hide the fact that e.g. the zinc ore itself dropped nothing).
function collectDropsNear(ai, dim, loc, fallback, before) {
  if (!isEntityValid(ai)) return 0;
  let got = 0;
  try {
    const items = dim.getEntities({
      type: "minecraft:item",
      location: { x: loc.x + 0.5, y: loc.y + 0.5, z: loc.z + 0.5 },
      maxDistance: 2.6
    });
    for (const it of items) {
      const isNew = !before || !before.has(it.id);
      const st = it.getComponent("minecraft:item")?.itemStack;
      if (!st) continue;
      const n = st.amount;
      if (addStackToAI(ai, st)) { it.remove(); if (isNew) got += n; }
    }
  } catch {}
  if (got === 0 && fallback) addItemToAIOrDrop(ai, fallback.item, fallback.count);
  return got;
}

function breakBlockWithDrops(ai, block, taskType, afterBreak) {
  const dim = block.dimension;
  const loc = { x: block.location.x, y: block.location.y, z: block.location.z };
  const id = block.typeId;
  const before = itemIdsNear(dim, loc);
  if (isStrict(ai)) svWearForBlock(ai, id);
  let ok = false;
  try { dim.runCommand(`setblock ${loc.x} ${loc.y} ${loc.z} air destroy`); ok = true; } catch {}
  if (!ok) { try { block.setType("minecraft:air"); } catch {} }
  const fb = fallbackDrop(id, taskType);
  system.runTimeout(() => {
    collectDropsNear(ai, dim, loc, fb, before);
    if (afterBreak) { try { afterBreak(); } catch {} }
  }, 3);
  try {
    runCmd(dim, `particle minecraft:villager_happy ${loc.x + 0.5} ${loc.y + 0.5} ${loc.z + 0.5}`);
    const snd = taskType === "gather_wood" ? "dig.wood" : taskType === "clear_land" || taskType === "harvest_crops" ? "dig.grass" : "dig.stone";
    runCmd(dim, `playsound ${snd} @a ${loc.x} ${loc.y} ${loc.z} 0.9 1.0`);
  } catch {}
}

// ---------------------------------------------------------------------------
// Task definitions
// ---------------------------------------------------------------------------
const VANILLA_ORE_IDS = [
  "minecraft:coal_ore", "minecraft:iron_ore", "minecraft:copper_ore", "minecraft:gold_ore",
  "minecraft:redstone_ore", "minecraft:lit_redstone_ore", "minecraft:lapis_ore", "minecraft:diamond_ore",
  "minecraft:emerald_ore", "minecraft:deepslate_coal_ore", "minecraft:deepslate_iron_ore",
  "minecraft:deepslate_copper_ore", "minecraft:deepslate_gold_ore", "minecraft:deepslate_redstone_ore",
  "minecraft:lit_deepslate_redstone_ore", "minecraft:deepslate_lapis_ore", "minecraft:deepslate_diamond_ore",
  "minecraft:deepslate_emerald_ore", "minecraft:quartz_ore", "minecraft:nether_gold_ore"
];
const VANILLA_STONE_IDS = [
  "minecraft:stone", "minecraft:cobblestone", "minecraft:andesite", "minecraft:diorite", "minecraft:granite",
  "minecraft:deepslate", "minecraft:cobbled_deepslate", "minecraft:tuff", "minecraft:coal_ore",
  "minecraft:deepslate_coal_ore"
];
function allOreIds() { return isCreateInstalled() ? [...VANILLA_ORE_IDS, ...CREATE_ORES] : VANILLA_ORE_IDS; }

const TASK_DEFS = {
  gather_wood: {
    label: "wood logs", radius: 20, dyMin: -3, dyMax: 6, tunnel: false, timeout: 2400,
    ids: ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "pale_oak"].flatMap((w) => [`minecraft:${w}_log`, `minecraft:${w}_wood`]),
    match: (id) => id.startsWith("minecraft:") && (id.endsWith("_log") || id.endsWith("_wood"))
  },
  mine_stone: {
    label: "stone / coal", radius: 10, dyMin: -5, dyMax: 5, tunnel: true, timeout: 3000,
    ids: VANILLA_STONE_IDS, match: (id) => VANILLA_STONE_IDS.includes(id)
  },
  find_ores: {
    label: "ores", radius: 14, dyMin: -10, dyMax: 8, tunnel: true, timeout: 3600,
    get ids() { return allOreIds(); }, match: (id) => allOreIds().includes(id)
  },
  mine_zinc: {
    label: "Create Zinc Ore", radius: 20, dyMin: -16, dyMax: 16, tunnel: true, timeout: 4800,
    ids: CREATE_ORES, match: (id) => CREATE_ORES.includes(id)
  },
  mine_create_stone: {
    label: "Create natural stone", radius: 16, dyMin: -10, dyMax: 10, tunnel: true, timeout: 3600,
    ids: CREATE_STONES, match: (id) => CREATE_STONES.includes(id)
  },
  harvest_crops: {
    label: "mature crops", radius: 8, dyMin: -2, dyMax: 3, tunnel: false, replant: true, timeout: 2400,
    match: (id, block) => {
      if (!["minecraft:wheat", "minecraft:carrots", "minecraft:potatoes", "minecraft:beetroot"].includes(id)) return false;
      try { return block.permutation.getState("growth") === 7; } catch { return true; }
    }
  },
  clear_land: {
    label: "grass & flowers", radius: 8, dyMin: -2, dyMax: 3, tunnel: false, timeout: 2400,
    match: (id) => /short_grass|tall_grass|fern|dandelion|poppy|deadbush|flower/.test(id)
  }
};

function scanForTask(ai, def) {
  const dim = ai.dimension;
  const cx = Math.floor(ai.location.x), cy = Math.floor(ai.location.y), cz = Math.floor(ai.location.z);
  const r = def.radius;
  const y0 = Math.max(-64, cy + def.dyMin), y1 = Math.min(319, cy + def.dyMax);
  const out = [];
  let fast = false;
  const ids = def.ids;
  if (ids && mc.BlockVolume) {
    try {
      const vol = new mc.BlockVolume({ x: cx - r, y: y0, z: cz - r }, { x: cx + r, y: y1, z: cz + r });
      const res = dim.getBlocks(vol, { includeTypes: ids }, true);
      for (const p of res.getBlockLocationIterator()) {
        out.push({ x: p.x, y: p.y, z: p.z });
        if (out.length >= 500) break;
      }
      fast = true;
    } catch { out.length = 0; fast = false; }
  }
  if (!fast) {
    const rr = Math.min(r, 12);
    outer:
    for (let dy = y0 - cy; dy <= y1 - cy; dy++) {
      for (let dx = -rr; dx <= rr; dx++) {
        for (let dz = -rr; dz <= rr; dz++) {
          const p = { x: cx + dx, y: cy + dy, z: cz + dz };
          const b = safeGetBlock(dim, p);
          if (!b || b.isAir) continue;
          if (def.match(b.typeId, b)) {
            out.push(p);
            if (out.length >= 200) break outer;
          }
        }
      }
    }
  }
  const o = ai.location;
  out.sort((a, b) => dist3(a, o) - dist3(b, o));
  return out.slice(0, 60);
}

function nextTarget(ai, task, def) {
  const dim = ai.dimension;
  for (let pass = 0; pass < 2; pass++) {
    while (task.cache.length) {
      const c = task.cache.shift();
      if (task.bad.has(posKey(c))) continue;
      const b = safeGetBlock(dim, c);
      if (!b || b.isAir || !def.match(b.typeId, b)) continue;
      return c;
    }
    if (pass === 0) task.cache = scanForTask(ai, def).filter((p) => !task.bad.has(posKey(p)));
  }
  return null;
}

// first solid block between the AI's eye and the target (tunnelling support)
function firstBlockingCell(dim, eye, cen, tgt) {
  const dx = cen.x - eye.x, dy = cen.y - eye.y, dz = cen.z - eye.z;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const steps = Math.max(1, Math.ceil(len / 0.4));
  const seen = new Set();
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const p = { x: Math.floor(eye.x + dx * t), y: Math.floor(eye.y + dy * t), z: Math.floor(eye.z + dz * t) };
    const k = posKey(p);
    if (seen.has(k)) continue;
    seen.add(k);
    if (p.x === tgt.x && p.y === tgt.y && p.z === tgt.z) continue;
    const b = safeGetBlock(dim, p);
    if (b && !b.isAir && !isLiquidBlock(b)) return p;
  }
  return null;
}

function markBad(task, p) { task.bad.add(posKey(p)); task.target = null; task.moveTicks = 0; }

// One mining/working step. Returns true when something useful happened.
function minerStep(ai, player, task) {
  const def = TASK_DEFS[task.type];
  if (!def) return false;
  const dim = ai.dimension;
  if (!task.cache) { task.cache = []; task.bad = new Set(); task.target = null; task.moveTicks = 0; }

  let tgt = task.target;
  if (tgt) {
    const b = safeGetBlock(dim, tgt);
    if (!b || b.isAir || !def.match(b.typeId, b)) { tgt = task.target = null; }
  }
  if (!tgt) {
    const canRoam = task.explore === true || def.roam === true;
    if (task.roaming && canRoam && (task.roamTick = (task.roamTick || 0) + 1) % 4 !== 0) {
      return svRoamStep(ai, task, def);
    }
    tgt = nextTarget(ai, task, def);
    if (!tgt) {
      if (canRoam && !task.failTool) {
        task.roaming = true;
        if (svRoamStep(ai, task, def)) return true;
      }
      if (task.failTool) {
        if (!task.toolMsg) { task.toolMsg = true; aiSay(ai, player, "I need a better pickaxe for that."); }
        return false;
      }
      if (!task.noneReported) {
        task.noneReported = true;
        aiSay(ai, player, `I can't find any §e${def.label}§f within ${def.radius} blocks. ${def.tunnel ? "Take me closer / deeper (zinc spawns from Y=-63 to Y=70) and try again." : ""}`);
      }
      return false;
    }
    task.noneReported = false;
    task.roaming = false;
    task.target = tgt;
    task.moveTicks = 0;
  }

  const block = safeGetBlock(dim, tgt);
  if (!block) return false;
  const id = block.typeId;

  if (isProtectedBlock(id)) { markBad(task, tgt); return true; }
  if (def.tunnel && hasLiquidNear(dim, tgt)) { markBad(task, tgt); return true; }
  if (isStrict(ai) && svToolTier(ai, "pickaxe") < svRequiredTier(id)) {
    if (!task.toolMsg) { task.toolMsg = true; aiSay(ai, player, `I need a better pickaxe to mine ${prettyId(id.replace("minecraft:", ""))}.`); }
    task.failTool = true;
    return false;
  }

  const eye = { x: ai.location.x, y: ai.location.y + 1.4, z: ai.location.z };
  const cen = { x: tgt.x + 0.5, y: tgt.y + 0.5, z: tgt.z + 0.5 };
  const d = dist3(eye, cen);
  rotateTowards(ai, cen);

  // ---- close enough: mine it (clearing anything in the way first) ----
  if (d <= (def.tunnel ? 3.4 : 3.7)) {
    if (def.tunnel) {
      const blk = firstBlockingCell(dim, eye, cen, tgt);
      if (blk) {
        const bb = safeGetBlock(dim, blk);
        if (!bb) return false;
        if (isProtectedBlock(bb.typeId) || hasLiquidNear(dim, blk)) { markBad(task, tgt); return true; }
        if (isStrict(ai) && svToolTier(ai, "pickaxe") < svRequiredTier(bb.typeId)) { task.failTool = true; return false; }
        setAnim(ai, taskAnimForType(task.type));
        breakBlockWithDrops(ai, bb, "mine_stone");
        return true;
      }
    }
    setAnim(ai, taskAnimForType(task.type));
    const replantId = def.replant ? id : null;
    breakBlockWithDrops(ai, block, task.type, replantId ? () => {
      const nb = safeGetBlock(dim, tgt);
      if (nb && nb.isAir) { try { nb.setType(replantId); } catch {} }
    } : null);
    task.progress++;
    task.target = null;
    task.moveTicks = 0;
    return true;
  }

  // ---- surface tasks: just walk there ----
  if (!def.tunnel) {
    moveStepTowards(ai, { x: cen.x, y: ai.location.y, z: cen.z }, 0.28, false);
    task.moveTicks = (task.moveTicks || 0) + 1;
    if (task.moveTicks > 25) markBad(task, tgt);
    return true;
  }

  // ---- tunnel tasks: carve a 1x2 tunnel toward the target, one cell per step ----
  const f = { x: Math.floor(ai.location.x), y: Math.floor(ai.location.y), z: Math.floor(ai.location.z) };
  const dx = tgt.x - f.x, dy = tgt.y - f.y, dz = tgt.z - f.z;
  const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
  let cells, dest;
  if (ay > ax && ay > az) {
    if (dy < 0) { dest = { x: f.x, y: f.y - 1, z: f.z }; cells = [dest]; }
    else { dest = { x: f.x, y: f.y + 1, z: f.z }; cells = [{ x: f.x, y: f.y + 2, z: f.z }]; }
  } else {
    const sx = ax >= az ? Math.sign(dx) : 0;
    const sz = ax >= az ? 0 : Math.sign(dz);
    dest = { x: f.x + sx, y: f.y, z: f.z + sz };
    cells = [dest, { x: dest.x, y: dest.y + 1, z: dest.z }];
  }
  for (const c of cells) {
    const b = safeGetBlock(dim, c);
    if (!b) return false;
    if (isLiquidBlock(b) || hasLiquidNear(dim, c)) { markBad(task, tgt); return true; }
    if (!b.isAir) {
      if (isProtectedBlock(b.typeId)) { markBad(task, tgt); return true; }
      if (isStrict(ai) && svToolTier(ai, "pickaxe") < svRequiredTier(b.typeId)) { task.failTool = true; return false; }
      setAnim(ai, taskAnimForType(task.type));
      breakBlockWithDrops(ai, b, "mine_stone");
      return true;
    }
  }
  try {
    ai.teleport({ x: dest.x + 0.5, y: dest.y, z: dest.z + 0.5 }, { facingLocation: cen, keepVelocity: false });
  } catch {}
  task.moveTicks = (task.moveTicks || 0) + 1;
  if (task.moveTicks > 80) markBad(task, tgt);
  return true;
}

function executeTaskStepWithEffects(ai, player, task) {
  return minerStep(ai, player, task);
}

// ---------------------------------------------------------------------------
// PROGRESSIVE SAFE BUILDER (never overwrites solid blocks, shows work animation)
// ---------------------------------------------------------------------------
const buildJobs = new Map();

function getFacing(player) {
  const v = player.getViewDirection();
  if (Math.abs(v.x) > Math.abs(v.z)) return { fx: Math.sign(v.x) || 1, fz: 0, name: v.x > 0 ? "east" : "west" };
  return { fx: 0, fz: Math.sign(v.z) || 1, name: v.z > 0 ? "south" : "north" };
}

function isReplaceable(block) {
  try {
    if (block.isAir || isLiquidBlock(block)) return true;
    return /^minecraft:(short_grass|tall_grass|fern|large_fern|deadbush|snow_layer|vine|dandelion|poppy|red_flower|yellow_flower|torch)$/.test(block.typeId) || /flower/.test(block.typeId);
  } catch { return false; }
}

function makeOps(player, fn) {
  const f = getFacing(player);
  const ox = Math.floor(player.location.x), oy = Math.floor(player.location.y), oz = Math.floor(player.location.z);
  const rx = -f.fz, rz = f.fx;
  const ops = [];
  const W = (u, v, y) => ({ x: ox + rx * u + f.fx * v, y: oy + y, z: oz + rz * u + f.fz * v });
  fn(ops, W, f);
  return { ops, center: W(0, 3, 0) };
}

function startBuild(ai, player, label, built, doneMsg) {
  if (!isEntityValid(ai)) return;
  buildJobs.set(ai.id, { ops: built.ops, i: 0, dim: player.dimension, center: built.center, label, doneMsg, ownerId: player.id, placed: 0, missing: 0, strict: isStrict(ai) });
  try { setAnim(ai, "work"); } catch {}
  aiSay(ai, player, `Starting: §e${label}§f — watch me work!`);
}

system.runInterval(() => {
  for (const player of world.getAllPlayers()) {
    const ai = getPlayerAI(player);
    if (!isEntityValid(ai)) continue;
    const job = buildJobs.get(ai.id);
    if (!job) continue;
    if (dist3(ai.location, job.center) > 9) {
      moveStepTowards(ai, job.center, 0.3, false);
    } else {
      rotateTowards(ai, job.center);
    }
    let budget = 5;
    while (budget-- > 0 && job.i < job.ops.length) {
      const op = job.ops[job.i++];
      const b = safeGetBlock(job.dim, op);
      if (!b) continue;
      try {
        if (op.t === "dig") {
          if (b.isAir) continue;
          if (isLiquidBlock(b) || hasLiquidNear(job.dim, op)) { job.i = job.ops.length; job.aborted = "liquid ahead"; break; }
          if (isProtectedBlock(b.typeId)) continue;
          job.dim.runCommand(`setblock ${op.x} ${op.y} ${op.z} air destroy`);
          job.placed++;
        } else {
          if (!isReplaceable(b)) continue;
          if (op.c && job.strict && !svTake(ai, op.c, 1).length) { job.missing = (job.missing || 0) + 1; continue; }
          if (op.states) {
            try { b.setPermutation(BlockPermutation.resolve(op.id, op.states)); }
            catch { b.setType(op.id); }
          } else {
            b.setType(op.id);
          }
          job.placed++;
        }
      } catch {}
    }
    if (job.i >= job.ops.length) {
      buildJobs.delete(ai.id);
      try { runCmd(job.dim, `playsound random.levelup @a ${ai.location.x} ${ai.location.y} ${ai.location.z} 0.7 1.2`); } catch {}
      setAnim(ai, restingAnim(ai, String(ai.getDynamicProperty(PROP_MODE) ?? "follow")));
      startEmote(ai, "cheer");
      aiSay(ai, player, job.aborted
        ? `Stopped early (${job.aborted}). Placed/removed ${job.placed} blocks.`
        : `${job.doneMsg} (${job.placed} blocks${job.missing ? `, ${job.missing} skipped — ran out of materials` : ""})`);
    }
  }
}, 3);

function buildHouse(ops, W, wall, label) {
  const ck = wall.endsWith("_planks") ? "#planks" : wall;
  // 5x5 footprint, 3 high walls, flat roof, door gap facing the player
  for (let u = -2; u <= 2; u++) {
    for (let v = 1; v <= 5; v++) {
      ops.push({ t: "place", ...W(u, v, -1), id: wall, c: ck });
    }
  }
  for (let y = 0; y <= 2; y++) {
    for (let u = -2; u <= 2; u++) {
      for (let v = 1; v <= 5; v++) {
        const edge = Math.abs(u) === 2 || v === 1 || v === 5;
        if (!edge) continue;
        if (u === 0 && v === 1 && y <= 1) continue; // door gap
        const window = y === 1 && ((Math.abs(u) === 2 && v === 3) || (v === 5 && u === 0));
        if (window) continue; // open window gap (no glass needed)
        ops.push({ t: "place", ...W(u, v, y), id: wall, c: ck });
      }
    }
  }
  for (let u = -2; u <= 2; u++) for (let v = 1; v <= 5; v++) ops.push({ t: "place", ...W(u, v, 3), id: wall, c: ck });
  ops.push({ t: "place", ...W(-1, 4, 0), id: "minecraft:crafting_table", c: "minecraft:crafting_table" });
  ops.push({ t: "place", ...W(1, 4, 0), id: "minecraft:torch", states: { torch_facing_direction: "top" }, c: "minecraft:torch" });
}

function openBuildMenu(ai, player) {
  const form = new ActionFormData()
    .title("* Structure Builder | By GURJAR *")
    .body("§eAI Player+ builds right in front of you (he never destroys your existing solid blocks):")
    .button(">> [01] §2Wooden Survival Hut 5x5 (door, windows, torch, table)")
    .button(">> [02] §1Cobblestone Guard Bunker 5x5")
    .button(">> [03] §1Lit Campfire + Crafting Table")
    .button(">> [04] §112-Block Forward Bridge")
    .button(">> [05] §6Dig Mine Staircase Down (20 deep) - reach zinc depth")
    .button(">> [06] §bCreate Hub (scan / zinc / machines)")
    .button(">> [07] §4Back to Main Dashboard");

  showFormSafely(player, form, (res) => {
    if (!isEntityValid(ai)) return;
    const s = res.selection;
    if (s === 0 || s === 1) {
      const wall = s === 0 ? "minecraft:oak_planks" : "minecraft:cobblestone";
      const built = makeOps(player, (ops, W) => buildHouse(ops, W, wall));
      svStrictBuild(ai, player, s === 0 ? "Wooden Survival Hut" : "Cobblestone Guard Bunker", built,
        s === 0 ? "Hut finished with a table and torch inside!" : "Bunker finished!");
    } else if (s === 2) {
      const built = makeOps(player, (ops, W) => {
        ops.push({ t: "place", ...W(2, 2, 0), id: "minecraft:campfire", c: "minecraft:campfire" });
        ops.push({ t: "place", ...W(3, 2, 0), id: "minecraft:crafting_table", c: "minecraft:crafting_table" });
      });
      svStrictBuild(ai, player, "Campfire & Crafting Table", built, "Campfire and crafting table ready!");
    } else if (s === 3) {
      const built = makeOps(player, (ops, W) => {
        for (let v = 1; v <= 12; v++) ops.push({ t: "place", ...W(0, v, -1), id: "minecraft:oak_planks", c: "#planks" });
      });
      svStrictBuild(ai, player, "12-Block Bridge", built, "Bridge finished!");
    } else if (s === 4) {
      const built = makeOps(player, (ops, W) => {
        for (let i = 1; i <= 20; i++) {
          for (const h of [0, 1, 2]) ops.push({ t: "dig", ...W(0, i, -i + h) });
        }
      });
      startBuild(ai, player, "Mine Staircase", built, "Staircase mine finished — walk down and tell me to mine zinc!");
    } else if (s === 5) {
      openCreateHub(ai, player);
    } else if (s === 6) {
      openMainDashboard(player);
    }
  });
}

// ---------------------------------------------------------------------------
// CREATE HUB — scan, mine zinc, power generators, place machines
// ---------------------------------------------------------------------------
function compassName(dx, dz) {
  const a = (Math.atan2(dx, -dz) * 180) / Math.PI; // 0 = north, 90 = east
  const names = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return names[((Math.round(a / 45) % 8) + 8) % 8];
}
function prettyId(id) { return id.replace("create:", "").replace(/_/g, " "); }

function scanCreateSurroundings(ai, player, radius = 14) {
  if (!isEntityValid(ai)) return;
  if (!isCreateInstalled()) {
    aiSay(ai, player, "§cThe Create add-on is not active in this world§f (create:zinc_ore not found). Enable the Create RE + BE packs.");
    return;
  }
  const dim = ai.dimension;
  const cx = Math.floor(ai.location.x), cy = Math.floor(ai.location.y), cz = Math.floor(ai.location.z);
  const found = { ores: [], stones: {}, cats: {}, spinning: 0, activeGen: 0, other: 0 };
  aiSay(ai, player, `Scanning §e${radius}§f blocks around me for Create...`);
  setAnim(ai, "work");
  system.runJob((function* () {
    let n = 0;
    for (let dy = -8; dy <= 8; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (++n % 700 === 0) yield;
          const p = { x: cx + dx, y: cy + dy, z: cz + dz };
          const b = safeGetBlock(dim, p);
          if (!b || b.isAir) continue;
          const id = b.typeId;
          if (!id.startsWith("create:")) continue;
          if (CREATE_ORES.includes(id)) { found.ores.push({ ...p, id }); continue; }
          if (CREATE_STONES.includes(id)) { found.stones[id] = (found.stones[id] || 0) + 1; continue; }
          const short = id.slice(7);
          let placed = false;
          for (const [cat, list] of CREATE_CATEGORIES) {
            if (list.includes(short)) { found.cats[cat] = (found.cats[cat] || 0) + 1; placed = true; break; }
          }
          if (!placed) found.other++;
          try {
            const perm = b.permutation;
            if (perm.getState("create:is_spinning") === true) found.spinning++;
            if (perm.getState("create:active_generator") === true) found.activeGen++;
          } catch {}
        }
      }
    }
    // ---- report ----
    const o = ai.location;
    found.ores.sort((a, b) => dist3(a, o) - dist3(b, o));
    const lines = [`§b§l[Create Scan]§r §7radius ${radius}`];
    if (found.ores.length) {
      const nr = found.ores[0];
      lines.push(`§6Zinc ore: §f${found.ores.length} blocks — nearest §e${Math.round(dist3(nr, o))}m ${compassName(nr.x - o.x, nr.z - o.z)}§f at §a${nr.x} ${nr.y} ${nr.z}`);
    } else {
      lines.push("§6Zinc ore: §7none nearby (it spawns underground, Y -63 to 70)");
    }
    const st = Object.entries(found.stones).map(([k, v]) => `${prettyId(k)} x${v}`).join(", ");
    lines.push(`§6Natural stone: §f${st || "none"}`);
    const cats = Object.entries(found.cats).map(([k, v]) => `${k} ${v}`).join(" | ");
    lines.push(`§aMachines & parts: §f${cats || "none"}${found.other ? ` | other ${found.other}` : ""}`);
    if (Object.keys(found.cats).length) lines.push(`§dSpinning machines: §f${found.spinning} §7| §dActive generators: §f${found.activeGen}`);
    if (isEntityValid(player)) player.sendMessage(lines.join("\n"));
    // glowing markers through walls on the nearest ores
    let ticks = 0;
    const marks = found.ores.slice(0, 12);
    if (marks.length) {
      const h = system.runInterval(() => {
        ticks += 10;
        for (const m of marks) {
          try { dim.spawnParticle("minecraft:endrod", { x: m.x + 0.5, y: m.y + 1.1, z: m.z + 0.5 }); } catch {}
        }
        if (ticks >= 200) system.clearRun(h);
      }, 10);
    }
    if (isEntityValid(ai)) setAnim(ai, restingAnim(ai, String(ai.getDynamicProperty(PROP_MODE) ?? "follow")));
  })());
}

// ---- power generators through Create's official cross-pack API ----
const pendingPower = new Map();
system.afterEvents.scriptEventReceive.subscribe((ev) => {
  if (ev.id !== "create_compat:registration_ack") return;
  let data;
  try { data = JSON.parse(ev.message || "{}"); } catch { return; }
  const rid = data.requestId;
  if (!rid || !String(rid).startsWith("aip_")) return;
  const rec = pendingPower.get(rid);
  if (!rec) return;
  pendingPower.delete(rid);
  rec.batch.done++;
  if (data.ok) rec.batch.ok++; else rec.batch.err = rec.batch.err || String(data.error || "unknown error");
  if (rec.batch.done >= rec.batch.total) {
    const pl = world.getAllPlayers().find((p) => p.id === rec.batch.playerId);
    if (pl) {
      pl.sendMessage(rec.batch.ok === rec.batch.total
        ? `§b§l[AI Player+]§r §aPowered ${rec.batch.ok} Create generator(s) at ${rec.batch.rpm} RPM!`
        : `§b§l[AI Player+]§r §e${rec.batch.ok}/${rec.batch.total} generators accepted the command.${rec.batch.err ? " §7(" + rec.batch.err + ")" : ""}`);
    }
  }
});

let powerSeq = 0;
function powerGenerators(ai, player, rpm) {
  if (!isCreateInstalled()) { aiSay(ai, player, "§cCreate add-on not detected in this world."); return; }
  const dim = ai.dimension;
  const cx = Math.floor(ai.location.x), cy = Math.floor(ai.location.y), cz = Math.floor(ai.location.z);
  const gens = [];
  const r = 16;
  for (let dy = -6; dy <= 6; dy++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
    const b = safeGetBlock(dim, { x: cx + dx, y: cy + dy, z: cz + dz });
    if (b && CREATE_GENERATOR_POWERABLE.includes(b.typeId)) gens.push(b.location);
  }
  if (!gens.length) {
    aiSay(ai, player, "I don't see any §eHand Crank§f or §eCreative Motor§f within 16 blocks. Place one near me first!");
    return;
  }
  const batch = { total: gens.length, done: 0, ok: 0, err: "", rpm, playerId: player.id };
  setAnim(ai, "work");
  system.run(() => {
    for (const g of gens.slice(0, 24)) {
      const rid = `aip_${++powerSeq}`;
      pendingPower.set(rid, { batch });
      try {
        system.sendScriptEvent("create_compat:set_generator_rpm", JSON.stringify({
          dimension: dim.id, x: g.x, y: g.y, z: g.z, rpm, requestId: rid
        }));
      } catch (e) { pendingPower.delete(rid); batch.done++; batch.err = String(e); }
    }
    batch.total = Math.min(batch.total, 24);
  });
  system.runTimeout(() => {
    if (isEntityValid(ai)) setAnim(ai, restingAnim(ai, String(ai.getDynamicProperty(PROP_MODE) ?? "follow")));
  }, 40);
}

function openPowerMenu(ai, player) {
  const rpms = [0, 8, 16, 32, 64, 128, 256, -32, -64, -128];
  const modal = new ModalFormData().title("* Power Create Generators *");
  addDropdown(modal, "§eRPM to set on every Hand Crank / Creative Motor within 16 blocks\n§7(negative = reverse direction, 0 = stop)", rpms.map(String), 3);
  showFormSafely(player, modal, (res) => {
    if (!res.formValues || !isEntityValid(ai)) return;
    const rpm = rpms[Number(res.formValues[0] ?? 3)] ?? 32;
    powerGenerators(ai, player, rpm);
  });
}

// ---- place Create blocks the same way a player would (correct orientation) ----
const CREATE_PLACEABLES = [
  ["Hand Crank", "create:hand_crank"], ["Creative Motor", "create:creative_motor"], ["Shaft", "create:shaft"],
  ["Cogwheel", "create:cogwheel"], ["Large Cogwheel", "create:large_cogwheel"], ["Gearbox", "create:gearbox"],
  ["Mechanical Press", "create:mechanical_press"], ["Mechanical Drill", "create:mechanical_drill"],
  ["Mechanical Saw", "create:mechanical_saw"], ["Millstone", "create:millstone"],
  ["Crushing Wheel", "create:crushing_wheel"], ["Encased Fan", "create:encased_fan"],
  ["Depot", "create:depot"], ["Basin", "create:basin"], ["Water Wheel", "create:water_wheel"],
  ["Andesite Casing", "create:andesite_casing"], ["Zinc Block", "create:zinc_block"]
];
const FACE_VEC = { up: [0, 1, 0], down: [0, -1, 0], north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0] };

function orientationStates(typeId, faceClicked, facingName, pitchFacing) {
  const cand = [
    ["minecraft:block_face", faceClicked],
    ["minecraft:facing_direction", pitchFacing || facingName],
    ["minecraft:cardinal_direction", facingName]
  ];
  const states = {};
  for (const [k, v] of cand) {
    try { BlockPermutation.resolve(typeId, { ...states, [k]: v }); states[k] = v; } catch {}
  }
  return states;
}

function takeFromBackpack(ai, typeId) {
  try {
    const inv = ai.getComponent("minecraft:inventory")?.container;
    if (!inv) return false;
    for (let i = 0; i < inv.size; i++) {
      const it = inv.getItem(i);
      if (it && it.typeId === typeId) {
        if (it.amount <= 1) inv.setItem(i, undefined); else { it.amount -= 1; inv.setItem(i, it); }
        return true;
      }
    }
  } catch {}
  return false;
}

function placeCreateBlock(ai, player, typeId, count, lineMode) {
  if (!isCreateInstalled()) { aiSay(ai, player, "§cCreate add-on not detected in this world."); return; }
  let hit;
  try { hit = player.getBlockFromViewDirection({ maxDistance: 10 }); } catch {}
  if (!hit || !hit.block) { aiSay(ai, player, "Look at a block (within 10 blocks) so I know where to place it!"); return; }
  const face = String(hit.face).toLowerCase();
  const fv = FACE_VEC[face] || [0, 1, 0];
  const base = { x: hit.block.location.x + fv[0], y: hit.block.location.y + fv[1], z: hit.block.location.z + fv[2] };
  const f = getFacing(player);
  let pitchFacing = f.name;
  try {
    const pitch = player.getRotation().x;
    if (pitch < -50) pitchFacing = "up"; else if (pitch > 50) pitchFacing = "down";
  } catch {}
  const dim = player.dimension;
  const ops = [];
  for (let i = 0; i < count; i++) {
    const p = lineMode ? { x: base.x + f.fx * i, y: base.y, z: base.z + f.fz * i } : base;
    const faceName = lineMode ? (f.fx !== 0 ? "east" : "north") : face;
    ops.push({ t: "place", ...p, id: typeId, states: orientationStates(typeId, faceName, f.name, pitchFacing) });
  }
  let used = 0;
  for (let i = 0; i < ops.length; i++) if (takeFromBackpack(ai, typeId)) used++;
  buildJobs.set(ai.id, {
    ops, i: 0, dim, center: base, label: prettyId(typeId), ownerId: player.id, placed: 0,
    doneMsg: `Placed ${prettyId(typeId)} x${count} like you would (${used} from my backpack, ${count - used} free)`
  });
  setAnim(ai, "work");
  aiSay(ai, player, `Placing §e${prettyId(typeId)}§f x${count}...`);
}

function openPlaceMenu(ai, player, lineMode) {
  const modal = new ModalFormData().title(lineMode ? "* Create Shaft/Part Line *" : "* Place Create Block *");
  addDropdown(modal, "§eWhat should I place where you are looking?", CREATE_PLACEABLES.map((x) => x[0]), lineMode ? 2 : 0);
  if (lineMode) addDropdown(modal, "§eHow many in a straight line (in the direction you face)?", ["4", "6", "8", "12", "16"], 2);
  showFormSafely(player, modal, (res) => {
    if (!res.formValues || !isEntityValid(ai)) return;
    const typeId = CREATE_PLACEABLES[Number(res.formValues[0] ?? 0)][1];
    const count = lineMode ? Number(["4", "6", "8", "12", "16"][Number(res.formValues[1] ?? 2)]) : 1;
    placeCreateBlock(ai, player, typeId, count, lineMode);
  });
}

function openCreateHub(ai, player) {
  const on = isCreateInstalled();
  const form = new ActionFormData()
    .title("* Create Hub | AI Player+ x Create *")
    .body(on
      ? "§aCreate add-on detected!§r\n§eI can scan, mine Zinc & Create stone, power generators and place machines for you."
      : "§cCreate add-on NOT detected in this world.§r\n§7Activate the Create RE + Create BE packs, then reopen this hub.")
    .button(">> [01] §bScan Create (ores, stone, machines, RPM)")
    .button(">> [02] §6Mine Zinc Ore (x24) - tunnels to it")
    .button(">> [03] §6Mine Create Stone: Limestone/Asurine/... (x24)")
    .button(">> [04] §dPower Generators (set RPM)")
    .button(">> [05] §aPlace a Create Block Where I Look")
    .button(">> [06] §aBuild a Shaft / Part Line")
    .button(">> [07] §6Dig Mine Staircase Down (20 deep)")
    .button(">> [08] §4Back to Main Dashboard");
  showFormSafely(player, form, (res) => {
    if (!isEntityValid(ai)) return;
    switch (res.selection) {
      case 0: scanCreateSurroundings(ai, player, 14); break;
      case 1:
        setAIMode(ai, player, "mine", { type: "mine_zinc", goal: 24, explore: true });
        aiSay(ai, player, "Task started: hunting §6Create Zinc Ore§f — I will dig tunnels to reach it!");
        break;
      case 2:
        setAIMode(ai, player, "mine", { type: "mine_create_stone", goal: 24 });
        aiSay(ai, player, "Task started: mining Create natural stone (Asurine, Crimsite, Limestone, Ochrum, Veridium)!");
        break;
      case 3: openPowerMenu(ai, player); break;
      case 4: openPlaceMenu(ai, player, false); break;
      case 5: openPlaceMenu(ai, player, true); break;
      case 6: {
        const built = makeOps(player, (ops, W) => {
          for (let i = 1; i <= 20; i++) for (const h of [0, 1, 2]) ops.push({ t: "dig", ...W(0, i, -i + h) });
        });
        startBuild(ai, player, "Mine Staircase", built, "Staircase mine finished — walk down and tell me to mine zinc!");
        break;
      }
      case 7: openMainDashboard(player); break;
    }
  });
}

// ---------------------------------------------------------------------------
// Locator particles (help you find him if the Resource Pack is not drawing him)
// ---------------------------------------------------------------------------
function startLocator(ai, seconds = 15) {
  let t = 0;
  const h = system.runInterval(() => {
    t += 10;
    if (!isEntityValid(ai) || t > seconds * 20) { system.clearRun(h); return; }
    try { ai.dimension.spawnParticle("minecraft:endrod", { x: ai.location.x, y: ai.location.y + 2.2, z: ai.location.z }); } catch {}
  }, 10);
}

const CREATE_RECIPES_DB = {"create:copycat_panel":[{"o":2,"s":"t","i":{"minecraft:iron_nugget":1,"create:andesite_alloy":1}}],"create:copycat_step":[{"o":2,"s":"t","i":{"minecraft:iron_nugget":1,"create:andesite_alloy":1}}],"create:metal_girder":[{"o":4,"s":"t","i":{"create:andesite_alloy":6,"minecraft:iron_ingot":1}}],"create:zinc_ingot":[{"o":1,"s":"f","i":{"create:raw_zinc":1}},{"o":1,"s":"f","i":{"create:crushed_raw_zinc":1}},{"o":1,"s":"t","i":{"create:zinc_nugget":9}},{"o":1,"s":"f","i":{"create:raw_zinc":1}},{"o":9,"s":"t","i":{"create:zinc_block":1}}],"create:propeller":[{"o":1,"s":"t","i":{"create:iron_sheet":4,"create:andesite_alloy":1}}],"create:whisk":[{"o":1,"s":"t","i":{"create:andesite_alloy":2,"create:iron_sheet":5}}],"create:brass_hand":[{"o":1,"s":"t","i":{"create:andesite_alloy":1,"create:brass_sheet":4}}],"create:transmitter":[{"o":1,"s":"t","i":{"minecraft:lightning_rod":1,"create:copper_sheet":3,"minecraft:redstone":1}}],"create:electron_tube":[{"o":1,"s":"t","i":{"create:polished_rose_quartz":1,"create:iron_sheet":1}}],"create:redstone_link":[{"o":2,"s":"t","i":{"create:transmitter":1,"create:andesite_casing":1}}],"minecraft:gold_ingot":[{"o":1,"s":"f","i":{"create:crushed_raw_gold":1}}],"create:rose_quartz":[{"o":1,"s":"t","i":{"minecraft:quartz":1,"minecraft:redstone":8}}],"create:experience_nugget":[{"o":9,"s":"t","i":{"create:experience_block":1}}],"minecraft:cake":[{"o":1,"s":"t","i":{"minecraft:milk_bucket":1,"minecraft:sugar":2,"minecraft:egg":1,"create:dough":1}}],"minecraft:copper_ingot":[{"o":1,"s":"f","i":{"create:crushed_raw_copper":1}}],"minecraft:iron_ingot":[{"o":1,"s":"f","i":{"create:crushed_raw_iron":1}}],"create:experience_block":[{"o":1,"s":"t","i":{"create:experience_nugget":9}}],"create:andesite_alloy":[{"o":2,"s":"t","i":{"create:zinc_nugget":2,"minecraft:andesite":2}},{"o":2,"s":"t","i":{"minecraft:iron_nugget":2,"minecraft:andesite":2}}],"create:brass_ingot":[{"o":1,"s":"t","i":{"create:brass_nugget":9}},{"o":9,"s":"t","i":{"create:brass_block":1}}],"create:brass_block":[{"o":1,"s":"t","i":{"create:brass_ingot":9}}],"minecraft:bread":[{"o":1,"s":"f","i":{"create:dough":1}}],"minecraft:slime_ball":[{"o":1,"s":"t","i":{"create:dough":1,"minecraft:lime_dye":1}}],"create:brass_nugget":[{"o":9,"s":"t","i":{"create:brass_ingot":1}}],"create:zinc_block":[{"o":1,"s":"t","i":{"create:zinc_ingot":9}}],"create:zinc_nugget":[{"o":9,"s":"t","i":{"create:zinc_ingot":1}}],"create:glass_door":[{"o":1,"s":"t","i":{"minecraft:wooden_door":1,"create:vertical_framed_glass_connected":1}}],"create:copper_door":[{"o":1,"s":"t","i":{"minecraft:wooden_door":1,"create:copper_casing":1}}],"create:rose_quartz_lamp":[{"o":1,"s":"t","i":{"create:polished_rose_quartz":1,"minecraft:redstone":1,"create:zinc_ingot":1}}],"create:brass_door":[{"o":1,"s":"t","i":{"minecraft:wooden_door":1,"create:brass_casing":1}}],"create:desk_bell":[{"o":1,"s":"t","i":{"create:andesite_casing":1,"create:golden_sheet":1}}],"create:redstone_link_receiver":[{"o":1,"s":"t","i":{"minecraft:redstone_torch":1,"create:redstone_link":2,"create:brass_casing":1,"create:brass_sheet":1}}],"create:andesite_door":[{"o":1,"s":"t","i":{"minecraft:wooden_door":1,"create:andesite_casing":1}}],"create:fluid_tank":[{"o":1,"s":"t","i":{"create:copper_sheet":2,"minecraft:barrel":1}}],"create:yellow_seat":[{"o":1,"s":"t","i":{"minecraft:yellow_wool":1,"minecraft:wooden_slab":1}}],"create:cyan_seat":[{"o":1,"s":"t","i":{"minecraft:cyan_wool":1,"minecraft:wooden_slab":1}}],"create:white_seat":[{"o":1,"s":"t","i":{"minecraft:white_wool":1,"minecraft:wooden_slab":1}}],"create:magenta_seat":[{"o":1,"s":"t","i":{"minecraft:magenta_wool":1,"minecraft:wooden_slab":1}}],"create:orange_seat":[{"o":1,"s":"t","i":{"minecraft:orange_wool":1,"minecraft:wooden_slab":1}}],"create:light_gray_seat":[{"o":1,"s":"t","i":{"minecraft:light_gray_wool":1,"minecraft:wooden_slab":1}}],"create:lime_seat":[{"o":1,"s":"t","i":{"minecraft:lime_wool":1,"minecraft:wooden_slab":1}}],"create:brown_seat":[{"o":1,"s":"t","i":{"minecraft:brown_wool":1,"minecraft:wooden_slab":1}}],"create:blue_seat":[{"o":1,"s":"t","i":{"minecraft:blue_wool":1,"minecraft:wooden_slab":1}}],"create:green_seat":[{"o":1,"s":"t","i":{"minecraft:green_wool":1,"minecraft:wooden_slab":1}}],"create:purple_seat":[{"o":1,"s":"t","i":{"minecraft:purple_wool":1,"minecraft:wooden_slab":1}}],"create:red_seat":[{"o":1,"s":"t","i":{"minecraft:red_wool":1,"minecraft:wooden_slab":1}}],"create:black_seat":[{"o":1,"s":"t","i":{"minecraft:black_wool":1,"minecraft:wooden_slab":1}}],"create:pink_seat":[{"o":1,"s":"t","i":{"minecraft:pink_wool":1,"minecraft:wooden_slab":1}}],"create:gray_seat":[{"o":1,"s":"t","i":{"minecraft:gray_wool":1,"minecraft:wooden_slab":1}}],"create:light_blue_seat":[{"o":1,"s":"t","i":{"minecraft:light_blue_wool":1,"minecraft:wooden_slab":1}}],"create:large_water_wheel":[{"o":1,"s":"t","i":{"#planks":8,"create:water_wheel":1}}],"create:steam_engine":[{"o":1,"s":"t","i":{"create:golden_sheet":1,"create:andesite_alloy":1,"minecraft:copper_block":1}}],"create:hand_crank":[{"o":1,"s":"t","i":{"minecraft:oak_planks":3,"create:andesite_alloy":1}}],"create:water_wheel":[{"o":1,"s":"t","i":{"#planks":8,"create:shaft":1}}],"create:furnace_engine":[{"o":1,"s":"t","i":{"create:brass_sheet":4,"create:brass_casing":4,"create:flywheel":1}}],"create:flywheel":[{"o":1,"s":"t","i":{"create:brass_ingot":8,"create:shaft":1}}],"create:spout":[{"o":1,"s":"t","i":{"create:copper_casing":1,"minecraft:dried_kelp":1}}],"create:black_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:black_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:orange_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:orange_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:light_blue_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:light_blue_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:mechanical_bearing":[{"o":1,"s":"t","i":{"minecraft:wooden_slab":1,"create:andesite_casing":1,"create:shaft":1}}],"create:purple_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:purple_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:brass_funnel":[{"o":2,"s":"t","i":{"create:electron_tube":1,"create:brass_ingot":1,"minecraft:dried_kelp":1}}],"create:smart_fluid_pipe":[{"o":1,"s":"t","i":{"create:brass_sheet":1,"create:pipe":1,"create:electron_tube":1}}],"create:mechanical_crafter":[{"o":3,"s":"t","i":{"create:electron_tube":1,"create:brass_casing":1,"minecraft:crafting_table":1}}],"create:depot":[{"o":1,"s":"t","i":{"create:andesite_alloy":1,"create:andesite_casing":1}}],"create:deployer":[{"o":1,"s":"t","i":{"create:electron_tube":1,"create:andesite_casing":1,"create:brass_hand":1}}],"create:magenta_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:magenta_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:encased_fan":[{"o":1,"s":"t","i":{"create:shaft":1,"create:andesite_casing":1,"create:propeller":1}}],"create:brown_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:brown_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:cyan_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:cyan_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:mechanical_drill":[{"o":2,"s":"t","i":{"create:andesite_alloy":3,"minecraft:iron_ingot":1,"create:andesite_casing":1}}],"create:smart_observer":[{"o":1,"s":"t","i":{"create:electron_tube":1,"create:brass_casing":1,"minecraft:observer":1}}],"create:mechanical_press":[{"o":1,"s":"t","i":{"create:shaft":1,"create:andesite_casing":1,"minecraft:iron_block":1}}],"create:basin":[{"o":1,"s":"t","i":{"create:andesite_alloy":5}}],"create:yellow_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:yellow_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:windmill_sail":[{"o":2,"s":"t","i":{"minecraft:white_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:gray_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:gray_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:brass_tunnel":[{"o":2,"s":"t","i":{"create:electron_tube":1,"create:brass_ingot":2,"minecraft:dried_kelp":2}}],"create:empty_blaze_burner":[{"o":1,"s":"t","i":{"create:iron_sheet":4,"minecraft:netherrack":1}}],"create:weighted_ejector":[{"o":1,"s":"t","i":{"create:golden_sheet":1,"create:depot":1,"create:cogwheel":1}}],"create:millstone":[{"o":1,"s":"t","i":{"create:cogwheel":1,"create:andesite_casing":1,"minecraft:stone":1}}],"create:mechanical_harvester":[{"o":1,"s":"t","i":{"create:andesite_alloy":4,"create:iron_sheet":2,"create:andesite_casing":1}}],"create:andesite_tunnel":[{"o":2,"s":"t","i":{"create:andesite_alloy":3,"minecraft:dried_kelp":2}}],"create:chute":[{"o":4,"s":"t","i":{"create:iron_sheet":2,"minecraft:iron_ingot":1}}],"create:andesite_funnel":[{"o":2,"s":"t","i":{"create:andesite_alloy":1,"minecraft:dried_kelp":1}}],"create:lime_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:lime_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:blue_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:blue_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:windmill_bearing":[{"o":1,"s":"t","i":{"minecraft:wooden_slab":1,"minecraft:stone":1,"create:shaft":1}}],"create:chute_smart":[{"o":1,"s":"t","i":{"create:brass_sheet":1,"create:chute":1,"create:electron_tube":1}}],"create:hatch":[{"o":1,"s":"t","i":{"create:andesite_alloy":1,"minecraft:iron_trapdoor":1}}],"create:mechanical_arm":[{"o":1,"s":"t","i":{"create:brass_sheet":3,"create:andesite_alloy":1,"create:precision_mechanism":1,"create:brass_casing":1}}],"create:vault":[{"o":1,"s":"t","i":{"create:iron_sheet":2,"minecraft:barrel":1}}],"create:red_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:red_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:light_gray_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:light_gray_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:item_drain":[{"o":1,"s":"t","i":{"minecraft:iron_bars":1,"create:copper_casing":1}}],"create:pink_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:pink_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:mechanical_pump":[{"o":1,"s":"t","i":{"create:cogwheel":1,"create:pipe":1}}],"create:mechanical_saw":[{"o":1,"s":"t","i":{"create:iron_sheet":3,"minecraft:iron_ingot":1,"create:andesite_casing":1}}],"create:green_windmill_sail":[{"o":2,"s":"t","i":{"minecraft:green_wool":1,"minecraft:stick":2,"create:andesite_alloy":1}}],"create:cart_assembler":[{"o":1,"s":"t","i":{"create:andesite_alloy":2,"minecraft:redstone":1,"minecraft:oak_log":2}}],"create:portable_storage_interface":[{"o":1,"s":"t","i":{"create:iron_sheet":1,"minecraft:barrel":2,"create:andesite_casing":1,"create:andesite_alloy":1}}],"create:nozzle":[{"o":1,"s":"t","i":{"create:andesite_alloy":4,"minecraft:white_wool":1}}],"create:mechanical_mixer":[{"o":1,"s":"t","i":{"create:cogwheel":1,"create:andesite_casing":1,"create:whisk":1}}],"create:pipe":[{"o":4,"s":"t","i":{"create:copper_sheet":2,"minecraft:copper_ingot":1}}],"create:polished_cut_andesite":[{"o":4,"s":"t","i":{"create:cut_andesite":4}}],"create:cut_dripstone_slab":[{"o":6,"s":"t","i":{"create:cut_dripstone":3}}],"create:cut_asurine":[{"o":2,"s":"t","i":{"create:asurine":2}}],"create:cut_deepslate_bricks_stairs":[{"o":4,"s":"t","i":{"create:cut_deepslate_bricks":6}}],"create:cut_andesite_pillar":[{"o":2,"s":"t","i":{"create:cut_andesite":2}}],"create:cut_ochrum_slab":[{"o":6,"s":"t","i":{"create:cut_ochrum":3}}],"create:small_calcite_bricks_stairs":[{"o":4,"s":"t","i":{"create:small_calcite_bricks":6}}],"create:cut_andesite_slab":[{"o":6,"s":"t","i":{"create:cut_andesite":3}}],"create:polished_cut_diorite_stairs":[{"o":4,"s":"t","i":{"create:polished_cut_diorite":6}}],"create:cut_veridium_slab":[{"o":6,"s":"t","i":{"create:cut_veridium":3}}],"create:small_dripstone_bricks_stairs":[{"o":4,"s":"t","i":{"create:small_dripstone_bricks":6}}],"create:cut_veridium_bricks_stairs":[{"o":4,"s":"t","i":{"create:cut_veridium_bricks":6}}],"create:cut_calcite_pillar":[{"o":2,"s":"t","i":{"create:cut_calcite":2}}],"create:cut_deepslate_stairs":[{"o":4,"s":"t","i":{"create:cut_deepslate":6}}],"create:cut_andesite_bricks_slab":[{"o":6,"s":"t","i":{"create:cut_andesite_bricks":3}}],"create:small_deepslate_bricks_stairs":[{"o":4,"s":"t","i":{"create:small_deepslate_bricks":6}}],"create:small_limestone_bricks_stairs":[{"o":4,"s":"t","i":{"create:small_limestone_bricks":6}}],"create:crimsite":[{"o":4,"s":"t","i":{"minecraft:andesite":4,"minecraft:red_dye":1}}],"create:polished_cut_tuff":[{"o":4,"s":"t","i":{"create:cut_tuff":4}}],"create:cut_calcite_bricks":[{"o":4,"s":"t","i":{"create:polished_cut_calcite":4}}],"create:cut_veridium_bricks_slab":[{"o":6,"s":"t","i":{"create:cut_veridium_bricks":3}}],"create:cut_ochrum_bricks":[{"o":4,"s":"t","i":{"create:polished_cut_ochrum":4}}],"create:small_diorite_bricks_slab":[{"o":6,"s":"t","i":{"create:small_diorite_bricks":3}}],"create:cut_granite":[{"o":4,"s":"t","i":{"minecraft:polished_granite":4}}],"create:small_veridium_bricks_stairs":[{"o":4,"s":"t","i":{"create:small_veridium_bricks":6}}],"create:polished_cut_crimsite":[{"o":4,"s":"t","i":{"create:cut_crimsite":4}}],"create:small_andesite_bricks_slab":[{"o":6,"s":"t","i":{"create:small_andesite_bricks":3}}],"create:cut_calcite":[{"o":4,"s":"t","i":{"minecraft:calcite":4}}],"create:cut_veridium_stairs":[{"o":4,"s":"t","i":{"create:cut_veridium":6}}],"create:small_tuff_bricks_stairs":[{"o":4,"s":"t","i":{"create:small_tuff_bricks":6}}],"create:polished_cut_calcite":[{"o":4,"s":"t","i":{"create:cut_calcite":4}}],"create:cut_tuff":[{"o":2,"s":"t","i":{"minecraft:polished_tuff":2}}],"create:polished_cut_granite_stairs":[{"o":4,"s":"t","i":{"create:polished_cut_granite":6}}],"create:polished_cut_dripstone":[{"o":4,"s":"t","i":{"create:cut_dripstone":4}}],"create:cut_tuff_slab":[{"o":6,"s":"t","i":{"create:cut_tuff":3}}],"create:cut_limestone_bricks_stairs":[{"o":4,"s":"t","i":{"create:cut_limestone_bricks":6}}],"create:cut_deepslate_pillar":[{"o":2,"s":"t","i":{"create:cut_deepslate":2}}],"create:small_asurine_bricks":[{"o":4,"s":"t","i":{"create:cut_asurine_bricks":4}}],"create:cut_diorite_bricks":[{"o":4,"s":"t","i":{"create:polished_cut_diorite":4}}],"create:polished_cut_dripstone_stairs":[{"o":4,"s":"t","i":{"create:polished_cut_dripstone":6}}],"create:cut_granite_bricks":[{"o":4,"s":"t","i":{"create:polished_cut_granite":4}}],"create:cut_asurine_slab":[{"o":6,"s":"t","i":{"create:cut_asurine":3}}],"create:cut_diorite_bricks_stairs":[{"o":4,"s":"t","i":{"create:cut_diorite_bricks":6}}],"create:cut_crimsite_bricks":[{"o":4,"s":"t","i":{"create:polished_cut_crimsite":4}}],"create:cut_dripstone_bricks_slab":[{"o":6,"s":"t","i":{"create:cut_dripstone_bricks":3}}],"create:cut_deepslate_bricks_slab":[{"o":6,"s":"t","i":{"create:cut_deepslate_bricks":3}}],"create:polished_cut_andesite_slab":[{"o":6,"s":"t","i":{"create:polished_cut_andesite":3}}],"create:polished_cut_tuff_slab":[{"o":6,"s":"t","i":{"create:polished_cut_tuff":3}}],"create:cut_crimsite_pillar":[{"o":2,"s":"t","i":{"create:cut_crimsite":2}}],"create:cut_diorite":[{"o":4,"s":"t","i":{"minecraft:polished_diorite":4}}],"create:cut_calcite_bricks_slab":[{"o":6,"s":"t","i":{"create:cut_calcite_bricks":3}}],"create:cut_asurine_bricks_stairs":[{"o":4,"s":"t","i":{"create:cut_asurine_bricks":6}}],"create:cut_veridium":[{"o":2,"s":"t","i":{"create:veridium":2}}],"create:cut_asurine_bricks":[{"o":4,"s":"t","i":{"create:polished_cut_asurine":4}}],"create:cut_calcite_bricks_stairs":[{"o":4,"s":"t","i":{"create:cut_calcite_bricks":6}}],"create:cut_dripstone_bricks_stairs":[{"o":4,"s":"t","i":{"create:cut_dripstone_bricks":6}}],"create:small_dripstone_bricks_slab":[{"o":6,"s":"t","i":{"create:small_dripstone_bricks":3}}],"create:cut_andesite_bricks_stairs":[{"o":4,"s":"t","i":{"create:cut_andesite_bricks":6}}],"create:small_diorite_bricks":[{"o":4,"s":"t","i":{"create:cut_diorite_bricks":4}}],"create:polished_cut_dripstone_slab":[{"o":6,"s":"t","i":{"create:polished_cut_dripstone":3}}],"create:polished_cut_ochrum_slab":[{"o":6,"s":"t","i":{"create:polished_cut_ochrum":3}}],"create:cut_tuff_bricks_stairs":[{"o":4,"s":"t","i":{"create:cut_tuff_bricks":6}}],"create:cut_crimsite_slab":[{"o":6,"s":"t","i":{"create:cut_crimsite":3}}],"create:cut_diorite_bricks_slab":[{"o":6,"s":"t","i":{"create:cut_diorite_bricks":3}}],"create:limestone":[{"o":4,"s":"t","i":{"minecraft:calcite":4,"minecraft:bone_meal":1}}],"create:small_calcite_bricks":[{"o":4,"s":"t","i":{"create:cut_calcite_bricks":4}}],"create:polished_cut_deepslate_stairs":[{"o":4,"s":"t","i":{"create:polished_cut_deepslate":6}}],"create:cut_limestone_pillar":[{"o":2,"s":"t","i":{"create:cut_limestone":2}}],"create:cut_granite_pillar":[{"o":2,"s":"t","i":{"create:cut_granite":2}}],"create:small_tuff_bricks":[{"o":4,"s":"t","i":{"create:cut_tuff_bricks":4}}],"create:cut_andesite":[{"o":4,"s":"t","i":{"minecraft:polished_andesite":4}}],"create:cut_crimsite":[{"o":2,"s":"t","i":{"create:crimsite":2}}],"create:cut_diorite_slab":[{"o":6,"s":"t","i":{"create:cut_diorite":3}}],"create:cut_andesite_stairs":[{"o":4,"s":"t","i":{"create:cut_andesite":6}}],"create:cut_ochrum_pillar":[{"o":2,"s":"t","i":{"create:cut_ochrum":2}}],"create:ochrum":[{"o":4,"s":"t","i":{"minecraft:andesite":4,"minecraft:yellow_dye":1}}],"create:cut_calcite_slab":[{"o":6,"s":"t","i":{"create:cut_calcite":3}}],"create:small_dripstone_bricks":[{"o":4,"s":"t","i":{"create:cut_dripstone_bricks":4}}],"create:polished_cut_calcite_slab":[{"o":6,"s":"t","i":{"create:polished_cut_calcite":3}}],"create:polished_cut_limestone_stairs":[{"o":4,"s":"t","i":{"create:polished_cut_limestone":6}}],"create:cut_crimsite_stairs":[{"o":4,"s":"t","i":{"create:cut_crimsite":6}}],"create:cut_granite_bricks_slab":[{"o":6,"s":"t","i":{"create:cut_granite_bricks":3}}],"create:polished_cut_veridium_stairs":[{"o":4,"s":"t","i":{"create:polished_cut_veridium":6}}],"create:small_crimsite_bricks_slab":[{"o":6,"s":"t","i":{"create:small_crimsite_bricks":3}}],"create:polished_cut_veridium":[{"o":4,"s":"t","i":{"create:cut_veridium":4}}],"create:polished_cut_asurine_stairs":[{"o":4,"s":"t","i":{"create:polished_cut_asurine":6}}],"create:cut_tuff_pillar":[{"o":2,"s":"t","i":{"create:cut_tuff":2}}],"create:cut_ochrum_stairs":[{"o":4,"s":"t","i":{"create:cut_ochrum":6}}],"create:cut_crimsite_bricks_slab":[{"o":6,"s":"t","i":{"create:cut_crimsite_bricks":3}}],"create:polished_cut_ochrum":[{"o":4,"s":"t","i":{"create:cut_ochrum":4}}],"create:asurine":[{"o":4,"s":"t","i":{"minecraft:andesite":4,"minecraft:blue_dye":1}}],"create:small_ochrum_bricks":[{"o":4,"s":"t","i":{"create:cut_ochrum_bricks":4}}],"create:cut_limestone_bricks_slab":[{"o":6,"s":"t","i":{"create:cut_limestone_bricks":3}}],"create:cut_limestone_bricks":[{"o":4,"s":"t","i":{"create:polished_cut_limestone":4}}],"create:cut_ochrum":[{"o":2,"s":"t","i":{"create:ochrum":2}}],"create:cut_crimsite_bricks_stairs":[{"o":4,"s":"t","i":{"create:cut_crimsite_bricks":6}}],"create:polished_cut_deepslate":[{"o":4,"s":"t","i":{"create:cut_deepslate":4}}],"create:cut_diorite_stairs":[{"o":4,"s":"t","i":{"create:cut_diorite":6}}],"create:small_granite_bricks":[{"o":4,"s":"t","i":{"create:cut_granite_bricks":4}}],"create:polished_cut_veridium_slab":[{"o":6,"s":"t","i":{"create:polished_cut_veridium":3}}],"create:small_deepslate_bricks":[{"o":4,"s":"t","i":{"create:cut_deepslate_bricks":4}}],"create:small_crimsite_bricks":[{"o":4,"s":"t","i":{"create:cut_crimsite_bricks":4}}],"create:small_andesite_bricks":[{"o":4,"s":"t","i":{"create:cut_andesite_bricks":4}}],"create:small_crimsite_bricks_stairs":[{"o":4,"s":"t","i":{"create:small_crimsite_bricks":6}}],"create:small_granite_bricks_stairs":[{"o":4,"s":"t","i":{"create:small_granite_bricks":6}}],"create:small_asurine_bricks_stairs":[{"o":4,"s":"t","i":{"create:small_asurine_bricks":6}}],"create:cut_tuff_stairs":[{"o":4,"s":"t","i":{"create:cut_tuff":6}}],"create:cut_ochrum_bricks_slab":[{"o":6,"s":"t","i":{"create:cut_ochrum_bricks":3}}],"create:small_asurine_bricks_slab":[{"o":6,"s":"t","i":{"create:small_asurine_bricks":3}}],"create:cut_dripstone":[{"o":4,"s":"t","i":{"minecraft:dripstone_block":4}}],"create:cut_granite_stairs":[{"o":4,"s":"t","i":{"create:cut_granite":6}}],"create:cut_deepslate_bricks":[{"o":4,"s":"t","i":{"create:polished_cut_deepslate":4}}],"create:cut_ochrum_bricks_stairs":[{"o":4,"s":"t","i":{"create:cut_ochrum_bricks":6}}],"create:polished_cut_deepslate_slab":[{"o":6,"s":"t","i":{"create:polished_cut_deepslate":3}}],"create:cut_asurine_bricks_slab":[{"o":6,"s":"t","i":{"create:cut_asurine_bricks":3}}],"create:small_ochrum_bricks_stairs":[{"o":4,"s":"t","i":{"create:small_ochrum_bricks":6}}],"create:cut_dripstone_stairs":[{"o":4,"s":"t","i":{"create:cut_dripstone":6}}],"create:cut_asurine_pillar":[{"o":2,"s":"t","i":{"create:cut_asurine":2}}],"create:small_calcite_bricks_slab":[{"o":6,"s":"t","i":{"create:small_calcite_bricks":3}}],"create:cut_tuff_bricks":[{"o":4,"s":"t","i":{"create:polished_cut_tuff":4}}],"create:cut_granite_bricks_stairs":[{"o":4,"s":"t","i":{"create:cut_granite_bricks":6}}],"create:cut_limestone_stairs":[{"o":4,"s":"t","i":{"create:cut_limestone":6}}],"create:polished_cut_crimsite_stairs":[{"o":4,"s":"t","i":{"create:polished_cut_crimsite":6}}],"create:polished_cut_calcite_stairs":[{"o":4,"s":"t","i":{"create:polished_cut_calcite":6}}],"create:small_andesite_bricks_stairs":[{"o":4,"s":"t","i":{"create:small_andesite_bricks":6}}],"create:small_deepslate_bricks_slab":[{"o":6,"s":"t","i":{"create:small_deepslate_bricks":3}}],"create:cut_andesite_bricks":[{"o":4,"s":"t","i":{"create:polished_cut_andesite":4}}],"create:polished_cut_tuff_stairs":[{"o":4,"s":"t","i":{"create:polished_cut_tuff":6}}],"create:cut_deepslate":[{"o":2,"s":"t","i":{"minecraft:polished_deepslate":2}}],"create:cut_limestone_slab":[{"o":6,"s":"t","i":{"create:cut_limestone":3}}],"create:polished_cut_granite":[{"o":4,"s":"t","i":{"create:cut_granite":4}}],"create:cut_tuff_bricks_slab":[{"o":6,"s":"t","i":{"create:cut_tuff_bricks":3}}],"create:cut_deepslate_slab":[{"o":6,"s":"t","i":{"create:cut_deepslate":3}}],"create:small_ochrum_bricks_slab":[{"o":6,"s":"t","i":{"create:small_ochrum_bricks":3}}],"create:cut_calcite_stairs":[{"o":4,"s":"t","i":{"create:cut_calcite":6}}],"create:small_veridium_bricks_slab":[{"o":6,"s":"t","i":{"create:small_veridium_bricks":3}}],"create:polished_cut_ochrum_stairs":[{"o":4,"s":"t","i":{"create:polished_cut_ochrum":6}}],"create:polished_cut_limestone":[{"o":4,"s":"t","i":{"create:cut_limestone":4}}],"create:cut_dripstone_bricks":[{"o":4,"s":"t","i":{"create:polished_cut_dripstone":4}}],"create:veridium":[{"o":4,"s":"t","i":{"minecraft:andesite":4,"minecraft:green_dye":1}}],"create:small_tuff_bricks_slab":[{"o":6,"s":"t","i":{"create:small_tuff_bricks":3}}],"create:cut_veridium_bricks":[{"o":4,"s":"t","i":{"create:polished_cut_veridium":4}}],"create:small_granite_bricks_slab":[{"o":6,"s":"t","i":{"create:small_granite_bricks":3}}],"create:polished_cut_asurine_slab":[{"o":6,"s":"t","i":{"create:polished_cut_asurine":3}}],"create:cut_dripstone_pillar":[{"o":2,"s":"t","i":{"create:cut_dripstone":2}}],"create:cut_asurine_stairs":[{"o":4,"s":"t","i":{"create:cut_asurine":6}}],"create:polished_cut_granite_slab":[{"o":6,"s":"t","i":{"create:polished_cut_granite":3}}],"create:polished_cut_limestone_slab":[{"o":6,"s":"t","i":{"create:polished_cut_limestone":3}}],"create:polished_cut_asurine":[{"o":4,"s":"t","i":{"create:cut_asurine":4}}],"create:polished_cut_diorite":[{"o":4,"s":"t","i":{"create:cut_diorite":4}}],"create:small_limestone_bricks":[{"o":4,"s":"t","i":{"create:cut_limestone_bricks":4}}],"create:small_veridium_bricks":[{"o":4,"s":"t","i":{"create:cut_veridium_bricks":4}}],"create:cut_granite_slab":[{"o":6,"s":"t","i":{"create:cut_granite":3}}],"create:polished_cut_andesite_stairs":[{"o":4,"s":"t","i":{"create:polished_cut_andesite":6}}],"create:polished_cut_crimsite_slab":[{"o":6,"s":"t","i":{"create:polished_cut_crimsite":3}}],"create:polished_cut_diorite_slab":[{"o":6,"s":"t","i":{"create:polished_cut_diorite":3}}],"create:small_limestone_bricks_slab":[{"o":6,"s":"t","i":{"create:small_limestone_bricks":3}}],"create:small_diorite_bricks_stairs":[{"o":4,"s":"t","i":{"create:small_diorite_bricks":6}}],"create:cut_diorite_pillar":[{"o":2,"s":"t","i":{"create:cut_diorite":2}}],"create:cut_limestone":[{"o":2,"s":"t","i":{"create:limestone":2}}],"create:cut_veridium_pillar":[{"o":2,"s":"t","i":{"create:cut_veridium":2}}],"create:acacia_window_connected":[{"o":2,"s":"t","i":{"minecraft:acacia_planks":3,"minecraft:glass":1}}],"create:small_rose_quartz_tiles":[{"o":4,"s":"t","i":{"create:rose_quartz_tiles":4}}],"create:ornate_iron_window_connected":[{"o":2,"s":"t","i":{"minecraft:iron_nugget":3,"minecraft:glass":1}}],"create:cherry_window_connected":[{"o":2,"s":"t","i":{"minecraft:cherry_planks":3,"minecraft:glass":1}}],"create:crimson_window_connected":[{"o":2,"s":"t","i":{"minecraft:crimson_planks":3,"minecraft:glass":1}}],"create:ladder_copper":[{"o":3,"s":"t","i":{"minecraft:copper_ingot":7}}],"create:radial_chassis":[{"o":3,"s":"t","i":{"minecraft:oak_log":3,"create:andesite_alloy":2}}],"create:warped_window_connected":[{"o":2,"s":"t","i":{"minecraft:warped_planks":3,"minecraft:glass":1}}],"create:sticker":[{"o":1,"s":"t","i":{"create:andesite_alloy":2,"minecraft:slime_ball":1,"minecraft:redstone":2,"minecraft:cobblestone":1}}],"create:jungle_window_connected":[{"o":2,"s":"t","i":{"minecraft:jungle_planks":3,"minecraft:glass":1}}],"create:bamboo_window_connected":[{"o":2,"s":"t","i":{"minecraft:bamboo_planks":3,"minecraft:glass":1}}],"create:ladder_andesite":[{"o":3,"s":"t","i":{"create:andesite_alloy":7}}],"create:spruce_window_connected":[{"o":2,"s":"t","i":{"minecraft:spruce_planks":3,"minecraft:glass":1}}],"create:ladder_brass":[{"o":3,"s":"t","i":{"create:brass_nugget":7}}],"create:whistle":[{"o":1,"s":"t","i":{"create:golden_sheet":1,"minecraft:copper_ingot":1}}],"create:dark_oak_window_connected":[{"o":2,"s":"t","i":{"minecraft:dark_oak_planks":3,"minecraft:glass":1}}],"create:oak_window_connected":[{"o":2,"s":"t","i":{"minecraft:oak_planks":3,"minecraft:glass":1}}],"create:industrial_iron_window":[{"o":2,"s":"t","i":{"create:industrial_iron_block":3,"minecraft:glass":1}}],"create:birch_window_connected":[{"o":2,"s":"t","i":{"minecraft:birch_planks":3,"minecraft:glass":1}}],"create:rose_quartz_block":[{"o":1,"s":"t","i":{"create:polished_rose_quartz":4}}],"create:rose_quartz_tiles":[{"o":4,"s":"t","i":{"create:rose_quartz_block":4}}],"create:weathered_iron_window":[{"o":2,"s":"t","i":{"create:weathered_iron_block":3,"minecraft:glass":1}}],"create:mangrove_window_connected":[{"o":2,"s":"t","i":{"minecraft:mangrove_planks":3,"minecraft:glass":1}}],"create:vertical_gearbox":[{"o":1,"s":"t","i":{"create:gearbox":1}}],"create:speedometer":[{"o":2,"s":"t","i":{"minecraft:compass":1,"create:andesite_casing":2}}],"create:gearbox":[{"o":1,"s":"t","i":{"create:cogwheel":4,"create:andesite_casing":1}}],"create:large_cogwheel":[{"o":2,"s":"t","i":{"create:shaft":1,"#planks":2}}],"create:hose_pulley":[{"o":1,"s":"t","i":{"create:copper_casing":1,"minecraft:dried_kelp_block":1,"create:copper_sheet":1}}],"create:cogwheel":[{"o":2,"s":"t","i":{"create:shaft":1,"#planks":1}}],"create:rotation_speed_controller":[{"o":1,"s":"t","i":{"create:precision_mechanism":1,"create:brass_casing":1}}],"create:sequenced_gearshift":[{"o":1,"s":"t","i":{"create:brass_casing":1,"create:cogwheel":1,"create:electron_tube":1}}],"create:gearshift":[{"o":1,"s":"t","i":{"create:cogwheel":1,"create:andesite_casing":1,"minecraft:redstone":1}}],"create:clutch":[{"o":2,"s":"t","i":{"create:andesite_casing":2,"create:shaft":2,"minecraft:redstone":1}}],"create:shaft":[{"o":8,"s":"t","i":{"create:andesite_alloy":2}}],"create:stressometer":[{"o":1,"s":"t","i":{"create:speedometer":1}}],"create:mechanical_belt":[{"o":1,"s":"t","i":{"minecraft:dried_kelp":6}}],"create:wrench":[{"o":1,"s":"t","i":{"create:golden_sheet":3,"create:cogwheel":1,"minecraft:stick":1}}],"create:goggles":[{"o":1,"s":"t","i":{"minecraft:string":1,"minecraft:glass":2,"create:golden_sheet":1}}],"create:red_sand_paper":[{"o":1,"s":"t","i":{"minecraft:paper":1,"minecraft:red_sand":1}}],"create:super_glue":[{"o":1,"s":"t","i":{"minecraft:slime_ball":2,"create:iron_sheet":1,"minecraft:iron_nugget":1}}],"create:sand_paper":[{"o":1,"s":"t","i":{"minecraft:paper":1,"minecraft:sand":1}}]};
const BLUEPRINTS = {"metals_farm":{"name":"Metals Farm (5x5x7)","size":[5,5,7],"blocks":[{"x":0,"y":0,"z":0,"id":"create:gearbox","st":{},"approx":false},{"x":0,"y":0,"z":1,"id":"create:shaft","st":{"minecraft:block_face":"north"},"approx":true},{"x":0,"y":0,"z":2,"id":"create:cogwheel","st":{"minecraft:facing_direction":"north"},"approx":true},{"x":0,"y":0,"z":5,"id":"create:gearbox","st":{},"approx":false},{"x":0,"y":0,"z":6,"id":"create:cogwheel","st":{"minecraft:facing_direction":"north"},"approx":true},{"x":1,"y":0,"z":6,"id":"create:cogwheel","st":{"minecraft:facing_direction":"north"},"approx":true},{"x":2,"y":0,"z":0,"id":"create:shaft","st":{"minecraft:block_face":"east"},"approx":true},{"x":2,"y":0,"z":1,"id":"create:gearbox","st":{},"approx":false},{"x":2,"y":0,"z":2,"id":"create:pipe","st":{},"approx":true},{"x":2,"y":0,"z":3,"id":"create:pipe","st":{},"approx":true},{"x":2,"y":0,"z":4,"id":"create:pipe","st":{},"approx":true},{"x":2,"y":0,"z":5,"id":"create:pipe","st":{},"approx":true},{"x":2,"y":0,"z":6,"id":"create:mechanical_pump","st":{"minecraft:facing_direction":"north"},"approx":true},{"x":3,"y":0,"z":0,"id":"create:shaft","st":{"minecraft:block_face":"east"},"approx":true},{"x":4,"y":0,"z":0,"id":"create:gearbox","st":{},"approx":false},{"x":4,"y":0,"z":1,"id":"create:cogwheel","st":{"minecraft:facing_direction":"north"},"approx":true},{"x":0,"y":1,"z":0,"id":"create:crushing_wheel","st":{"minecraft:facing_direction":"north"},"approx":true},{"x":0,"y":1,"z":1,"id":"create:gearbox","st":{},"approx":false},{"x":0,"y":1,"z":2,"id":"create:cogwheel","st":{"minecraft:facing_direction":"north"},"approx":true},{"x":1,"y":1,"z":2,"id":"create:andesite_funnel","st":{"minecraft:cardinal_direction":"west"},"approx":true},{"x":1,"y":1,"z":3,"id":"create:andesite_funnel","st":{"minecraft:cardinal_direction":"west"},"approx":true},{"x":1,"y":1,"z":4,"id":"create:andesite_funnel","st":{"minecraft:cardinal_direction":"west"},"approx":true},{"x":1,"y":1,"z":5,"id":"create:andesite_funnel","st":{"minecraft:cardinal_direction":"west"},"approx":true},{"x":2,"y":1,"z":0,"id":"create:crushing_wheel","st":{"minecraft:facing_direction":"north"},"approx":true},{"x":2,"y":1,"z":1,"id":"create:gearbox","st":{},"approx":false},{"x":2,"y":1,"z":2,"id":"create:basin","st":{},"approx":false},{"x":2,"y":1,"z":3,"id":"create:basin","st":{},"approx":false},{"x":2,"y":1,"z":4,"id":"create:basin","st":{},"approx":false},{"x":2,"y":1,"z":5,"id":"create:basin","st":{},"approx":false},{"x":2,"y":1,"z":6,"id":"create:mechanical_pump","st":{"minecraft:facing_direction":"north"},"approx":true},{"x":3,"y":1,"z":1,"id":"create:andesite_funnel","st":{"minecraft:cardinal_direction":"south"},"approx":true},{"x":3,"y":1,"z":2,"id":"create:brass_funnel","st":{"minecraft:cardinal_direction":"east"},"approx":true},{"x":3,"y":1,"z":3,"id":"create:brass_funnel","st":{"minecraft:cardinal_direction":"east"},"approx":true},{"x":3,"y":1,"z":4,"id":"create:brass_funnel","st":{"minecraft:cardinal_direction":"east"},"approx":true},{"x":3,"y":1,"z":5,"id":"create:brass_funnel","st":{"minecraft:cardinal_direction":"east"},"approx":true},{"x":4,"y":1,"z":0,"id":"create:crushing_wheel","st":{"minecraft:facing_direction":"north"},"approx":true},{"x":4,"y":1,"z":1,"id":"create:cogwheel","st":{"minecraft:facing_direction":"north"},"approx":true},{"x":2,"y":2,"z":1,"id":"create:cogwheel","st":{"minecraft:facing_direction":"east"},"approx":true},{"x":2,"y":2,"z":2,"id":"create:chute","st":{},"approx":true},{"x":2,"y":2,"z":3,"id":"create:chute","st":{},"approx":true},{"x":2,"y":2,"z":4,"id":"create:chute","st":{},"approx":true},{"x":2,"y":2,"z":5,"id":"create:chute","st":{},"approx":true},{"x":3,"y":2,"z":0,"id":"create:brass_funnel","st":{"minecraft:cardinal_direction":"west"},"approx":true},{"x":3,"y":2,"z":2,"id":"create:encased_fan","st":{"minecraft:facing_direction":"north"},"approx":true},{"x":3,"y":2,"z":3,"id":"create:shaft","st":{"minecraft:block_face":"north"},"approx":false},{"x":3,"y":2,"z":4,"id":"create:gearbox","st":{},"approx":false},{"x":3,"y":2,"z":6,"id":"minecraft:barrel","st":{},"approx":false},{"x":4,"y":2,"z":0,"id":"create:vault","st":{},"approx":true},{"x":4,"y":2,"z":1,"id":"create:vault","st":{},"approx":true},{"x":4,"y":2,"z":2,"id":"create:vault","st":{},"approx":true},{"x":4,"y":2,"z":4,"id":"create:large_cogwheel","st":{"minecraft:facing_direction":"east"},"approx":true},{"x":1,"y":3,"z":2,"id":"create:chute","st":{},"approx":true},{"x":1,"y":3,"z":3,"id":"create:chute","st":{},"approx":true},{"x":1,"y":3,"z":4,"id":"create:chute","st":{},"approx":true},{"x":1,"y":3,"z":5,"id":"create:chute","st":{},"approx":true},{"x":2,"y":3,"z":0,"id":"create:large_cogwheel","st":{"minecraft:facing_direction":"east"},"approx":true},{"x":2,"y":3,"z":1,"id":"create:gearbox","st":{},"approx":false},{"x":2,"y":3,"z":2,"id":"create:mechanical_press","st":{"minecraft:cardinal_direction":"south"},"approx":true},{"x":2,"y":3,"z":3,"id":"create:mechanical_press","st":{"minecraft:cardinal_direction":"south"},"approx":true},{"x":2,"y":3,"z":4,"id":"create:mechanical_press","st":{"minecraft:cardinal_direction":"north"},"approx":true},{"x":2,"y":3,"z":5,"id":"create:mechanical_press","st":{"minecraft:cardinal_direction":"north"},"approx":true},{"x":3,"y":3,"z":6,"id":"create:andesite_funnel","st":{"minecraft:cardinal_direction":"north"},"approx":true},{"x":4,"y":3,"z":0,"id":"create:vault","st":{},"approx":true},{"x":4,"y":3,"z":1,"id":"create:vault","st":{},"approx":true},{"x":4,"y":3,"z":2,"id":"create:vault","st":{},"approx":true},{"x":4,"y":3,"z":5,"id":"create:cogwheel","st":{"minecraft:facing_direction":"east"},"approx":true},{"x":1,"y":4,"z":2,"id":"minecraft:chest","st":{"minecraft:cardinal_direction":"south"},"approx":false},{"x":1,"y":4,"z":3,"id":"minecraft:chest","st":{"minecraft:cardinal_direction":"south"},"approx":false},{"x":1,"y":4,"z":4,"id":"minecraft:chest","st":{"minecraft:cardinal_direction":"south"},"approx":false},{"x":1,"y":4,"z":5,"id":"minecraft:chest","st":{"minecraft:cardinal_direction":"south"},"approx":false},{"x":2,"y":4,"z":2,"id":"minecraft:chest","st":{"minecraft:cardinal_direction":"south"},"approx":false},{"x":2,"y":4,"z":3,"id":"minecraft:chest","st":{"minecraft:cardinal_direction":"south"},"approx":false},{"x":2,"y":4,"z":4,"id":"minecraft:chest","st":{"minecraft:cardinal_direction":"south"},"approx":false},{"x":2,"y":4,"z":5,"id":"minecraft:chest","st":{"minecraft:cardinal_direction":"south"},"approx":false},{"x":3,"y":4,"z":0,"id":"create:brass_funnel","st":{"minecraft:cardinal_direction":"west"},"approx":true},{"x":3,"y":4,"z":2,"id":"create:brass_funnel","st":{"minecraft:cardinal_direction":"east"},"approx":true},{"x":3,"y":4,"z":3,"id":"create:brass_funnel","st":{"minecraft:cardinal_direction":"east"},"approx":true},{"x":3,"y":4,"z":4,"id":"create:brass_funnel","st":{"minecraft:cardinal_direction":"east"},"approx":true},{"x":3,"y":4,"z":5,"id":"create:brass_funnel","st":{"minecraft:cardinal_direction":"east"},"approx":true},{"x":4,"y":4,"z":0,"id":"create:vault","st":{},"approx":true},{"x":4,"y":4,"z":1,"id":"create:vault","st":{},"approx":true},{"x":4,"y":4,"z":2,"id":"create:vault","st":{},"approx":true}],"manual":{"belt":20,"crushing_wheel_controller":2}}};


// ============================================================================
// ============================================================================
//  v7.0  —  STRAWBERRY SURVIVAL EDITION
//  Real survival start (empty backpack), crafting planner, base + chests,
//  hunger, hunting, tool tiers, respawn at base, blueprint building,
//  Groq/LLM command interface.
// ============================================================================
// ============================================================================

const SV_PROP = "gurjar:sv";
const PROP_STRICT = "gurjar:strict";
const svMap = new Map();      // ai.id -> survival state (runtime + persisted subset)
const svWalk = new Map();     // ai.id -> walking state

function svOwner(ai) {
  const id = ai.getDynamicProperty(PROP_OWNER_ID);
  return world.getAllPlayers().find((p) => p.id === id) ?? null;
}
function svGet(ai) {
  let s = svMap.get(ai.id);
  if (s) return s;
  s = { on: false, base: null, spots: {}, chests: [], food: 20, fuel: 0, project: null, act: null, pending: null, blocked: {}, lastSay: {}, wish: "" };
  try {
    const raw = ai.getDynamicProperty(SV_PROP);
    if (raw) Object.assign(s, JSON.parse(String(raw)));
  } catch {}
  s.act = null; s.pending = null;
  svMap.set(ai.id, s);
  return s;
}
function svSave(ai) {
  const s = svMap.get(ai.id);
  if (!s) return;
  try {
    ai.setDynamicProperty(SV_PROP, JSON.stringify({ on: s.on, base: s.base, spots: s.spots, chests: s.chests, food: s.food, fuel: s.fuel, project: s.project, blocked: s.blocked }));
  } catch {}
}
function svResumeMode(ai) { return svGet(ai).on ? "auto" : "follow"; }
function svEnsureAuto(ai, player) {
  const sv = svGet(ai);
  sv.on = true;
  if (String(ai.getDynamicProperty(PROP_MODE) ?? "follow") !== "auto" && !activeTasks.has(ai.id)) setAIMode(ai, player, "auto");
  if (!sv.base) svSetBase(ai, player, true);
}
function svSay(ai, key, msg, everyTicks = 600) {
  const s = svGet(ai);
  const now = system.currentTick;
  if (s.lastSay[key] && now - s.lastSay[key] < everyTicks) return;
  s.lastSay[key] = now;
  const p = svOwner(ai);
  if (p) aiSay(ai, p, msg);
}
function isStrict(ai) { return ai.getDynamicProperty(PROP_STRICT) !== false; }

// ---------------------------------------------------------------------------
// Item keys & backpack helpers
// ---------------------------------------------------------------------------
function keyOf(id) {
  if (id.startsWith("minecraft:")) {
    if (id.endsWith("_planks")) return "#planks";
    if (/_(log|stem)$/.test(id) || /^minecraft:(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak)_wood$/.test(id)) return "#logs";
  }
  return id;
}
function nk(k) { // normalise recipe ingredient keys
  if (k === "#planks" || k === "minecraft:wooden_slab") return "#planks";
  if (k === "#wslab") return "#planks";
  return keyOf(k);
}
function svContainer(ai) { try { return ai.getComponent("minecraft:inventory")?.container; } catch { return undefined; } }
function svCounts(container) {
  const m = new Map();
  if (!container) return m;
  for (let i = 0; i < container.size; i++) {
    const it = container.getItem(i);
    if (!it) continue;
    const k = keyOf(it.typeId);
    m.set(k, (m.get(k) || 0) + it.amount);
    if (k !== it.typeId) m.set(it.typeId, (m.get(it.typeId) || 0) + it.amount);
  }
  return m;
}
function svUsedSlots(ai) {
  const c = svContainer(ai); if (!c) return 0;
  let n = 0; for (let i = 0; i < c.size; i++) if (c.getItem(i)) n++;
  return n;
}
function svTake(ai, key, n) {
  const inv = svContainer(ai); const out = [];
  if (!inv) return out;
  let left = n;
  for (let i = 0; i < inv.size && left > 0; i++) {
    const it = inv.getItem(i);
    if (!it) continue;
    if (keyOf(it.typeId) !== key && it.typeId !== key) continue;
    const t = Math.min(left, it.amount);
    out.push({ typeId: it.typeId, amount: t });
    left -= t;
    if (it.amount <= t) inv.setItem(i, undefined); else { it.amount -= t; inv.setItem(i, it); }
  }
  return out;
}
function svGive(ai, id, n) {
  const inv = svContainer(ai);
  let one;
  try { one = new ItemStack(id, 1); } catch { return false; }
  const mx = one.maxAmount || 64;
  let left = n;
  while (left > 0) {
    const c = Math.min(left, mx);
    const st = new ItemStack(id, c);
    let rest;
    try { rest = inv ? inv.addItem(st) : st; } catch { rest = st; }
    if (rest) { try { ai.dimension.spawnItem(rest, ai.location); } catch {} }
    left -= c;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Recipes (Create ones are generated from the Create add-on's own recipe files)
// ---------------------------------------------------------------------------
const RECIPES = {};
function addRecipes(src) {
  for (const [out, alts] of Object.entries(src)) {
    const key = nk(out);
    for (const a of alts) {
      const ing = {};
      for (const [k, c] of Object.entries(a.i)) { const kk = nk(k); ing[kk] = (ing[kk] || 0) + c; }
      (RECIPES[key] = RECIPES[key] || []).push({ o: a.o, s: a.s, i: ing });
    }
  }
}
(function buildRecipes() {
  const V = {
    "#planks": [{ o: 4, s: "h", i: { "#logs": 1 } }],
    "minecraft:stick": [{ o: 4, s: "h", i: { "#planks": 2 } }],
    "minecraft:crafting_table": [{ o: 1, s: "h", i: { "#planks": 4 } }],
    "minecraft:chest": [{ o: 1, s: "t", i: { "#planks": 8 } }],
    "minecraft:furnace": [{ o: 1, s: "t", i: { "minecraft:cobblestone": 8 } }],
    "minecraft:torch": [{ o: 4, s: "t", i: { "minecraft:coal": 1, "minecraft:stick": 1 } }],
    "minecraft:barrel": [{ o: 1, s: "t", i: { "#planks": 7 } }],
    "minecraft:campfire": [{ o: 1, s: "t", i: { "minecraft:stick": 3, "minecraft:coal": 1, "#logs": 3 } }],
    "minecraft:iron_nugget": [{ o: 9, s: "h", i: { "minecraft:iron_ingot": 1 } }],
    "minecraft:iron_block": [{ o: 1, s: "t", i: { "minecraft:iron_ingot": 9 } }],
    "minecraft:iron_ingot": [{ o: 1, s: "f", i: { "minecraft:raw_iron": 1 } }],
    "minecraft:copper_ingot": [{ o: 1, s: "f", i: { "minecraft:raw_copper": 1 } }],
    "minecraft:gold_ingot": [{ o: 1, s: "f", i: { "minecraft:raw_gold": 1 } }],
    "minecraft:stone": [{ o: 1, s: "f", i: { "minecraft:cobblestone": 1 } }],
    "minecraft:dried_kelp": [{ o: 1, s: "f", i: { "minecraft:kelp": 1 } }],
    "minecraft:glass": [{ o: 1, s: "f", i: { "minecraft:sand": 1 } }],
    "minecraft:cooked_beef": [{ o: 1, s: "f", i: { "minecraft:beef": 1 } }],
    "minecraft:cooked_porkchop": [{ o: 1, s: "f", i: { "minecraft:porkchop": 1 } }],
    "minecraft:cooked_chicken": [{ o: 1, s: "f", i: { "minecraft:chicken": 1 } }],
    "minecraft:cooked_mutton": [{ o: 1, s: "f", i: { "minecraft:mutton": 1 } }],
    "minecraft:cooked_rabbit": [{ o: 1, s: "f", i: { "minecraft:rabbit": 1 } }],
    // Create parts that the add-on makes with machines; Strawberry does them "by hand" (simplified rule)
    "create:iron_sheet": [{ o: 1, s: "t", i: { "minecraft:iron_ingot": 1 } }],
    "create:copper_sheet": [{ o: 1, s: "t", i: { "minecraft:copper_ingot": 1 } }],
    "create:brass_sheet": [{ o: 1, s: "t", i: { "create:brass_ingot": 1 } }],
    "create:golden_sheet": [{ o: 1, s: "t", i: { "minecraft:gold_ingot": 1 } }],
    "create:andesite_casing": [{ o: 1, s: "t", i: { "create:andesite_alloy": 1, "#logs": 1 } }],
    "create:brass_casing": [{ o: 1, s: "t", i: { "create:brass_ingot": 1, "#logs": 1 } }],
    "create:copper_casing": [{ o: 1, s: "t", i: { "minecraft:copper_ingot": 1, "#logs": 1 } }]
  };
  const mats = { wooden: "#planks", stone: "minecraft:cobblestone", iron: "minecraft:iron_ingot", diamond: "minecraft:diamond" };
  for (const [m, item] of Object.entries(mats)) {
    V[`minecraft:${m}_pickaxe`] = [{ o: 1, s: "t", i: { [item]: 3, "minecraft:stick": 2 } }];
    V[`minecraft:${m}_axe`] = [{ o: 1, s: "t", i: { [item]: 3, "minecraft:stick": 2 } }];
    V[`minecraft:${m}_sword`] = [{ o: 1, s: "t", i: { [item]: 2, "minecraft:stick": 1 } }];
    V[`minecraft:${m}_shovel`] = [{ o: 1, s: "t", i: { [item]: 1, "minecraft:stick": 2 } }];
    V[`minecraft:${m}_hoe`] = [{ o: 1, s: "t", i: { [item]: 2, "minecraft:stick": 2 } }];
  }
  for (const [m, item] of [["iron", "minecraft:iron_ingot"], ["diamond", "minecraft:diamond"]]) {
    V[`minecraft:${m}_helmet`] = [{ o: 1, s: "t", i: { [item]: 5 } }];
    V[`minecraft:${m}_chestplate`] = [{ o: 1, s: "t", i: { [item]: 8 } }];
    V[`minecraft:${m}_leggings`] = [{ o: 1, s: "t", i: { [item]: 7 } }];
    V[`minecraft:${m}_boots`] = [{ o: 1, s: "t", i: { [item]: 4 } }];
  }
  addRecipes(V);
  addRecipes(CREATE_RECIPES_DB);
  // brass from ingots (Create mixer rule, simplified)
  addRecipes({ "create:brass_ingot": [{ o: 2, s: "t", i: { "minecraft:copper_ingot": 1, "create:zinc_ingot": 1 } }] });
  // the planner tries the cheapest-to-gather alternative first
  if (RECIPES["create:brass_ingot"]) RECIPES["create:brass_ingot"].reverse();
})();

// ---------------------------------------------------------------------------
// Planner: what must be crafted, and which raw items are still missing
// ---------------------------------------------------------------------------
const SV_GATHERABLE = new Set(["#logs", "minecraft:cobblestone", "minecraft:andesite", "minecraft:coal", "minecraft:raw_iron", "minecraft:raw_copper", "create:raw_zinc", "minecraft:beef", "minecraft:porkchop", "minecraft:chicken", "minecraft:mutton", "minecraft:rabbit"]);
function planFor(have, targets) {
  const st = { vc: new Map(have), steps: [], missing: {}, fuel: 0 };
  const snap = () => ({ vc: new Map(st.vc), steps: st.steps.slice(), missing: { ...st.missing }, fuel: st.fuel });
  const restore = (s) => { st.vc = s.vc; st.steps = s.steps; st.missing = s.missing; st.fuel = s.fuel; };
  const missCount = () => Object.entries(st.missing).reduce((a, [k, b]) => a + b * (SV_GATHERABLE.has(k) ? 1 : 100), 0);

  function ensure(key, n, stack) {
    const have1 = st.vc.get(key) || 0;
    if (have1 >= n) return;
    const need = n - have1;
    const alts = RECIPES[key];
    if (!alts || stack.includes(key) || stack.length > 12) {
      st.missing[key] = (st.missing[key] || 0) + need;
      return;
    }
    let best = null, bestMiss = Infinity;
    for (const alt of alts) {
      const s0 = snap();
      craftWith(key, alt, need, stack);
      const m = missCount();
      const after = snap();
      restore(s0);
      if (m < bestMiss) { bestMiss = m; best = alt; if (m === 0) break; }
      void after;
    }
    craftWith(key, best, need, stack);
  }
  function craftWith(key, alt, need, stack) {
    const crafts = Math.ceil(need / alt.o);
    for (const [k, c] of Object.entries(alt.i)) ensure(k, c * crafts, stack.concat([key]));
    for (const [k, c] of Object.entries(alt.i)) st.vc.set(k, Math.max(0, (st.vc.get(k) || 0) - c * crafts));
    st.vc.set(key, (st.vc.get(key) || 0) + crafts * alt.o);
    st.steps.push({ id: key, crafts, alt });
    if (alt.s === "f") st.fuel += crafts;
  }
  for (const t of targets) ensure(nk(t.id), t.n, []);
  if (st.fuel > 0) {
    const coalNeed = Math.ceil(st.fuel / 8);
    if ((st.vc.get("minecraft:coal") || 0) >= coalNeed) st.vc.set("minecraft:coal", st.vc.get("minecraft:coal") - coalNeed);
    else ensure("#logs", Math.ceil(st.fuel / 1.5), []);
  }
  return { steps: st.steps, missing: st.missing, fuel: st.fuel };
}

function svPlankFor(logId) {
  const base = logId.replace("minecraft:", "").replace(/^stripped_/, "").replace(/_(log|wood|stem|hyphae)$/, "");
  return `minecraft:${base}_planks`;
}
function svEnsureFuel(ai, sv, units) {
  let guard = 40;
  while (sv.fuel < units && guard-- > 0) {
    if (svTake(ai, "minecraft:coal", 1).length) sv.fuel += 8;
    else if (svTake(ai, "#logs", 1).length) sv.fuel += 1.5;
    else if (svTake(ai, "#planks", 1).length) sv.fuel += 1.5;
    else if (svTake(ai, "minecraft:stick", 2).length) sv.fuel += 1;
    else return false;
  }
  if (sv.fuel < units) return false;
  sv.fuel -= units;
  return true;
}
function svExecStep(ai, sv, step) {
  const { id, crafts, alt } = step;
  let planksType = null;
  if (alt.s === "f" && !svEnsureFuel(ai, sv, crafts)) return false;
  for (const [k, c] of Object.entries(alt.i)) {
    const removed = svTake(ai, k, c * crafts);
    const got = removed.reduce((a, r) => a + r.amount, 0);
    if (got < c * crafts) return false;
    if (id === "#planks" && k === "#logs" && removed.length) planksType = svPlankFor(removed[0].typeId);
  }
  svGive(ai, id === "#planks" ? (planksType || "minecraft:oak_planks") : id, crafts * alt.o);
  return true;
}

// ---------------------------------------------------------------------------
// Tool tiers, durability, weapons, armor
// ---------------------------------------------------------------------------
const TIER_OF = { wooden: 1, golden: 1, stone: 2, iron: 3, diamond: 4, netherite: 5 };
function svToolTier(ai, kind = "pickaxe") {
  const inv = svContainer(ai); let best = 0;
  if (!inv) return 0;
  for (let i = 0; i < inv.size; i++) {
    const it = inv.getItem(i);
    if (!it || !it.typeId.endsWith("_" + kind)) continue;
    const m = it.typeId.replace("minecraft:", "").split("_")[0];
    best = Math.max(best, TIER_OF[m] || 0);
  }
  return best;
}
function svRequiredTier(id) {
  if (/^minecraft:(diamond|emerald|redstone|lit_redstone|gold|lapis|deepslate_diamond|deepslate_emerald|deepslate_redstone|deepslate_gold|deepslate_lapis|lit_deepslate_redstone)/.test(id) && id.includes("ore")) {
    return /lapis|copper/.test(id) ? 2 : 3;
  }
  if (/iron_ore|copper_ore|lapis_ore|create:(zinc_ore|deepslate_zinc_ore)/.test(id)) return 2;
  if (/^create:(asurine|crimsite|limestone|ochrum|veridium)$/.test(id)) return 2;
  if (/(_log|_wood|leaves|dirt|grass|sand|gravel|snow|mud|clay|kelp|_planks|wheat|carrots|potatoes|beetroot|fern|flower|dandelion|poppy|deadbush|torch)/.test(id)) return 0;
  return 1; // stone-like
}
function svWear(ai, kind) {
  const inv = svContainer(ai); if (!inv) return;
  let bestI = -1, bestT = -1;
  for (let i = 0; i < inv.size; i++) {
    const it = inv.getItem(i);
    if (!it || !it.typeId.endsWith("_" + kind)) continue;
    const t = TIER_OF[it.typeId.replace("minecraft:", "").split("_")[0]] || 0;
    if (bestT < 0 || t < bestT) { bestT = t; bestI = i; } // wear the cheapest tool first
  }
  if (bestI < 0) return;
  const it = inv.getItem(bestI);
  try {
    const d = it.getComponent("minecraft:durability");
    if (!d) return;
    d.damage += 1;
    if (d.damage >= d.maxDurability) { inv.setItem(bestI, undefined); svSay(ai, "break", `My ${prettyId(it.typeId.replace("minecraft:", ""))} broke!`, 100); }
    else inv.setItem(bestI, it);
  } catch {}
}
function svWearForBlock(ai, id) {
  if (/_log|_wood|_planks/.test(id)) svWear(ai, "axe");
  else if (!/(leaves|dirt|grass|sand|gravel|snow)/.test(id)) svWear(ai, "pickaxe");
}

function svWeaponDamage(typeId) {
  const id = typeId.replace("minecraft:", "");
  const m = id.split("_")[0];
  const sw = { wooden: 4, golden: 4, stone: 5, iron: 6, diamond: 7, netherite: 8 };
  const ax = { wooden: 3, golden: 3, stone: 4, iron: 5, diamond: 6, netherite: 7 };
  if (id.endsWith("_sword")) return sw[m] || 0;
  if (id.endsWith("_axe")) return ax[m] || 0;
  return 0;
}
function svRefreshGear(ai) {
  const inv = svContainer(ai); if (!inv) return;
  let bestDmg = 0, bestName = "";
  let armor = 0;
  const have = { helmet: 0, chestplate: 0, leggings: 0, boots: 0 };
  const pts = { leather: 1, golden: 2, iron: 2, diamond: 3, netherite: 3 };
  for (let i = 0; i < inv.size; i++) {
    const it = inv.getItem(i); if (!it) continue;
    const d = svWeaponDamage(it.typeId);
    if (d > bestDmg) { bestDmg = d; bestName = it.typeId; }
    for (const part of Object.keys(have)) {
      if (it.typeId.endsWith("_" + part)) {
        const m = it.typeId.replace("minecraft:", "").split("_")[0];
        const base = { helmet: 2, chestplate: 6, leggings: 5, boots: 2 }[part] * ((m === "diamond" || m === "netherite") ? 1.5 : m === "iron" ? 1 : 0.6);
        have[part] = Math.max(have[part], base);
      }
    }
  }
  armor = Object.values(have).reduce((a, b) => a + b, 0);
  const prev = Boolean(ai.getDynamicProperty(PROP_HAS_WEAPON));
  const hasW = bestDmg > 0;
  if (hasW) {
    ai.setDynamicProperty(PROP_WEAPON_NAME, prettyId(bestName.replace("minecraft:", "")));
    ai.setDynamicProperty(PROP_ATK_DAMAGE, bestDmg);
  } else {
    ai.setDynamicProperty(PROP_WEAPON_NAME, "Bare Hands");
    ai.setDynamicProperty(PROP_ATK_DAMAGE, 1);
  }
  if (hasW !== prev) {
    ai.setDynamicProperty(PROP_HAS_WEAPON, hasW);
    try { ai.triggerEvent(hasW ? "gurjar:equip_weapon" : "gurjar:unequip_weapon"); } catch {}
  }
  const sv = svGet(ai);
  sv.armor = Math.round(armor);
  if (armor >= 2) {
    const amp = armor >= 14 ? 2 : armor >= 7 ? 1 : 0;
    try { ai.addEffect("resistance", 60, { amplifier: amp, showParticles: false }); } catch {}
  }
}

// ---------------------------------------------------------------------------
// Walking with stuck recovery
// ---------------------------------------------------------------------------
function svGroundY(dim, x, z, fromY) {
  for (let y = fromY + 4; y >= fromY - 8; y--) {
    const b = safeGetBlock(dim, { x, y, z }); const a = safeGetBlock(dim, { x, y: y + 1, z });
    if (b && a && !b.isAir && !isLiquidBlock(b) && a.isAir) return y + 1;
  }
  return null;
}
function walkStep(ai, pos, closeEnough = 2.4, keyOverride = null) {
  const o = ai.location;
  const dx = pos.x + 0.5 - o.x, dz = pos.z + 0.5 - o.z;
  const d2 = Math.sqrt(dx * dx + dz * dz);
  if (d2 <= closeEnough && Math.abs(pos.y - o.y) <= 4) return "arrived";
  if (svSurfaceFix(ai)) return "moving";
  let w = svWalk.get(ai.id);
  if (!w || w.key !== (keyOverride ?? posKey(pos))) { w = { key: (keyOverride ?? posKey(pos)), x: o.x, z: o.z, stuck: 0, since: system.currentTick }; svWalk.set(ai.id, w); }
  if (system.currentTick - w.since > 20 * 60) { svWalk.delete(ai.id); return "failed"; }
  // target far above us (e.g. we tunnelled underground): climb out to the surface first
  if (pos.y - o.y > 5) {
    try {
      const top = ai.dimension.getTopmostBlock({ x: Math.floor(o.x), z: Math.floor(o.z) });
      if (top && top.location.y + 1 > o.y + 1) { ai.teleport({ x: o.x, y: top.location.y + 1, z: o.z }); return "moving"; }
    } catch {}
  }
  if (o.y - pos.y > 8 && d2 < 6) {
    const gy2 = svGroundY(ai.dimension, Math.floor(pos.x), Math.floor(pos.z), Math.floor(pos.y));
    if (gy2 !== null) { try { ai.teleport({ x: pos.x + 0.5, y: gy2, z: pos.z + 0.5 }); } catch {} return "moving"; }
  }
  const moved = Math.hypot(o.x - w.x, o.z - w.z);
  w.x = o.x; w.z = o.z;
  if (moved < 0.2) w.stuck++; else w.stuck = Math.max(0, w.stuck - 2);
  if (d2 > 80 && w.stuck >= 2) { // far away: hop ahead
    const gx = Math.floor(o.x + (dx / d2) * 30), gz = Math.floor(o.z + (dz / d2) * 30);
    const gy = svGroundY(ai.dimension, gx, gz, Math.floor(o.y));
    if (gy !== null) { try { ai.teleport({ x: gx + 0.5, y: gy, z: gz + 0.5 }); } catch {} w.stuck = 0; return "moving"; }
  }
  if (w.stuck >= 14) {
    const gx = Math.floor(o.x + (dx / Math.max(d2, 0.1)) * 3), gz = Math.floor(o.z + (dz / Math.max(d2, 0.1)) * 3);
    const gy = svGroundY(ai.dimension, gx, gz, Math.floor(o.y));
    if (gy !== null) { try { ai.teleport({ x: gx + 0.5, y: gy, z: gz + 0.5 }); } catch {} }
    w.stuck = 0; return "moving";
  }
  if (w.stuck >= 5) { try { ai.applyImpulse({ x: 0, y: 0.42, z: 0 }); } catch {} }
  rotateTowards(ai, { x: pos.x + 0.5, y: o.y, z: pos.z + 0.5 });
  moveStepTowards(ai, { x: pos.x + 0.5, y: o.y, z: pos.z + 0.5 }, 0.3, false);
  return "moving";
}

// ---------------------------------------------------------------------------
// Base: crafting table, furnace, chests
// ---------------------------------------------------------------------------
function svBasePos(sv) { return sv.base ? { x: sv.base.x, y: sv.base.y, z: sv.base.z } : null; }
function svFindSpot(dim, base, used) {
  for (let k = 0; k < 10; k++) {
    for (const dz of [0, 2, -2]) {
      const x = base.x + 2 * k, z = base.z + dz;
      const gy = svGroundY(dim, x, z, base.y);
      if (gy === null) continue;
      const p = { x, y: gy, z };
      if (used.has(`${x},${z}`)) continue;
      const b = safeGetBlock(dim, p);
      if (b && isReplaceable(b)) return p;
    }
  }
  return null;
}
function svPlaceBlock(block, id) {
  try {
    block.setPermutation(BlockPermutation.resolve(id, { "minecraft:cardinal_direction": "south" }));
    return true;
  } catch {}
  try { block.setType(id); return true; } catch { return false; }
}
function svSpotValid(ai, p, id) {
  if (!p) return false;
  const b = safeGetBlock(ai.dimension, p);
  return Boolean(b && b.typeId === id);
}
function svTablePos(ai, sv) { return svSpotValid(ai, sv.spots.table, "minecraft:crafting_table") ? sv.spots.table : null; }
function svFurnacePos(ai, sv) { return (svSpotValid(ai, sv.spots.furnace, "minecraft:furnace") || svSpotValid(ai, sv.spots.furnace, "minecraft:lit_furnace")) ? sv.spots.furnace : null; }
function svLiveChests(ai, sv) {
  sv.chests = sv.chests.filter((p) => svSpotValid(ai, p, "minecraft:chest"));
  return sv.chests;
}
function svPlaceAtBase(ai, sv, kind, id) {
  if (!sv.base) return false;
  if (!svTake(ai, id, 1).length) return false;
  const used = new Set([...Object.values(sv.spots), ...sv.chests].map((q) => `${q.x},${q.z}`));
  const spot = svFindSpot(ai.dimension, svBasePos(sv), used);
  if (!spot) { svGive(ai, id, 1); return false; }
  const b = safeGetBlock(ai.dimension, spot);
  if (!b || !svPlaceBlock(b, id)) { svGive(ai, id, 1); return false; }
  if (kind === "chest") { sv.chests.push(spot); sv.chestFull = false; } else sv.spots[kind] = spot;
  try { runCmd(ai.dimension, `playsound dig.wood @a ${spot.x} ${spot.y} ${spot.z} 1 1`); } catch {}
  setAnim(ai, "work"); startEmote(ai, "cheer");
  svSave(ai);
  return true;
}
function svChestContainers(ai, sv) {
  const out = [];
  for (const p of svLiveChests(ai, sv)) {
    const b = safeGetBlock(ai.dimension, p);
    try { const c = b?.getComponent("minecraft:inventory")?.container; if (c) out.push(c); } catch {}
  }
  return out;
}
function svChestCounts(ai, sv) {
  const m = new Map();
  for (const c of svChestContainers(ai, sv)) for (const [k, v] of svCounts(c)) m.set(k, (m.get(k) || 0) + v);
  return m;
}
const SV_KEEP_RE = /_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots)$/;
const SV_EDIBLE = { cooked_beef: 8, cooked_porkchop: 8, cooked_mutton: 6, cooked_chicken: 6, cooked_rabbit: 5, baked_potato: 5, bread: 5, apple: 4, carrot: 3, cooked_salmon: 6, cooked_cod: 5, beef: 3, porkchop: 3, mutton: 2, chicken: 2, rabbit: 2, potato: 1, beetroot: 1, sweet_berries: 2 };
function svIsCooked(id) { return /cooked_|baked_|bread|apple|carrot/.test(id); }
function svFoodCount(ai) {
  const inv = svContainer(ai); let n = 0;
  if (!inv) return 0;
  for (let i = 0; i < inv.size; i++) {
    const it = inv.getItem(i);
    if (it && SV_EDIBLE[it.typeId.replace("minecraft:", "")] !== undefined && svIsCooked(it.typeId)) n += it.amount;
  }
  return n;
}
function svDeposit(ai, sv) {
  const chests = svChestContainers(ai, sv);
  const inv = svContainer(ai);
  if (!inv || !chests.length) return { moved: 0, full: !chests.length };
  let moved = 0, fullHit = false;
  let torchKeep = 16, foodKeep = 16;
  for (let i = 0; i < inv.size; i++) {
    const it = inv.getItem(i);
    if (!it) continue;
    const id = it.typeId;
    let keep = 0;
    if (SV_KEEP_RE.test(id)) keep = it.amount;
    else if (id === "minecraft:torch") { keep = Math.min(torchKeep, it.amount); torchKeep -= keep; }
    else if (SV_EDIBLE[id.replace("minecraft:", "")] !== undefined && svIsCooked(id)) { keep = Math.min(foodKeep, it.amount); foodKeep -= keep; }
    const dep = it.amount - keep;
    if (dep <= 0) continue;
    let rest = it.clone(); rest.amount = dep;
    for (const c of chests) { rest = c.addItem(rest); if (!rest) break; }
    const left = rest ? rest.amount : 0;
    moved += dep - left;
    if (left) fullHit = true;
    const newAmt = keep + left;
    if (newAmt <= 0) inv.setItem(i, undefined); else { it.amount = newAmt; inv.setItem(i, it); }
  }
  return { moved, full: fullHit };
}
function svWithdraw(ai, sv, key, n) {
  let got = 0;
  for (const c of svChestContainers(ai, sv)) {
    for (let i = 0; i < c.size && got < n; i++) {
      const it = c.getItem(i);
      if (!it) continue;
      if (keyOf(it.typeId) !== key && it.typeId !== key) continue;
      const t = Math.min(n - got, it.amount);
      svGive(ai, it.typeId, t);
      if (it.amount <= t) c.setItem(i, undefined); else { it.amount -= t; c.setItem(i, it); }
      got += t;
    }
  }
  return got;
}

// ---------------------------------------------------------------------------
// Gathering map: which raw item needs which task / tool
// ---------------------------------------------------------------------------
TASK_DEFS.mine_andesite = { label: "andesite", radius: 14, dyMin: -6, dyMax: 6, tunnel: true, timeout: 3000, ids: ["minecraft:andesite"], match: (id) => id === "minecraft:andesite" };
TASK_DEFS.mine_coal = { label: "coal ore", radius: 16, dyMin: -10, dyMax: 10, tunnel: true, timeout: 3600, depth: 45, ids: ["minecraft:coal_ore", "minecraft:deepslate_coal_ore"], match: (id) => /coal_ore$/.test(id) };
TASK_DEFS.mine_iron = { label: "iron ore", radius: 16, dyMin: -12, dyMax: 8, tunnel: true, timeout: 4800, depth: 16, ids: ["minecraft:iron_ore", "minecraft:deepslate_iron_ore"], match: (id) => /iron_ore$/.test(id) };
TASK_DEFS.mine_copper = { label: "copper ore", radius: 16, dyMin: -12, dyMax: 8, tunnel: true, timeout: 4800, depth: 45, ids: ["minecraft:copper_ore", "minecraft:deepslate_copper_ore"], match: (id) => /copper_ore$/.test(id) };
TASK_DEFS.mine_zinc.depth = 0;
TASK_DEFS.find_ores.depth = 12;
TASK_DEFS.gather_wood.roam = true;

const GATHER_MAP = {
  "#logs": { type: "gather_wood", tier: 0, mode: "gather", min: 8 },
  "minecraft:cobblestone": { type: "mine_stone", tier: 1, mode: "mine", min: 16 },
  "minecraft:andesite": { type: "mine_andesite", tier: 1, mode: "mine", min: 8 },
  "minecraft:coal": { type: "mine_coal", tier: 1, mode: "mine", min: 4 },
  "minecraft:raw_iron": { type: "mine_iron", tier: 2, mode: "mine", min: 4 },
  "minecraft:raw_copper": { type: "mine_copper", tier: 2, mode: "mine", per: 2 },
  "create:raw_zinc": { type: "mine_zinc", tier: 2, mode: "mine", min: 4 }
};
const GATHER_ORDER = ["#logs", "minecraft:cobblestone", "minecraft:coal", "minecraft:andesite", "minecraft:raw_iron", "minecraft:raw_copper", "create:raw_zinc"];
const MEAT_KEYS = ["minecraft:beef", "minecraft:porkchop", "minecraft:chicken", "minecraft:mutton", "minecraft:rabbit"];
const PICK_FOR_TIER = { 1: "minecraft:wooden_pickaxe", 2: "minecraft:stone_pickaxe", 3: "minecraft:iron_pickaxe" };

function svBlock(sv, key) { sv.blocked[key] = system.currentTick; }
function svIsBlocked(sv, key) { return sv.blocked[key] && system.currentTick - sv.blocked[key] < 20 * 240; }
function svIsNight() { try { const t = world.getTimeOfDay(); return t >= 13000 && t <= 23000; } catch { return false; } }
function svCountsAll(ai, sv) {
  const m = svCounts(svContainer(ai));
  for (const [k, v] of svChestCounts(ai, sv)) m.set(k, (m.get(k) || 0) + v);
  return m;
}
function svGotoBase(ai, sv, next, label = "base") {
  const base = svBasePos(sv);
  if (!base) { try { next(); } catch {} return; }
  const o = ai.location;
  if (Math.hypot(o.x - base.x, o.z - base.z) <= 6 && Math.abs(o.y - base.y) < 6) { try { next(); } catch {} return; }
  sv.act = { kind: "goto", pos: base, radius: 4, next, label };
}

// ---------------------------------------------------------------------------
// Gather what is missing
// ---------------------------------------------------------------------------
function svStartTask(ai, player, spec, need) {
  const per = spec.per || 1;
  const goal = Math.max(spec.min || 1, Math.min(64, Math.ceil(need / per)));
  setAIMode(ai, player, spec.mode, { type: spec.type, goal, explore: true });
  const def = TASK_DEFS[spec.type];
  svSay(ai, "task:" + spec.type, `Okay! Going to collect ${def ? def.label : spec.type} (need about ${need}).`, 400);
}
function svGatherMissing(ai, player, sv, missing, blockKey) {
  const keys = Object.keys(missing);
  // meat?
  if (keys.some((k) => MEAT_KEYS.includes(k))) { svStartHunt(ai, sv, 6); return true; }
  const order = GATHER_ORDER.filter((k) => missing[k]);
  if (!order.length) {
    svBlock(sv, blockKey);
    const names = keys.map((k) => prettyId(k.replace("minecraft:", ""))).join(", ");
    svSay(ai, "cant:" + names, `I can't collect ${names} on my own yet. Put them in my chest and I'll use them!`, 1200);
    return false;
  }
  sv.tries = sv.tries || {};
  sv.tries[blockKey] = (sv.tries[blockKey] || 0) + 1;
  if (sv.tries[blockKey] > 6) {
    sv.tries[blockKey] = 0;
    svBlock(sv, blockKey);
    svSay(ai, "giveup:" + blockKey, "I can't find enough of that around here. I'll try something else for now.", 1200);
    return false;
  }
  const key = order[0];
  const spec = GATHER_MAP[key];
  const tool = svToolTier(ai, "pickaxe");
  if (spec.tier > tool && isStrict(ai)) {
    const pick = PICK_FOR_TIER[spec.tier];
    if (pick && !svIsBlocked(sv, pick)) return svCraftTargets(ai, player, sv, [{ id: pick, n: 1 }], pick, 1);
  }
  svStartTask(ai, player, spec, missing[key]);
  return true;
}

// ---------------------------------------------------------------------------
// Crafting orchestration
// ---------------------------------------------------------------------------
function svDoCraft(ai, sv, targets, blockKey) {
  let plan = planFor(svCounts(svContainer(ai)), targets);
  if (Object.keys(plan.missing).length) {
    let moved = false;
    for (const [k, n] of Object.entries(plan.missing)) if (svWithdraw(ai, sv, k, n) > 0) moved = true;
    if (moved) plan = planFor(svCounts(svContainer(ai)), targets);
  }
  if (Object.keys(plan.missing).length) { svBlock(sv, blockKey); return false; }
  for (const step of plan.steps) {
    if (!svExecStep(ai, sv, step)) { svBlock(sv, blockKey); return false; }
  }
  if (sv.tries) sv.tries[blockKey] = 0;
  setAnim(ai, "work"); startEmote(ai, "cheer");
  const last = targets.map((t) => prettyId(t.id.replace("minecraft:", ""))).join(", ");
  svSay(ai, "crafted:" + last, `Crafted: ${last}!`, 200);
  svRefreshGear(ai);
  svSave(ai);
  return true;
}
function svCraftTargets(ai, player, sv, targets, blockKey, depth = 0) {
  const all = svCountsAll(ai, sv);
  const plan = planFor(all, targets);
  if (Object.keys(plan.missing).length) return svGatherMissing(ai, player, sv, plan.missing, blockKey);
  const needsT = plan.steps.some((s) => s.alt.s === "t");
  const needsF = plan.steps.some((s) => s.alt.s === "f");
  if (needsT && !svTablePos(ai, sv) && depth < 2) return svRunWish(ai, player, sv, { k: "place", id: "minecraft:crafting_table", spot: "table" }, depth + 1);
  if (needsF && !svFurnacePos(ai, sv) && depth < 2) return svRunWish(ai, player, sv, { k: "place", id: "minecraft:furnace", spot: "furnace" }, depth + 1);
  const handOnly = !needsT && !needsF && plan.steps.every((s) => s.alt.s === "h");
  const go = () => svDoCraft(ai, sv, targets, blockKey);
  if (handOnly) { go(); return true; }
  svGotoBase(ai, sv, go);
  return true;
}

// ---------------------------------------------------------------------------
// Wishes (the survival progression)
// ---------------------------------------------------------------------------
function svBestSword(ai) {
  const inv = svContainer(ai); let best = 0;
  if (!inv) return 0;
  for (let i = 0; i < inv.size; i++) { const it = inv.getItem(i); if (it) best = Math.max(best, svWeaponDamage(it.typeId)); }
  return best;
}
function svNextWish(ai, sv) {
  const inv = svCounts(svContainer(ai));
  const all = svCountsAll(ai, sv);
  const has = (id) => (inv.get(id) || 0) > 0;
  const sword = svBestSword(ai);
  const list = [
    { k: "place", id: "minecraft:crafting_table", spot: "table", done: Boolean(svTablePos(ai, sv)) },
    { k: "craft", id: "minecraft:wooden_pickaxe", done: svToolTier(ai, "pickaxe") >= 1 },
    { k: "craft", id: "minecraft:wooden_sword", done: sword >= 4 },
    { k: "craft", id: "minecraft:stone_pickaxe", done: svToolTier(ai, "pickaxe") >= 2 },
    { k: "craft", id: "minecraft:stone_axe", done: svToolTier(ai, "axe") >= 2 },
    { k: "craft", id: "minecraft:stone_sword", done: sword >= 5 },
    { k: "place", id: "minecraft:furnace", spot: "furnace", done: Boolean(svFurnacePos(ai, sv)) },
    { k: "place", id: "minecraft:chest", spot: "chest", done: svLiveChests(ai, sv).length > 0 },
    { k: "craft", id: "minecraft:torch", n: 8, done: (all.get("minecraft:torch") || 0) >= 8 },
    { k: "food", id: "food", n: 6, done: svFoodCount(ai) >= 6 },
    { k: "craft", id: "minecraft:iron_pickaxe", done: svToolTier(ai, "pickaxe") >= 3 },
    { k: "craft", id: "minecraft:iron_sword", done: sword >= 6 },
    { k: "craft", id: "minecraft:iron_axe", done: svToolTier(ai, "axe") >= 3 },
    { k: "craft", id: "minecraft:iron_chestplate", done: has("minecraft:iron_chestplate") },
    { k: "craft", id: "minecraft:iron_leggings", done: has("minecraft:iron_leggings") },
    { k: "craft", id: "minecraft:iron_helmet", done: has("minecraft:iron_helmet") },
    { k: "craft", id: "minecraft:iron_boots", done: has("minecraft:iron_boots") }
  ];
  return list.find((w) => !w.done && !svIsBlocked(sv, w.id)) ?? null;
}
function svRunWish(ai, player, sv, w, depth = 0) {
  sv.wish = w.id;
  if (w.k === "food") {
    if (svIsBlocked(sv, "hunt")) { svBlock(sv, "food"); return false; }
    svStartHunt(ai, sv, w.n); return true;
  }
  const n = w.n || 1;
  if (w.k === "place") {
    const inv = svCounts(svContainer(ai));
    if ((inv.get(w.id) || 0) > 0 || (svChestCounts(ai, sv).get(w.id) || 0) > 0) {
      svGotoBase(ai, sv, () => {
        if ((svCounts(svContainer(ai)).get(w.id) || 0) === 0) svWithdraw(ai, sv, w.id, 1);
        if (!svPlaceAtBase(ai, sv, w.spot, w.id)) svBlock(sv, w.id);
        else svSay(ai, "placed:" + w.id, `Placed my ${prettyId(w.id.replace("minecraft:", ""))} at the base!`, 100);
      });
      return true;
    }
    return svCraftTargets(ai, player, sv, [{ id: w.id, n: 1 }], w.id, depth);
  }
  return svCraftTargets(ai, player, sv, [{ id: w.id, n }], w.id, depth);
}

// ---------------------------------------------------------------------------
// Food, hunting, eating
// ---------------------------------------------------------------------------
const PREY_IDS = ["minecraft:cow", "minecraft:pig", "minecraft:chicken", "minecraft:sheep", "minecraft:rabbit", "minecraft:mooshroom"];
function svRawMeatCount(ai) {
  const c = svCounts(svContainer(ai)); let n = 0;
  for (const k of MEAT_KEYS) n += c.get(k) || 0;
  return n;
}
function svStartHunt(ai, sv, want) {
  if (svIsBlocked(sv, "hunt")) { svSay(ai, "nohunt", "No animals around right now, I'll try something else.", 1200); return; }
  sv.act = { kind: "hunt", want, start: system.currentTick, target: null, fails: 0 };
  svSay(ai, "hunt", "I'm hungry — going hunting!", 800);
}
function svFindPrey(ai) {
  try {
    let best = null, bd = 1e9;
    for (const e of ai.dimension.getEntities({ location: ai.location, maxDistance: 32 })) {
      if (!PREY_IDS.includes(e.typeId)) continue;
      const d = dist3(e.location, ai.location);
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  } catch { return null; }
}
function svWanderStep(ai, a) {
  if (!a.wp || Math.hypot(ai.location.x - a.wp.x, ai.location.z - a.wp.z) < 3) {
    const ang = Math.random() * Math.PI * 2;
    const gx = Math.floor(ai.location.x + Math.cos(ang) * 18), gz = Math.floor(ai.location.z + Math.sin(ang) * 18);
    const gy = svGroundY(ai.dimension, gx, gz, Math.floor(ai.location.y));
    a.wp = { x: gx, y: gy ?? Math.floor(ai.location.y), z: gz };
  }
  walkStep(ai, a.wp, 2.5, "wander");
}
function svHuntStep(ai, sv, a) {
  if (system.currentTick - a.start > 20 * 150) { sv.act = null; return; }
  if (svRawMeatCount(ai) + svFoodCount(ai) >= a.want) { sv.act = null; return; }
  let prey = a.target;
  if (!prey || !isEntityValid(prey)) { prey = svFindPrey(ai); a.target = prey; }
  if (!prey) {
    a.fails++;
    if (a.fails > 8) { sv.act = null; svBlock(sv, "hunt"); svSay(ai, "noprey", "I can't find any animals nearby.", 1200); return; }
    svWanderStep(ai, a); return;
  }
  const d = dist3(ai.location, prey.location);
  rotateTowards(ai, prey.location);
  if (d > 2.8) { walkStep(ai, { x: Math.floor(prey.location.x), y: Math.floor(prey.location.y), z: Math.floor(prey.location.z) }, 1.6, "hunt"); return; }
  if (system.currentTick - (a.lastHit || 0) < 12) return;
  a.lastHit = system.currentTick;
  setAnim(ai, "slash");
  const dmg = Number(ai.getDynamicProperty(PROP_ATK_DAMAGE) ?? 1);
  const loc = { x: prey.location.x, y: prey.location.y, z: prey.location.z };
  try { prey.applyDamage(dmg, { cause: "entityAttack", damagingEntity: ai }); } catch {}
  if (svBestSword(ai) > 0) svWear(ai, "sword");
  system.runTimeout(() => {
    if (!isEntityValid(prey)) {
      collectDropsNear(ai, ai.dimension, { x: Math.floor(loc.x), y: Math.floor(loc.y), z: Math.floor(loc.z) }, null, null);
    }
  }, 14);
}
function svEat(ai, sv) {
  if (sv.food > 12) return false;
  const inv = svContainer(ai); if (!inv) return false;
  let bestI = -1, bestV = -1;
  for (let i = 0; i < inv.size; i++) {
    const it = inv.getItem(i); if (!it) continue;
    const v = SV_EDIBLE[it.typeId.replace("minecraft:", "")];
    if (v === undefined) continue;
    if (!svIsCooked(it.typeId) && sv.food > 6) continue; // raw only when starving
    if (v > bestV) { bestV = v; bestI = i; }
  }
  if (bestI < 0) return false;
  const it = inv.getItem(bestI);
  if (it.amount <= 1) inv.setItem(bestI, undefined); else { it.amount -= 1; inv.setItem(bestI, it); }
  sv.food = Math.min(20, sv.food + bestV);
  try { runCmd(ai.dimension, `playsound random.eat @a ${ai.location.x} ${ai.location.y} ${ai.location.z} 1 1`); } catch {}
  svSay(ai, "eat", "Yum! That was tasty.", 300);
  return true;
}

// ---------------------------------------------------------------------------
// Blueprint projects
// ---------------------------------------------------------------------------
function bpNeeds(bp) {
  const m = {};
  for (const b of bp.blocks) m[b.id] = (m[b.id] || 0) + 1;
  return Object.entries(m).map(([id, n]) => ({ id, n }));
}
function bpOps(bp, o) {
  const rx = -o.fz, rz = o.fx;
  const blocks = bp.blocks.slice().sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
  return blocks.map((b) => ({
    t: "place", x: o.x + rx * b.x + o.fx * b.z, y: o.y + b.y, z: o.z + rz * b.x + o.fz * b.z,
    id: b.id, states: b.st && Object.keys(b.st).length ? b.st : undefined, c: b.id
  }));
}
function svRunProject(ai, player, sv) {
  const p = sv.project;
  if (!p) return;
  if (p.kind === "items") {
    const all = svCountsAll(ai, sv);
    if (p.targets.every((t) => (all.get(nk(t.id)) || 0) >= t.n)) {
      svSay(ai, "projdone", `Finished: ${p.label}!`, 0);
      sv.project = null; svSave(ai);
      if (sv.pending) { const pb = sv.pending; sv.pending = null; startBuild(ai, player, pb.label, pb.built, pb.doneMsg); }
      return;
    }
    svCraftTargets(ai, player, sv, p.targets, "proj:" + p.label);
    return;
  }
  if (p.kind === "blueprint") {
    const bp = BLUEPRINTS[p.bp];
    const needs = bpNeeds(bp);
    const inv = svCounts(svContainer(ai));
    const missingNow = needs.filter((t) => (inv.get(t.id) || 0) < t.n);
    if (!missingNow.length) {
      const o = p.origin;
      const dest = { x: o.x, y: o.y, z: o.z };
      sv.act = {
        kind: "goto", pos: dest, radius: 6, label: "build site",
        next: () => {
          const built = { ops: bpOps(bp, o), center: { x: o.x + 2, y: o.y, z: o.z + 3 } };
          startBuild(ai, player, bp.name, built, `${bp.name} is built!` + (Object.keys(bp.manual).length ? ` Parts you still need to place by hand: ${Object.entries(bp.manual).map(([k, v]) => v + "x " + k.replace(/_/g, " ")).join(", ")}.` : ""));
          sv.project = null; svSave(ai);
        }
      };
      return;
    }
    svCraftTargets(ai, player, sv, needs.map((t) => ({ id: t.id, n: t.n })), "bp:" + p.bp);
  }
}

// ---------------------------------------------------------------------------
// Brain
// ---------------------------------------------------------------------------
function svFighting(ai) { return isEntityValid(combatTargets.get(ai.id)); }
function svDecide(ai, player, sv) {
  // night: go home and rest near the base
  if (svIsNight() && sv.base && ai.location.y > 55 && !sv.project) {
    const near = Math.hypot(ai.location.x - sv.base.x, ai.location.z - sv.base.z) < 8;
    if (!near) { sv.act = { kind: "goto", pos: svBasePos(sv), radius: 4, label: "base", next: null }; svSay(ai, "night", "It's getting dark — heading back to the base.", 1500); return; }
    sv.act = { kind: "wait", until: system.currentTick + 20 * 60 * 4 };
    svSay(ai, "rest", "Staying safe at the base until morning.", 3000);
    return;
  }
  // food
  if (sv.food < 12 && svFoodCount(ai) === 0) {
    const chestFood = [...svChestCounts(ai, sv).entries()].filter(([k]) => SV_EDIBLE[k.replace("minecraft:", "")] !== undefined && svIsCooked(k)).reduce((a, [, v]) => a + v, 0);
    if (chestFood > 0) { svGotoBase(ai, sv, () => { for (const k of Object.keys(SV_EDIBLE)) svWithdraw(ai, sv, "minecraft:" + k, 8); }); return; }
    if (svRawMeatCount(ai) === 0 && !svIsBlocked(sv, "hunt")) { svStartHunt(ai, sv, 4); return; }
  }
  // cook raw meat
  const raw = svRawMeatCount(ai);
  if (raw >= 2 && svFurnacePos(ai, sv)) {
    svGotoBase(ai, sv, () => {
      const c = svCounts(svContainer(ai));
      for (const k of MEAT_KEYS) {
        const n = c.get(k) || 0; if (!n) continue;
        const out = "minecraft:cooked_" + k.replace("minecraft:", "");
        const alt = (RECIPES[out] || [])[0]; if (!alt) continue;
        svExecStep(ai, sv, { id: out, crafts: n, alt });
      }
      svSay(ai, "cooked", "Dinner is ready!", 300);
    });
    return;
  }
  // storage
  if (svUsedSlots(ai) >= 23 && sv.base && system.currentTick - (sv.noStore || 0) > 20 * 120) {
    const chests = svLiveChests(ai, sv);
    const all = svChestContainers(ai, sv);
    const full = sv.chestFull || (all.length > 0 && all.every((c) => { for (let i = 0; i < c.size; i++) if (!c.getItem(i)) return false; return true; }));
    if (!chests.length || full) {
      const inv = svCounts(svContainer(ai));
      if ((inv.get("minecraft:chest") || 0) > 0) svGotoBase(ai, sv, () => svPlaceAtBase(ai, sv, "chest", "minecraft:chest"));
      else svCraftTargets(ai, player, sv, [{ id: "minecraft:chest", n: 1 }], "chest2");
      return;
    }
    svGotoBase(ai, sv, () => {
      const r = svDeposit(ai, sv);
      if (r.moved) svSay(ai, "dep", `Stored ${r.moved} items in my chest.`, 200);
      if (r.full) sv.chestFull = true;
      if (!r.moved) sv.noStore = system.currentTick;
    });
    return;
  }
  if (sv.project) {
    const pk = sv.project.kind === "blueprint" ? "bp:" + sv.project.bp : "proj:" + sv.project.label;
    if (!svIsBlocked(sv, pk)) { svRunProject(ai, player, sv); return; }
  }
  const w = svNextWish(ai, sv);
  if (w) { svRunWish(ai, player, sv, w); return; }
  // idle: keep the base tidy, then wait for orders
  if (sv.base && svUsedSlots(ai) >= 12 && svLiveChests(ai, sv).length && system.currentTick - (sv.lastTidy || 0) > 20 * 300) {
    sv.lastTidy = system.currentTick;
    svGotoBase(ai, sv, () => { const r = svDeposit(ai, sv); if (r.moved) svSay(ai, "dep", `Stored ${r.moved} items in my chest.`, 200); });
    return;
  }
  svSay(ai, "idle", "My goals are done! Give me a project (Survival Hub) or I'll just hang around.", 3000);
}
function svBrain(ai, player) {
  const sv = svGet(ai);
  if (!sv.on || !isEntityValid(ai)) return;
  const mode = String(ai.getDynamicProperty(PROP_MODE) ?? "follow");
  if (mode !== "auto") return;
  svRefreshGear(ai);
  svEat(ai, sv);
  if (activeTasks.has(ai.id) || buildJobs.has(ai.id) || sv.act) return;
  if (svFighting(ai)) return;
  svDecide(ai, player, sv);
}
function svActTick(ai, sv) {
  const a = sv.act; if (!a) return;
  if (svFighting(ai)) return;
  const mode = String(ai.getDynamicProperty(PROP_MODE) ?? "follow");
  if (mode !== "auto") return;
  if (a.kind === "goto") {
    const r = walkStep(ai, a.pos, a.radius ?? 3);
    if (r === "arrived") { sv.act = null; try { if (a.next) a.next(); } catch {} }
    else if (r === "failed") { sv.act = null; svSay(ai, "lost", `I couldn't reach the ${a.label}.`, 1200); }
  } else if (a.kind === "hunt") svHuntStep(ai, sv, a);
  else if (a.kind === "wait") {
    if (!svIsNight() || system.currentTick > a.until) sv.act = null;
    else if (sv.base && Math.hypot(ai.location.x - sv.base.x, ai.location.z - sv.base.z) > 6) walkStep(ai, svBasePos(sv), 3);
  }
}

// ---------------------------------------------------------------------------
// Roaming (finding trees / ore when none are in range)
// ---------------------------------------------------------------------------
function svIsUnderground(ai) {
  const x = Math.floor(ai.location.x), z = Math.floor(ai.location.z), y = Math.floor(ai.location.y);
  const solid = (b) => b && !b.isAir && !isLiquidBlock(b) && !/leaves|_log|_wood|vine|snow_layer/.test(b.typeId);
  return solid(safeGetBlock(ai.dimension, { x, y: y + 2, z })) || (solid(safeGetBlock(ai.dimension, { x, y: y + 3, z })) && solid(safeGetBlock(ai.dimension, { x, y: y + 4, z })));
}
function svSurfaceFix(ai) {
  try {
    if (!svIsUnderground(ai)) return false;
    const top = ai.dimension.getTopmostBlock({ x: Math.floor(ai.location.x), z: Math.floor(ai.location.z) });
    if (top && top.location.y + 1 > ai.location.y + 2) {
      ai.teleport({ x: ai.location.x, y: top.location.y + 1, z: ai.location.z });
      return true;
    }
  } catch {}
  return false;
}
function svRoamStep(ai, task, def) {
  if (def.tunnel) return svStripStep(ai, task, def);
  if (svSurfaceFix(ai)) return true;
  if (!task.wp || Math.hypot(ai.location.x - task.wp.x, ai.location.z - task.wp.z) < 3) {
    const sv = svGet(ai);
    if (sv.heading === undefined) sv.heading = Math.random() * Math.PI * 2;
    sv.heading += (Math.random() - 0.5) * 0.9;
    const ang = sv.heading;
    let gx = Math.floor(ai.location.x + Math.cos(ang) * 22), gz = Math.floor(ai.location.z + Math.sin(ang) * 22);
    let gy = svGroundY(ai.dimension, gx, gz, Math.floor(ai.location.y));
    if (gy === null) { sv.heading += Math.PI / 2; gx = Math.floor(ai.location.x + Math.cos(sv.heading) * 22); gz = Math.floor(ai.location.z + Math.sin(sv.heading) * 22); gy = svGroundY(ai.dimension, gx, gz, Math.floor(ai.location.y)); }
    task.wp = { x: gx, y: gy ?? Math.floor(ai.location.y), z: gz };
    task.roams = (task.roams || 0) + 1;
  }
  if (task.roams > 12) return false;
  walkStep(ai, task.wp, 2.5, "roam");
  return true;
}
// strip mining: dig down to the ore depth, then tunnel in straight lines
function svStripStep(ai, task, def) {
  const dim = ai.dimension;
  const f = { x: Math.floor(ai.location.x), y: Math.floor(ai.location.y), z: Math.floor(ai.location.z) };
  const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  if (task.dirI === undefined) task.dirI = Math.floor(Math.random() * 4);
  task.stripLen = (task.stripLen || 0);
  const down = def.depth !== undefined && f.y > def.depth + 2;
  const [dx, dz] = dirs[task.dirI];
  const dest = { x: f.x + dx, y: f.y - (down ? 1 : 0), z: f.z + dz };
  const cells = [dest, { x: dest.x, y: dest.y + 1, z: dest.z }];
  for (const c of cells) {
    const b = safeGetBlock(dim, c);
    if (!b) return false;
    if (isLiquidBlock(b) || hasLiquidNear(dim, c)) { task.dirI = (task.dirI + 1) % 4; task.stripLen = 0; return true; }
    if (!b.isAir) {
      if (isProtectedBlock(b.typeId)) { task.dirI = (task.dirI + 1) % 4; task.stripLen = 0; return true; }
      if (isStrict(ai) && svToolTier(ai, "pickaxe") < svRequiredTier(b.typeId)) { task.failTool = true; return false; }
      setAnim(ai, taskAnimForType(task.type));
      breakBlockWithDrops(ai, b, "mine_stone");
      return true;
    }
  }
  try { ai.teleport({ x: dest.x + 0.5, y: dest.y, z: dest.z + 0.5 }, { keepVelocity: false }); } catch {}
  task.stripLen++;
  if (task.stripLen >= 22) { task.dirI = (task.dirI + 1) % 4; task.stripLen = 0; }
  return true;
}

// ---------------------------------------------------------------------------
// Vitals: hunger, regeneration, starvation, respawn at base
// ---------------------------------------------------------------------------
function svVitals(ai, sv) {
  if (!isStrict(ai)) return;
  let h;
  try { h = ai.getComponent("minecraft:health"); } catch {}
  if (!h) return;
  sv.food = Math.max(0, sv.food - 1 / 45);
  const t = system.currentTick;
  if (sv.food >= 14 && h.currentValue < h.effectiveMax && t % 80 === 0) h.setCurrentValue(Math.min(h.effectiveMax, h.currentValue + 1));
  if (sv.food <= 0 && h.currentValue > 4 && t % 100 === 0) {
    h.setCurrentValue(h.currentValue - 1);
    svSay(ai, "starve", "I'm starving... I need food!", 400);
  }
}
function svRespawn(ai) {
  if (!isEntityValid(ai)) return;
  const sv = svGet(ai);
  const owner = svOwner(ai);
  let dest = sv.base ? { x: sv.base.x + 0.5, y: sv.base.y, z: sv.base.z + 0.5 } : (owner ? { x: owner.location.x, y: owner.location.y, z: owner.location.z } : null);
  try {
    const h = ai.getComponent("minecraft:health");
    h.resetToMaxValue();
  } catch {}
  try { ai.clearVelocity(); } catch {}
  try { if (dest) ai.teleport(dest, { dimension: sv.base ? (world.getDimension(sv.base.dim || "overworld")) : ai.dimension }); } catch {}
  sv.food = Math.max(sv.food, 12);
  sv.act = null;
  combatTargets.delete(ai.id);
  activeTasks.delete(ai.id);
  if (owner) aiSay(ai, owner, "Ouch! I got knocked out... I woke up at my base with all my stuff.");
}
world.beforeEvents.entityHurt.subscribe((ev) => {
  const e = ev.hurtEntity;
  if (!e || e.typeId !== COMPANION_ID) return;
  try {
    const h = e.getComponent("minecraft:health");
    if (h.currentValue - ev.damage > 0) return;
    ev.cancel = true;
    system.run(() => svRespawn(e));
  } catch {}
});

// ---------------------------------------------------------------------------
// Loops
// ---------------------------------------------------------------------------
system.runInterval(() => {
  for (const player of world.getAllPlayers()) {
    const ai = getPlayerAI(player);
    if (!isEntityValid(ai)) continue;
    const sv = svGet(ai);
    try { svVitals(ai, sv); } catch {}
    try { svBrain(ai, player); } catch {}
    if (system.currentTick % 100 === 0) svSave(ai);
    try { svPublishState(ai, sv); } catch {}
  }
}, 20);
system.runInterval(() => {
  for (const player of world.getAllPlayers()) {
    const ai = getPlayerAI(player);
    if (!isEntityValid(ai)) continue;
    const sv = svMap.get(ai.id);
    if (sv && sv.act) { try { svActTick(ai, sv); } catch {} }
  }
}, 5);

// ---------------------------------------------------------------------------
// State for the optional Groq / LLM bridge (scoreboard numbers)
// ---------------------------------------------------------------------------
const STATE_OBJECTIVES = ["hp", "food", "x", "y", "z", "busy", "logs", "planks", "cobble", "coal", "rawiron", "iron", "rawzinc", "foodn", "pick", "sword", "armor", "slots", "chests", "night", "surv", "table", "furnace", "base"];
function svPublishState(ai, sv) {
  const sb = world.scoreboard;
  const set = (name, v) => {
    let o = sb.getObjective("aip_" + name);
    if (!o) o = sb.addObjective("aip_" + name, "aip_" + name);
    o.setScore("aip", Math.round(v));
  };
  const c = svCounts(svContainer(ai));
  let hp = 0; try { hp = ai.getComponent("minecraft:health").currentValue; } catch {}
  set("hp", hp); set("food", sv.food);
  set("x", ai.location.x); set("y", ai.location.y); set("z", ai.location.z);
  set("busy", activeTasks.has(ai.id) ? 1 : buildJobs.has(ai.id) ? 2 : sv.act ? 3 : 0);
  set("logs", c.get("#logs") || 0); set("planks", c.get("#planks") || 0);
  set("cobble", c.get("minecraft:cobblestone") || 0); set("coal", c.get("minecraft:coal") || 0);
  set("rawiron", c.get("minecraft:raw_iron") || 0); set("iron", c.get("minecraft:iron_ingot") || 0);
  set("rawzinc", c.get("create:raw_zinc") || 0); set("foodn", svFoodCount(ai));
  set("pick", svToolTier(ai, "pickaxe")); set("sword", svBestSword(ai)); set("armor", sv.armor || 0);
  set("slots", svUsedSlots(ai)); set("chests", svLiveChests(ai, sv).length);
  set("night", svIsNight() ? 1 : 0); set("surv", sv.on ? 1 : 0);
  set("table", svTablePos(ai, sv) ? 1 : 0); set("furnace", svFurnacePos(ai, sv) ? 1 : 0); set("base", sv.base ? 1 : 0);
}

// ---------------------------------------------------------------------------
// Commands from the Groq bridge (or from /scriptevent): aip:do {"action":...}
// ---------------------------------------------------------------------------
const RESOURCE_TASK = {
  wood: GATHER_MAP["#logs"], logs: GATHER_MAP["#logs"], stone: GATHER_MAP["minecraft:cobblestone"], cobblestone: GATHER_MAP["minecraft:cobblestone"],
  coal: GATHER_MAP["minecraft:coal"], andesite: GATHER_MAP["minecraft:andesite"], iron: GATHER_MAP["minecraft:raw_iron"],
  copper: GATHER_MAP["minecraft:raw_copper"], zinc: GATHER_MAP["create:raw_zinc"]
};
function aiExecAction(ai, player, a) {
  const sv = svGet(ai);
  const act = String(a.action || "").toLowerCase();
  if (!["follow", "stay", "survival_off", "survival_on", "say", "stop"].includes(act)) svEnsureAuto(ai, player);
  const n = Math.max(1, Math.min(64, Number(a.n || 8)));
  switch (act) {
    case "gather": {
      const spec = RESOURCE_TASK[String(a.what || "wood").toLowerCase()];
      if (!spec) return "unknown resource";
      const tool = svToolTier(ai, "pickaxe");
      if (spec.tier > tool && isStrict(ai)) return svCraftTargets(ai, player, sv, [{ id: PICK_FOR_TIER[spec.tier], n: 1 }], "llm", 0) ? "crafting pickaxe first" : "blocked";
      svStartTask(ai, player, spec, n);
      return "ok";
    }
    case "hunt": svStartHunt(ai, sv, n); return "ok";
    case "craft": {
      const id = String(a.item || "");
      const full = id.includes(":") ? id : "minecraft:" + id;
      if (!RECIPES[nk(full)]) return "no recipe";
      sv.project = { kind: "items", targets: [{ id: full, n }], label: prettyId(full.replace("minecraft:", "")) };
      sv.on = true; svSave(ai); return "ok";
    }
    case "build_blueprint": case "build": {
      const bpId = String(a.blueprint || "metals_farm");
      if (!BLUEPRINTS[bpId]) return "unknown blueprint";
      return svStartBlueprint(ai, player, bpId) ? "ok" : "failed";
    }
    case "goto_base": if (sv.base) sv.act = { kind: "goto", pos: svBasePos(sv), radius: 3, label: "base", next: null }; return "ok";
    case "deposit": svGotoBase(ai, sv, () => svDeposit(ai, sv)); return "ok";
    case "eat": svEat(ai, sv); return "ok";
    case "follow": sv.act = null; sv.on = false; setAIMode(ai, player, "follow"); return "ok";
    case "stay": sv.act = null; sv.on = false; setAIMode(ai, player, "stay"); return "ok";
    case "survival_on": svEnable(ai, player, true); return "ok";
    case "survival_off": svEnable(ai, player, false); return "ok";
    case "stop": sv.act = null; sv.project = null; activeTasks.delete(ai.id); buildJobs.delete(ai.id); return "ok";
    case "say": aiSay(ai, player, String(a.text || "").slice(0, 200)); return "ok";
    default: return "unknown action";
  }
}
function findAnyCompanion(player) {
  let ai = getPlayerAI(player);
  if (isEntityValid(ai)) return ai;
  for (const dimId of AIPP_DIMENSIONS) {
    try {
      const ents = world.getDimension(dimId).getEntities({ type: COMPANION_ID });
      for (const e of ents) {
        if (isEntityValid(e)) return e;
      }
    } catch {}
  }
  return null;
}

function runSelfTest(player) {
  const ai = findAnyCompanion(player);
  if (!isEntityValid(ai)) {
    player.sendMessage({
      rawtext: [
        { text: "§b[AI Player+ SelfTest]§r §cNo gurjar_aiplus:ai_player entity found.§r\n§7RP check: " },
        { translate: "gurjar_aiplus.rp_status" }
      ]
    });
    return;
  }
  const mode = String(ai.getDynamicProperty(PROP_MODE) ?? "unset");
  let effectsList = [];
  let hasInvis = false;
  try {
    for (const ef of ai.getEffects()) {
      const tid = String(ef.typeId || "unknown");
      if (tid.includes("invisibility")) hasInvis = true;
      effectsList.push(`${tid}(amp=${ef.amplifier},dur=${ef.duration})`);
    }
  } catch {}
  const visible = mode !== "hidden" && !hasInvis;
  let scaleStr = "1 (default)";
  try {
    const sc = ai.getComponent("minecraft:scale");
    if (sc && sc.value !== undefined) scaleStr = String(sc.value);
  } catch {}
  let skinVar = "unset";
  try {
    const v = ai.getComponent("minecraft:variant");
    if (v && v.value !== undefined) skinVar = String(v.value);
  } catch {}
  let markVar = "unset";
  try {
    const mv = ai.getComponent("minecraft:mark_variant");
    if (mv && mv.value !== undefined) markVar = String(mv.value);
  } catch {}
  let chested = false;
  try { chested = Boolean(ai.getComponent("minecraft:is_chested")); } catch {}
  let hp = 0, mx = 20;
  try {
    const h = ai.getComponent("minecraft:health");
    if (h) { hp = Math.ceil(h.currentValue); mx = Math.ceil(h.effectiveMax); }
  } catch {}
  const loc = ai.location;
  const tagPreview = ai.nameTag ? ai.nameTag.replace(/\n/g, " | ") : "(empty)";
  const report = [
    "§b§l[AI Player+ SelfTest]§r",
    `§evisible:§f ${visible} §7(mode=${mode}, invisEffect=${hasInvis})`,
    `§eeffects:§f ${effectsList.length ? effectsList.join(", ") : "none"}`,
    `§escale:§f ${scaleStr}`,
    `§evariant:§f skin=${skinVar}, mark_variant=${markVar} §7(chested=${chested})`,
    `§emode:§f ${mode} §7| §ehp:§f ${hp}/${mx}`,
    `§epos:§f ${loc.x.toFixed(1)}, ${loc.y.toFixed(1)}, ${loc.z.toFixed(1)} §7(${ai.dimension.id})`,
    `§enameTag:§f ${tagPreview}`
  ].join("\n");
  player.sendMessage({
    rawtext: [
      { text: report + "\n§eRP check:§f " },
      { translate: "gurjar_aiplus.rp_status" }
    ]
  });
}

system.afterEvents.scriptEventReceive.subscribe((ev) => {
  if (!ev.id.startsWith("aip:")) return;
  const player = ev.sourceEntity && ev.sourceEntity.typeId === "minecraft:player" ? ev.sourceEntity : world.getAllPlayers()[0];
  if (!player) return;
  if (ev.id === "aip:selftest") { runSelfTest(player); return; }
  const ai = getPlayerAI(player);
  if (!isEntityValid(ai)) { player.sendMessage("§b[AI Player+]§r Spawn Strawberry first."); return; }
  if (ev.id === "aip:ping") { aiSay(ai, player, "Bridge connected! Waiting for orders."); return; }
  if (ev.id === "aip:do") {
    let a; try { a = JSON.parse(ev.message); } catch { return; }
    const list = Array.isArray(a) ? a.slice(0, 3) : [a];
    for (const one of list) { try { aiExecAction(ai, player, one); } catch {} }
  }
}, { namespaces: ["aip"] });

// ---------------------------------------------------------------------------
// Survival enable / base / strict build
// ---------------------------------------------------------------------------
function svEnable(ai, player, on) {
  const sv = svGet(ai);
  sv.on = on;
  if (on) {
    ai.setDynamicProperty(PROP_STRICT, true);
    if (!sv.base) svSetBase(ai, player, true);
    if (String(ai.getDynamicProperty(PROP_MODE)) !== "auto") setAIMode(ai, player, "auto");
    aiSay(ai, player, "Survival mode ON! I'll gather wood, make tools, build a base with a chest, hunt for food and look after myself.");
  } else {
    sv.act = null; activeTasks.delete(ai.id);
    if (String(ai.getDynamicProperty(PROP_MODE)) === "auto") setAIMode(ai, player, "follow");
    aiSay(ai, player, "Survival autonomy OFF. I'll wait for your orders.");
  }
  svSave(ai);
}
function svSetBase(ai, player, quiet = false) {
  const sv = svGet(ai);
  const p = player.location;
  const dim = player.dimension;
  const gy = svGroundY(dim, Math.floor(p.x) + 3, Math.floor(p.z), Math.floor(p.y)) ?? Math.floor(p.y);
  sv.base = { x: Math.floor(p.x) + 3, y: gy, z: Math.floor(p.z), dim: dim.id.replace("minecraft:", "") };
  sv.spots = {}; sv.chests = [];
  svSave(ai);
  if (!quiet) aiSay(ai, player, `Base set at ${sv.base.x}, ${sv.base.y}, ${sv.base.z}. My table, furnace and chests will go there.`);
}
function svStartBlueprint(ai, player, bpId) {
  const sv = svGet(ai);
  const bp = BLUEPRINTS[bpId];
  let hit; try { hit = player.getBlockFromViewDirection({ maxDistance: 12 }); } catch {}
  const f = getFacing(player);
  const loc = hit && hit.block ? hit.block.location : { x: Math.floor(player.location.x) + f.fx * 3, y: Math.floor(player.location.y) - 1, z: Math.floor(player.location.z) + f.fz * 3 };
  const origin = { x: loc.x, y: loc.y + 1, z: loc.z, fx: f.fx, fz: f.fz };
  sv.project = { kind: "blueprint", bp: bpId, origin, label: bp.name };
  sv.on = true;
  if (!sv.base) svSetBase(ai, player, true);
  ai.setDynamicProperty(PROP_STRICT, isStrict(ai));
  svSave(ai);
  const needs = bpNeeds(bp);
  const lines = needs.map((t) => `${t.n}x ${prettyId(t.id.replace("create:", "").replace("minecraft:", ""))}`).join(", ");
  aiSay(ai, player, `Project started: §e${bp.name}§f. Parts: ${lines}. I'll gather, craft and then build it here.`);
  const plan = planFor(svCountsAll(ai, sv), needs.map((t) => ({ id: t.id, n: t.n })));
  const hard = Object.entries(plan.missing).filter(([k]) => !SV_GATHERABLE.has(k));
  if (hard.length) {
    aiSay(ai, player, `§eI can't make these myself, please put them in my chest: ${hard.map(([k, v]) => v + "x " + prettyId(k.replace("create:", "").replace("minecraft:", "").replace("#", ""))).join(", ")}.`);
  }
  return true;
}
function svStrictBuild(ai, player, label, built, doneMsg) {
  if (!isStrict(ai)) { startBuild(ai, player, label, built, doneMsg); return; }
  const need = {};
  for (const op of built.ops) if (op.t === "place" && op.c) need[op.c] = (need[op.c] || 0) + 1;
  const inv = svCounts(svContainer(ai));
  const sv = svGet(ai);
  const chestC = svChestCounts(ai, sv);
  const missing = [];
  for (const [k, n] of Object.entries(need)) {
    const have = (inv.get(k) || 0) + (chestC.get(k) || 0);
    if (have < n) missing.push({ id: k, n });
  }
  if (!missing.length) {
    // pull what is needed out of the chest when she is next to it, otherwise she carries it
    for (const [k, n] of Object.entries(need)) { const have = inv.get(k) || 0; if (have < n) svWithdraw(ai, sv, k, n - have); }
    startBuild(ai, player, label, built, doneMsg); return;
  }
  const txt = missing.map((m) => `${m.n} ${m.id === "#planks" ? "planks" : prettyId(m.id.replace("minecraft:", ""))}`).join(", ");
  if (sv.on) {
    sv.pending = { label, built, doneMsg };
    sv.project = { kind: "items", targets: missing.map((m) => ({ id: m.id, n: m.n })), label: "materials for " + label };
    aiSay(ai, player, `I need ${txt} for that. I'll gather them first, then build!`);
  } else {
    aiSay(ai, player, `I need ${txt} (survival rules). Give me the items, or turn on Survival Autonomy in the Survival Hub so I collect them.`);
  }
}

// ---------------------------------------------------------------------------
// Survival Hub menu
// ---------------------------------------------------------------------------
const CRAFT_MENU = [
  "minecraft:wooden_pickaxe", "minecraft:stone_pickaxe", "minecraft:iron_pickaxe", "minecraft:iron_sword", "minecraft:chest", "minecraft:furnace", "minecraft:torch",
  "create:andesite_alloy", "create:shaft", "create:cogwheel", "create:large_cogwheel", "create:andesite_casing", "create:hand_crank", "create:water_wheel",
  "create:basin", "create:depot", "create:gearbox", "create:millstone", "create:mechanical_press", "create:mechanical_drill", "create:mechanical_saw", "create:encased_fan", "create:zinc_ingot", "create:brass_ingot"
].filter((id) => RECIPES[nk(id)]);

function svStatusText(ai, sv) {
  const c = svCounts(svContainer(ai));
  let hp = 0, mx = 20; try { const h = ai.getComponent("minecraft:health"); hp = Math.ceil(h.currentValue); mx = Math.ceil(h.effectiveMax); } catch {}
  const cc = svChestCounts(ai, sv);
  const top = [...cc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${v} ${prettyId(k.replace("minecraft:", ""))}`).join(", ");
  return [
    `§dStrawberry status§r`,
    `Autonomy: ${sv.on ? "§aON" : "§cOFF"}§r  |  Rules: ${isStrict(ai) ? "§aSurvival" : "§eRelaxed"}§r`,
    `Health ${hp}/${mx}  |  Food ${Math.round(sv.food)}/20  |  Armor ${sv.armor || 0}`,
    `Pickaxe tier ${svToolTier(ai, "pickaxe")}  |  Sword dmg ${svBestSword(ai)}`,
    `Backpack ${svUsedSlots(ai)}/27 slots`,
    `Base: ${sv.base ? `${sv.base.x} ${sv.base.y} ${sv.base.z}` : "not set"}  |  Table ${svTablePos(ai, sv) ? "yes" : "no"}  Furnace ${svFurnacePos(ai, sv) ? "yes" : "no"}  Chests ${svLiveChests(ai, sv).length}`,
    top ? `Chest: ${top}` : `Chest: empty`,
    sv.project ? `Project: ${sv.project.label}` : (sv.wish ? `Working on: ${prettyId(sv.wish.replace("minecraft:", ""))}` : `No project`)
  ].join("\n");
}
function openSurvivalHub(ai, player) {
  const sv = svGet(ai);
  const form = new ActionFormData()
    .title("* Strawberry Survival Hub *")
    .body(`§dSurvival start: she has nothing and must collect everything herself.§r\nAutonomy is ${sv.on ? "§aON" : "§cOFF"}§r. (Picking Follow/Stay in the main menu pauses it.)`)
    .button(sv.on && String(ai.getDynamicProperty(PROP_MODE)) === "auto" ? ">> [01] §cTurn Survival Autonomy OFF" : ">> [01] §aTurn Survival Autonomy ON")
    .button(">> [02] §bShow Status (food, tools, chest)")
    .button(">> [03] §6Set Base Here (table, furnace, chests)")
    .button(">> [04] §eCraft Something (incl. Create parts)")
    .button(">> [05] §6Build Blueprint: Metals Farm")
    .button(">> [06] §aTake Items From Her Chest")
    .button(isStrict(ai) ? ">> [07] §eRules: Survival (tap = Relaxed)" : ">> [07] §eRules: Relaxed (tap = Survival)")
    .button(">> [08] §dTell her to stop / cancel project")
    .button(">> [09] §4Back to Main Dashboard");
  showFormSafely(player, form, (res) => {
    if (!isEntityValid(ai)) return;
    switch (res.selection) {
      case 0: svEnable(ai, player, !(sv.on && String(ai.getDynamicProperty(PROP_MODE)) === "auto")); break;
      case 1: player.sendMessage(svStatusText(ai, sv)); break;
      case 2: svSetBase(ai, player); break;
      case 3: openSvCraftMenu(ai, player); break;
      case 4: svStartBlueprint(ai, player, "metals_farm"); break;
      case 5: openTakeMenu(ai, player); break;
      case 6: { const v = !isStrict(ai); ai.setDynamicProperty(PROP_STRICT, v); aiSay(ai, player, v ? "Survival rules ON: tools wear out, I need real materials." : "Relaxed rules: no tool requirements."); break; }
      case 7: sv.act = null; sv.project = null; sv.pending = null; activeTasks.delete(ai.id); buildJobs.delete(ai.id); aiSay(ai, player, "Okay, stopped everything."); svSave(ai); break;
      case 8: openMainDashboard(player); break;
    }
  });
}
function openSvCraftMenu(ai, player) {
  const modal = new ModalFormData().title("* Craft Something *");
  addDropdown(modal, "§eWhat should Strawberry craft?", CRAFT_MENU.map((id) => prettyId(id.replace("minecraft:", ""))), 0);
  addDropdown(modal, "§eHow many?", ["1", "2", "4", "8", "16"], 0);
  showFormSafely(player, modal, (res) => {
    if (!res.formValues || !isEntityValid(ai)) return;
    const id = CRAFT_MENU[Number(res.formValues[0] ?? 0)];
    const n = Number(["1", "2", "4", "8", "16"][Number(res.formValues[1] ?? 0)]);
    const sv = svGet(ai);
    sv.project = { kind: "items", targets: [{ id, n }], label: `${n}x ${prettyId(id.replace("minecraft:", ""))}` };
    if (!sv.on) svEnable(ai, player, true);
    aiSay(ai, player, `Project: ${sv.project.label}. I'll collect everything needed from scratch.`);
    svSave(ai);
  });
}
function openTakeMenu(ai, player) {
  const sv = svGet(ai);
  const all = svCountsAll(ai, sv);
  const items = [...all.entries()].filter(([k]) => !k.startsWith("#")).sort((a, b) => b[1] - a[1]).slice(0, 25);
  if (!items.length) { aiSay(ai, player, "My backpack and chests are empty."); return; }
  const modal = new ModalFormData().title("* Take Items From Strawberry *");
  addDropdown(modal, "§eWhich item?", items.map(([k, v]) => `${prettyId(k.replace("minecraft:", ""))} (${v})`), 0);
  addDropdown(modal, "§eHow many?", ["1", "8", "16", "32", "64", "All"], 1);
  showFormSafely(player, modal, (res) => {
    if (!res.formValues || !isEntityValid(ai)) return;
    const [id, have] = items[Number(res.formValues[0] ?? 0)];
    const opt = ["1", "8", "16", "32", "64", "All"][Number(res.formValues[1] ?? 1)];
    const want = opt === "All" ? have : Math.min(have, Number(opt));
    let got = 0;
    const pinv = player.getComponent("minecraft:inventory")?.container;
    const give = (typeId, amt) => {
      try { const st = new ItemStack(typeId, amt); const rest = pinv ? pinv.addItem(st) : st; if (rest) player.dimension.spawnItem(rest, player.location); } catch {}
    };
    const fromBackpack = svTake(ai, id, want);
    for (const r of fromBackpack) { give(r.typeId, r.amount); got += r.amount; }
    for (const c of svChestContainers(ai, sv)) {
      for (let i = 0; i < c.size && got < want; i++) {
        const it = c.getItem(i); if (!it || (it.typeId !== id && keyOf(it.typeId) !== id)) continue;
        const t = Math.min(want - got, it.amount);
        give(it.typeId, t); got += t;
        if (it.amount <= t) c.setItem(i, undefined); else { it.amount -= t; c.setItem(i, it); }
      }
    }
    aiSay(ai, player, `Here you go: ${got}x ${prettyId(id.replace("minecraft:", ""))}!`);
  });
}
