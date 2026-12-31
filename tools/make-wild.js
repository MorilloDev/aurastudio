"use strict";

// Draws the game's wild plants (land and water) with the Studio's generators: Assets/Tiles/Wild.png and Wild_n.png.
//
//   node tools/make-wild.js <path to the Aura project>            draws them
//   node tools/make-wild.js <path> --only cactus,bush             redraws just those, leaving the rest of the sheet
//
// A new plant is one line in PLANTS plus its tile in Data/Tiles/wild_plants.json, at the same cell.

const fs = require("fs");
const path = require("path");
const { presets, render, Sheet, encodePNG } = require("./plant-lib.js");
const { texture, speckle, faces, layer, stack, hex, mix } = require("./block-lib.js");

const COLS = 7;
const CELL = 64;
const of = (type, key) => presets(type)[key] ?? {};
const GRID = { distribution: "GRID", positionJitter: 0.35, separation: 0.16, inclination: 6, inclinationVariation: 10 };
const SEA = { waterDepth: 1 };

/** [ids bottom first, cells, type, options]. */
const PLANTS = [
  [["kelp", "kelp_middle", "kelp_top"], [[0, 0], [1, 0], [2, 0]], "SEAWEED", { ...of("SEAWEED", "KELP"), count: 5, seaweedLength: 1.6, seaweedWidth: 0.07, seaweedLeafCount: 9, cells: 3, fillCells: true, waterDepth: 3, seed: 4 }],
  [["red_coral"], [[3, 0]], "CORAL", { coralColor: "#d8322f", coralTipColor: "#ff7a62", count: 3, separation: 0.34, coralThickness: 0.07, seed: 7, ...SEA }],
  [["yellow_coral"], [[4, 0]], "CORAL", { ...of("CORAL", "YELLOW"), count: 4, coralDepth: 2, coralThickness: 0.1, coralLength: 0.28, coralBranchCount: 3, coralPolyps: 4, separation: 0.3, seed: 3, ...SEA }],
  [["pink_coral"], [[5, 0]], "CORAL", { ...of("CORAL", "PINK"), count: 3, separation: 0.34, coralPolyps: 3, seed: 19, ...SEA }],
  [["sea_anemone"], [[6, 0]], "ANEMONE", { ...of("ANEMONE", "PINK"), count: 2, anemoneSize: 0.24, seed: 2, ...SEA }],
  [["starfish"], [[0, 1]], "STARFISH", { seed: 5, scale: 1.4 }],
  [["sea_grass"], [[1, 1]], "SEAGRASS", { ...of("SEAGRASS", "TEAL"), count: 6, seed: 9, ...SEA }],
  [["water_blossom"], [[2, 1]], "LILYPAD", { ...of("LILYPAD", "WHITE"), count: 3, lilyFlowerChance: 1, lilySize: 0.2, seed: 11 }],
  [["harebell"], [[3, 1]], "FLOWER", { ...of("FLOWER", "BELL"), ...GRID, count: 4, scale: 1.3, seed: 41 }],
  [["white_clover"], [[4, 1]], "CLOVER", { ...of("CLOVER", "WHITE"), count: 9, distribution: "DISC", areaSize: 0.75, scale: 1.3, seed: 6 }],
  [["heather"], [[5, 1]], "FLOWER", { ...of("FLOWER", "LAVENDER"), ...GRID, petalColor: "#a8559c", petalTipColor: "#e596d2", count: 9, stemHeight: 0.4, scale: 1.2, seed: 14 }],
  [["snowdrop"], [[6, 1]], "FLOWER", { ...of("FLOWER", "BELL"), ...GRID, petalColor: "#e8eef2", petalTipColor: "#ffffff", count: 4, stemHeight: 0.45, scale: 1.3, seed: 23 }],
  [["dry_bush"], [[0, 2]], "BUSH", { ...of("BUSH", "DRY"), seed: 8 }],
  [["berry_bush"], [[1, 2]], "BUSH", { ...of("BUSH", "BERRY"), seed: 17 }],
  [["flowering_bush"], [[2, 2]], "BUSH", { ...of("BUSH", "BLOOM"), seed: 27 }],
  [["tube_sponge"], [[5, 2]], "SPONGE", { ...of("SPONGE", "PURPLE"), seed: 4 }],
  [["sea_shell"], [[6, 2]], "SHELL", { seed: 13, scale: 1.4 }],
  [["blue_coral"], [[0, 3]], "CORAL", { ...of("CORAL", "BLUE"), count: 3, separation: 0.34, coralBranchAngle: 1.1, seed: 31, ...SEA }],
  [["red_algae"], [[1, 3]], "SEAWEED", { ...of("SEAWEED", "RED"), count: 6, separation: 0.22, seaweedLength: 0.7, multipart: false, waterDepth: 1, seed: 12 }],
  [["buttercup"], [[2, 3]], "FLOWER", { ...of("FLOWER", "POPPY"), ...GRID, petalColor: "#ffd21f", petalTipColor: "#fff07a", centerColor: "#c98a00", count: 5, stemHeight: 0.4, scale: 1.2, seed: 37 }],
  [["violet"], [[3, 3]], "FLOWER", { ...of("FLOWER", "DAISY"), ...GRID, petalColor: "#6a3fc4", petalTipColor: "#9f7bea", petalCount: 5, petalWidth: 0.075, count: 5, stemHeight: 0.32, scale: 1.25, seed: 43 }],
  [["marigold"], [[4, 3]], "FLOWER", { ...of("FLOWER", "DAISY"), ...GRID, petalColor: "#f08200", petalTipColor: "#ffc21a", centerColor: "#8a3a00", petalLayers: 3, count: 3, scale: 1.3, seed: 47 }],
  [["horsetail"], [[5, 3]], "REEDS", { ...of("REEDS", "RUSH"), count: 4, multipart: false, waterMode: "LAND", seed: 51 }],
  [["young_fern"], [[6, 3]], "FERN", { ...of("FERN", "YOUNG"), count: 2, seed: 53 }],
];

// Cacti are blocks, not sprites: built with the block generator, like the Bloque tab, a sixteenth in from the sides so
// a column reads as one plant.
const SKIN = (rand, x) => mix(hex("#1f5a2a"), hex(x % 4 === 0 ? "#2b6b32" : "#4a9444"), 0.55 + 0.45 * rand());
const SPINE = hex("#e8e2b8");
const side = (seed) => texture((x, y, rand) => (x % 4 === 2 && (y + x) % 5 === 1 ? SPINE : x % 4 === 0 ? hex("#1c4f26") : SKIN(rand, x)), seed);
const cap = (seed) => texture((x, y, rand) => {
  const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
  return d > 6 ? hex("#1c4f26") : d < 2.5 ? hex("#a8c46a") : SKIN(rand, Math.round(d));
}, seed);
const cactusFaces = () => faces((seed) => (seed === 1 ? cap(seed) : side(seed)));
const flat = (color) => faces((seed) => speckle(color, color, { seed }));
const box = (min, max) => ({ min, max });

/** [id, cell, layers]. */
const BLOCKS = [
  ["cactus", [3, 2], () => [layer([box([1, 0, 1], [15, 16, 15])], cactusFaces())]],
  ["barrel_cactus", [4, 2], () => [
    layer([box([3, 0, 3], [13, 9, 13])], cactusFaces()),
    layer([box([6, 9, 6], [10, 11, 10])], flat("#e0408a")),
  ]],
];

function blank(file, rows) {
  fs.writeFileSync(file, encodePNG(new Uint8Array(COLS * CELL * rows * CELL * 4), COLS * CELL, rows * CELL));
}

function main() {
  const project = process.argv[2];
  if (!project) {
    console.error("Usage: node tools/make-wild.js <path to the Aura project> [--only id,id]");
    process.exit(1);
  }
  const at = process.argv.indexOf("--only");
  const only = at > 0 ? new Set((process.argv[at + 1] ?? "").split(",")) : null;
  const tiles = path.join(project, "App/Content/Assets/Tiles");
  const rows = 1 + Math.max(...PLANTS.flatMap(([, cells]) => cells.map(([, row]) => row)), ...BLOCKS.map(([, [, row]]) => row));
  const [colour, normal] = ["Wild.png", "Wild_n.png"].map((name) => {
    const file = path.join(tiles, name);
    if (!only || !fs.existsSync(file)) blank(file, rows);
    const sheet = new Sheet(file);
    sheet.ensureRows(rows);
    return sheet;
  });

  for (const [ids, cells, type, opts] of PLANTS) {
    if (only && !ids.some((id) => only.has(id))) continue;
    const parts = render(type, opts);
    if (parts.length < cells.length) throw new Error(`${ids[0]}: came out ${parts.length} cells tall, expected ${cells.length}.`);
    cells.forEach(([col, row], i) => {
      colour.paste(col, row, parts[i].color);
      normal.paste(col, row, parts[i].normal);
    });
    console.log(ids.join(", "));
  }
  for (const [id, [col, row], layers] of BLOCKS) {
    if (only && !only.has(id)) continue;
    const { color, normal: relief } = stack(layers());
    colour.paste(col, row, color);
    normal.paste(col, row, relief);
    console.log(id);
  }
  colour.save();
  normal.save();
}

main();
