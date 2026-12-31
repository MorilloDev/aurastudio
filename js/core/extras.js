"use strict";

(function (Aura) {
  const { h } = Aura.dom;
  const { prefs } = Aura.storage;
  const { DataIndex, problems } = Aura.dataIndex;

  /**
   * What the frame does across tools: search everything the project holds, keep the error count, let the side panels be
   * resized, and read the folder again when a file changed outside. Tools only need an optional openRef(ref).
   */

  // Root of each tool's grid and whether it has a right panel.
  const PANELS = { create: [".cp", false], atlas: [".at", true], biomes: [".bm", true], structures: [".st", true],
    recipes: [".rc", true], particles: [".fx", true] };
  const MIN_PANEL = 180;       // px
  const MAX_PANEL = 560;       // px
  const RECENT = 8;            // entries kept for the home screen
  const WAIT_TRIES = 50;       // times 100 ms: a tool opened for the first time is still reading the project
  const FILE_KINDS = [["/data/worldgen/biomes/", "biomes", "Bioma"], ["/data/worldgen/structures/", "structures", "Estructura"],
    ["/data/worldgen/templates/", "structures", "Plantilla"], ["/data/particles/", "particles", "Partículas"]];

  let studio = null;
  let content = [];
  let errors = [];
  let counts = null;

  const recent = () => prefs.get("recent", []);

  /** Opens one thing wherever it is edited, and remembers it for the home screen. */
  async function open(entry) {
    studio.activate(entry.tool);
    const tool = studio.tools.find((t) => t.id === entry.tool);
    let found = false;
    for (let i = 0; i < WAIT_TRIES && !found; i++) {
      found = await tool?.openRef?.(entry.ref);
      if (!found) await new Promise((done) => setTimeout(done, 100));
    }
    if (!found) { studio.setStatus(`No encontré «${entry.title}».`, "warn"); return; }
    const kept = { title: entry.title, group: entry.group, tool: entry.tool, ref: entry.ref };
    prefs.set("recent", [kept, ...recent().filter((r) => r.title !== kept.title || r.tool !== kept.tool)].slice(0, RECENT));
  }

  const make = (tool, group, title, ref) => {
    const entry = { tool, group, title, ref };
    entry.run = () => open(entry);
    return entry;
  };

  /** Reads what there is to search and what is wrong with it. */
  async function index(project) {
    const found = [];
    for (const file of project.filter((e) => e.lower.endsWith(".json"))) {
      const kind = FILE_KINDS.find(([folder]) => ("/" + file.lower).includes(folder));
      if (kind) found.push(make(kind[1], kind[2], file.name.replace(/\.json$/i, ""), { path: file.path }));
    }
    content = found;
    counts = null;
    try {
      const data = await DataIndex.build(project);
      if (studio.project !== project) return;
      for (const id of data.tiles.keys()) found.push(make("atlas", "Tile", String(id), { id: String(id) }));
      for (const id of data.items.keys()) found.push(make("recipes", "Item", String(id), { id: String(id) }));
      const of = (tool) => found.filter((f) => f.tool === tool).length;
      counts = { tiles: data.tiles.size, items: data.items.size, recipes: data.recipes?.size ?? data.recipes?.length ?? 0,
        biomes: of("biomes"), structures: of("structures"), particles: of("particles") };
      errors = problems(data);
    } catch (err) {
      errors = [{ where: "Data", what: String(err.message ?? err) }];
    }
    showErrors();
  }

  function showErrors() {
    studio.errorButton.hidden = !errors.length;
    studio.errorButton.textContent = errors.length === 1 ? "1 aviso" : `${errors.length} avisos`;
    studio.emit("indexed");
  }

  /** Drag handles over the edges of a tool's side panels; a double click puts the width back. */
  function resizable(tool) {
    const [selector, right] = PANELS[tool.id] ?? [];
    const root = selector && tool.host.querySelector(selector);
    if (!root || tool.resizable) return;
    tool.resizable = true;
    const sides = right ? [["--wl", root.firstElementChild, 1], ["--wr", root.lastElementChild, -1]] : [["--wl", root.firstElementChild, 1]];
    for (const [name, panel, way] of sides) {
      const key = `panel:${tool.id}:${name}`;
      const saved = prefs.get(key, null);
      if (saved) root.style.setProperty(name, saved + "px");
      const grip = h("div", { class: "shell-resize", title: "Arrastra para ensanchar · doble clic: ancho normal" });
      const place = () => { grip.style.left = (way > 0 ? panel.offsetWidth : root.offsetWidth - panel.offsetWidth) + "px"; };
      grip.addEventListener("pointerdown", (e) => {
        const from = e.clientX, width = panel.offsetWidth;
        grip.setPointerCapture(e.pointerId);
        grip.classList.add("on");
        const move = (m) => {
          root.style.setProperty(name, Math.max(MIN_PANEL, Math.min(MAX_PANEL, width + (m.clientX - from) * way)) + "px");
          place();
        };
        grip.addEventListener("pointermove", move);
        grip.addEventListener("pointerup", () => {
          grip.removeEventListener("pointermove", move);
          grip.classList.remove("on");
          prefs.set(key, panel.offsetWidth);
        }, { once: true });
      });
      grip.addEventListener("dblclick", () => { root.style.removeProperty(name); prefs.set(key, null); place(); });
      tool.host.appendChild(grip);
      new ResizeObserver(place).observe(panel);
      new ResizeObserver(place).observe(root);
    }
  }

  let checking = false;

  /** Coming back to the window: if a data file changed outside and nothing is unsaved, read the folder again. */
  async function checkOutside() {
    const project = studio.project;
    if (checking || !project || project.volume || studio.dirtyNames.length) return;
    checking = true;
    try {
      for (const entry of project.filter((e) => e.lower.endsWith(".json") && ("/" + e.lower).includes("/data/"))) {
        const file = await entry.handle.getFile().catch(() => null);
        if (file && file.lastModified <= project.scannedAt) continue;
        await studio.rescan();
        studio.toast("Había cambios hechos fuera: releí la carpeta.", { kind: "ok" });
        break;
      }
    } finally {
      checking = false;
    }
  }

  function attach(owner) {
    studio = owner;
    studio.commands.content = () => content;
    studio.on("tool", resizable);
    studio.on("tool", (tool) => {
      // Revisión checks by itself the first time it is opened with a project.
      if (tool.id !== "doctor" || !studio.project || tool.checked === studio.project) return;
      tool.checked = studio.project;
      tool.run?.();
    });
    studio.on("project", index);
    studio.on("checked", (list) => { errors = list; showErrors(); });
    studio.errorButton.addEventListener("click", () => {
      studio.activate("doctor");
      studio.tools.find((t) => t.id === "doctor")?.run();
    });
    window.addEventListener("focus", checkOutside);
    studio.commands.register({ id: "shell.rail", title: "Plegar o desplegar el menú", group: "Vista", keys: ["Ctrl+B"], run: () => studio.foldRail() });
    studio.commands.register({ id: "shell.canvas", title: "Solo lienzo (ocultar paneles)", group: "Vista", keys: ["Ctrl+."], run: () => studio.canvasOnly() });
  }

  Aura.extras = { attach, open, recent, errors: () => errors, counts: () => counts };
})(window.Aura ??= {});
