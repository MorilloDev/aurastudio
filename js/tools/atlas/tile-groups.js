"use strict";

(function (Aura) {
  // Which family a tile belongs to, read from its JSON: an explicit "group" wins, otherwise the id says it. The
  // tile sheets are laid out by these families, one per block of rows, and the Atlas outlines them.
  const WOODS = {
    oak: "roble", birch: "abedul", pine: "pino", willow: "sauce", fungal: "hongo", maple: "arce", cherry: "cerezo", acacia: "acacia",
    mycwood: "sombrero dorado", embercap: "sombrero ígneo", paleveil: "sombrero pálido", duskmantle: "sombrero del ocaso", glowbloom: "sombrero brillante",
  };

  const RULES = [
    [/^(black|red|white|toasted)_(cobble)?sand(_|$)/, (m) => [`${m[1]}_sand`, `Arena ${{ black: "negra", red: "roja", white: "blanca", toasted: "tostada" }[m[1]]}`]],
    [/^(cobble)?sand(_|$)/, ["sand", "Arena"]],
    [/glass$/, ["glass", "Vidrios"]],
    [/_fire_block$/, ["fire_block", "Fogones"]],
    [/brazier$/, ["brazier", "Braseros"]],
    [/(torch|candelabrum)$/, ["torch", "Antorchas"]],
    [/(_rug|_cushion|_mat)$|sofa|couch|curtain/, ["textile", "Telas"]],
    [/_(roof|ridge)$|thatch/, ["roof", "Tejados"]],
    [/(hedge|potted)/, ["decor", "Decoración"]],
    [/sapling$/, ["sapling", "Brotes"]],
    [/leaves$/, ["leaves", "Hojas"]],
    [/^(cave_vine|glow_worms|cave_moss|glow_mushroom)$/, ["cave_plant", "Plantas de cueva"]],
    [/mushroom$/, ["mushroom", "Setas"]],
    [/^(wheat|carrot|potato|sugar_cane)(_|$)/, ["crop", "Cultivos"]],
    [/flower|rose|daisy|bluebell|tulip|poppy|harebell|clover|snowdrop|violet|marigold|buttercup|lavender|blossom|heather|iris/, ["flower", "Flores"]],
    [/kelp|coral|seaweed|anemone|starfish|sea_|sponge|algae|lily_pad|cattail|reeds/, ["water_plant", "Plantas de agua"]],
    [/cactus/, ["cactus", "Cactus"]],
    [/(herb|fern|bush|horsetail|moss)$/, ["herb", "Hierbas y matas"]],
    [/(^|_)(rock|ore|ore_block)$|luminite/, ["ore", "Minerales"]],
    [/^(dirt|grass|farmland|mud)$/, ["soil", "Tierra"]],
    [/(^|_)(snow|ice|icicle)(_|$)/, ["snow_ice", "Nieve y hielo"]],
    [/^(crude|sturdy|mastered)_(workbench|woodworking_table|stoneworking_table|smithing_table|tanning_rack|scribe_table|crucible|cauldron|furnace|engraving_table)$/, (m) => [`station_${m[2]}`, `Mesa: ${m[2].replace(/_/g, " ")}`]],
    [/(^|_)(oak|birch|pine|willow|fungal|mycwood|embercap|paleveil|duskmantle|glowbloom|maple|cherry|acacia)(_|$)/, (m) => [`wood_${m[2]}`, `Madera: ${WOODS[m[2]]}`]],
    [/(^|_)mossy_/, ["mossy", "Piedra musgosa"]],
    [/(^|_)(sandstone|marble|granite|basalt|slate|limestone|volcanic_rock|cobblestone|adobe|plaster|timber)(_|$)/, (m) => [m[2], `Piedra: ${m[2].replace(/_/g, " ")}`]],
    [/(^|_)stone(_|brick|$)/, ["stone", "Piedra"]],
    [/_path$/, ["path", "Caminos"]],
  ];

  function tileGroup(tile) {
    const id = String(tile?.id ?? "");
    if (tile?.group) return { key: String(tile.group), label: String(tile.group) };
    const name = id.replace(/^tiny_/, "");
    for (const [pattern, result] of RULES) {
      const match = pattern.exec(name);
      if (!match) continue;
      const [key, label] = typeof result === "function" ? result(match) : result;
      return { key, label };
    }
    const last = name.replace(/_\d+$/, "").split("_").pop();
    return { key: last, label: last };
  }

  if (Aura) Aura.tileGroups = { tileGroup };
  else module.exports = { tileGroup };
})(typeof window !== "undefined" ? window.Aura : null);
