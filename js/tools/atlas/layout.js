"use strict";

// Laying a sheet out again: where every cell should sit so the sheet reads like a catalogue instead of the order
// things happened to be drawn in. No DOM and no canvas, so it runs in the page and under Node.
//
// Cells are all the same size, so this is not rectangle packing: nothing is gained by a clever packer, and a plain
// grid wastes only the tail of a row. What is worth deciding is the *order* and the *shape*:
//
//   · One band per family (tile-groups.js), each starting on a fresh row, so a family is a block you can find by eye.
//   · Inside a band, families in a fixed order (block, log, slab, stairs, fence, door, ladder, leaves…), and inside a
//     family every cell of a tile together, in the order the tile lists them. A flight of stairs and its bends end up
//     side by side, and so do a slab and its vertical halves.
//   · A tile's cells never straddle two rows unless the tile alone is wider than the sheet.
//   · The width is chosen to leave the sheet as near square as it can be, which keeps it off both limits: a very wide
//     sheet runs into the driver's maximum texture size, and a very tall one wastes the same way.
//
// Every device in the wild takes 4096 px (web3dsurvey's MAX_TEXTURE_SIZE: 100 % at 4096, 98 % at 8192), so that is the
// ceiling here. Powers of two are preferred where they cost nothing: mipmaps and block compression want them, and the
// game resizes to one anyway.
(function (Aura) {
  const MAX_PX = 4096;
  const WIDE_COLS = 32;
  const TIERS = ["crude_", "sturdy_", "mastered_"];
  const SMALL_GROUP = 3;
  const SAND_ORDER = ["", "toasted", "red", "white", "black"];
  const SANDS = /^(compact_)?((black|red|white|toasted)_)?(sand|cobblesand|sandstone)$/;
  const BIG = [SANDS, /^wood_/, /^station_/];

  // Longest first: "oak_trapdoor" must not be read as a door.
  const FAMILY_SUFFIX = [
    "thatchetroof", "trapdoor", "log_wall", "stairs", "planks", "ladder", "fence", "slab", "wall", "door", "gate", "log",
    "leaves", "torch", "sapling", "button", "plate", "sign", "bars", "pane", "post", "beam",
  ];

  // The order a band reads in: the whole block first, then what is cut out of it, then what is built with it.
  const FAMILY_ORDER = [
    "log", "block", "planks", "slab", "stairs", "fence", "log_wall", "wall", "gate", "door", "trapdoor", "ladder",
    "thatchetroof", "post", "beam", "bars", "pane", "button", "plate", "sign", "torch", "sapling", "leaves",
  ];

  /** The material and the family a tile id belongs to: "oak_stairs" → oak · stairs, "mycwood" → mycwood · block. */
  function classify(id) {
    const name = String(id ?? "").toLowerCase().replace(/^[^:]*:/, "");
    for (const family of FAMILY_SUFFIX) {
      if (name === family) return { material: name, family };
      if (name.endsWith("_" + family)) return { material: name.slice(0, -family.length - 1), family };
      // "oakleaves", written without the underscore.
      if (name.endsWith(family) && name.length > family.length) return { material: name.slice(0, -family.length), family };
    }
    return { material: name, family: "block" };
  }

  /** Lexicographic: the first number that differs decides. */
  const before = (a, b) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
    return false;
  };

  const familyRank = (family) => {
    const i = FAMILY_ORDER.indexOf(family);
    return i < 0 ? FAMILY_ORDER.length : i;
  };

  /**
   * Groups the sheet's references into the runs a band is made of.
   * refs: [{ tile, coord, … }] in the order they are read out of the files.
   * idOf(tile) → the tile's id. Returns [{ material, family, tile, cells: [[x, y], …] }] in band order.
   */
  function runs(refs, idOf) {
    const byTile = new Map();
    const tierRank = (id) => { const i = TIERS.findIndex((t) => id.includes(t)); return i < 0 ? 1 : i * 2; };
    const kindOf = (id) => id.replace(/(crude|sturdy|mastered|elegant)_/, "");
    for (const ref of refs) {
      let run = byTile.get(ref.tile);
      if (!run) {
        const { material, family } = classify(idOf(ref.tile));
        // Tiles go by the family their JSON puts them in, items by the kind of thing their name says.
        const group = ref.doc?.kind === "items" ? Aura.tileGroups?.itemGroup(ref.tile) : Aura.tileGroups?.tileGroup(ref.tile);
        run = { material: group?.key ?? material, family, tile: ref.tile, refs: [] };
        byTile.set(ref.tile, run);
      }
      run.refs.push(ref);
    }

    // Materials keep the order they first appear in, so a sheet someone already knows does not shuffle on them.
    const materials = [];
    for (const run of byTile.values()) if (!materials.includes(run.material)) materials.push(run.material);

    const size = new Map();
    for (const run of byTile.values()) size.set(run.material, (size.get(run.material) ?? 0) + run.refs.length);
    const small = (material) => (size.get(material) < SMALL_GROUP && !BIG.some((pattern) => pattern.test(material)) ? 1 : 0);
    // Inside the sands, colour first and then what was done to it.
    const sandRank = (material) => {
      const m = SANDS.exec(material);
      return m ? SAND_ORDER.indexOf(m[3] ?? "") * 4 + (m[4] === "sandstone" ? 3 : m[1] ? 2 : m[4] === "cobblesand" ? 1 : 0) : 0;
    };

    // Sands, woods and crafting stations sit together, where the first of their kind appeared.
    const anchor = (material) => {
      const big = BIG.find((pattern) => pattern.test(material));
      return materials.indexOf(big ? materials.find((m) => big.test(m)) : material);
    };

    return [...byTile.values()].sort((a, b) => {
      const ia = String(idOf(a.tile)), ib = String(idOf(b.tile));
      // The odd ones, too few for rows of their own, go last and share them.
      return small(a.material) - small(b.material) ||
        anchor(a.material) - anchor(b.material) ||
        sandRank(a.material) - sandRank(b.material) ||
        materials.indexOf(a.material) - materials.indexOf(b.material) ||
        familyRank(a.family) - familyRank(b.family) ||
        kindOf(ia).localeCompare(kindOf(ib)) || tierRank(ia) - tierRank(ib) || ia.localeCompare(ib);
    });
  }

  /**
   * Lays the runs out in a grid `cols` wide. Each material starts a row; a run that would straddle two rows is pushed
   * to the next one, unless it is longer than a whole row. Returns { rows, places: Map(run → [[x, y], …]) }.
   */
  function place(ordered, cols, breakAt = SMALL_GROUP) {
    const places = new Map();
    let x = 0, y = 0, material = null;
    const size = new Map();
    for (const run of ordered) size.set(run.material, (size.get(run.material) ?? 0) + run.refs.length);

    for (const run of ordered) {
      // Every family starts its own row; a handful of cells just follows the one before it.
      const own = size.get(run.material) >= breakAt || size.get(material) >= breakAt;
      if (material !== null && run.material !== material && x && own) { x = 0; y++; }
      material = run.material;
      // A run that fits in a row gets a whole one rather than being split; one longer than a row is going to span
      // rows whatever is done with it, so it starts where the last one left off instead of wasting the tail.
      const n = run.refs.length;
      if (x && n <= cols && x + n > cols) { x = 0; y++; }

      const cells = [];
      for (let i = 0; i < n; i++) {
        cells.push([x, y]);
        if (++x >= cols) { x = 0; y++; }
      }
      places.set(run, cells);
    }

    return { rows: y + (x ? 1 : 0), places };
  }

  /**
   * The width that leaves the sheet nearest to square, among those that fit. cell: { w, h } in pixels.
   * extra = cells that have art but no reference, parked at the end.
   */
  function bestFit(ordered, cell, extra = 0, maxPx = MAX_PX, breakAt = SMALL_GROUP) {
    const total = ordered.reduce((n, r) => n + r.refs.length, 0) + extra;
    if (!total) return null;
    let best = null;

    for (let cols = 1; cols * cell.w <= maxPx; cols++) {
      const { rows } = place(ordered, cols, breakAt);
      const all = rows + Math.ceil(extra / cols);
      if (all * cell.h > maxPx) continue;
      const w = cols * cell.w, h = all * cell.h;
      // The longer side first — that is the one that runs into the driver's limit and the one that makes a sheet
      // awkward — and then the fewest cells, so two layouts of the same shape do not differ by a half-empty row.
      const score = [Math.max(w, h), cols * all, Math.abs(w - h)];
      if (!best || before(score, best.score)) best = { cols, rows: all, score, waste: cols * all - total };
    }

    return best;
  }

  /**
   * The whole plan for one sheet.
   *   refs:   the sheet's references, in file order.
   *   idOf:   tile → id.
   *   cell:   { w, h } in pixels.
   *   orphans: cells that hold art nothing points at, as [x, y]; they are kept, after everything else.
   *   cols:   a width to force, or null to pick the one nearest to square.
   * Returns { cols, rows, moves: [{ ref, from, to }], orphanMoves: [{ from, to }], bands: [{ material, row, cells }] }.
   */
  function plan({ refs, idOf, cell, orphans = [], cols = null }) {
    // Two tiles pointing at the same cell share one drawing, and they keep sharing it: the cell is laid out once,
    // where it first comes up, and both references end on it. Copying it would quietly grow the sheet instead.
    const seen = new Set();
    const first = refs.filter((r) => {
      const k = r.coord[0] + "," + r.coord[1];
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const ordered = runs(first, idOf);
    // Wide enough for a family to read in one or two lines; squarer only if that would not fit in a texture.
    const sizes = new Map();
    for (const run of ordered) sizes.set(run.material, (sizes.get(run.material) ?? 0) + run.refs.length);
    const wide = Math.min(WIDE_COLS, Math.floor(MAX_PX / cell.w), Math.max(8, ...sizes.values()));
    // A sheet with hundreds of one-off pieces cannot give each name its own row: the smallest groups then share rows,
    // still in the same order, until it fits in a texture.
    let fit = null, breakAt = SMALL_GROUP;
    for (const limit of [SMALL_GROUP, 6, 12, Infinity]) {
      const sized = (n) => ({ cols: n, rows: place(ordered, n, limit).rows + Math.ceil(orphans.length / n) });
      fit = sized(cols ?? wide);
      if (!cols && fit.rows * cell.h > MAX_PX) fit = bestFit(ordered, cell, orphans.length, MAX_PX, limit);
      breakAt = limit;
      if (fit) break;
    }
    if (!fit) return null;

    const { places } = place(ordered, fit.cols, breakAt);
    const moves = [], bands = [], dest = new Map();
    let lastMaterial = null;

    for (const run of ordered) {
      const cells = places.get(run);
      if (run.material !== lastMaterial) { bands.push({ material: run.material, row: cells[0][1], cells: 0 }); lastMaterial = run.material; }
      bands[bands.length - 1].cells += cells.length;
      run.refs.forEach((ref, i) => dest.set(ref.coord[0] + "," + ref.coord[1], cells[i]));
    }

    for (const ref of refs) {
      const to = dest.get(ref.coord[0] + "," + ref.coord[1]);
      if (to) moves.push({ ref, from: [ref.coord[0], ref.coord[1]], to });
    }

    // Art with nothing pointing at it is not thrown away: it goes under the bands, where it is easy to spot.
    let x = 0, y = Math.max(0, ...moves.map((m) => m.to[1] + 1), 0);
    const orphanMoves = orphans.map((from) => {
      const to = [x, y];
      if (++x >= fit.cols) { x = 0; y++; }
      return { from, to };
    });

    return { cols: fit.cols, rows: y + (x ? 1 : 0), moves, orphanMoves, bands };
  }

  Aura.atlasLayout = { plan, runs, place, bestFit, classify, FAMILY_ORDER, FAMILY_SUFFIX, MAX_PX };
})(typeof window !== "undefined" ? (window.Aura ??= {}) : (globalThis.Aura ??= {}));
