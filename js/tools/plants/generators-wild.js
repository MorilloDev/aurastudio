"use strict";

// Wild types the other files didn't have: bushes, starfish, shells and tube sponges. Registers into
// Aura.plantGen, so the Planta tab, the growth stages and tools/make-wild.js get them without anything else.
(function (Aura) {
  const G = Aura.plantGen;
  const M = Aura.plantMesh;
  const { V, UP, jitterColor, gradient, anyPerp, bezierPath } = M;
  const { L, vary } = G.helpers;

  const colors = (p, r, a, b) => [jitterColor(r, p[a], p.colorVariation), jitterColor(r, p[b], p.colorVariation)];
  const around = (a, radius, z = 0) => [Math.cos(a) * radius, Math.sin(a) * radius, z];

  function genBush(mb, p, r, pos) {
    const [c0, c1] = colors(p, r, "baseColorL", "tipColorL");
    const wood = p.woodColorL;
    const size = Math.max(0.05, vary(r, p.bushSize, 0.2)), height = size * p.bushHeight;
    const ends = [];
    for (let i = 0; i < p.bushStems; i++) {
      const a = 2 * Math.PI * i / p.bushStems + r.uniform(-0.5, 0.5);
      const end = V.add(pos, around(a, size * r.uniform(0.35, 0.9), height * r.uniform(0.55, 1)));
      const path = bezierPath(pos, V.add(pos, around(a, size * 0.2, height * 0.7)), end, 4);
      mb.tube(path, path.map((_, s) => p.bushStemWidth * (1 - 0.15 * s)), 4, gradient(V.mul(wood, 0.8), wood, 5));
      for (let k = 1; k <= 4; k++) ends.push(path[k]);
    }
    for (let i = 0; i < p.bushLeaves && ends.length; i++) {
      const at = V.add(r.choice(ends), [r.uniform(-1, 1) * size * 0.22, r.uniform(-1, 1) * size * 0.22, r.uniform(-0.4, 0.8) * size * 0.2]);
      const len = p.bushLeafSize * r.uniform(0.75, 1.25);
      const col = V.lerp(c0, c1, r.random());
      mb.leaf(at, around(r.uniform(0, 6.28), 1), len, len * 0.55, [V.mul(col, 0.85), col], { lift: r.uniform(0.1, 0.7), droop: 0.2, fold: 0.25, shape: "OVAL" });
    }
    const fruit = p.berryColorL;
    for (let i = 0; i < p.bushBerries && ends.length; i++) {
      const at = V.add(r.choice(ends), around(r.uniform(0, 6.28), size * 0.16, size * 0.16));
      mb.blob(at, p.berrySize, () => fruit, r, { subdiv: 1 });
    }
  }

  function genStarfish(mb, p, r, pos) {
    const [c0, c1] = colors(p, r, "baseColorL", "tipColorL");
    const size = Math.max(0.03, vary(r, p.starSize, 0.3)), spin = r.uniform(0, 6.28);
    const hub = V.add(pos, [0, 0, size * 0.14]);
    for (let i = 0; i < p.starArms; i++) {
      const a = spin + 2 * Math.PI * i / p.starArms;
      const mid = V.add(pos, around(a + r.uniform(-0.2, 0.2), size * 0.55, size * 0.12));
      const tip = V.add(pos, around(a + r.uniform(-0.25, 0.25), size, size * 0.04));
      const path = bezierPath(hub, mid, tip, 4);
      mb.tube(path, path.map((_, s) => size * 0.17 * (1 - 0.19 * s)), 6, gradient(c0, c1, 5), { capTip: true });
      mb.blob(mid, size * 0.05, () => p.spotColorL, r, { subdiv: 1 });
    }
    mb.blob(hub, size * 0.2, () => c0, r, { subdiv: 1, squash: [1, 1, 0.6] });
  }

  function genShell(mb, p, r, pos) {
    const [c0, c1] = colors(p, r, "baseColorL", "tipColorL");
    const size = Math.max(0.03, vary(r, p.shellSize, 0.3)), spin = r.uniform(0, 6.28), ribs = p.shellRibs;
    const hinge = V.add(pos, [0, 0, size * 0.12]);
    const rim = Array.from({ length: ribs * 2 + 1 }, (_, k) => {
      const a = spin + (k / (ribs * 2) - 0.5) * 2.4;
      return V.add(pos, around(a, size * (k % 2 ? 1 : 0.9), size * (k % 2 ? 0.34 : 0.14)));
    });
    for (let k = 0; k < ribs * 2; k++) {
      const col = k % 2 ? c1 : V.mul(c1, 0.8);
      mb.tri(hinge, rim[k], rim[k + 1], c0, col, col);
    }
    mb.blob(hinge, size * 0.12, () => c0, r, { subdiv: 1 });
  }

  function genSponge(mb, p, r, pos) {
    const [c0, c1] = colors(p, r, "baseColorL", "tipColorL");
    for (let i = 0; i < p.spongeTubes; i++) {
      const a = 2 * Math.PI * i / p.spongeTubes + r.uniform(-0.4, 0.4);
      const base = V.add(pos, around(a, i ? p.spongeWidth * 1.3 : 0));
      const top = V.add(base, around(a, p.spongeHeight * 0.18, Math.max(0.05, vary(r, p.spongeHeight * (i ? 0.7 : 1), 0.25))));
      const path = bezierPath(base, V.lerp(base, top, 0.5), top, 4);
      mb.tube(path, path.map((_, s) => p.spongeWidth * (0.7 + 0.09 * s)), 8, gradient(c0, c1, 5), { capTip: true });
      mb.blob(V.add(top, [0, 0, p.spongeWidth * 0.15]), p.spongeWidth * 0.62, () => V.mul(c0, 0.25), r, { subdiv: 1, squash: [1, 1, 0.35] });
    }
  }

  const pair = (a, b) => [["baseColor", "Color base", "color", a], ["tipColor", "Color punta", "color", b]];

  G.register("BUSH", {
    category: "herbs", label: "Arbusto",
    params: { "Arbusto": [
      ["bushSize", "Radio", "num", 0.38, 0.05, 0.7, 0.01], ["bushHeight", "Alto (× radio)", "num", 1.4, 0.3, 3, 0.05],
      ["bushStems", "Ramas", "int", 7, 2, 20, 1], ["bushStemWidth", "Grosor rama", "num", 0.022, 0.004, 0.08, 0.001],
      ["bushLeaves", "Hojas", "int", 90, 0, 400, 1], ["bushLeafSize", "Tam. hoja", "num", 0.11, 0.02, 0.3, 0.005],
      ["bushBerries", "Bayas", "int", 0, 0, 60, 1], ["berrySize", "Tam. baya", "num", 0.04, 0.01, 0.1, 0.002],
      ["woodColor", "Color madera", "color", L(0.18, 0.09, 0.03)], ["berryColor", "Color baya", "color", L(0.7, 0.02, 0.04)],
      ...pair(L(0.05, 0.22, 0.05), L(0.28, 0.55, 0.14)),
    ] },
    defaults: { count: 1, keepInCell: true },
  }, genBush, [
    { key: "GREEN", label: "Verde", values: {} },
    { key: "BERRY", label: "Con bayas", values: { bushBerries: 16 } },
    { key: "BLOOM", label: "Florido", values: { bushBerries: 22, berrySize: 0.035, berryColor: L(0.95, 0.45, 0.65) } },
    { key: "DRY", label: "Seco", values: { bushLeaves: 0, bushStems: 11, bushHeight: 1.5, woodColor: L(0.42, 0.28, 0.12) } },
  ]);

  G.register("STARFISH", {
    category: "water", label: "Estrella de mar", water: "UNDERWATER",
    params: { "Estrella": [
      ["starSize", "Tamaño", "num", 0.2, 0.05, 0.45, 0.005], ["starArms", "Brazos", "int", 5, 3, 8, 1],
      ["spotColor", "Color motas", "color", L(1, 0.75, 0.35)], ...pair(L(0.75, 0.16, 0.03), L(1, 0.45, 0.1)),
    ] },
    defaults: { count: 2, distribution: "DISC", areaSize: 0.7, minDistance: 0.3, waterDepth: 1 },
  }, genStarfish, [
    { key: "ORANGE", label: "Naranja", values: {} },
    { key: "RED", label: "Roja", values: { baseColor: L(0.5, 0.02, 0.03), tipColor: L(0.85, 0.1, 0.08) } },
    { key: "BLUE", label: "Azul", values: { baseColor: L(0.03, 0.12, 0.55), tipColor: L(0.15, 0.4, 0.9) } },
  ]);

  G.register("SHELL", {
    category: "water", label: "Concha", water: "UNDERWATER",
    params: { "Concha": [
      ["shellSize", "Tamaño", "num", 0.18, 0.05, 0.4, 0.005], ["shellRibs", "Costillas", "int", 6, 3, 12, 1],
      ...pair(L(0.55, 0.3, 0.2), L(0.95, 0.75, 0.62)),
    ] },
    defaults: { count: 3, distribution: "SCATTER", areaSize: 0.75, waterDepth: 1 },
  }, genShell);

  G.register("SPONGE", {
    category: "water", label: "Esponja tubular", water: "UNDERWATER",
    params: { "Esponja": [
      ["spongeTubes", "Tubos", "int", 4, 1, 9, 1], ["spongeHeight", "Altura", "num", 0.55, 0.1, 1.2, 0.01],
      ["spongeWidth", "Grosor", "num", 0.08, 0.02, 0.2, 0.005], ...pair(L(0.35, 0.08, 0.45), L(0.75, 0.3, 0.8)),
    ] },
    defaults: { count: 1, waterDepth: 1 },
  }, genSponge, [
    { key: "PURPLE", label: "Morada", values: {} },
    { key: "YELLOW", label: "Amarilla", values: { baseColor: L(0.65, 0.35, 0.02), tipColor: L(1, 0.8, 0.12) } },
  ]);
})(typeof window !== "undefined" ? (window.Aura ??= {}) : (globalThis.Aura ??= {}));
