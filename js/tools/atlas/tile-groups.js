"use strict";

(function (Aura) {
  // Which family a tile belongs to, read from its JSON: an explicit "group" wins, otherwise the id says it. The
  // tile sheets are laid out by these families, one per block of rows, and the Atlas outlines them.
  const WOODS = {
    oak: "roble", birch: "abedul", pine: "pino", willow: "sauce", fungal: "hongo", maple: "arce", cherry: "cerezo", acacia: "acacia",
    mycwood: "sombrero dorado", embercap: "sombrero ígneo", paleveil: "sombrero pálido", duskmantle: "sombrero del ocaso", glowbloom: "sombrero brillante",
  };

  const SAND_COLOURS = { toasted: " tostada", red: " roja", white: " blanca", black: " negra" };

  const RULES = [
    // Sand, cobblesand (the rough stone of it) and compact sand are three different blocks, each in every colour.
    [/^(compact_)?((black|red|white|toasted)_)?(cobble)?sand(_|$)/, (m) => {
      const kind = m[1] ? "compact_" : "", colour = m[2] ?? "", cobble = m[4] ?? "";
      const name = m[1] ? "Arena prensada" : cobble ? "Cobblesand" : "Arena";
      return [`${kind}${colour}${cobble}sand`, `${name}${SAND_COLOURS[m[3]] ?? ""}`];
    }],
    [/^(chiseled_)?(black|red|white|toasted)_sandstone(_|$)/, (m) => [`${m[2]}_sandstone`, `Arenisca${SAND_COLOURS[m[2]]}`]],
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

  // Item sheets go by what the thing is, which its name says: every sword together, every ingot, every potion.
  const KINDS = [
    "greatsword", "crossbow", "pickaxe", "battleaxe", "longbow", "shortbow", "sword", "dagger", "spear", "halberd", "hammer", "mace", "axe",
    "bow", "arrow", "staff", "wand", "grimoire", "shield", "shovel", "hoe", "rod", "helmet", "hood", "hat", "chestplate", "tunic", "robe",
    "leggings", "greaves", "boots", "gloves", "gauntlets", "belt", "cape", "ring", "necklace", "amulet", "earring", "backpack", "bag",
    "pommel", "handle", "grip", "blade", "guard", "head", "limb", "string", "plate", "lining", "mold", "rune", "potion", "bomb", "flask",
    "ingot", "ore", "nugget", "gem", "crystal", "shard", "leather", "hide", "cloth", "thread", "seeds", "stew", "soup", "bread", "meat", "fish",
  ];

  const MATERIALS = ["wood", "stone", "bone", "leather", "cloth", "copper", "bronze", "iron", "steel", "silver", "gold", "golden", "obsidian", "luminite", "crystal"];

  function itemGroup(item) {
    const id = String(item?.id ?? item?.name ?? "").toLowerCase().replace(/^[^:]*:/, "").replace(/[^a-z0-9]+/g, "_");
    if (item?.group) return { key: String(item.group), label: String(item.group) };
    const words = id.replace(/_\d+$/, "").split("_");
    // The last word that names a kind: "bow_string" is a string, "iron_sword" a sword.
    for (let i = words.length - 1; i >= 0; i--) {
      const word = KINDS.includes(words[i]) ? words[i] : KINDS.includes(words[i].replace(/s$/, "")) ? words[i].replace(/s$/, "") : null;
      if (word) return { key: word, label: word };
    }
    // "shoulder_round_iron": what it ends in is its material, so the first word says what it is.
    const key = MATERIALS.includes(words[words.length - 1]) ? words[0] : words[words.length - 1];
    return { key, label: key };
  }

  if (Aura) Aura.tileGroups = { tileGroup, itemGroup };
  else module.exports = { tileGroup, itemGroup };
})(typeof window !== "undefined" ? window.Aura : null);
