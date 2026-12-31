"use strict";

// Biomas: create, edit and look at the biomes of Data/Worldgen/Biomes. The climate map shows which biome the generator picks for
// every temperature × humidity (at the continentalness / erosion / peaks chosen below it), with gaps and overlaps marked;
// the sample lays out a patch of the biome with its real tiles from the atlases — surface, its variants, decoration,
// foliage colour — so a biome is judged by how it looks, not by its numbers. The 3D view builds a bigger patch with the
// biome's structures (trees, houses) grown as the game grows them, each tile in its sprite's colour, to orbit around. The
// inspector edits every key BiomeData reads (structures included), checks each tile and structure id against the files,
// and Ctrl+S writes the biome where the game loads it.
(function (Aura) {
  const { h, clear, rafThrottle } = Aura.dom;
  const { History } = Aura.history;
  const { prefs } = Aura.storage;
  const { writeHandle, joinPath, dirName, baseName } = Aura.fs;
  const { section, slider, select, checkbox, segmented, help, colorPicker } = Aura.controls;
  const { decodePng } = Aura.png;
  const B = Aura.biomeModel;
  const CB = Aura.caveBiomeModel;
  const T = Aura.atlasTiles;
  const Tint = Aura.tint;
  const Scene = Aura.biomeScene;

  const GRID = 9;

  const hash = (x, y, s) => {
    let n = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };

  // A colour for biomes without a foliage colour (the coast, deserts painted as they are), stable per id.
  const idColor = (id) => `hsl(${Math.floor(hash(id.length, [...id].reduce((a, c) => a + c.charCodeAt(0), 0), 7) * 360)}, 45%, 55%)`;

  function biomesTool() {
    return new BiomesTool();
  }

  class BiomesTool {
    id = "biomes";
    title = "Biomas";
    project = null;
    docs = [];
    current = null;
    view = prefs.get("biomes:view", "climate");
    slice = prefs.get("biomes:slice", { continentalness: 0.8, erosion: 0.5, pv: 0.5 });
    sample = { seed: 1, density: 1, size: prefs.get("biomes:sampleSize", 32), relief: prefs.get("biomes:relief", true), water: prefs.get("biomes:water", true), structures: prefs.get("biomes:structures", true) };
    view3d = { seed: 1, density: 1, size: prefs.get("biomes:3dSize", 48), relief: prefs.get("biomes:3dRelief", true), water: prefs.get("biomes:3dWater", true),
      structures: prefs.get("biomes:3dStructures", true) };
    structs = { structures: new Map(), templates: new Map(), errors: [] };
    history = new History({ limit: 200 });
    #tiles = new Map();      // qualified tile id -> { tile, doc, sheet, coord, tw, th, parts, tinted, habitat }
    #sheets = new Map();     // sheet key -> Promise<canvas | null>

    mount(host, studio) {
      this.studio = studio;
      host.appendChild(this.#buildLayout());
      new ResizeObserver(() => this.#draw()).observe(this.viewEl);
      this.history.on("change", () => this.#changed());
      this.studio.commands.registerAll([
        { id: "biomes.save", title: "Guardar biomas", group: "Biomas", keys: ["Ctrl+S"], whileTyping: true, enabled: () => this.isDirty(), run: () => this.save() },
        { id: "biomes.undo", title: "Deshacer", group: "Biomas", keys: ["Ctrl+Z"], enabled: () => this.history.canUndo, run: () => this.history.undo() },
        { id: "biomes.redo", title: "Rehacer", group: "Biomas", keys: ["Ctrl+Y", "Ctrl+Shift+Z"], enabled: () => this.history.canRedo, run: () => this.history.redo() },
      ], this.id);
      this.#renderAll();
    }

    activate() { this.#draw(); }
    deactivate() {}
    isDirty() { return this.docs.some(B.isDirty) || Aura.lang.dirty; }

    // BiomeData's id: "id", else derived from "name" like ContentId.DeriveIdPath.
    #biomeId(r) {
      const raw = r?.id ?? String(r?.name ?? "").trim().replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      return raw.includes(":") ? raw : `aura:${raw}`;
    }

    // The name the player reads, from Data/Lang ("biome.aura.forest.name"), per language. The JSON "name" stays the id
    // source and the fallback. Saved with the biomes.
    #textFields(r) {
      const L = Aura.lang;
      if (!L.available) return [];
      const key = Aura.langKeys.contentKey("biome", this.#biomeId(r), "name");
      return L.languages.map(({ code, label }) => {
        const value = L.get(key, code);
        const input = h("input", { type: "text", value: value ?? "", spellcheck: true,
          placeholder: value === undefined ? `falta · sale «${r.name ?? ""}»` : "" });
        input.addEventListener("change", () => { if (L.set(key, code, input.value.trim())) this.#changed(); });
        return h("div", { class: "field", title: key }, h("label", { title: label }, `Nombre (${code.slice(0, 2).toUpperCase()})`), input);
      });
    }
    dirtyLabel() { return "Biomas"; }

    async onProject(project) {
      this.project = project;
      if (this.isDirty()) {
        this.studio.toast("Carpeta releída. Hay biomas sin guardar: los mantengo.", { kind: "warn" });
        return;
      }
      await this.studio.busy(this.#load());
    }

    async #load() {
      const [docs, caveDocs, tileDocs, structs] = await Promise.all([B.loadBiomes(this.project), CB.loadCaveBiomes(this.project),
        T.loadDocs(this.project), Scene.loadStructures(this.project)]);
      this.docs = [...docs, ...caveDocs];
      this.structs = structs;
      this.scene3dKey = null;
      this.#indexTiles(tileDocs);
      this.#sheets.clear();
      this.#spriteCache.clear();
      this.colorCache = new Map();
      this.biomeTints = await Tint.listBiomes(this.project);
      this.history.clear();
      this.current = this.docs.find((d) => d.root && B.kindOf(d.root) === "surface") ?? this.docs[0] ?? null;
      this.#renderAll();
    }

    // Every tile the biomes may name, with the art the sample draws: its default front, or its parts stacked.
    #indexTiles(tileDocs) {
      this.#tiles.clear();
      for (const doc of tileDocs) {
        if (!doc.root) continue;
        const [tw, th] = T.docCell(doc);
        for (const tile of doc.root.tiles) {
          if (!tile || (!tile.id && !tile.name)) continue;
          const frontOf = (o) => {
            const f = o?.art?.default ?? o?.art?.Default;
            return T.isCoord(f) ? f : T.isCoord(f?.front) ? f.front : null;
          };
          const parts = Array.isArray(tile.parts)
            ? tile.parts.map((p) => ({ x: p.offsetX | 0, y: p.offsetY | 0, z: p.offsetZ | 0, coord: frontOf(p) })).filter((p) => p.coord)
            : [];
          const coord = frontOf(tile);
          this.#tiles.set(T.tileId(tile), {
            tile, doc, sheet: T.docSheet(doc, tile), coord, tw, th, parts,
            tinted: Array.isArray(tile.tags) && tile.tags.some((t) => String(t).toLowerCase() === "biome_tinted"),
            habitat: String(tile.habitat ?? "land").toLowerCase(),
          });
        }
      }
    }

    #tileInfo(ref) {
      if (!ref) return null;
      const id = String(ref).includes(":") ? String(ref) : "aura:" + ref;
      return this.#tiles.get(id) ?? null;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Layout

    #buildLayout() {
      this.listEl = h("div", { class: "bm-list scroll" });
      const left = h("div", { class: "bm-left" },
        h("div", { class: "bm-head" }, h("strong", null, "Biomas"), h("span", { class: "grow" }),
          h("button", { title: "Bioma nuevo", onclick: () => this.#create() }, "+ Nuevo")),
        this.listEl);

      this.viewSeg = segmented({ label: "Vista", value: this.view, onChange: (v) => { this.view = v; prefs.set("biomes:view", v); this.#renderToolbar(); this.#draw(); },
        options: [["climate", "Mapa de clima", "Qué bioma gana en cada temperatura y humedad"], ["sample", "Muestra", "Un trozo del bioma con sus tiles reales"],
          ["3d", "3D", "Un trozo más grande con sus estructuras (árboles, casas), cada tile con su color, para girar alrededor"],
          ["depth", "Profundidad", "Qué bioma de cueva gana a cada profundidad, con sus huecos"]] });
      this.toolbarExtra = h("div", { class: "row bm-extra" });
      this.undoBtn = h("button", { class: "icon", title: "Deshacer (Ctrl+Z)", onclick: () => this.history.undo() }, "↶");
      this.redoBtn = h("button", { class: "icon", title: "Rehacer (Ctrl+Y)", onclick: () => this.history.redo() }, "↷");
      this.saveBtn = h("button", { class: "primary", title: "Guardar los biomas cambiados donde los carga el juego (Ctrl+S)", onclick: () => this.save() }, "Guardar");
      this.canvas = h("canvas", { class: "bm-canvas" });
      this.legend = h("div", { class: "bm-legend" });
      this.glCanvas = h("canvas", { class: "bm-canvas bm-gl", title: "Arrastra: girar · clic derecho o Shift: mover · rueda: zoom · doble clic: vista del juego" });
      this.viewEl = h("div", { class: "bm-view" }, this.canvas, this.glCanvas, this.legend);
      this.canvas.addEventListener("mousemove", (e) => this.#hoverClimate(e));
      this.canvas.addEventListener("click", (e) => this.#clickClimate(e));
      const stage = h("div", { class: "bm-stage" },
        h("div", { class: "bm-toolbar" }, this.viewSeg.el, this.toolbarExtra, h("span", { class: "grow" }),
          h("button", { title: "Añade a cada bioma las decoraciones que le tocan por hábitat, suelo y clima (se revisa antes)", onclick: () => this.#distributeAll() }, "Repartir"),
          this.undoBtn, this.redoBtn, this.saveBtn),
        this.viewEl);
      this.panel = h("div", { class: "bm-panel scroll" });
      return h("div", { class: "bm" }, left, stage, this.panel);
    }

    #renderAll() {
      this.#renderList();
      this.#renderToolbar();
      this.#renderPanel();
      this.#draw();
    }

    #changed() {
      this.#renderList();
      this.#renderPanel();
      this.#renderToolbar();
      this.#draw();
      this.studio.refreshDirty();
    }

    #renderList() {
      clear(this.listEl);
      if (!this.project) { this.listEl.append(h("div", { class: "empty-state" }, "Abre la carpeta del proyecto para ver sus biomas.")); return; }
      if (!this.docs.length) { this.listEl.append(h("div", { class: "empty-state" }, "No hay biomas en Data/Worldgen/Biomes. Crea el primero con «+ Nuevo».")); return; }
      const groups = [["surface", "Por clima"], ["coast", "Costa"], ["ocean", "Mar abierto"], ["cave", "Bajo tierra"]];
      for (const [k, title] of groups) {
        const docs = this.docs.filter((d) => this.#kindOf(d) === k);
        if (!docs.length) continue;
        this.listEl.append(h("div", { class: "pl-cat" }, title));
        for (const d of docs) {
          const color = d.root?.colors?.foliage;
          this.listEl.append(h("div", { class: ["bm-item", d === this.current && "active"], onclick: () => this.#select(d) },
            h("span", { class: "swatch", style: { background: Tint.hexToRgb(color) ? color : idColor(d.root?.id ?? d.name) } }),
            h("span", { class: "grow" }, d.root ? Aura.lang.display("biome", this.#biomeId(d.root), d.root.name ?? d.name) : d.name),
            B.isDirty(d) ? h("span", { class: "dot", title: "Sin guardar" }) : null,
            d.error ? h("span", { class: "badge bad", title: d.error }, "!") : null,
            this.#missingTiles(d).length ? h("span", { class: "badge warn", title: "Usa tiles que no existen" }, this.#missingTiles(d).length) : null));
        }
      }
    }

    /** From the search: shows this biome file. */
    openRef({ path }) {
      const doc = this.docs.find((d) => d.path === path);
      if (doc) this.#select(doc);
      return !!doc;
    }

    #select(doc) {
      // Only the climate map is about surface biomes alone, and only the depth chart about cave ones; the sample and
      // the 3D patch now build either, so a view that still fits is left where it is.
      if (doc?.cave && this.view === "climate") { this.view = "depth"; this.viewSeg?.set?.("depth"); }
      else if (!doc?.cave && this.view === "depth") { this.view = "climate"; this.viewSeg?.set?.("climate"); }
      this.current = doc;
      this.suggestOpen = false;
      this.#renderAll();
    }

    #renderToolbar() {
      this.undoBtn.disabled = !this.history.canUndo;
      this.redoBtn.disabled = !this.history.canRedo;
      this.saveBtn.disabled = !this.isDirty();
      clear(this.toolbarExtra);
      if (this.view === "depth") {
        this.caveSlice ??= { temperature: 0.5, humidity: 0.5 };
        for (const [key, label] of [["temperature", "Temperatura"], ["humidity", "Humedad"]]) {
          const input = h("input", { type: "range", min: 0, max: 1, step: 0.01, value: this.caveSlice[key], title: label + " de la columna",
            oninput: () => { this.caveSlice[key] = Number(input.value); out.textContent = Number(input.value).toFixed(2); this.#draw(); } });
          const out = h("span", { class: "mono faint" }, this.caveSlice[key].toFixed(2));
          this.toolbarExtra.append(h("label", { class: "bm-slice" }, label.slice(0, 4), input, out));
        }
      } else if (this.view === "climate") {
        for (const [key, label] of B.PARAMS.slice(2)) {
          const input = h("input", { type: "range", min: 0, max: 1, step: 0.01, value: this.slice[key], title: label,
            oninput: () => { this.slice[key] = Number(input.value); prefs.set("biomes:slice", this.slice); out.textContent = Number(input.value).toFixed(2); this.#draw(); } });
          const out = h("span", { class: "mono faint" }, this.slice[key].toFixed(2));
          this.toolbarExtra.append(h("label", { class: "bm-slice", title: `${label} del corte del mapa` }, label.split(" ")[0], input, out));
        }
      } else if (this.view === "3d") {
        this.#toolbar3d();
      } else {
        const densOut = h("span", { class: "mono faint" }, "×" + this.sample.density);
        const dens = h("input", { type: "range", min: 0.5, max: 10, step: 0.5, value: this.sample.density,
          oninput: () => { this.sample.density = Number(dens.value); densOut.textContent = "×" + this.sample.density; this.#draw(); } });
        const size = select({ value: String(this.sample.size), options: [
          ["16", "16×16"], ["24", "24×24"], ["32", "32×32"], ["48", "48×48"], ["64", "64×64"], ["96", "96×96"],
        ], title: "Tamaño de la muestra (más grande = más terreno y más estructuras)",
          onChange: (v) => { this.sample.size = Number(v); prefs.set("biomes:sampleSize", this.sample.size); this.#draw(); } });
        const flag = (label, key, title) => {
          const c = h("input", { type: "checkbox", checked: this.sample[key], onchange: () => { this.sample[key] = c.checked; prefs.set("biomes:" + key, c.checked); this.#draw(); } });
          return h("label", { class: "bm-slice", title }, c, label);
        };
        this.toolbarExtra.append(
          size.input ?? size.el,
          flag("Relieve", "relief", "Lomas suaves de 1–3 bloques, como el terreno real"),
          flag("Agua", "water", "Un estanque en lo más bajo, con las plantas de agua del bioma"),
          flag("Estructuras", "structures", "Árboles, casas y demás del bioma, con los sprites del atlas (como en 3D)"),
          h("label", { class: "bm-slice", title: "×1 = las probabilidades reales; más para ver también lo raro" }, "Densidad", dens, densOut),
          h("button", { title: "Otra muestra", onclick: () => { this.sample.seed++; this.#draw(); } }, "⟳ Otra"));
      }
    }

    #toolbar3d() {
      const v = this.view3d;
      const flag = (label, key, title) => {
        const c = h("input", { type: "checkbox", checked: v[key], onchange: () => { v[key] = c.checked; prefs.set("biomes:3d" + key[0].toUpperCase() + key.slice(1), c.checked); this.#draw(); } });
        return h("label", { class: "bm-slice", title }, c, label);
      };
      const densOut = h("span", { class: "mono faint" }, "×" + v.density);
      const dens = h("input", { type: "range", min: 0.5, max: 5, step: 0.5, value: v.density,
        oninput: () => { v.density = Number(dens.value); densOut.textContent = "×" + v.density; this.#draw(); } });
      const size = select({ value: String(v.size), options: [["32", "32×32"], ["48", "48×48"], ["64", "64×64"], ["96", "96×96"]], title: "Tamaño del trozo",
        onChange: (s) => { v.size = Number(s); prefs.set("biomes:3dSize", v.size); this.#draw(); } });
      const persp = h("button", { title: "Perspectiva u ortográfica (la del juego)", onclick: () => { persp.textContent = this.voxel?.togglePerspective() ? "Ortográfica" : "Perspectiva"; } },
        this.voxel?.cam.ortho === false ? "Perspectiva" : "Ortográfica");
      this.toolbarExtra.append(
        size.input ?? size.el,
        flag("Relieve", "relief", "Colinas de hasta 6 bloques"),
        flag("Agua", "water", "Un estanque en lo más bajo"),
        flag("Estructuras", "structures", "Los árboles y casas de la lista «Estructuras» del bioma"),
        h("label", { class: "bm-slice", title: "×1 = las probabilidades reales (decoración y estructuras); más para ver lo raro" }, "Densidad", dens, densOut),
        h("button", { title: "Otro trozo", onclick: () => { v.seed++; this.#draw(); } }, "⟳ Otro"),
        h("button", { title: "Vista del juego (doble clic en la vista)", onclick: () => this.voxel?.iso() }, "Iso"),
        h("button", { class: "icon", title: "Girar 90°", onclick: () => this.voxel?.turn(1) }, "↻"),
        persp);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Editing: each change swaps the whole biome object, so undo is exact and cheap (biome files are small).

    #edit(label, fn) {
      const doc = this.current;
      if (!doc?.root) return;
      const before = JSON.stringify(doc.root);
      const next = JSON.parse(before);
      fn(next);
      const after = JSON.stringify(next);
      if (after === before) return;
      this.history.run({ label, redo: () => { doc.root = JSON.parse(after); }, undo: () => { doc.root = JSON.parse(before); } });
    }

    async #create() {
      if (!this.project) { this.studio.toast("Abre la carpeta del proyecto.", { kind: "warn" }); return; }
      const cave = !!this.current?.cave;
      const name = await this.studio.prompt({ title: cave ? "Bioma de cueva nuevo" : "Bioma nuevo", message: "Nombre (el id sale de él).", placeholder: cave ? "Crystal Hollows" : "Swamp",
        validate: (v) => (!v ? "Escribe un nombre." : this.docs.some((d) => d.root?.id === T.deriveIdPath(v)) ? "Ya hay un bioma con ese id." : "") });
      if (!name) return;
      const id = T.deriveIdPath(name);
      const caveDocs = this.docs.filter((d) => d.cave);
      const path = cave ? CB.newPath(this.project, caveDocs, id) : B.newBiomePath(this.project, this.docs, id);
      if (!path) { this.studio.toast("No encuentro Data/Tiles para saber dónde va la carpeta de biomas.", { kind: "bad" }); return; }
      const base = !cave && this.current?.root && B.kindOf(this.current.root) === "surface" ? structuredClone(this.current.root) : null;
      const root = cave ? CB.blank(id, name) : base ? { ...base, id, name } : B.blank(id, name);
      const doc = { entry: null, path, name: baseName(path), root, eol: "\n", baseline: "", error: null, isNew: true, cave };
      this.history.run({ label: `Nuevo bioma ${name}`, redo: () => { this.docs.push(doc); this.current = doc; }, undo: () => { this.docs.splice(this.docs.indexOf(doc), 1); this.current = this.docs[0] ?? null; } });
      this.studio.setStatus(`Bioma «${id}» creado${base ? " a partir de «" + (this.docs.find((d) => d !== doc && d.root?.id === base.id)?.root?.name ?? base.id) + "»" : ""}. Se escribe en ${path} al guardar.`, "ok");
    }

    // A cave biome is told apart by the folder it came from, not by its contents: its "placement" has a depth band
    // where a surface biome has a climate box, and nothing in the file says which of the two it is.
    #kindOf(doc) {
      if (doc?.cave) return "cave";
      return doc?.root ? B.kindOf(doc.root) : "surface";
    }

    #missingTiles(doc) {
      if (!doc?.root || !this.#tiles.size) return [];
      const refs = doc.cave ? CB.tileRefs(doc.root) : B.tileRefs(doc.root);
      return refs.filter(([id]) => !this.#tileInfo(id));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Inspector

    #renderPanel() {
      if (this.panel.contains(document.activeElement)) document.activeElement.blur();
      const top = this.panel.scrollTop;
      clear(this.panel);
      const doc = this.current;
      if (!doc) {
        this.panel.append(h("div", { class: "empty-state" }, h("h3", null, "Biomas"), "Elige un bioma o crea uno. Aquí se editan su clima, sus materiales, su decoración y sus colores."));
        return;
      }
      if (!doc.root) {
        this.panel.append(h("div", { class: "empty-state" }, `${doc.name} no se puede leer: ${doc.error}`));
        return;
      }
      if (doc.cave) { this.#renderCavePanel(doc); this.panel.scrollTop = top; return; }

      const r = doc.root, kind = B.kindOf(r);
      this.tileList = this.tileList ?? h("datalist", { id: "bm-tiles" });
      this.tileList.replaceChildren(...[...this.#tiles.keys()].sort().map((id) => h("option", { value: id.replace(/^aura:/, "") })));
      this.panel.append(this.tileList);

      // Identity
      const text = (label, value, apply, title = "") => {
        const input = h("input", { type: "text", value: value ?? "", spellcheck: false, onchange: () => apply(input.value.trim()) });
        return h("div", { class: "field" }, h("label", null, label, help(title)), input);
      };
      this.panel.append(section({ id: "bm-id", title: "Bioma", extra: doc.isNew ? "nuevo" : doc.name },
        text("Nombre", r.name, (v) => this.#edit("Nombre", (x) => { x.name = v; })),
        text("Id", r.id, (v) => {
          const before = this.#biomeId(r);
          this.#edit("Id", (x) => { x.id = v || undefined; });
          // Its texts in Data/Lang are keyed by the id and follow it (not part of the undo history).
          Aura.lang.renameContent("biome", before, this.#biomeId(doc.root));
        }, "Lo que nombran estructuras, partidas guardadas y la decoración del mar"),
        ...this.#textFields(r),
        h("div", { class: "field" }, h("label", null, "Colocación"),
          segmented({ label: "Colocación", value: kind, onChange: (v) => this.#setKind(v),
            options: [["surface", "Clima", "Compite con los demás por temperatura, humedad…"], ["coast", "Costa", "La franja de tierra junto al mar"], ["ocean", "Mar", "Solo decoración del mar abierto"]] }).el),
        doc.isNew ? h("p", { class: "note" }, "Se escribe en ", h("b", null, doc.path), " al guardar.") : null).el);

      if (kind !== "ocean") this.panel.append(this.#climateSection(r, kind).el, this.#materialsSection(r).el);
      this.panel.append(this.#decorationSection(r).el);
      if (kind !== "ocean") this.panel.append(this.#structuresSection(r).el, this.#colorsSection(r).el);
      this.panel.append(this.#checkSection(doc).el, this.#rawSection(doc).el);
      this.panel.scrollTop = top;
    }

    #setKind(kind) {
      this.#edit("Colocación", (x) => {
        const box = B.boxOf(x);
        if (kind === "ocean") x.placement = { ocean: {} };
        else if (kind === "coast") x.placement = { coast: { width: [8, 16], temperature: box.temperature, humidity: box.humidity } };
        else x.placement = { surface: { temperature: box.temperature, humidity: box.humidity, continentalness: [0.55, 1] } };
      });
    }

    // Two numbers and a double slider per climate parameter; a parameter left at 0..1 is not written (any value).
    #climateSection(r, kind) {
      const params = kind === "coast" ? B.PARAMS.slice(0, 2) : B.PARAMS;
      const key = kind === "coast" ? "coast" : "surface";
      const box = B.boxOf(r);
      const rows = params.map(([p, label]) => {
        const [lo, hi] = box[p];
        const set = (a, b) => this.#edit(label, (x) => {
          const src = x.placement[key];
          const v = [Math.min(a, b), Math.max(a, b)].map((n) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000);
          if (v[0] === 0 && v[1] === 1 && p !== "temperature" && p !== "humidity") delete src[p];
          else src[p] = v;
        });
        const a = h("input", { type: "number", min: 0, max: 1, step: 0.01, value: lo, onchange: () => set(Number(a.value), hi) });
        const b = h("input", { type: "number", min: 0, max: 1, step: 0.01, value: hi, onchange: () => set(lo, Number(b.value)) });
        const bar = h("div", { class: "bm-range" }, h("i", { style: { left: lo * 100 + "%", width: (hi - lo) * 100 + "%" } }));
        return h("div", { class: "field bm-param" }, h("label", null, label), h("div", { class: "bm-pair" }, a, bar, b));
      });
      const extra = [];
      if (kind === "coast") {
        const [w0, w1] = Array.isArray(r.placement.coast.width) ? r.placement.coast.width : [8, 16];
        const a = h("input", { type: "number", min: 1, max: 64, value: w0, onchange: () => this.#edit("Ancho", (x) => { x.placement.coast.width = [Number(a.value), Math.max(Number(a.value), w1)]; }) });
        const b = h("input", { type: "number", min: 1, max: 64, value: w1, onchange: () => this.#edit("Ancho", (x) => { x.placement.coast.width = [w0, Math.max(w0, Number(b.value))]; }) });
        extra.push(h("div", { class: "field" }, h("label", null, "Ancho (tiles)", help("Cuánto entra la franja tierra adentro; varía entre estos dos")), h("div", { class: "pair" }, a, b)));
      }
      return section({ id: "bm-climate", title: "Clima", extra: kind === "coast" ? "costa" : "" }, ...rows, ...extra,
        h("p", { class: "note" }, "Gana el bioma con la caja más cercana al clima de cada columna. Mira el mapa: rayado = hueco (ningún bioma lo pide), cuadriculado = solape."));
    }

    #tileInput(value, apply, placeholder = "tile") {
      const input = h("input", { type: "text", value: value ?? "", list: "bm-tiles", placeholder, spellcheck: false, onchange: () => apply(input.value.trim()) });
      if (value && !this.#tileInfo(value) && this.#tiles.size) input.classList.add("bad");
      return input;
    }

    #materialsSection(r) {
      const m = r.materials ?? {};
      const mat = (label, key, title) => h("div", { class: "field" }, h("label", null, label, help(title)),
        this.#tileInput(m[key], (v) => this.#edit(label, (x) => { (x.materials ??= {})[key] = v || undefined; })));
      const variants = (m.surfaceVariants ?? []).map((v, i) => this.#chanceRow(v, i,
        (fn) => this.#edit("Variante de superficie", (x) => fn(x.materials.surfaceVariants)), false));
      const depth = slider({ label: "Prof. intermedia", min: 0, max: 12, step: 1, value: m.shallowDepth ?? 3, defaultValue: 3,
        title: "Bloques de material intermedio bajo la superficie", onChange: (v) => this.#edit("Profundidad", (x) => { (x.materials ??= {}).shallowDepth = v; }) });
      const blend = checkbox({ label: "Mezclar superficie con intermedio", value: !!m.blendShallow,
        title: "La franja intermedia intercala tiles de superficie (playas)", onChange: (v) => this.#edit("Mezclar", (x) => { (x.materials ??= {}).blendShallow = v || undefined; }) });
      return section({ id: "bm-materials", title: "Materiales" },
        mat("Superficie", "surface", "El tile de arriba de cada columna"),
        mat("Intermedio", "shallow", "Debajo de la superficie (por defecto dirt)"),
        mat("Profundo", "deep", "El resto hacia abajo (por defecto stone)"),
        depth.el, blend.el,
        h("div", { class: "at-sub" }, "Variantes de superficie"),
        ...variants,
        h("button", { onclick: () => this.#edit("Variante", (x) => { ((x.materials ??= {}).surfaceVariants ??= []).push({ tile: "", chance: 0.01 }); }) }, "+ Variante"));
    }

    // One tile + chance (+ where, for decoration) row with a delete button.
    #chanceRow(entry, i, edit, withOn, habitat = null) {
      const chance = h("input", { type: "number", min: 0, max: 1, step: 0.0001, value: entry.chance ?? 0, title: "Probabilidad por columna (0..1)",
        onchange: () => edit((list) => { list[i].chance = Number(chance.value); }) });
      const tile = this.#tileInput(entry.tile, (v) => edit((list) => { list[i].tile = v; }));
      const on = withOn ? select({ value: entry.on ?? "", options: B.SURFACES, title: "Dónde crece", onChange: (v) => edit((list) => { if (v) list[i].on = v; else delete list[i].on; }) }).input : null;
      // Decoration rows get − / + around the chance: ×0.8 / ×1.25, so "a bit more of this" needs no typing.
      const nudge = (f, label, title) => h("button", { class: "icon ghost bm-nudge", title,
        onclick: () => edit((list) => { list[i].chance = Math.round(Math.min(1, (Number(list[i].chance) || 0) * f) * 100000) / 100000; }) }, label);
      const chanceCell = withOn ? h("div", { class: "bm-chance" }, nudge(0.8, "−", "Menos (×0,8)"), chance, nudge(1.25, "+", "Más (×1,25)")) : chance;
      const info = this.#tileInfo(entry.tile);
      const thumb = h("canvas", { class: "bm-thumb", width: 32, height: 32 });
      if (info) this.#paintThumb(thumb, info);
      // The habitat the game resolves for this entry, under its picture: what decides its block.
      const thumbCell = habitat && habitat !== "land"
        ? h("div", { class: "bm-thumb-cell", title: "Hábitat: " + B.HABITAT_LABEL[habitat] }, thumb, h("span", { class: "bm-hab" }, { submerged: "fondo", emergent: "orilla", floating: "flota" }[habitat]))
        : thumb;
      const row = h("div", { class: ["bm-row", withOn && "with-on"] }, thumbCell, tile, chanceCell, on,
        h("button", { class: "icon ghost", title: "Quitar", onclick: () => edit((list) => { list.splice(i, 1); }) }, "×"));
      return withOn ? h("div", { class: "bm-cave-row" }, row, this.#clusterRow(entry, i, edit)) : row;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Cave biomes

    #renderCavePanel(doc) {
      const r = doc.root;
      this.tileList = this.tileList ?? h("datalist", { id: "bm-tiles" });
      this.tileList.replaceChildren(...[...this.#tiles.keys()].sort().map((id) => h("option", { value: id.replace(/^aura:/, "") })));
      this.panel.append(this.tileList);

      const text = (label, value, apply, title = "") => {
        const input = h("input", { type: "text", value: value ?? "", spellcheck: false, onchange: () => apply(input.value.trim()) });
        return h("div", { class: "field" }, h("label", null, label, help(title)), input);
      };
      const number = (label, value, apply, { min = 0, max = 512, step = 1, title = "" } = {}) => {
        const input = h("input", { type: "number", min, max, step, value, onchange: () => apply(Number(input.value)) });
        return h("div", { class: "field" }, h("label", null, label, help(title)), input);
      };

      this.panel.append(section({ id: "cb-id", title: "Bioma de cueva", extra: doc.isNew ? "nuevo" : doc.name },
        text("Nombre", r.name, (v) => this.#edit("Nombre", (x) => { x.name = v; })),
        text("Id", r.id, (v) => this.#edit("Id", (x) => { x.id = v; })),
        h("p", { class: "note" }, "Va en Data/Worldgen/CaveBiomes. Sustituye la roca de su franja entera, no una piel alrededor de la cueva: como solo se ve la roca donde una cueva la ha abierto, en pantalla es lo mismo y no deja costuras en los bordes de chunk.")).el);

      const [lo, hi] = CB.bandOf(r), box = CB.boxOf(r);
      const setDepth = (i, v) => this.#edit("Profundidad", (x) => {
        const band = CB.bandOf(x).slice();
        band[i] = v;
        ((x.placement ??= {}).depth = band);
      });
      const setRange = (key, i, v) => this.#edit("Clima", (x) => {
        const range = CB.boxOf(x)[key].slice();
        range[i] = v;
        if (range[0] <= 0 && range[1] >= 1) delete (x.placement ??= {})[key];
        else ((x.placement ??= {})[key] = range);
      });
      const climateRow = (key, label, title) => h("div", { class: "row" },
        h("label", { class: "faint", title }, label),
        h("input", { type: "number", min: 0, max: 1, step: 0.05, value: box[key][0], onchange: (e) => setRange(key, 0, Number(e.target.value)) }),
        h("input", { type: "number", min: 0, max: 1, step: 0.05, value: box[key][1], onchange: (e) => setRange(key, 1, Number(e.target.value)) }));

      this.panel.append(section({ id: "cb-place", title: "Dónde", extra: `${lo}–${hi} · peso ${CB.weightOf(r)}` },
        h("div", { class: "row" },
          number("Desde", lo, (v) => setDepth(0, v), { title: "Niveles bajo el nivel del mar, como las menas. Nunca niveles absolutos: world.json puede mover el mar." }),
          number("Hasta", hi, (v) => setDepth(1, v), { title: "Niveles bajo el nivel del mar." })),
        climateRow("temperature", "Temperatura", "Del clima de la columna, 0..1. Déjalo en 0–1 para que no limite."),
        climateRow("humidity", "Humedad", "Del clima de la columna, 0..1. Déjalo en 0–1 para que no limite."),
        number("Peso", CB.weightOf(r), (v) => this.#edit("Peso", (x) => { (x.placement ??= {}).weight = v; }),
          { min: 0, max: 20, step: 0.5, title: "Contra los demás que caben en la misma celda. Dos biomas de peso 1 y 2 se reparten un tercio y dos tercios." }),
        h("p", { class: "note" }, "Una columna atraviesa varias franjas bajando, y eso es lo que hace vertical al bioma: el mismo pozo puede empezar en piedra y acabar en otra cosa.")).el);

      const wall = r.materials?.wall ?? "";
      this.panel.append(section({ id: "cb-mat", title: "Roca", extra: wall || "la de la columna" },
        h("div", { class: "bm-row" },
          this.#tileInput(wall, (v) => this.#edit("Pared", (x) => { if (v) (x.materials ??= {}).wall = v; else delete (x.materials ?? {}).wall; })),
          h("input", { type: "number", min: 1, max: 8, step: 1, value: r.materials?.wallDepth ?? 1, title: "Sin uso por ahora: la franja se sustituye entera.",
            onchange: (e) => this.#edit("Grosor", (x) => { (x.materials ??= {}).wallDepth = Number(e.target.value); }) })),
        h("p", { class: "note" }, "Vacío deja lo que la columna ya puso: piedra tierra adentro, el material hondo del bioma de superficie bajo una playa o un desierto. Se escribe después de las vetas, así que una mena dentro de la franja conserva su tile.")).el);

      if (doc.commented)
        this.panel.append(h("div", { class: "at-issue warn" },
          "Este archivo lleva comentarios. Se lee, pero no se guarda: reescribirlo los borrar\u00eda. Qu\u00edtale los // a mano si quieres editarlo aqu\u00ed."));

      this.panel.append(this.#caveDecorationSection(r).el);

      const others = this.docs.filter((d) => d.cave && d !== doc && d.root).map((d) => d.root);
      const problems = CB.problems(r, others, (id) => this.#tileInfo(id));
      if (problems.length)
        this.panel.append(section({ id: "cb-issues", title: "Revisión", extra: String(problems.length) },
          ...problems.map(([kind, msg]) => h("div", { class: ["at-issue", kind === "bad" ? "bad" : "warn"] }, msg))).el);
    }

    // "cluster" on one entry: that plant grows in clumps instead of being sprinkled evenly. Folded away until it has
    // one, because most entries never do, and its own numbers once it does — the chance then reads as the chance in
    // the middle of a clump, which is the part that trips people up.
    #clusterRow(entry, i, edit) {
      const c = entry.cluster;
      if (!c) {
        return h("div", { class: "bm-cluster off" },
          h("button", { class: "ghost small", title: "Que crezca en montoncitos en vez de repartida por todas partes",
            onclick: () => edit((list) => { list[i].cluster = { count: 2, radius: 5, falloff: 1.5 }; }) }, "+ Montoncitos"));
      }
      const field = (key, label, { min, max, step, title, fallback }) => {
        const input = h("input", { type: "number", min, max, step, value: c[key] ?? fallback, title,
          onchange: () => edit((list) => { list[i].cluster[key] = Number(input.value); }) });
        return h("label", { class: "faint" }, label, input);
      };
      const shape = select({ value: String(c.shape ?? "blob").toLowerCase(),
        options: [["blob", "mancha"], ["vein", "vena"]],
        title: "Mancha: parches redondos. Vena: una banda larga que serpentea, como un r\u00edo",
        onChange: (v) => edit((list) => { if (v === "vein") list[i].cluster.shape = "vein"; else delete list[i].cluster.shape; }) }).input;

      // A vein has no count or radius: it is a band of its own width that wanders over its own scale.
      if (String(c.shape ?? "").toLowerCase() === "vein") {
        return h("div", { class: "bm-cluster" }, shape,
          field("width", "ancho", { min: 1, max: 40, step: 1, fallback: 3, title: "Tiles de ancho de la banda" }),
          field("scale", "largo", { min: 4, max: 400, step: 5, fallback: 40, title: "Cu\u00e1nto recorre antes de girar: m\u00e1s alto, curvas m\u00e1s largas" }),
          field("falloff", "ca\u00edda", { min: 0.1, max: 6, step: 0.1, fallback: 1.5, title: "Bajo de 1 deja el centro s\u00f3lido y solo deshilacha los bordes" }),
          field("outside", "fuera", { min: 0, max: 1, step: 0.05, fallback: 0, title: "Parte de la probabilidad que queda fuera de la vena" }),
          h("span", { class: "grow" }),
          h("button", { class: "icon ghost", title: "Quitar", onclick: () => edit((list) => { delete list[i].cluster; }) }, "\u00d7"));
      }

      // The game turns "count" into a spacing over a 32-tile chunk and warns when two clumps of this radius would run
      // together; say it here instead, while it is still being typed.
      const count = Math.max(0.05, Number(c.count) || 2), radius = Math.max(1, Number(c.radius) || 6);
      const spacing = Math.max(2, Math.round(32 / Math.sqrt(count)));
      const overlap = radius * 2 > spacing;
      return h("div", { class: "bm-cluster" },
        field("count", "cuántos", { min: 0.05, max: 40, step: 0.5, fallback: 2, title: "Montoncitos por chunk, de media" }),
        field("radius", "radio", { min: 1, max: 24, step: 0.5, fallback: 6, title: "Tiles del centro del montoncito a su borde" }),
        field("falloff", "caída", { min: 0.1, max: 6, step: 0.1, fallback: 1.5, title: "Cuánto se ralea hacia el borde: 1 es recto, más alto aprieta el centro" }),
        field("outside", "fuera", { min: 0, max: 1, step: 0.05, fallback: 0, title: "Parte de la probabilidad que queda entre montoncitos. 0 = solo en montoncitos" }),
        h("span", { class: "grow" }),
        h("span", { class: ["badge", overlap && "warn"], title: overlap ? "De este radio se tocan entre sí: baja la cantidad o el radio" : "Tiles entre un montoncito y el siguiente" }, spacing + " t"),
        h("button", { class: "icon ghost", title: "Quitar los montoncitos", onclick: () => edit((list) => { delete list[i].cluster; }) }, "×"));
    }

    #caveDecorationSection(r) {
      const list = r.decoration ?? [];
      const edit = (fn) => this.#edit("Decoración", (x) => fn((x.decoration ??= [])));
      const sums = { caveFloor: 0, caveCeiling: 0 };
      for (const d of list) if (sums[d?.on ?? ""] !== undefined) sums[d.on] += Number(d.chance) || 0;
      const fmt = (v) => v.toFixed(3);

      const rows = list.map((d, i) => this.#caveRow(d, i, edit));
      return section({ id: "cb-deco", title: "Decoración", extra: `${list.length} · suelo ${fmt(sums.caveFloor)} · techo ${fmt(sums.caveCeiling)}` },
        ...(rows.length ? rows : [h("p", { class: "note" }, "Nada crece aquí todavía.")]),
        h("div", { class: "row" },
          h("button", { onclick: () => edit((l) => l.push({ tile: "", chance: 0.05, on: "caveFloor" })) }, "+ Decoración")),
        h("p", { class: "note" }, "Una columna pasa por varios suelos de cueva y cada uno se sortea aparte, hasta 6 por columna y con 3 niveles de separación. Las probabilidades de cada sitio (suelo, techo) deberían sumar menos de 1."));
    }

    #caveRow(entry, i, edit) {
      const chance = h("input", { type: "number", min: 0, max: 1, step: 0.0001, value: entry.chance ?? 0, title: "Probabilidad en cada suelo de cueva (0..1)",
        onchange: () => edit((list) => { list[i].chance = Number(chance.value); }) });
      const tile = this.#tileInput(entry.tile, (v) => edit((list) => { list[i].tile = v; }));
      const on = select({ value: entry.on ?? "caveFloor", options: CB.SURFACES, title: "Dónde crece",
        onChange: (v) => edit((list) => { list[i].on = v; }) }).input;
      const info = this.#tileInfo(entry.tile);
      const thumb = h("canvas", { class: "bm-thumb", width: 32, height: 32 });
      if (info) this.#paintThumb(thumb, info);
      return h("div", { class: "bm-cave-row" },
        h("div", { class: ["bm-row", "with-on"] }, thumb, tile, chance, on,
          h("button", { class: "icon ghost", title: "Quitar", onclick: () => edit((list) => { list.splice(i, 1); }) }, "\u00d7")),
        this.#clusterRow(entry, i, edit));
    }

    #decorationSection(r) {
      const list = r.decoration ?? [];
      const tiles = this.#tiles;
      const edit = (fn) => this.#edit("Decoración", (x) => fn(x.decoration));
      const sums = B.blockSums(r, tiles);
      this.decoTargets ??= { land: 0.6, water: 0.25 };
      const targetInput = (block, title) => {
        const input = h("input", { type: "number", min: 0.05, max: 0.95, step: 0.05, value: this.decoTargets[block], title,
          onchange: () => { this.decoTargets[block] = Math.min(0.95, Math.max(0.05, Number(input.value) || this.decoTargets[block])); } });
        return input;
      };
      const dupes = list.length - new Set(list.map((d) => String(d.tile ?? "").replace(/^aura:/, "").toLowerCase() + "|" + (d.on ?? ""))).size;
      const weights = h("div", { class: "bm-weights" },
        h("button", { title: "Recalcula los pesos según qué es cada tile (hierba común, flores y rocas raras, menas más raras, plantas de agua) y su clima, para que cada bloque sume su cobertura. Junta las entradas repetidas y ordena por bloques.",
          onclick: () => this.#edit("Auto-ajustar pesos", (x) => { x.decoration = B.autoWeights(x, tiles, this.decoTargets).decoration; }) }, "Auto-ajustar"),
        h("label", { class: "faint", title: "Cobertura de la tierra" }, "tierra ", targetInput("land", "Cuánto suelo seco cubre la decoración (0..0,95)")),
        h("label", { class: "faint", title: "Cobertura del agua" }, "agua ", targetInput("water", "Cuánto fondo de río, lago o mar cubre la decoración de agua (0..0,95)")),
        h("span", { class: "grow" }),
        h("button", { class: "icon", title: "Todas las probabilidades ×0,8", onclick: () => this.#edit("Menos decoración", (x) => { x.decoration = B.scaleWeights(x, 0.8); }) }, "−"),
        h("button", { class: "icon", title: "Todas las probabilidades ×1,25 (sin pasar de 0,99 en total)", onclick: () => this.#edit("Más decoración", (x) => { x.decoration = B.scaleWeights(x, 1.25); }) }, "+"));

      // Rows grouped by block; each keeps its index in the file's list, which is what the edits use.
      const fmt = (v) => v.toFixed(3);
      const over = (v) => v > 1 + 1e-9;
      const blockHead = (title, totals, note) => h("div", { class: "bm-block-head" },
        h("b", null, title), h("span", { class: "grow" }),
        ...totals.map(([label, v]) => h("span", { class: ["badge", over(v) && "bad"], title: over(v) ? "Pasa de 1: las últimas entradas de este bloque no salen nunca" : "" }, `${label}Σ ${fmt(v)}`)),
        note ? h("div", { class: "faint small bm-block-note" }, note) : null);
      const rowsOf = (block) => list.map((d, i) => [d, i]).filter(([d]) => B.blockOf(B.entryHabitat(d, tiles)) === block)
        .map(([d, i]) => this.#chanceRow(d, i, edit, true, B.entryHabitat(d, tiles)));
      const kind = B.kindOf(r);
      const land = kind === "ocean" ? [] : rowsOf("land"), water = rowsOf("water");
      const unsorted = B.sortByBlock(list, tiles).some((d, i) => d !== list[i]);
      const blocks = [
        kind === "ocean" ? null : blockHead("Tierra", [["", sums.land]], "Columnas sin agua: crece sobre el bloque de arriba."),
        ...(kind === "ocean" ? [] : land.length ? land : [h("p", { class: "note" }, "Nada en tierra.")]),
        blockHead("Agua", [["orilla ", sums.shallow], ["hondo ", sums.deep]],
          "Ríos, lagos y mar. Con un bloque de agua (orilla) compiten sumergidas, emergentes y flotantes; más hondo, solo sumergidas y flotantes."),
        ...(water.length ? water : [h("p", { class: "note" }, "Nada en el agua.")]),
      ];
      return section({ id: "bm-deco", title: "Decoración", extra: `${list.length} · tierra ${fmt(sums.land)} · agua ${fmt(sums.shallow)}` },
        list.length ? weights : null,
        dupes ? h("div", { class: "at-issue warn" }, `${dupes} entrada${dupes > 1 ? "s" : ""} repetida${dupes > 1 ? "s" : ""} (mismo tile y mismo «dónde»): «Auto-ajustar» las junta.`) : null,
        unsorted ? h("div", { class: "at-issue" }, "Los bloques están mezclados en el archivo (al juego le da igual). ",
          h("button", { class: "ghost", onclick: () => this.#edit("Ordenar por bloques", (x) => { x.decoration = B.sortByBlock(x.decoration ?? [], tiles); }) }, "Ordenar")) : null,
        ...blocks.filter(Boolean),
        h("div", { class: "row" },
          h("button", { onclick: () => this.#edit("Decoración", (x) => { (x.decoration ??= []).push({ tile: "", chance: 0.01 }); }) }, "+ Decoración"),
          h("button", { title: "Propone las plantas y rocas que le tocan a este bioma por su hábitat, su suelo y su clima",
            onclick: () => { this.suggestOpen = !this.suggestOpen; this.suggestPick = null; this.#renderPanel(); } }, this.suggestOpen ? "Cerrar sugerencias" : "Sugerir por hábitat")),
        this.suggestOpen ? this.#suggestions(r) : null,
        h("p", { class: "note" }, "Por columna se tira una vez y se suman, en orden, solo las entradas que pueden crecer en ella: por eso cada bloque tiene su propio total, que debería quedar por debajo de 1. «Automático» decide por el hábitat del tile (las algas en el fondo, los nenúfares sobre el agua)."));
    }

    // The biome's "structures": which structures grow here and how densely. The structure files say what they are and what
    // ground they need; the density is the biome's, so one oak can be thick in a forest and rare on the plains.
    #structuresSection(r) {
      const list = Array.isArray(r.structures) ? r.structures : [];
      this.structList = this.structList ?? h("datalist", { id: "bm-structures" });
      this.structList.replaceChildren(...[...this.structs.structures.keys()].sort().map((id) => h("option", { value: id })));
      const edit = (fn) => this.#edit("Estructuras", (x) => { x.structures ??= []; fn(x.structures); if (!x.structures.length) delete x.structures; });
      const rows = list.map((e, i) => {
        const def = this.structs.structures.get(Scene.short(e?.structure));
        const name = h("input", { type: "text", value: e?.structure ?? "", list: "bm-structures", placeholder: "estructura", spellcheck: false,
          onchange: () => edit((l) => { l[i].structure = name.value.trim(); }) });
        if (!def && this.structs.structures.size) name.classList.add("bad");
        const cell = h("input", { type: "number", min: 1, max: 512, step: 1, value: e?.cellSize ?? 8,
          title: "Tamaño de la celda en tiles: en cada celda sale como mucho una", onchange: () => edit((l) => { l[i].cellSize = Math.max(1, Math.round(Number(cell.value) || 8)); }) });
        const chance = h("input", { type: "number", min: 0, max: 1, step: 0.01, value: e?.chance ?? 0.5,
          title: "Probabilidad de que una celda tenga una (0..1)", onchange: () => edit((l) => { l[i].chance = Math.min(1, Math.max(0, Number(chance.value) || 0)); }) });
        const p = def?.root?.placement ?? {};
        const what = def ? [Scene.short(def.root.type), p.priority != null ? "prioridad " + p.priority : null,
          Array.isArray(p.on) && p.on.length ? "sobre " + p.on.join(", ") : null, p.maxSlope != null ? "pendiente ≤ " + p.maxSlope : null].filter(Boolean).join(" · ") : "no existe";
        return h("div", { class: "bm-srow" }, name, cell, chance,
          h("button", { class: "icon ghost", title: "Quitar", onclick: () => edit((l) => { l.splice(i, 1); }) }, "×"),
          h("div", { class: ["faint small bm-sinfo", !def && "bad-text"] }, what));
      });
      return section({ id: "bm-structs", title: "Estructuras", extra: String(list.length) },
        this.structList,
        list.length ? h("div", { class: "bm-srow bm-shead faint small" }, h("span", null, "Estructura"), h("span", null, "Celda"), h("span", null, "Prob."), h("span")) : null,
        ...rows,
        h("button", { onclick: () => edit((l) => { l.push({ structure: "", cellSize: 8, chance: 0.5 }); }) }, "+ Estructura"),
        h("p", { class: "note" }, "Cada celda de «Celda» × «Celda» tiles tira «Prob.» una vez y, si sale, pone la estructura en un punto de la celda. Si dos se pisan gana la de más prioridad. Míralo en la vista 3D."));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Repartir decoraciones

    #tagsOf = (id) => (this.#tileInfo(id)?.tile?.tags ?? []).map((t) => String(t).toLowerCase());

    /** The suggestions for this biome, each with a tick and its chance; ticked ones are added in one step. */
    #suggestions(r) {
      const list = B.suggestDecoration(r, this.#tiles, this.#tagsOf);
      if (!list.length) {
        return h("p", { class: "note" }, "Nada que añadir: lo que le toca a este bioma ya está, o no hay tiles con hábitat, tags de planta o roca (herb, flower, rock…) o categoría foliage.");
      }
      this.suggestPick ??= new Map(list.map((d) => [d.tile, { on: true, chance: d.chance }]));
      const rows = list.map((d) => {
        const pick = this.suggestPick.get(d.tile) ?? { on: true, chance: d.chance };
        this.suggestPick.set(d.tile, pick);
        const thumb = h("canvas", { class: "bm-thumb", width: 32, height: 32 });
        this.#paintThumb(thumb, d.info);
        const tick = h("input", { type: "checkbox", checked: pick.on, onchange: () => { pick.on = tick.checked; } });
        const chance = h("input", { type: "number", min: 0, max: 1, step: 0.0001, value: pick.chance, title: "Probabilidad por columna",
          onchange: () => { pick.chance = Math.max(0, Number(chance.value) || 0); } });
        return h("label", { class: "bm-sug" }, tick, thumb,
          h("span", { class: "grow" }, h("b", null, d.tile), " ",
            h("span", { class: ["badge", d.habitat !== "land" && "accent"] }, B.HABITAT_LABEL[d.habitat] + (d.guessed ? "?" : "")),
            h("div", { class: "faint small" }, d.reason + (d.guessed ? " · hábitat deducido del nombre: se escribe «on»" : ""))),
          chance);
      });
      return h("div", { class: "bm-sugs" }, ...rows,
        h("button", { class: "primary", onclick: () => this.#addSuggestions(list) }, "Añadir marcadas"));
    }

    #addSuggestions(list) {
      const picked = list.filter((d) => this.suggestPick?.get(d.tile)?.on).map((d) => this.#entryOf(d, this.suggestPick.get(d.tile).chance));
      if (!picked.length) return;
      this.suggestOpen = false;
      this.suggestPick = null;
      this.#edit(`Decoración sugerida (${picked.length})`, (x) => { x.decoration = B.sortByBlock([...(x.decoration ?? []), ...picked], this.#tiles); });
      this.studio.setStatus(`Añadidas ${picked.length} decoraciones. Revisa la muestra y guarda con Ctrl+S.`, "ok");
    }

    #entryOf(d, chance = d.chance) {
      const e = { tile: d.tile, chance };
      if (d.on) e.on = d.on;
      return e;
    }

    /** Every biome at once: a summary to confirm, then one undo step for all of them. */
    async #distributeAll() {
      const plan = this.docs.filter((doc) => doc.root)
        .map((doc) => ({ doc, add: B.suggestDecoration(doc.root, this.#tiles, this.#tagsOf) }))
        .filter((p) => p.add.length);
      if (!plan.length) { this.studio.toast("Cada bioma ya tiene lo que le toca.", { kind: "ok" }); return; }
      const total = plan.reduce((n, p) => n + p.add.length, 0);
      const byBlock = (p, block) => p.add.filter((d) => B.blockOf(d.habitat) === block).map((d) => d.tile);
      const lines = plan.map((p) => {
        const land = byBlock(p, "land"), water = byBlock(p, "water");
        return `${p.doc.root.name ?? p.doc.name}:` + (land.length ? `\n  tierra: ${land.join(", ")}` : "") + (water.length ? `\n  agua: ${water.join(", ")}` : "");
      }).join("\n");
      const ok = await this.studio.confirm({ title: "Repartir decoraciones",
        message: `Añadir ${total} decoraciones en ${plan.length} biomas (se puede deshacer y no se guarda hasta Ctrl+S):\n\n${lines}`,
        confirm: "Añadir" });
      if (!ok) return;
      const steps = plan.map((p) => ({ doc: p.doc, before: JSON.stringify(p.doc.root),
        after: JSON.stringify({ ...p.doc.root, decoration: B.sortByBlock([...(p.doc.root.decoration ?? []), ...p.add.map((d) => this.#entryOf(d))], this.#tiles) }) }));
      this.history.run({ label: `Repartir decoraciones (${total})`,
        redo: () => { for (const st of steps) st.doc.root = JSON.parse(st.after); },
        undo: () => { for (const st of steps) st.doc.root = JSON.parse(st.before); } });
      this.studio.setStatus(`Repartidas ${total} decoraciones en ${plan.length} biomas. Guarda con Ctrl+S.`, "ok");
    }

    #colorsSection(r) {
      const color = (label, key, title) => {
        const v = r.colors?.[key];
        const cp = colorPicker({
          value: Tint.hexToRgb(v) ? v : "#5ce365",
          title: title || label,
          onChange: (hex) => this.#edit(label, (x) => { (x.colors ??= {})[key] = hex; }),
        });
        if (v) cp.set(v);
        const off = h("button", { class: "icon ghost", title: "Quitar (sin color: el juego usa el suyo por defecto)", onclick: () => this.#edit(label, (x) => { if (x.colors) delete x.colors[key]; }) }, "×");
        return h("div", { class: "field" }, h("label", null, label, help(title)), h("div", { class: "row" }, cp.el, off));
      };
      return section({ id: "bm-colors", title: "Colores" },
        color("Follaje", "foliage", "Tiñe los tiles biome_tinted (hierba, hojas)"),
        color("Atmósfera", "atmosphere", "El color del aire del bioma"));
    }

    #checkSection(doc) {
      const missing = this.#missingTiles(doc);
      const r = doc.root, kind = B.kindOf(r);
      const issues = [
        ...missing.map(([id, where]) => h("div", { class: "at-issue bad" }, `«${id}» (${where}) no existe en ningún archivo de tiles. Créalo en Crear → Atlas o corrige el nombre.`)),
        kind !== "ocean" && !r.materials?.surface ? h("div", { class: "at-issue bad" }, "Falta materials.surface: el juego no carga el bioma.") : null,
        ...(() => {
          const sums = B.blockSums(r, this.#tiles);
          return [["tierra", sums.land], ["agua de orilla", sums.shallow], ["agua honda", sums.deep]]
            .filter(([, v]) => v > 1 + 1e-9)
            .map(([where, v]) => h("div", { class: "at-issue warn" }, `La decoración de ${where} suma ${v.toFixed(3)} (más de 1): las últimas entradas de ese bloque no salen nunca.`));
        })(),
        this.docs.filter((d) => d !== doc && d.root?.id && d.root.id === r.id).length ? h("div", { class: "at-issue bad" }, `Otro bioma usa el id «${r.id}».`) : null,
        ...this.#structureIssues(r),
      ].filter(Boolean);
      return section({ id: "bm-check", title: "Revisión", extra: issues.length ? String(issues.length) : "todo bien" },
        issues.length ? issues : h("p", { class: "note" }, "Todos los tiles existen y el bioma se puede cargar."));
    }

    #structureIssues(r) {
      const list = Array.isArray(r.structures) ? r.structures : [];
      const out = [];
      const seen = new Set();
      list.forEach((e, i) => {
        const id = Scene.short(e?.structure);
        if (!id) out.push(h("div", { class: "at-issue bad" }, `structures[${i}] no dice qué estructura.`));
        else if (!this.structs.structures.has(id)) out.push(h("div", { class: "at-issue bad" }, `La estructura «${id}» (structures[${i}]) no existe en Data/Worldgen/Structures.`));
        else if (seen.has(id)) out.push(h("div", { class: "at-issue bad" }, `«${id}» está dos veces: el juego da error.`));
        seen.add(id);
      });
      // Structure files from before the biome lists: the game reports these keys and stops loading.
      const old = [...this.structs.structures.values()].filter((d) => ["biomes", "cellSize", "chance"].some((k) => d.root?.placement?.[k] != null));
      if (old.length) out.push(h("div", { class: "at-issue warn" }, `Con biomes, cellSize o chance en su placement (el juego da error; van en el bioma): ${old.map((d) => d.id).join(", ")}.`));
      return out;
    }

    #rawSection(doc) {
      const raw = h("textarea", { class: "at-raw", rows: 14, spellcheck: false, value: T.formatJson(doc.root) });
      const err = h("p", { class: "note bad" });
      return section({ id: "bm-raw", title: "JSON", collapsed: true }, raw, err,
        h("button", { onclick: () => {
          let next;
          try { next = JSON.parse(raw.value); } catch (e) { err.textContent = "JSON no válido: " + e.message; return; }
          if (!next || typeof next !== "object" || (!next.id && !next.name)) { err.textContent = "Un bioma es un objeto con \"id\" o \"name\"."; return; }
          this.#edit("JSON", (x) => { for (const k of Object.keys(x)) delete x[k]; Object.assign(x, next); });
        } }, "Aplicar JSON"));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Drawing

    #draw = rafThrottle(() => {
      const c = this.canvas;
      if (!c?.isConnected) return;
      // First show the canvas this view uses: the 2D one is hidden while the 3D view is up, so its size reads 0 and the
      // size check below would stop the redraw before it was ever shown again (3D → sample stayed stuck).
      const gl = this.view === "3d";
      this.canvas.style.display = gl ? "none" : "";
      this.glCanvas.style.display = gl ? "" : "none";
      if (gl) { this.#draw3d(); return; }
      if (!c.clientWidth) return;
      const dpr = window.devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight;
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
      const g = c.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      if (this.view === "depth") this.#drawDepth(g, W, H);
      else if (this.view === "climate") this.#drawClimate(g, W, H);
      else this.#drawSample(g, W, H);
    });

    // -----------------------------------------------------------------------------------------------------------------
    // 3D

    #draw3d() {
      clear(this.legend);
      const say = (text, cls = "faint") => this.legend.append(h("span", { class: cls }, text));
      const r = this.current?.root;
      if (!r || (!this.current.cave && B.kindOf(r) === "ocean")) {
        say(r ? "El mar abierto no tiene suelo que mostrar." : "");
        this.voxel?.setScene?.(new EmptyScene(), () => [0, 0, 0, 1], false);
        return;
      }
      if (!this.voxel) {
        this.voxel = new Aura.voxelView.VoxelView(this.glCanvas);
        new ResizeObserver(() => this.voxel.render()).observe(this.glCanvas);
      }
      if (!this.voxel.ok) { say("Este navegador no tiene WebGL2: la vista 3D no puede dibujarse.", "bad-text"); return; }

      // Every tile the patch can hold, so their sheets are decoded before the colours are read.
      const v = this.view3d;
      if (this.current.cave) { this.#draw3dCave(r, v, say); return; }
      const ids = new Set(["water", r.materials?.surface, r.materials?.shallow ?? "dirt", r.materials?.deep ?? "stone",
        ...(r.materials?.surfaceVariants ?? []).map((x) => x.tile), ...(r.decoration ?? []).map((d) => d.tile)].filter(Boolean).map(Scene.short));
      if (v.structures)
        for (const e of Array.isArray(r.structures) ? r.structures : [])
          for (const id of Scene.structureTiles(this.structs.structures.get(Scene.short(e?.structure)), this.structs.templates)) ids.add(id);
      const infos = [...ids].map((id) => this.#tileInfo(id)).filter(Boolean);
      const pending = [...new Set(infos.map((i) => i.sheet))].filter((k) => !this.#sheets.has(k) || this.#sheets.get(k).value === undefined);
      if (pending.length) {
        say("Cargando hojas…");
        Promise.all(pending.map((k) => this.#sheetCanvas(k))).then(() => this.#draw());
        return;
      }

      const key = JSON.stringify([r, v.size, v.seed, v.relief, v.water, v.density, v.structures]);
      const reframe = this.scene3dDoc !== this.current || this.scene3dSize !== v.size;
      if (key !== this.scene3dKey) {
        const t0 = performance.now();
        const info = (id) => {
          const t = this.#tileInfo(id);
          if (!t) return null;
          const tags = (t.tile.tags ?? []).map((x) => String(x).toLowerCase());
          const category = String(t.doc?.root?.category ?? "").toLowerCase();
          const leafy = tags.includes("leaf") || /leaves|leaf/.test(id);
          return {
            liquid: tags.includes("liquid") || String(t.tile.type ?? "").toLowerCase() === "liquid",
            plant: category === "foliage" || tags.includes("no_collision") || tags.includes("tiny"),
            slab: tags.includes("slab"),
            glass: !leafy && (tags.includes("transparent") || /glass/.test(id)),
            habitat: t.habitat,
          };
        };
        const built = Scene.buildScene(r, this.structs.structures, this.structs.templates, info, v);
        const foliage = Tint.hexToRgb(r.colors?.foliage) ?? Tint.hexToRgb(Tint.DEFAULT_TINT.hex);
        this.voxel.setScene(built.scene, (p) => this.#tileColor(p, foliage), reframe);
        this.scene3dKey = key;
        this.scene3dDoc = this.current;
        this.scene3dSize = v.size;
        this.scene3dStats = { ...built, ms: performance.now() - t0 };
      } else {
        this.voxel.render();
      }

      const st = this.scene3dStats;
      const placed = [...st.counts.entries()].map(([id, n]) => `${id} ${n}`).join(" · ");
      say(`${v.size}×${v.size} · ${Math.round(st.ms)} ms` + (v.structures ? ` · ${placed || "ninguna estructura"}` : " · estructuras ocultas"));
      if (st.missing.size) say(` · no existen o no son de un tipo que el Studio sepa dibujar: ${[...st.missing].join(", ")}`, "bad-text");
      say(" · los colores son el promedio del sprite de cada tile");
    }

    // A cut-away of the cave: its rock with a hollow eaten through it and its decoration where it grows. The rest of
    // the 3D path is shared — the same voxel view, the same colours averaged from each tile's sprite.
    #draw3dCave(r, v, say) {
      const ids = new Set([Scene.short(r.materials?.wall) || "stone",
        ...(r.decoration ?? []).map((d) => d.tile)].filter(Boolean).map(Scene.short));
      const infos = [...ids].map((id) => this.#tileInfo(id)).filter(Boolean);
      const pending = [...new Set(infos.map((i) => i.sheet))].filter((k) => !this.#sheets.has(k) || this.#sheets.get(k).value === undefined);
      if (pending.length) {
        say("Cargando hojas\u2026");
        Promise.all(pending.map((k) => this.#sheetCanvas(k))).then(() => this.#draw());
        return;
      }

      const key = JSON.stringify(["cave", r, v.size, v.seed, v.density]);
      const reframe = this.scene3dDoc !== this.current || this.scene3dSize !== v.size;
      if (key !== this.scene3dKey) {
        const t0 = performance.now();
        const built = Scene.buildCaveScene(r, (id) => this.#caveTileMeta(id), { size: v.size, seed: v.seed, density: v.density });
        this.voxel.setScene(built.scene, (p) => this.#tileColor(p, Tint.hexToRgb(Tint.DEFAULT_TINT.hex)), reframe);
        this.scene3dKey = key;
        this.scene3dDoc = this.current;
        this.scene3dSize = v.size;
        this.scene3dStats = { ...built, ms: performance.now() - t0 };
      } else {
        this.voxel.render();
      }

      const st = this.scene3dStats;
      const placed = [...st.counts.entries()].map(([id, n]) => `${id} ${n}`).join(" \u00b7 ");
      say(`${v.size}\u00d7${v.size} \u00b7 ${st.hollow} casillas de hueco \u00b7 ${Math.round(st.ms)} ms \u00b7 ${placed || "nada crece aqu\u00ed"}`);
      if (st.missing.size) say(` \u00b7 no existen: ${[...st.missing].join(", ")}`, "bad-text");
      say(" \u00b7 el techo solo cubre la mitad del fondo, para poder ver dentro");
    }

    #caveTileMeta(id) {
      const t = this.#tileInfo(id);
      if (!t) return null;
      const tags = (t.tile.tags ?? []).map((x) => String(x).toLowerCase());
      const category = String(t.doc?.root?.category ?? "").toLowerCase();
      return { plant: category === "foliage" || tags.includes("no_collision") || tags.includes("tiny") };
    }

    // A tile's colour: its sprite's average over the opaque pixels — of the top half for blocks, where the lit top is —
    // in the biome's foliage colour when it is biome_tinted.
    #tileColor(p, foliage) {
      const K = Scene.KIND;
      const key = p.id + "|" + p.kind + "|" + foliage.join(",");
      this.colorCache ??= new Map();
      if (this.colorCache.has(key)) return this.colorCache.get(key);
      const info = this.#tileInfo(p.id);
      let rgba = p.kind === K.water ? [0.2, 0.45, 0.77, 0.6] : [0.8, 0.3, 0.8, 1];
      const coord = info?.coord ?? info?.parts?.[0]?.coord;
      const img = coord && this.#sprite(info, coord, info.tinted ? foliage : null);
      if (img) {
        const d = img.getContext("2d").getImageData(0, 0, img.width, img.height).data;
        const rows = p.kind === K.plant ? img.height : Math.ceil(img.height / 2);
        let r = 0, g = 0, b = 0, n = 0;
        for (let y = 0; y < rows; y++)
          for (let x = 0; x < img.width; x++) {
            const i = (y * img.width + x) * 4;
            if (d[i + 3] < 128) continue;
            r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
          }
        if (n) rgba = [r / n / 255, g / n / 255, b / n / 255, p.kind === K.water ? 0.6 : p.kind === K.glass ? 0.45 : 1];
      }
      this.colorCache.set(key, rgba);
      return rgba;
    }

    #surfaceBiomes() {
      return this.docs.filter((d) => d.root && B.kindOf(d.root) === "surface").map((d) => ({
        doc: d, box: B.boxOf(d.root),
        color: Tint.hexToRgb(d.root.colors?.foliage) ? d.root.colors.foliage : idColor(d.root.id ?? d.name),
      }));
    }

    // Temperature left → right, humidity bottom → top, each cell coloured by the biome the generator picks there.
    // -----------------------------------------------------------------------------------------------------------------
    // Depth chart

    /**
     * Every depth from the surface to the bottom of the world, with the share of the ground each cave biome takes at
     * that depth — the same ordered weighted walk the generator does. The climate sliders under it move the column it
     * asks about, so a biome kept to the humid half shows up only when the humidity slider is inside its range. A black
     * band is a depth no file claims, where the rock stays as the column laid it.
     */
    #drawDepth(g, W, H) {
      clear(this.legend);
      const say = (text, cls = "faint") => this.legend.append(h("span", { class: cls }, text));
      const roots = this.docs.filter((d) => d.cave && d.root).map((d) => d.root);
      if (!roots.length) { say("No hay biomas de cueva. Crea el primero con \u00ab+ Nuevo\u00bb con uno de ellos elegido."); return; }

      const pad = { l: 56, r: 12, t: 20, b: 26 };
      const plotW = Math.max(10, W - pad.l - pad.r), plotH = Math.max(10, H - pad.t - pad.b);
      const max = CB.MAX_DEPTH;
      const climate = this.caveSlice ?? (this.caveSlice = { temperature: 0.5, humidity: 0.5 });
      const colorOf = (id) => idColor(id);

      g.fillStyle = "#0b0d11";
      g.fillRect(pad.l, pad.t, plotW, plotH);

      let gaps = 0;
      for (let py = 0; py < plotH; py++) {
        const depth = Math.round((py / Math.max(1, plotH - 1)) * max);
        const shares = CB.sharesAt(roots, depth, climate.temperature, climate.humidity);
        if (!shares.length) { gaps++; continue; }
        let x = pad.l;
        for (const s of shares) {
          const w = s.share * plotW;
          g.fillStyle = colorOf(s.id);
          g.fillRect(x, pad.t + py, Math.ceil(w), 1);
          x += w;
        }
      }

      // The depth scale, every 64 levels under the sea.
      g.font = "11px system-ui, sans-serif";
      g.textAlign = "right";
      g.textBaseline = "middle";
      for (let d = 0; d <= max; d += 64) {
        const y = pad.t + (d / max) * (plotH - 1);
        g.strokeStyle = "rgba(255,255,255,0.12)";
        g.beginPath(); g.moveTo(pad.l, y + 0.5); g.lineTo(pad.l + plotW, y + 0.5); g.stroke();
        g.fillStyle = "rgba(255,255,255,0.55)";
        g.fillText(String(d), pad.l - 8, y);
      }
      // Over the plot, not under it: the legend lives along the bottom edge and the two would sit on each other.
      g.textAlign = "left";
      g.textBaseline = "alphabetic";
      g.fillStyle = "rgba(255,255,255,0.45)";
      g.fillText("niveles bajo el mar \u2193   reparto del terreno \u2192", pad.l + 6, pad.t - 1);

      const current = this.current?.cave ? CB.idOf(this.current.root) : null;
      for (const r of roots) {
        const id = CB.idOf(r);
        const [lo, hi] = CB.bandOf(r);
        this.legend.append(h("span", { class: ["bm-leg", id === current && "active"] },
          h("span", { class: "swatch", style: { background: colorOf(id) } }),
          `${r.name ?? id} ${lo}\u2013${hi}`));
      }
      if (gaps) say(`${Math.round((gaps / plotH) * 100)} % de la profundidad sin ning\u00fan bioma (roca como la deja la columna)`, "faint warn");
    }

    #drawClimate(g, W, H) {
      const biomes = this.#surfaceBiomes();
      clear(this.legend);
      if (!biomes.length) { g.fillStyle = "#98a0aa"; g.fillText("Sin biomas por clima.", 20, 30); return; }
      const size = Math.max(120, Math.min(W - 80, H - 90)), ox = Math.round((W - size) / 2) + 10, oy = Math.round((H - size) / 2) - 10;
      this.chart = { ox, oy, size };
      const N = 100, cell = size / N;
      for (let yi = 0; yi < N; yi++) {
        for (let xi = 0; xi < N; xi++) {
          const climate = { temperature: (xi + 0.5) / N, humidity: 1 - (yi + 0.5) / N, ...this.slice };
          const { biome } = B.pick(biomes, climate);
          const n = B.inside(biomes, climate);
          g.fillStyle = biome.color;
          g.globalAlpha = biome.doc === this.current ? 1 : 0.72;
          g.fillRect(ox + xi * cell, oy + yi * cell, cell + 0.5, cell + 0.5);
          g.globalAlpha = 1;
          // Gap: no box asks for this climate (the nearest takes it). Overlap: several do (the first nearest wins).
          if (n === 0 && (xi + yi) % 4 === 0) { g.fillStyle = "rgba(0,0,0,.45)"; g.fillRect(ox + xi * cell, oy + yi * cell, cell, cell); }
          if (n > 1 && xi % 3 === 0 && yi % 3 === 0) { g.fillStyle = "rgba(255,255,255,.7)"; g.fillRect(ox + xi * cell, oy + yi * cell, cell, cell); }
        }
      }
      // Each box, the open biome's thickest. A box outside the current continentalness / erosion / peaks is dashed.
      for (const b of biomes) {
        const [t0, t1] = b.box.temperature, [h0, h1] = b.box.humidity;
        const active = B.PARAMS.slice(2).every(([k]) => this.slice[k] >= b.box[k][0] && this.slice[k] <= b.box[k][1]);
        g.strokeStyle = b.doc === this.current ? "#fff" : "rgba(255,255,255,.55)";
        g.lineWidth = b.doc === this.current ? 2.5 : 1;
        g.setLineDash(active ? [] : [4, 4]);
        g.strokeRect(ox + t0 * size, oy + (1 - h1) * size, (t1 - t0) * size, (h1 - h0) * size);
        g.setLineDash([]);
        g.fillStyle = "#fff";
        g.font = "11px system-ui";
        g.fillText(b.doc.root.name ?? b.doc.root.id, ox + t0 * size + 4, oy + (1 - h1) * size + 13);
      }
      g.fillStyle = "#98a0aa";
      g.font = "12px system-ui";
      g.fillText("Temperatura →", ox + size / 2 - 40, oy + size + 18);
      g.save(); g.translate(ox - 10, oy + size / 2 + 30); g.rotate(-Math.PI / 2); g.fillText("Humedad →", 0, 0); g.restore();
      this.legend.append(
        h("span", null, h("i", { class: "bm-gap" }), "hueco"), h("span", null, h("i", { class: "bm-over" }), "solape"),
        h("span", { class: "faint" }, "Clic: abrir el bioma de ahí"));
    }

    #climateAt(e) {
      if (!this.chart) return null;
      const r = this.canvas.getBoundingClientRect();
      const x = (e.clientX - r.left - this.chart.ox) / this.chart.size, y = (e.clientY - r.top - this.chart.oy) / this.chart.size;
      if (x < 0 || y < 0 || x > 1 || y > 1) return null;
      return { temperature: x, humidity: 1 - y, ...this.slice };
    }

    #hoverClimate(e) {
      if (this.view !== "climate") return;
      const c = this.#climateAt(e);
      if (!c) { this.studio.slot("climate", ""); return; }
      const biomes = this.#surfaceBiomes();
      const { biome } = B.pick(biomes, c), n = B.inside(biomes, c);
      this.studio.slot("climate", `T ${c.temperature.toFixed(2)} · H ${c.humidity.toFixed(2)} → ${biome?.doc.root.name ?? "—"}${n === 0 ? " (hueco)" : n > 1 ? " (solape)" : ""}`);
    }

    #clickClimate(e) {
      if (this.view !== "climate") return;
      const c = this.#climateAt(e);
      if (!c) return;
      const { biome } = B.pick(this.#surfaceBiomes(), c);
      if (biome) this.#select(biome.doc);
    }

    // A patch of the biome: GRID × GRID columns of its surface (with variants), decoration on top, the foliage colour on
    // what is biome_tinted. Chances are multiplied by the density so rare entries show up.
    /**
     * A patch of the biome as the game would build it: gentle hills of its surface over its intermediate material,
     * variants, a pond in the lowest ground (when asked) with the water plants where they grow — on the bottom, along
     * the shore, on the surface — and the land decoration rolled per column the way the generator does it (chances
     * summed in order, one roll), biome_tinted tiles in the biome's foliage colour.
     */
    #drawSample(g, W, H) {
      clear(this.legend);
      const r = this.current?.root;
      if (!r) return;
      if (this.current.cave) { this.#drawCaveSample(g, W, H, r); return; }
      const kind = B.kindOf(r);
      const surface = this.#tileInfo(r.materials?.surface);
      if (kind === "ocean" || !surface) {
        g.fillStyle = "#98a0aa"; g.font = "13px system-ui";
        g.fillText(kind === "ocean" ? "La decoración del mar se ve en el juego (no hay suelo que dibujar)." : "Falta el tile de superficie (o no existe).", 20, 30);
        return;
      }
      const shallow = this.#tileInfo(r.materials?.shallow ?? "dirt") ?? surface;
      const waterTile = this.#tileInfo("water");
      const decoInfos = (r.decoration ?? []).map((d) => this.#tileInfo(d.tile));
      const structIds = new Set();
      if (this.sample.structures) {
        for (const e of Array.isArray(r.structures) ? r.structures : []) {
          for (const id of Scene.structureTiles(this.structs.structures.get(Scene.short(e?.structure)), this.structs.templates)) {
            structIds.add(id);
          }
        }
      }
      const structInfos = [...structIds].map((id) => this.#tileInfo(id)).filter(Boolean);
      const need = new Set([surface, shallow, waterTile, ...(r.materials?.surfaceVariants ?? []).map((v) => this.#tileInfo(v.tile)), ...decoInfos, ...structInfos].filter(Boolean).map((i) => i.sheet));
      const pending = [...need].filter((k) => !this.#sheets.has(k) || this.#sheets.get(k).value === undefined);
      if (pending.length) {
        for (const k of pending) this.#sheetCanvas(k).then(() => this.#draw());
        g.fillStyle = "#98a0aa"; g.fillText("Cargando hojas…", 20, 30);
        return;
      }
      const missingSheets = [...need].filter((k) => !this.#sheets.get(k)?.value);
      if (missingSheets.length) {
        g.fillStyle = "#f0b45a"; g.font = "13px system-ui";
        g.fillText(`No encuentro el PNG de la hoja ${missingSheets.map((k) => "«" + k + "»").join(", ")} (atlases.json).`, 20, 30);
        g.fillText("Abre la carpeta Content (o la del proyecto) para que las rutas de atlases.json se encuentren.", 20, 50);
        return;
      }

      const N = this.sample.size, seed = this.sample.seed, dens = this.sample.density;
      const S = surface.tw, E = Aura.blockEngine, BH = E.BLOCK_HEIGHT;
      const o = E.project([0, 0, 0], S, BH), px = E.project([1, 0, 0], S, BH), py = E.project([0, 1, 0], S, BH), pz = E.project([0, 0, BH], S, BH);
      const at = (i, j, l) => [i * (px[0] - o[0]) + j * (py[0] - o[0]) + l * (pz[0] - o[0]), i * (px[1] - o[1]) + j * (py[1] - o[1]) + l * (pz[1] - o[1])];
      const foliage = Tint.hexToRgb(r.colors?.foliage) ?? Tint.hexToRgb(Tint.DEFAULT_TINT.hex);

      // Smooth value noise over the grid for the hills; the pond takes the lowest part.
      const noise = (x, y, sd) => {
        const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
        const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
        const v = (a, b) => hash(a, b, sd);
        return (v(x0, y0) * (1 - sx) + v(x0 + 1, y0) * sx) * (1 - sy) + (v(x0, y0 + 1) * (1 - sx) + v(x0 + 1, y0 + 1) * sx) * sy;
      };
      const field = [];
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) field.push(noise(i / 5, j / 5, seed * 13 + 3) * 0.7 + noise(i / 2.2, j / 2.2, seed * 17 + 9) * 0.3);
      const sorted = [...field].sort((a, b) => a - b);
      const waterCut = this.sample.water ? sorted[Math.floor(sorted.length * 0.16)] : -1;
      const lo = sorted[0], hi = sorted[sorted.length - 1];
      const heightAt = (i, j) => {
        const f = field[i * N + j];
        if (f <= waterCut) return -1;                       // pond floor, one under the water
        return this.sample.relief ? Math.round(((f - lo) / Math.max(1e-6, hi - lo)) * 2.4) : 0;
      };
      const isWater = (i, j) => i >= 0 && j >= 0 && i < N && j < N && field[i * N + j] <= waterCut;

      // Where each entry grows, as the game resolves it: its "on", else its tile's habitat. The pond is one block deep, so
      // every water habitat fits it (deeper water would leave the emergent ones out).
      const habitats = (r.decoration ?? []).map((d) => B.entryHabitat(d, this.#tiles));

      const pieces = [];      // { info, coord, i, j, l, sub, tint }
      const put = (info, i, j, l, sub, shift) => {
        if (!info) return;
        const parts = info.parts.length ? info.parts : [{ x: 0, y: 0, z: 0, coord: info.coord }];
        for (const p of parts) if (p.coord) pieces.push({ info, coord: p.coord, i: i + p.x, j: j + p.z, l: l + p.y, sub, shift });
      };
      const counts = new Map();
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
          const h0 = heightAt(i, j), water = isWater(i, j);
          const shift = (hash(i, j, 99) * 2 - 1) * 10;
          // Ground: the visible blocks of the column (the front rows show their sides down to the lowest level).
          let top = surface;
          let roll = hash(i, j, seed * 3 + 1), acc = 0;
          for (const v of r.materials?.surfaceVariants ?? []) {
            acc += Number(v.chance) || 0;
            if (roll < acc) { top = this.#tileInfo(v.tile) ?? top; break; }
          }
          for (let l = -1; l <= h0; l++) put(l === h0 && !water ? top : shallow, i, j, l, 0, shift);
          // Decoration: one roll per column, as Chunk.Decorate does it: only the entries that can grow on this column add
          // their chance, in order, so land and water entries never take each other's room.
          roll = hash(i, j, seed * 7 + 5); acc = 0;
          for (let k = 0; k < (r.decoration ?? []).length; k++) {
            const d = r.decoration[k], info = decoInfos[k], hab = habitats[k];
            if (!info || (hab === "land") === water) continue;
            acc += (Number(d.chance) || 0) * dens;
            if (roll >= acc) continue;
            if (hab === "floating") put(info, i, j, 1, 3, shift);              // on the water: the cell above it
            else if (hab === "land") put(info, i, j, h0 + 1, 1, shift);
            else put(info, i, j, 0, 1, shift);                                 // on the floor, in the water (reeds stick out)
            counts.set(d.tile, (counts.get(d.tile) ?? 0) + 1);
            break;
          }
          if (water) pieces.push({ water: true, i, j, l: 0, sub: 2 });
        }
      }

      // Estructuras: misma colocación que la vista 3D, dibujadas con sprites iso (como el resto de la muestra).
      let structCounts = new Map(), structMissing = new Set();
      if (this.sample.structures && this.structs?.structures?.size) {
        const infoFn = (id) => {
          const ti = this.#tileInfo(id);
          if (!ti) return null;
          const tags = (ti.tile.tags ?? []).map((x) => String(x).toLowerCase());
          const category = String(ti.doc?.root?.category ?? "").toLowerCase();
          const leafy = tags.includes("leaf") || /leaves|leaf/.test(id);
          return {
            liquid: tags.includes("liquid") || String(ti.tile.type ?? "").toLowerCase() === "liquid",
            plant: category === "foliage" || tags.includes("no_collision") || tags.includes("tiny"),
            slab: tags.includes("slab"),
            glass: !leafy && (tags.includes("transparent") || /glass/.test(id)),
            habitat: ti.habitat,
          };
        };
        try {
          const built = Scene.buildScene(r, this.structs.structures, this.structs.templates, infoFn, {
            size: N, seed, relief: this.sample.relief, water: this.sample.water, density: dens, structures: true,
          });
          structCounts = built.counts;
          structMissing = built.missing;
          const sc = built.scene;
          const BASE = 4;
          for (let y = 0; y < sc.height; y++) {
            for (let z = 0; z < sc.size; z++) {
              for (let x = 0; x < sc.size; x++) {
                const pi = sc.at(x, y, z);
                if (!pi) continue;
                const pal = sc.palette[pi];
                if (!pal || !structIds.has(pal.id)) continue;
                const ti = this.#tileInfo(pal.id);
                if (!ti) continue;
                // y en escena: suelo ~BASE; en la muestra 2D l=0 es el agua/suelo base → l ≈ y - BASE
                const l = y - BASE;
                const shift = (hash(x, z, 99) * 2 - 1) * 10;
                put(ti, x, z, l, 4, shift);
              }
            }
          }
        } catch (err) {
          console.warn("biomes sample structures", err);
        }
      }

      // Painter's order: +i comes toward the camera and +j goes away from it, so nearer is larger i − j; then upward.
      pieces.sort((a, b) => a.i - a.j - (b.i - b.j) || a.l - b.l || a.sub - b.sub);
      const pos = pieces.map((p) => at(p.i, p.j, p.l));
      const minX = Math.min(...pos.map((p) => p[0])), minY = Math.min(...pos.map((p) => p[1]));
      const maxX = Math.max(...pos.map((p) => p[0])) + S, maxY = Math.max(...pos.map((p) => p[1])) + S;
      const scene = new OffscreenCanvas(Math.ceil(maxX - minX), Math.ceil(maxY - minY));
      const sg = scene.getContext("2d");
      const waterSprite = this.#waterSprite(waterTile, S);
      pieces.forEach((p, k) => {
        const x = Math.round(pos[k][0] - minX), y = Math.round(pos[k][1] - minY);
        if (p.water) { sg.drawImage(waterSprite, x, y); return; }
        const img = this.#sprite(p.info, p.coord, p.info.tinted ? shiftRgb(foliage, p.shift) : null);
        if (img) sg.drawImage(img, x, y);
      });

      // Sky-ish backdrop from the biome's atmosphere, so a desert reads warm and a taiga cold.
      const atm = Tint.hexToRgb(r.colors?.atmosphere);
      const grad = g.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, atm ? `rgb(${atm.map((c) => Math.round(c * 0.35 + 40)).join(",")})` : "#3d4a55");
      grad.addColorStop(1, "#1c2127");
      g.fillStyle = grad;
      g.fillRect(0, 0, W, H);
      const zRaw = Math.min((W - 40) / scene.width, (H - 50) / scene.height);
      const z = zRaw >= 1 ? Math.floor(zRaw * 2) / 2 : zRaw;
      g.imageSmoothingEnabled = zRaw < 1;
      g.drawImage(scene, Math.round((W - scene.width * z) / 2), Math.round((H - 26 - scene.height * z) / 2), scene.width * z, scene.height * z);
      const problems = [...need].map((k) => this.#sheets.get(k)?.reason).filter(Boolean);
      if (problems.length) {
        g.fillStyle = "#f0b45a"; g.font = "13px system-ui";
        problems.slice(0, 6).forEach((t, i) => g.fillText(t, 16, 24 + i * 18));
      }
      // Grey art without biome_tinted: the game draws it grey too, which is almost always a missing tag.
      const grey = [surface, ...decoInfos].filter((info, k, all) => info && !info.tinted && all.indexOf(info) === k && this.#looksGrey(info)).map((i) => i.tile.id ?? i.tile.name);
            const decoN = [...counts.values()].reduce((a, b) => a + b, 0);
      const structN = [...structCounts.values()].reduce((a, b) => a + b, 0);
      const structTxt = this.sample.structures
        ? (structN ? ` · estructuras: ${[...structCounts.entries()].map(([id, n]) => id + "×" + n).join(", ")}` : " · sin estructuras en esta muestra")
        : " · estructuras ocultas";
      this.legend.append(h("span", { class: "faint" },
        `${N}×${N} columnas · densidad ×${dens} · ${decoN} decoraciones` + structTxt
        + (waterTile ? "" : this.sample.water ? " · agua dibujada (no hay tile «water»)" : "")));

      if (grey.length) this.legend.append(h("span", { class: "bad-text", title: "Se ven grises porque su arte es gris y no tienen el tag biome_tinted: el juego tampoco los tiñe." },
        ` · grises sin biome_tinted: ${grey.slice(0, 6).join(", ")}${grey.length > 6 ? "…" : ""}`));
    }

    /**
     * The same cut-away the 3D view builds, drawn with the real sprites in the game's own projection: the cave's floor
     * of its rock, its pillars, what is left of the roof, and its decoration where it grew. Built from one scene so
     * the two views cannot disagree about what this biome looks like.
     */
    #drawCaveSample(g, W, H, r) {
      const wallId = Scene.short(r.materials?.wall) || "stone";
      const wall = this.#tileInfo(wallId);
      if (!wall) {
        g.fillStyle = "#f0b45a"; g.font = "13px system-ui";
        g.fillText(`No encuentro el tile de la roca \u00ab${wallId}\u00bb.`, 20, 30);
        return;
      }
      const decoInfos = (r.decoration ?? []).map((d) => this.#tileInfo(d.tile));
      const need = new Set([wall, ...decoInfos].filter(Boolean).map((i) => i.sheet));
      const pending = [...need].filter((k) => !this.#sheets.has(k) || this.#sheets.get(k).value === undefined);
      if (pending.length) {
        for (const k of pending) this.#sheetCanvas(k).then(() => this.#draw());
        g.fillStyle = "#98a0aa"; g.fillText("Cargando hojas\u2026", 20, 30);
        return;
      }

      const N = this.sample.size, seed = this.sample.seed, dens = this.sample.density;
      const built = Scene.buildCaveScene(r, (id) => this.#caveTileMeta(id), { size: N, seed, density: dens });
      const sc = built.scene;

      const S = wall.tw, E = Aura.blockEngine, BH = E.BLOCK_HEIGHT;
      const o = E.project([0, 0, 0], S, BH), px = E.project([1, 0, 0], S, BH), py = E.project([0, 1, 0], S, BH), pz = E.project([0, 0, BH], S, BH);
      const at = (i, j, l) => [i * (px[0] - o[0]) + j * (py[0] - o[0]) + l * (pz[0] - o[0]), i * (px[1] - o[1]) + j * (py[1] - o[1]) + l * (pz[1] - o[1])];

      // Only what can be seen: a cell with solid rock on every side it could be looked at from is never drawn, which
      // takes a block of N² × 22 cells down to its shell and keeps this as quick as the surface sample.
      const solid = (x, y, z) => sc.at(x, y, z) !== 0;
      const pieces = [];
      for (let y = 0; y < sc.height; y++) {
        for (let z = 0; z < sc.size; z++) {
          for (let x = 0; x < sc.size; x++) {
            const p = sc.at(x, y, z);
            if (!p) continue;
            if (solid(x, y + 1, z) && solid(x + 1, y, z) && solid(x, y, z + 1) && x > 0 && z > 0) continue;
            const id = sc.palette[p].id;
            const info = this.#tileInfo(id);
            if (!info) continue;
            const coord = info.coord ?? info.parts?.[0]?.coord;
            if (coord) pieces.push({ info, coord, i: x, j: z, l: y, sub: sc.palette[p].kind === Scene.KIND.plant ? 1 : 0 });
          }
        }
      }
      if (!pieces.length) { g.fillStyle = "#98a0aa"; g.fillText("Nada que dibujar.", 20, 30); return; }

      pieces.sort((a, b) => a.i - a.j - (b.i - b.j) || a.l - b.l || a.sub - b.sub);
      const pos = pieces.map((p) => at(p.i, p.j, p.l));
      const minX = Math.min(...pos.map((p) => p[0])), minY = Math.min(...pos.map((p) => p[1]));
      const maxX = Math.max(...pos.map((p) => p[0])) + S, maxY = Math.max(...pos.map((p) => p[1])) + S;
      const canvas = new OffscreenCanvas(Math.ceil(maxX - minX), Math.ceil(maxY - minY));
      const sg = canvas.getContext("2d");
      pieces.forEach((p, k) => {
        const img = this.#sprite(p.info, p.coord, null);
        if (img) sg.drawImage(img, Math.round(pos[k][0] - minX), Math.round(pos[k][1] - minY));
      });

      // Underground: no sky, just the dark the lighting would leave.
      const grad = g.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, "#15181f");
      grad.addColorStop(1, "#0a0c10");
      g.fillStyle = grad;
      g.fillRect(0, 0, W, H);
      const zRaw = Math.min((W - 40) / canvas.width, (H - 50) / canvas.height);
      const z = zRaw >= 1 ? Math.floor(zRaw * 2) / 2 : zRaw;
      g.imageSmoothingEnabled = zRaw < 1;
      g.drawImage(canvas, Math.round((W - canvas.width * z) / 2), Math.round((H - 26 - canvas.height * z) / 2), canvas.width * z, canvas.height * z);

      const placed = [...built.counts.entries()].map(([id, n]) => `${id} \u00d7${n}`).join(", ");
      this.legend.append(h("span", { class: "faint" },
        `${N}\u00d7${N} \u00b7 roca ${wallId} \u00b7 ${built.hollow} casillas de hueco \u00b7 ${placed || "nada crece aqu\u00ed"}`));
      if (built.missing.size)
        this.legend.append(h("span", { class: "bad-text" }, ` \u00b7 no existen: ${[...built.missing].join(", ")}`));
    }

    /** The water block: the project's "water" tile when it has one, else a see-through blue cube top. */
    #waterSprite(info, S) {
      const key = "__water|" + S + "|" + (info ? info.sheet + info.coord : "");
      let c = this.#spriteCache.get(key);
      if (c) return c;
      if (info?.coord) {
        const src = this.#sprite(info, info.coord, null);
        c = new OffscreenCanvas(S, S);
        const cg = c.getContext("2d");
        cg.globalAlpha = 0.75;
        if (src) cg.drawImage(src, 0, 0);
      } else {
        c = new OffscreenCanvas(S, S);
        const cg = c.getContext("2d");
        // The top diamond, a little under the block's top: the water's surface.
        const d = S / 16;
        cg.fillStyle = "rgba(52, 118, 196, 0.62)";
        cg.beginPath(); cg.moveTo(S / 2, d); cg.lineTo(S, S / 4 + d); cg.lineTo(S / 2, S / 2 + d); cg.lineTo(0, S / 4 + d); cg.closePath(); cg.fill();
        cg.strokeStyle = "rgba(170, 215, 255, 0.35)";
        cg.beginPath(); cg.moveTo(0, S / 4 + d); cg.lineTo(S / 2, d); cg.lineTo(S, S / 4 + d); cg.stroke();
      }
      this.#spriteCache.set(key, c);
      return c;
    }

    /** Most of the opaque pixels without colour: art made for biome_tinted. */
    #looksGrey(info) {
      const coord = info.coord ?? info.parts[0]?.coord;
      const img = coord && this.#sprite(info, coord, null);
      if (!img) return false;
      const a = Tint.analyze(img.getContext("2d").getImageData(0, 0, img.width, img.height).data);
      return a.total > 20 && a.full / a.total > 0.85;
    }

    // The sheet of a tile as a canvas, decoded once.
    #sheetCanvas(key) {
      if (this.#sheets.has(key)) return this.#sheets.get(key).promise;
      const slot = { value: undefined };
      slot.promise = (async () => {
        // By its atlases.json id; failing that, a png named like the sheet ("dirt" → Dirt.png), so a sheet missing from
        // atlases.json still shows (the game would not draw it, which the message says).
        const atlas = this.project?.atlases.find((a) => T.sheetKey(a.id) === key);
        let png = atlas?.png ?? null;
        if (!png) {
          png = this.project?.filter((e) => e.lower.endsWith(".png") && e.name.toLowerCase() === key + ".png")[0] ?? null;
          slot.reason = !atlas ? `«${key}» no está en atlases.json` + (png ? " (uso " + png.path + ")" : "")
            : `no encuentro el PNG de «${key}» (${atlas.texture})`;
        }
        if (!png) return (slot.value = null);
        const img = await decodePng(await png.handle.getFile());
        const c = new OffscreenCanvas(img.w, img.h);
        c.getContext("2d").putImageData(new ImageData(img.rgba, img.w, img.h), 0, 0);
        return (slot.value = { canvas: c, img });
      })().catch((err) => { slot.reason = `no pude leer la hoja «${key}»: ${err.message}`; return (slot.value = null); });
      this.#sheets.set(key, slot);
      return slot.promise;
    }

    #spriteCache = new Map();

    #sprite(info, coord, tint) {
      const sheet = this.#sheets.get(info.sheet)?.value;
      if (!sheet) return null;
      const key = `${info.sheet}|${coord}|${tint ?? ""}`;
      let c = this.#spriteCache.get(key);
      if (c) return c;
      const { tw, th } = info, x = coord[0] * tw, y = coord[1] * th;
      c = new OffscreenCanvas(tw, th);
      const cg = c.getContext("2d");
      cg.drawImage(sheet.canvas, x, y, tw, th, 0, 0, tw, th);
      if (tint) {
        const d = cg.getImageData(0, 0, tw, th);
        cg.putImageData(new ImageData(Tint.applyTint(d.data, tint), tw, th), 0, 0);
      }
      this.#spriteCache.set(key, c);
      return c;
    }

    async #paintThumb(canvas, info) {
      await this.#sheetCanvas(info.sheet);
      const img = info.coord ? this.#sprite(info, info.coord, null) : info.parts[0] ? this.#sprite(info, info.parts[0].coord, null) : null;
      if (!img) return;
      const g = canvas.getContext("2d");
      g.imageSmoothingEnabled = false;
      g.drawImage(img, 0, 0, 32, 32);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Saving

    async save() {
      const dirty = this.docs.filter((d) => B.isDirty(d) && !d.commented);
      const held = this.docs.filter((d) => d.commented && B.isDirty(d));
      if (held.length)
        this.studio.toast(`No se guarda ${held.map((d) => d.name).join(", ")}: lleva comentarios y reescribirlo se los llevar\u00eda por delante.`,
          { kind: "warn", detail: "Qu\u00edtale los // a mano y vuelve a abrir la carpeta." });
      if (!dirty.length && !Aura.lang.dirty) return true;
      const written = dirty.map((d) => d.name);
      try {
        await this.studio.busy((async () => {
          for (const doc of dirty) {
            const text = B.serialize(doc);
            if (!doc.entry) {
              const dir = await dirAt(this.project.root, dirName(doc.path));
              const handle = await dir.getFileHandle(baseName(doc.path), { create: true });
              await writeHandle(handle, text);
              doc.entry = this.project.addFile(doc.path, handle, dir);
              doc.isNew = false;
            } else {
              await writeHandle(doc.entry.handle, text);
            }
            doc.baseline = text;
          }
          written.push(...(await Aura.lang.save()));
        })());
        this.history.markSaved();
        this.#changed();
        this.studio.toast("Guardado " + written.join(", "), { kind: "ok", detail: "El juego los carga al arrancar." });
        return true;
      } catch (err) {
        this.studio.toast("No pude guardar.", { kind: "bad", detail: err.message });
        return false;
      }
    }
  }

  // What the 3D view shows for the open sea: nothing.
  class EmptyScene {
    size = 1; height = 1; cells = new Uint16Array(1); palette = [{ id: "air", kind: 0 }];
    at() { return 0; }
  }

  async function dirAt(root, path) {
    let dir = root;
    for (const part of path.split("/").filter(Boolean)) dir = await dir.getDirectoryHandle(part, { create: true });
    return dir;
  }

  function shiftRgb([r, g, b], degrees) {
    const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), k = 1 / 3, q = Math.sqrt(k);
    const m = (i, j) => (i === j ? c + k * (1 - c) : k * (1 - c) + (((i + 1) % 3 === j) ? -1 : 1) * q * s);
    const v = [r, g, b];
    return [0, 1, 2].map((i) => Math.max(0, Math.min(255, Math.round(v[0] * m(i, 0) + v[1] * m(i, 1) + v[2] * m(i, 2)))));
  }

  Aura.biomesTool = { biomesTool };
})(window.Aura ??= {});
