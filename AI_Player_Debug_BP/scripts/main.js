import { world, system } from "@minecraft/server";

const PROBE_LABELS = {
  "gurjar_probe:probe_a": "§aProbe A§f\n§7Vanilla Geo + Vanilla Tex (no anim)",
  "gurjar_probe:probe_b": "§bProbe B§f\n§7Custom Geo + Vanilla Tex (no anim)",
  "gurjar_probe:probe_c": "§eProbe C§f\n§7Vanilla Geo + Strawberry PNG (no anim)",
  "gurjar_probe:probe_d": "§dProbe D§f\n§7Custom Geo + Strawberry PNG + RC (no anim)"
};

function applyProbeTag(ent) {
  if (!ent || !ent.isValid) return;
  const label = PROBE_LABELS[ent.typeId];
  if (label && ent.nameTag !== label) {
    try { ent.nameTag = label; } catch {}
  }
}

world.afterEvents.entitySpawn.subscribe((ev) => {
  const ent = ev.entity;
  if (!ent || !PROBE_LABELS[ent.typeId]) return;
  system.runTimeout(() => applyProbeTag(ent), 2);
});

system.runInterval(() => {
  for (const dimId of ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]) {
    try {
      const dim = world.getDimension(dimId);
      for (const typeId of Object.keys(PROBE_LABELS)) {
        for (const ent of dim.getEntities({ type: typeId })) {
          applyProbeTag(ent);
        }
      }
    } catch {}
  }
}, 40);

system.afterEvents.scriptEventReceive.subscribe((ev) => {
  if (ev.id !== "aip_debug:summon_all") return;
  const player = ev.sourceEntity && ev.sourceEntity.typeId === "minecraft:player" ? ev.sourceEntity : world.getAllPlayers()[0];
  if (!player) return;
  const base = player.location;
  const ids = ["gurjar_probe:probe_a", "gurjar_probe:probe_b", "gurjar_probe:probe_c", "gurjar_probe:probe_d"];
  ids.forEach((id, idx) => {
    try {
      const pos = { x: base.x + (idx - 1.5) * 2.5, y: base.y, z: base.z + 4.0 };
      const e = player.dimension.spawnEntity(id, pos);
      applyProbeTag(e);
    } catch (err) {
      player.sendMessage(`§cFailed to spawn ${id}: ${err}`);
    }
  });
  player.sendMessage("§b[Bisect Debug]§f Spawned Probe A, B, C, D in a line in front of you.");
}, { namespaces: ["aip_debug"] });
