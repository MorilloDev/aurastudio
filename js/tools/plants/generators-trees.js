"use strict";

// Full trees for the Foliage tab: isometric (same camera as the rest of the plants), semi-realistic — tapered trunk
// with branches and a canopy of individual leaves (or needles / fronds), never a stack of cubes. Trunk colour is free
// and gets procedural bark (noise + cracks); leaves follow the same species presets as the Hojas tool (oak, pine,
// birch, palm, cherry, autumn…). Multipart by default so a tall tree becomes several sprites high.
// Registers into Aura.plantGen; no DOM.
(function (Aura) {
  const G = Aura.plantGen;
  const M = Aura.plantMesh;
  const { V, UP, clamp01, lerp, smooth, jitterColor, anyPerp, bezierPath, arcPath, noise3, crack } = M;
  const { L, deg, vary } = G.helpers;

  // ── Bark & trunk ────────────────────────────────────────────────────────────────────────────────────────────────

  /** Colour along the trunk surface: base bark + noise mottling + optional crack darkening (reads as bark texture). */
  function barkColor(p, r, point, t) {
    let c = V.lerp(p.trunkColorL, p.trunkTipColorL || p.trunkColorL, t);
    if (p.barkNoise > 0) {
      const n = noise3([point[0] * 14 + p.seed * 0.01, point[1] * 14, point[2] * 9]);
      c = V.lerp(c, V.mul(c, 0.55 + 0.5 * n), p.barkNoise * 0.85);
    }
    if (p.barkCracks > 0) {
      const ck = crack(point, 0.35 + p.barkCrackScale * 0.4, 0.04, p.seed + 17);
      if (ck > 0.55) c = V.mul(c, 1 - p.barkCracks * (ck - 0.55) * 1.8);
    }
    return jitterColor(r, c, p.colorVariation * 0.35);
  }

  /**
   * Tapered trunk from base to top, with optional lean and a few primary branches.
   * Returns { trunkTop, branchTips: [[x,y,z], ...] } for placing the canopy.
   */
  function buildTrunk(mb, p, r, pos) {
    const H = Aura.blockEngine.BLOCK_HEIGHT;
    const height = Math.max(0.4, vary(r, p.trunkHeight, p.heightVariation ?? 0)) * H;
    const lean = r.uniform(-p.trunkLean, p.trunkLean);
    const leanA = r.uniform(0, 2 * Math.PI);
    const leanDir = [Math.cos(leanA), Math.sin(leanA), 0];
    const segs = Math.max(4, p.trunkSegments);
    const path = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const bend = p.trunkBend * t * t;
      path.push(V.add(pos, V.add(
        V.mul(UP, height * t),
        V.mul(leanDir, height * (lean * 0.01 * t + bend * 0.15 * t))
      )));
    }
    const w0 = p.trunkWidth * H, w1 = p.trunkWidth * H * p.trunkTaper;
    const widths = path.map((_, i) => lerp(w0, w1, i / segs));
    const colors = path.map((pt, i) => barkColor(p, r, pt, i / segs));
    mb.tube(path, widths, Math.max(5, p.tubeSides), colors, { capTip: false, capBase: true });

    // Optional surface roots
    if (p.rootCount > 0) {
      for (let k = 0; k < p.rootCount; k++) {
        const a = (k / p.rootCount) * 2 * Math.PI + r.uniform(-0.3, 0.3);
        const len = p.rootLength * H * r.uniform(0.7, 1.15);
        const out = [Math.cos(a), Math.sin(a), 0];
        const mid = V.add(pos, V.add(V.mul(out, len * 0.45), V.mul(UP, len * 0.08)));
        const end = V.add(pos, V.add(V.mul(out, len), V.mul(UP, -len * 0.05)));
        const rootPath = bezierPath(pos, mid, end, 4);
        const rw = w0 * (0.55 - 0.25 * k / p.rootCount);
        mb.tube(rootPath, rootPath.map((_, i) => rw * (1 - 0.7 * i / 4)), 4,
          rootPath.map((pt, i) => barkColor(p, r, pt, 0.1)), { capTip: true });
      }
    }

    // Primary branches
    const branchTips = [];
    const nBranches = Math.max(0, p.branchCount);
    for (let b = 0; b < nBranches; b++) {
      const t = 0.35 + 0.55 * (b + 0.5) / Math.max(1, nBranches);
      const idx = Math.min(segs - 1, Math.floor(t * segs));
      const at = path[idx];
      const a = r.uniform(0, 2 * Math.PI) + b * 2.4;
      const up = 0.35 + r.uniform(0, 0.45);
      const out = V.norm([Math.cos(a), Math.sin(a), up]);
      const len = p.branchLength * height * (1.05 - 0.45 * t) * r.uniform(0.75, 1.15);
      const mid = V.add(at, V.mul(out, len * 0.5));
      mid[2] += len * 0.12;
      const tip = V.add(at, V.mul(out, len));
      tip[2] += len * 0.05 * (1 - p.branchDroop);
      const bPath = bezierPath(at, mid, tip, 5);
      const bw0 = lerp(w0, w1, t) * p.branchWidthScale;
      const bWidths = bPath.map((_, i) => bw0 * (1 - 0.65 * i / 5));
      mb.tube(bPath, bWidths, 4, bPath.map((pt, i) => barkColor(p, r, pt, t + 0.2 * i / 5)), { capTip: false });
      branchTips.push(tip);

      // Secondary twigs
      if (p.twigCount > 0) {
        for (let tw = 0; tw < p.twigCount; tw++) {
          const tt = 0.35 + 0.5 * tw / p.twigCount;
          const bi = Math.min(4, Math.floor(tt * 5));
          const bat = bPath[bi];
          const ta = a + (tw % 2 === 0 ? 1 : -1) * (0.7 + r.uniform(0, 0.5));
          const tout = V.norm([Math.cos(ta), Math.sin(ta), 0.4 + r.uniform(0, 0.4)]);
          const tlen = len * 0.35 * r.uniform(0.6, 1);
          const ttip = V.add(bat, V.mul(tout, tlen));
          mb.tube([bat, ttip], [bw0 * 0.35, bw0 * 0.08], 3,
            [barkColor(p, r, bat, 0.6), barkColor(p, r, ttip, 0.8)], { capTip: false });
          branchTips.push(ttip);
        }
      }
    }

    return { trunkTop: path[path.length - 1], branchTips, height, trunkW: w1 };
  }

  // ── Canopy leaves ───────────────────────────────────────────────────────────────────────────────────────────────

  function leafColors(p, r) {
    const alt = p.leafAltChance > 0 && r.random() < p.leafAltChance;
    const c0 = jitterColor(r, alt ? V.mul(p.leafAltColorL, 0.8) : p.leafColorL, p.colorVariation);
    const c1 = jitterColor(r, alt ? p.leafAltColorL : p.leafTipColorL, p.colorVariation);
    return [c0, c1];
  }

  function oneLeaf(mb, p, r, base, dir, normal) {
    const size = p.leafSize * (1 + r.uniform(-p.leafSizeVar, p.leafSizeVar));
    const [c0, c1] = leafColors(p, r);
    if (p.leafShape === "NEEDLE") {
      // Compact needle cluster
      const d = V.norm(dir);
      const tip = V.add(base, V.mul(d, size));
      mb.tube([base, tip], [size * 0.025, size * 0.01], 3, [V.mul(c0, 0.75), c0], { capTip: false });
      const needles = 7 + r.int(0, 4);
      for (let k = 0; k < needles; k++) {
        const t = 0.2 + 0.75 * k / needles;
        const at = V.lerp(base, tip, t);
        const around = V.rot(anyPerp(d), d, k * 2.4 + r.uniform(-0.4, 0.4));
        const nd = V.norm(V.add(V.mul(d, 0.4), V.add(around, V.mul(normal, 0.35))));
        const nl = size * 0.38 * (1 - 0.3 * t);
        mb.tube([at, V.add(at, V.mul(nd, nl))], [size * 0.01, size * 0.003], 3, [c0, c1], { capTip: false });
      }
      return;
    }
    if (p.leafShape === "PALM") {
      // Simple drooping frond
      const d = V.norm([dir[0], dir[1], 0]);
      const p1 = V.add(V.add(base, V.mul(d, size * 0.4)), V.mul(UP, size * 0.2));
      const p2 = V.add(V.add(base, V.mul(d, size)), V.mul(UP, -size * 0.3));
      const path = bezierPath(base, p1, p2, 5);
      mb.tube(path, path.map((_, i) => size * 0.012 * (1 - 0.5 * i / 5)), 3,
        path.map((_, i) => V.lerp(V.mul(c0, 0.85), c0, i / 5)), { capTip: false });
      for (let k = 0; k < 8; k++) {
        const t = (k + 1) / 9;
        const i = Math.min(4, Math.floor(t * 5));
        const at = V.lerp(path[i], path[i + 1] || path[i], t * 5 - i);
        let side = V.cross(V.sub(path[Math.min(5, i + 1)], path[Math.max(0, i - 1)]), UP);
        side = V.len(side) > 1e-6 ? V.norm(side) : anyPerp(dir);
        const sz = size * 0.28 * (1 - 0.5 * t) * r.uniform(0.85, 1.1);
        for (const s of [-1, 1]) {
          const ld = V.norm(V.add(V.mul(side, s), V.add(V.mul(dir, 0.35), V.mul(UP, -0.2))));
          mb.leaf(at, ld, sz, sz * 0.2, [c0, c1], { lift: 0.1, droop: 0.25, fold: 0.15, shape: "NARROW", segments: 3 });
        }
      }
      return;
    }
    // Flat broad leaf
    const start = V.sub(base, V.mul(V.norm(dir), size * 0.3));
    mb.leaf(start, dir, size, size * p.leafWidth, [c0, c1], {
      lift: 0.15 + p.leafCurl * 0.25, droop: 0.2 + p.leafHang * 0.5, fold: p.leafFold,
      shape: p.leafShape === "SERRATED" ? "LANCE" : (p.leafShape || "LOBED"), segments: 4,
    });
  }

  /**
   * Places leaves in a canopy volume above the trunk.
   * shape: "ROUND" (oak-like), "CONE" (pine), "OVAL" (tall), "FLAT" (acacia), "PALM" (top cluster).
   */
  function buildCanopy(mb, p, r, centre, trunkW) {
    const H = Aura.blockEngine.BLOCK_HEIGHT;
    const radX = p.canopyRadius * H;
    const radY = radX * (0.85 + r.uniform(0, 0.2));
    const radZ = p.canopyHeight * H;
    const shape = p.canopyShape || "ROUND";
    const count = Math.max(20, p.leafCount);

    for (let i = 0; i < count; i++) {
      let q, tries = 0;
      do {
        q = [r.uniform(-1, 1), r.uniform(-1, 1), r.uniform(-1, 1)];
        tries++;
      } while (tries < 25 && !insideShape(q, shape, p.canopyRound));

      // Push toward the skin so the interior is not over-filled
      if (r.random() < p.canopyShell) {
        const len = Math.hypot(q[0], q[1], q[2]) || 1;
        const target = 0.72 + r.uniform(0, 0.22);
        q = V.mul(q, target / len);
      }

      // Scale by shape
      let sx = radX, sy = radY, sz = radZ;
      if (shape === "CONE") {
        const h = (q[2] + 1) * 0.5; // 0 at bottom of canopy
        const taper = 1 - 0.75 * h;
        sx *= taper; sy *= taper;
      } else if (shape === "FLAT") {
        sz *= 0.45;
        sx *= 1.25; sy *= 1.25;
      } else if (shape === "PALM") {
        sz *= 0.55;
        sx *= 1.1; sy *= 1.1;
      }

      const at = V.add(centre, [q[0] * sx, q[1] * sy, q[2] * sz]);
      // Skip a few random holes
      if (p.canopyHoles > 0 && noise3([at[0] * 5, at[1] * 5, at[2] * 4 + p.seed]) > 1 - p.canopyHoles * 1.4) continue;

      const normal = V.norm(q);
      let dir = V.rot(anyPerp(normal), normal, r.uniform(0, 2 * Math.PI));
      dir = V.norm(V.add(dir, V.mul(normal, p.leafTilt)));
      if (p.leafHang > 0) dir = V.norm(V.lerp(dir, [0, 0, -1], p.leafHang));
      oneLeaf(mb, p, r, at, dir, normal);
    }

    // Extra leaves on branch tips for a fuller look
    if (p.branchLeafChance > 0) {
      // branch tips are already in the mesh; we approximate by scattering a few more near centre lower
      for (let i = 0; i < Math.floor(count * 0.12); i++) {
        if (r.random() > p.branchLeafChance) continue;
        const a = r.uniform(0, 2 * Math.PI);
        const d = r.uniform(0.3, 0.95);
        const at = V.add(centre, [Math.cos(a) * radX * d * 0.7, Math.sin(a) * radY * d * 0.7, -radZ * 0.4 + r.uniform(0, radZ * 0.5)]);
        const normal = V.norm([at[0] - centre[0], at[1] - centre[1], 0.3]);
        oneLeaf(mb, p, r, at, normal, normal);
      }
    }
  }

  function insideShape(q, shape, round) {
    const rr = Math.max(0.05, round);
    if (shape === "CONE") {
      const h = (q[2] + 1) * 0.5;
      const rMax = 1 - 0.7 * h;
      return Math.hypot(q[0], q[1]) <= rMax + 1e-6 && q[2] >= -1 && q[2] <= 1;
    }
    // Rounded box / sphere-ish
    const ex = Math.max(Math.abs(q[0]) - (1 - rr), 0);
    const ey = Math.max(Math.abs(q[1]) - (1 - rr), 0);
    const ez = Math.max(Math.abs(q[2]) - (1 - rr), 0);
    return Math.hypot(ex, ey, ez) <= rr && Math.abs(q[0]) <= 1.05 && Math.abs(q[1]) <= 1.05 && Math.abs(q[2]) <= 1.05;
  }

  // ── Main generator ──────────────────────────────────────────────────────────────────────────────────────────────

  function genTree(mb, p, r, pos) {
    const H = Aura.blockEngine.BLOCK_HEIGHT;
    // Trunk + branches
    const { trunkTop, height, trunkW } = buildTrunk(mb, p, r, pos);

    // Canopy centre sits just above the trunk top (or a bit lower for pine)
    const canopyLift = p.canopyLift * H;
    const centre = V.add(trunkTop, V.mul(UP, canopyLift + p.canopyHeight * H * 0.35));

    if (p.leafCount > 0) buildCanopy(mb, p, r, centre, trunkW);

    // Optional fruit / blossoms (simple spheres)
    if (p.fruitCount > 0) {
      for (let i = 0; i < p.fruitCount; i++) {
        const a = r.uniform(0, 2 * Math.PI);
        const d = r.uniform(0.2, 0.85);
        const at = V.add(centre, [
          Math.cos(a) * p.canopyRadius * H * d,
          Math.sin(a) * p.canopyRadius * H * d,
          r.uniform(-p.canopyHeight * H * 0.4, p.canopyHeight * H * 0.2),
        ]);
        const sz = p.fruitSize * H * r.uniform(0.8, 1.15);
        const col = jitterColor(r, p.fruitColorL, 0.08);
        mb.blob(at, sz, () => col, r, { subdiv: 1, noise: 0.04, squash: [1, 1, 0.95] });
      }
    }
  }

  // ── Registration ────────────────────────────────────────────────────────────────────────────────────────────────

  if (!G.CATEGORIES.some(([k]) => k === "trees")) {
    G.CATEGORIES.unshift(["trees", "Árboles"]);
  }

  const SPECIES = [
    ["OAK", "Roble"], ["BIRCH", "Abedul"], ["PINE", "Pino"], ["SPRUCE", "Abeto"],
    ["JUNGLE", "Jungla"], ["ACACIA", "Acacia"], ["DARK_OAK", "Roble oscuro"],
    ["CHERRY", "Cerezo"], ["WILLOW", "Sauce"], ["PALM", "Palmera"],
    ["AUTUMN", "Otoño"], ["DEAD", "Seco"],
  ];

  G.register("TREE", {
    category: "trees",
    label: "Árbol",
    common: ["Reparto", "Forma", "Colores", "Vida y detalles", "Textura procedural", "Multiparte", "Base"],
    presetParam: "treeSpecies",
    params: {
      "Tronco": [
        ["trunkHeight", "Altura tronco", "num", 2.2, 0.4, 6, 0.05, "En bloques (con Multiparte puede ser de varios tiles)"],
        ["trunkWidth", "Grosor base", "num", 0.14, 0.03, 0.45, 0.005],
        ["trunkTaper", "Afinado punta", "num", 0.45, 0.1, 1, 0.01, "1 = mismo grosor arriba, 0.3 = muy fino"],
        ["trunkSegments", "Segmentos", "int", 8, 4, 16, 1],
        ["trunkLean", "Inclinación máx.", "num", 6, 0, 25, 1],
        ["trunkBend", "Curvatura", "num", 0.15, 0, 1.5, 0.01],
        ["trunkColor", "Color corteza", "color", L(0.28, 0.18, 0.1)],
        ["trunkTipColor", "Color arriba", "color", L(0.35, 0.24, 0.14)],
        ["barkNoise", "Moteado corteza", "num", 0.55, 0, 1, 0.01, "Textura procedural de la corteza"],
        ["barkCracks", "Grietas", "num", 0.4, 0, 1, 0.01],
        ["barkCrackScale", "Escala grietas", "num", 0.5, 0.1, 2, 0.05],
        ["rootCount", "Raíces", "int", 3, 0, 8, 1],
        ["rootLength", "Largo raíces", "num", 0.35, 0.1, 0.9, 0.02],
      ],
      "Ramas": [
        ["branchCount", "Ramas principales", "int", 5, 0, 14, 1],
        ["branchLength", "Largo ramas", "num", 0.55, 0.15, 1.2, 0.02],
        ["branchWidthScale", "Grosor ramas", "num", 0.45, 0.15, 0.9, 0.01],
        ["branchDroop", "Caída ramas", "num", 0.15, 0, 1, 0.01],
        ["twigCount", "Ramitas por rama", "int", 2, 0, 6, 1],
        ["branchLeafChance", "Hojas en ramas", "num", 0.6, 0, 1, 0.01],
      ],
      "Copa": [
        ["treeSpecies", "Especie", SPECIES, "OAK"],
        ["canopyShape", "Forma copa", [["ROUND", "Redonda"], ["CONE", "Cónica (pino)"], ["OVAL", "Ovalada"], ["FLAT", "Plana (acacia)"], ["PALM", "Palmera"]], "ROUND"],
        ["canopyRadius", "Radio copa", "num", 1.1, 0.3, 2.5, 0.05],
        ["canopyHeight", "Alto copa", "num", 1.0, 0.25, 2.5, 0.05],
        ["canopyLift", "Subir copa", "num", 0.05, -0.5, 0.8, 0.02, "Desplaza la copa respecto a la punta del tronco"],
        ["canopyRound", "Redondeo", "num", 0.45, 0.05, 1, 0.01],
        ["canopyShell", "Hojas en superficie", "num", 0.75, 0, 1, 0.01],
        ["canopyHoles", "Huecos", "num", 0.12, 0, 0.6, 0.01],
        ["leafCount", "Nº hojas", "int", 280, 20, 1200, 10],
        ["leafShape", "Forma hoja", [["LOBED", "Lobulada"], ["OVAL", "Ovalada"], ["ROUND", "Redonda"], ["LANCE", "Lanceolada"],
          ["NARROW", "Estrecha"], ["SERRATED", "Dentada"], ["HEART", "Corazón"], ["NEEDLE", "Agujas"], ["PALM", "Fronda"]], "LOBED"],
        ["leafSize", "Tamaño hoja", "num", 0.18, 0.04, 0.55, 0.005],
        ["leafSizeVar", "Var. tamaño", "num", 0.3, 0, 0.8, 0.01],
        ["leafWidth", "Ancho relativo", "num", 0.55, 0.15, 1.1, 0.01],
        ["leafCurl", "Curvatura", "num", 0.25, 0, 1, 0.01],
        ["leafFold", "Pliegue", "num", 0.2, 0, 1, 0.01],
        ["leafTilt", "Hacia fuera", "num", 0.45, 0, 1.5, 0.01],
        ["leafHang", "Colgando", "num", 0, 0, 1, 0.01],
        ["leafColor", "Color hoja", "color", L(0.1, 0.32, 0.06)],
        ["leafTipColor", "Color punta", "color", L(0.28, 0.55, 0.12)],
        ["leafAltColor", "2.º color", "color", L(0.7, 0.25, 0.05)],
        ["leafAltChance", "Mezcla 2.º color", "num", 0, 0, 1, 0.01],
      ],
      "Frutos / flores": [
        ["fruitCount", "Cantidad", "int", 0, 0, 40, 1],
        ["fruitSize", "Tamaño", "num", 0.06, 0.02, 0.2, 0.005],
        ["fruitColor", "Color", "color", L(0.75, 0.15, 0.1)],
      ],
    },
    defaults: {
      count: 1,
      separation: 1.2,
      positionJitter: 0.15,
      sizeVariation: 0.12,
      heightVariation: 0.12,
      scale: 1,
      segments: 6,
      tubeSides: 6,
      inclination: 0,
      inclinationVariation: 0,
      bend: 0,
      multipart: true,
      cells: 0,
      fitSprite: true,
      keepInCell: false,
      groundZ: 0,
      aoBase: 0.35,
      aoBaseHeight: 0.5,
    },
  }, genTree, [
    { key: "OAK", label: "Roble", values: {
      trunkHeight: 2.4, trunkWidth: 0.16, trunkTaper: 0.4, trunkColor: L(0.28, 0.17, 0.09), trunkTipColor: L(0.34, 0.22, 0.12),
      barkNoise: 0.6, barkCracks: 0.45, rootCount: 4, branchCount: 6, branchLength: 0.6, twigCount: 2,
      canopyShape: "ROUND", canopyRadius: 1.25, canopyHeight: 1.15, leafCount: 320, leafShape: "LOBED",
      leafSize: 0.2, leafWidth: 0.6, leafColor: L(0.08, 0.28, 0.05), leafTipColor: L(0.25, 0.5, 0.1), leafAltChance: 0,
      fruitCount: 0,
    }},
    { key: "BIRCH", label: "Abedul", values: {
      trunkHeight: 3.0, trunkWidth: 0.1, trunkTaper: 0.35, trunkColor: L(0.85, 0.82, 0.75), trunkTipColor: L(0.9, 0.88, 0.82),
      barkNoise: 0.25, barkCracks: 0.7, barkCrackScale: 0.8, rootCount: 2, branchCount: 7, branchLength: 0.45, twigCount: 3,
      canopyShape: "OVAL", canopyRadius: 0.85, canopyHeight: 1.4, canopyLift: 0.1, leafCount: 380, leafShape: "SERRATED",
      leafSize: 0.12, leafWidth: 0.65, leafColor: L(0.2, 0.42, 0.08), leafTipColor: L(0.55, 0.75, 0.2), leafAltChance: 0,
    }},
    { key: "PINE", label: "Pino", values: {
      trunkHeight: 3.2, trunkWidth: 0.12, trunkTaper: 0.3, trunkColor: L(0.22, 0.14, 0.08), trunkTipColor: L(0.28, 0.18, 0.1),
      barkNoise: 0.5, barkCracks: 0.35, rootCount: 3, branchCount: 8, branchLength: 0.5, branchDroop: 0.25, twigCount: 1,
      canopyShape: "CONE", canopyRadius: 0.95, canopyHeight: 1.8, canopyLift: -0.15, leafCount: 220, leafShape: "NEEDLE",
      leafSize: 0.22, leafColor: L(0.04, 0.18, 0.07), leafTipColor: L(0.1, 0.32, 0.12), leafAltChance: 0,
    }},
    { key: "SPRUCE", label: "Abeto", values: {
      trunkHeight: 3.5, trunkWidth: 0.11, trunkTaper: 0.28, trunkColor: L(0.2, 0.13, 0.08), trunkTipColor: L(0.26, 0.17, 0.1),
      barkNoise: 0.45, barkCracks: 0.3, rootCount: 3, branchCount: 9, branchLength: 0.48, branchDroop: 0.35, twigCount: 1,
      canopyShape: "CONE", canopyRadius: 0.9, canopyHeight: 2.0, canopyLift: -0.2, leafCount: 260, leafShape: "NEEDLE",
      leafSize: 0.18, leafColor: L(0.03, 0.14, 0.08), leafTipColor: L(0.07, 0.26, 0.14), leafAltChance: 0,
    }},
    { key: "JUNGLE", label: "Jungla", values: {
      trunkHeight: 3.8, trunkWidth: 0.18, trunkTaper: 0.5, trunkColor: L(0.25, 0.16, 0.08), trunkTipColor: L(0.32, 0.22, 0.12),
      barkNoise: 0.55, barkCracks: 0.25, rootCount: 5, rootLength: 0.5, branchCount: 5, branchLength: 0.7, twigCount: 2,
      canopyShape: "ROUND", canopyRadius: 1.4, canopyHeight: 1.3, leafCount: 280, leafShape: "HEART",
      leafSize: 0.26, leafWidth: 0.7, leafCurl: 0.35, leafColor: L(0.03, 0.32, 0.04), leafTipColor: L(0.15, 0.6, 0.08),
    }},
    { key: "ACACIA", label: "Acacia", values: {
      trunkHeight: 2.0, trunkWidth: 0.13, trunkTaper: 0.4, trunkColor: L(0.4, 0.28, 0.14), trunkTipColor: L(0.48, 0.35, 0.18),
      barkNoise: 0.4, barkCracks: 0.3, rootCount: 3, branchCount: 4, branchLength: 0.85, branchDroop: 0.05, twigCount: 2,
      canopyShape: "FLAT", canopyRadius: 1.5, canopyHeight: 0.55, canopyLift: 0.15, leafCount: 200, leafShape: "OVAL",
      leafSize: 0.14, leafWidth: 0.5, leafColor: L(0.2, 0.4, 0.08), leafTipColor: L(0.45, 0.65, 0.15),
    }},
    { key: "DARK_OAK", label: "Roble oscuro", values: {
      trunkHeight: 2.2, trunkWidth: 0.2, trunkTaper: 0.5, trunkColor: L(0.15, 0.1, 0.06), trunkTipColor: L(0.22, 0.15, 0.09),
      barkNoise: 0.65, barkCracks: 0.5, rootCount: 4, branchCount: 6, branchLength: 0.55, twigCount: 2,
      canopyShape: "ROUND", canopyRadius: 1.35, canopyHeight: 1.2, leafCount: 300, leafShape: "LOBED",
      leafSize: 0.19, leafWidth: 0.6, leafColor: L(0.04, 0.16, 0.04), leafTipColor: L(0.12, 0.32, 0.08),
    }},
    { key: "CHERRY", label: "Cerezo", values: {
      trunkHeight: 2.3, trunkWidth: 0.12, trunkTaper: 0.4, trunkColor: L(0.35, 0.22, 0.14), trunkTipColor: L(0.42, 0.28, 0.18),
      barkNoise: 0.4, barkCracks: 0.35, rootCount: 3, branchCount: 6, branchLength: 0.6, twigCount: 3,
      canopyShape: "ROUND", canopyRadius: 1.15, canopyHeight: 1.0, leafCount: 260, leafShape: "OVAL",
      leafSize: 0.14, leafWidth: 0.55, leafColor: L(0.25, 0.45, 0.12), leafTipColor: L(0.55, 0.7, 0.25),
      fruitCount: 18, fruitSize: 0.045, fruitColor: L(0.85, 0.15, 0.25),
    }},
    { key: "WILLOW", label: "Sauce", values: {
      trunkHeight: 2.6, trunkWidth: 0.14, trunkTaper: 0.4, trunkColor: L(0.32, 0.24, 0.12), trunkTipColor: L(0.4, 0.3, 0.16),
      barkNoise: 0.45, barkCracks: 0.3, rootCount: 4, branchCount: 7, branchLength: 0.75, branchDroop: 0.55, twigCount: 3,
      canopyShape: "OVAL", canopyRadius: 1.2, canopyHeight: 1.4, leafCount: 340, leafShape: "NARROW",
      leafSize: 0.16, leafWidth: 0.35, leafHang: 0.7, leafColor: L(0.15, 0.38, 0.1), leafTipColor: L(0.4, 0.6, 0.18),
    }},
    { key: "PALM", label: "Palmera", values: {
      trunkHeight: 3.5, trunkWidth: 0.13, trunkTaper: 0.7, trunkColor: L(0.45, 0.32, 0.15), trunkTipColor: L(0.55, 0.4, 0.2),
      barkNoise: 0.35, barkCracks: 0.55, barkCrackScale: 1.2, rootCount: 5, rootLength: 0.45, branchCount: 0, twigCount: 0,
      canopyShape: "PALM", canopyRadius: 1.3, canopyHeight: 0.7, canopyLift: 0.05, leafCount: 12, leafShape: "PALM",
      leafSize: 0.55, leafWidth: 0.4, leafColor: L(0.08, 0.35, 0.06), leafTipColor: L(0.2, 0.55, 0.1),
      fruitCount: 6, fruitSize: 0.08, fruitColor: L(0.35, 0.22, 0.08),
    }},
    { key: "AUTUMN", label: "Otoño", values: {
      trunkHeight: 2.3, trunkWidth: 0.15, trunkTaper: 0.4, trunkColor: L(0.3, 0.18, 0.1), trunkTipColor: L(0.38, 0.24, 0.13),
      barkNoise: 0.55, barkCracks: 0.4, rootCount: 3, branchCount: 6, branchLength: 0.58, twigCount: 2,
      canopyShape: "ROUND", canopyRadius: 1.2, canopyHeight: 1.1, leafCount: 280, leafShape: "LOBED",
      leafSize: 0.18, leafWidth: 0.55, leafColor: L(0.7, 0.28, 0.05), leafTipColor: L(0.95, 0.55, 0.08),
      leafAltChance: 0.4, leafAltColor: L(0.55, 0.08, 0.04),
    }},
    { key: "DEAD", label: "Seco", values: {
      trunkHeight: 2.5, trunkWidth: 0.13, trunkTaper: 0.35, trunkColor: L(0.25, 0.18, 0.1), trunkTipColor: L(0.32, 0.24, 0.14),
      barkNoise: 0.7, barkCracks: 0.65, rootCount: 2, branchCount: 5, branchLength: 0.65, branchDroop: 0.3, twigCount: 1,
      canopyShape: "ROUND", canopyRadius: 0.9, canopyHeight: 0.9, leafCount: 40, leafShape: "OVAL",
      leafSize: 0.1, leafWidth: 0.5, leafHang: 0.4, leafCurl: 0.7, leafColor: L(0.3, 0.2, 0.08), leafTipColor: L(0.45, 0.32, 0.12),
      leafAltChance: 0.3, leafAltColor: L(0.18, 0.12, 0.06),
    }},
  ]);

})(typeof window !== "undefined" ? (window.Aura ??= {}) : (globalThis.Aura ??= {}));
