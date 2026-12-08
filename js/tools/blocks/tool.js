"use strict";

// Bloques: builds tile sprites (cube, slab, stair, fence…) from face textures of an atlas or a loose texture (one per face, or in grid mode nine per face), with
// procedural ragged edges painted with the face's own texture, hairs, the face light of the Blender materials, ambient
// occlusion, depth and a grayscale pass, rendered with the game's camera — and every variant the tile's "art" map needs
// (states × front / back) in one go. The heavy parts are engine.js / shapes.js / hair.js; this file is the panel, the
// picker, the previews and saving.
(function (Aura) {
  const { h } = Aura.dom;
  const { section, slider, select, checkbox, segmented, numberPair, detailSwitch, colorPicker } = Aura.controls;
  const { decodePng, encodePng } = Aura.png;
  const { downloadBlob, stripExt } = Aura.fs;
  const { prefs } = Aura.storage;
  const { listSheets } = Aura.sheetFiles;
  const Cells = Aura.sheetCells;
  const E = Aura.blockEngine;
  const Sh = Aura.blockShapes;
  const Tint = Aura.tint;
  const TP = Aura.tintPanel;
  const { ContextView } = Aura.contextView;

  const SLOTS = [["top", "Arriba", "#5fd3b0"], ["left", "Izquierda", "#7fb2ff"], ["right", "Derecha", "#e27bd8"]];
  const RIM_COLOUR = "#f2a65a";
  const VIEWS = [["color", "Color"], ["tinted", "Bioma"], ["normal", "Normales"], ["depth", "Profundidad"], ["ao", "AO"], ["gray", "Grises"]];
  const MAPS = [["color", ""], ["normal", "_n"], ["depth", "_depth"], ["ao", "_ao"], ["gray", "_gray"]];
  const PREFS_KEY = "blocks:settings";

  // Each visible face has its own texture («normal» mode) and, for the «cuadrícula» mode, nine cells in reading order
  // (row 0 = top of the face): null = the cell shows the face's own texture, else { key, cx, cy, rot, flip }.
  const emptyCells = () => Array(9).fill(null);
  const emptySlots = () => ({
    top: { key: null, cx: 0, cy: 0, rot: 0, flip: false, cells: emptyCells() },
    left: { key: null, cx: 0, cy: 0, rot: 0, flip: false, cells: emptyCells() },
    right: { key: null, cx: 0, cy: 0, rot: 0, flip: false, cells: emptyCells() },
    // The dark part of the top face in the edge set (see «Set de bordes»); without one the top texture, darker, stands in.
    rim: { key: null, cx: 0, cy: 0, rot: 0, flip: false },
    ore: { key: null, cx: 0, cy: 0, rot: 0, flip: false },   // the mineral's texture (optional)
  });

  // Mineral presets: they only set the mineral's look; the stone is the face textures or the base colours.
  const ORE_PRESETS = [
    ["coal", "Carbón", { style: "NUGGETS", amount: 0.3, size: 0.07, color: "#1a1a1c", tip: "#45454b", shine: 0.3 }],
    ["copper", "Cobre", { style: "SPECKS", amount: 0.3, size: 0.06, color: "#b05a1c", tip: "#f7b36b", shine: 0.6 }],
    ["iron", "Hierro", { style: "NUGGETS", amount: 0.28, size: 0.07, color: "#bb8a68", tip: "#efcfb5", shine: 0.55 }],
    ["gold", "Oro", { style: "SPECKS", amount: 0.25, size: 0.05, color: "#dbaa1c", tip: "#fff3a0", shine: 0.75 }],
    ["tin", "Estaño", { style: "SPECKS", amount: 0.3, size: 0.06, color: "#a9adb3", tip: "#e9edf1", shine: 0.55 }],
    ["silver", "Plata", { style: "NUGGETS", amount: 0.25, size: 0.06, color: "#cdd2db", tip: "#ffffff", shine: 0.7 }],
    ["quartz", "Cuarzo", { style: "VEINS", amount: 0.4, size: 0.15, color: "#e4e1de", tip: "#ffffff", shine: 0.5 }],
    ["diamond", "Diamante", { style: "SPECKS", amount: 0.18, size: 0.05, color: "#3fc6cf", tip: "#d8fbff", shine: 0.8 }],
    ["emerald", "Esmeralda", { style: "SPECKS", amount: 0.15, size: 0.05, color: "#1ea64a", tip: "#9ff5b5", shine: 0.8 }],
    ["lapis", "Lapislázuli", { style: "NUGGETS", amount: 0.25, size: 0.06, color: "#1d3c9e", tip: "#5f86e8", shine: 0.5 }],
  ];
  const BASE_PRESETS = [
    ["stone", "Piedra", { color: "#5d5d5a", color2: "#8a8984" }],
    ["deep", "Roca profunda", { color: "#2c2c31", color2: "#4b4b52" }],
    ["sandstone", "Arenisca", { color: "#a8875a", color2: "#d8c08f" }],
    ["granite", "Granito", { color: "#7a5548", color2: "#a98073" }],
    ["basalt", "Basalto", { color: "#262628", color2: "#3d3d42" }],
  ];

  const PIECE_DEFAULTS = {
    shape: "cube",
    params: { ...Sh.PARAM_DEFAULTS },
    states: { default: true, inverted: true, vertical: true, horizontal: true },
    back: true,
    combos: false,
    frontSide: "left",
    rot3d: { x: 0, y: 0, z: 0 },
    holes: [],  // [{ x,y,z,w,h,d, solid }] en dieciseisavos; solid: box|sphere|cylinder
    extras: [], // piezas extra sumadas o restadas a la forma: ver Sh.extraBoxes
  };
  const mergePiece = ({ iso, ...p } = {}) => ({
    ...PIECE_DEFAULTS, ...p,
    params: { ...PIECE_DEFAULTS.params, ...(p.params || {}) },
    states: { ...PIECE_DEFAULTS.states, ...(p.states || {}) },
    rot3d: { ...PIECE_DEFAULTS.rot3d, ...(p.rot3d || {}) },
    holes: Array.isArray(p.holes) ? p.holes.map((h) => ({
      cx: h.cx ?? ((h.x ?? 4) + (h.w ?? h.sx ?? 8) / 2),
      cy: h.cy ?? ((h.y ?? 4) + (h.h ?? h.sy ?? 8) / 2),
      cz: h.cz ?? ((h.z ?? 4) + (h.d ?? h.sz ?? 8) / 2),
      sx: h.sx ?? h.w ?? 8,
      sy: h.sy ?? h.h ?? 8,
      sz: h.sz ?? h.d ?? 8,
      rx: h.rx || 0, ry: h.ry || 0, rz: h.rz || 0,
      solid: h.solid || "box",
    })) : [],
    extras: Array.isArray(p.extras) ? p.extras.map(newExtra) : [],
  });

  /** An extra piece with every key filled in (old saves and new pieces alike). */
  function newExtra(e = {}) {
    return {
      shape: Sh.SHAPES[e.shape] && !Sh.SHAPES[e.shape].connects ? e.shape : "small",
      mode: e.mode === "subtract" ? "subtract" : "add",
      params: { ...(e.params || {}) },
      sx: e.sx ?? 1, sy: e.sy ?? 1, sz: e.sz ?? 1,
      x: e.x ?? 0, y: e.y ?? 0, z: e.z ?? 0,
      turn: (e.turn | 0) & 3, mirror: !!e.mirror,
    };
  }

  // Size sliders of each shape: [key, label, min, max, title]. The older shapes list theirs here; newer ones declare
  // "params" in shapes.js. Used by the main shape and by every extra piece.
  function shapeParamDefs(shape) {
    const def = Sh.SHAPES[shape] ?? Sh.SHAPES.cube;
    const out = [];
    if (shape === "layer") out.push(["layer", "Altura", 1, 15, "Altura de la capa en dieciseisavos (4 = un cuarto)"]);
    if (shape === "small") out.push(["small", "Ancho", 2, 16, ""], ["smallHeight", "Alto", 1, 16, ""]);
    if (shape === "pillar") out.push(["pillar", "Grosor", 1, 16, "Grosor del pilar; con escala 3D puede ocupar todo el bloque"]);
    if (["panel", "slopePanel", "diagonalWall", "semicircle", "frame", "frameRound"].includes(shape)) out.push(["panel", "Grosor", 1, 8, ""]);
    if (["sphere", "hemisphere", "cylinder", "semicircle", "arch", "frameRound", "tube"].includes(shape)) out.push(["radius", "Radio", 2, 8, "Radio en dieciseisavos del bloque"]);
    if (["frame", "frameRound", "arch", "tube"].includes(shape)) out.push(["frameThick", "Grosor marco", 1, 6, "Grosor del marco, pilares o pared del tubo"]);
    if (shape === "arch") {
      out.push(["archHeight", "Altura pilares", 1, 14, "Altura de las columnas del arco en dieciseisavos"],
        ["archDepth", "Profundidad", 2, 16, "Cuánto avanza el arco en profundidad (Z)"]);
    }
    for (const entry of def.params ?? []) out.push(entry);
    return out;
  }

  // Option keys each panel section owns, for its own reset button.
  const SECTION_KEYS = {
    mask: ["mask", "autoFit", "chips", "seed"],
    cover: ["cover"],
    hair: ["hair"],
    light: ["shading", "shade", "ao", "aoDistance", "aoStrength", "aoSteps", "aoSamples"],
    pixel: ["edgeLight", "outline", "cleanup", "grayFromTexture"],
  };

  const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
  const hexToRgb = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    const v = m ? parseInt(m[1], 16) : 0x808080;
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  };
  function mulberry(a) {
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function blocksTool() {
    return new BlocksTool();
  }

  class BlocksTool {
    id = "blocks";
    title = "Bloques";
    project = null;
    sheets = [];
    images = new Map();      // source key -> { key, name, w, h, rgba, sheet }
    slots = emptySlots();
    activeSlot = "all";            // "all" | "top" | "left" | "right" | "ore" (normal mode); "grid" | "ore" (grid mode)
    gridSel = { face: "top", cell: 4 };   // the cell a click on the sheet fills in grid mode
    gridScope = "face";            // what a click on the sheet fills in grid mode: "cell" | "face" (3 × 3) | "all" (three faces)
    view = "color";
    result = null;
    variantList = [];
    variantResults = new Map();   // variant id -> render result
    previewId = null;
    previewFacing = "auto";
    #pending = 0;

    // ---------------------------------------------------------------------------------------------------------------
    // Setup

    mount(host, studio) {
      this.studio = studio;
      const saved = prefs.get(PREFS_KEY, null);
      this.o = E.merge(saved?.o ?? {});
      this.piece = mergePiece(saved?.piece);
      this.cellSize = saved?.cellSize ?? 64;
      this.exportScale = saved?.exportScale ?? 4;
      this.tint = Tint.merge(saved?.tint);
      this.biomes = [Tint.DEFAULT_TINT];
      this.#loadBiomes();
      host.appendChild(this.#buildLayout());
      this.#syncMode();
      this.ctx = new ContextView(this.viewEl, { biomes: this.biomes });
      this.#showContext(this.contextChk.get());
      new ResizeObserver(() => { this.#drawPicker(); this.#drawPreview(); }).observe(this.root);
      this.#renderList();
      this.#schedule();
    }

    activate() { this.#drawPicker(); this.#drawPreview(); }
    deactivate() {}
    isDirty() { return false; }

    onProject(project) {
      this.project = project;
      this.sheets = listSheets(project);
      this.#renderList();
      this.#fillTargets();
      this.#loadBiomes();
    }

    async #loadBiomes() {
      this.biomes = await Tint.listBiomes(this.project);
      this.ctx?.setBiomes(this.biomes);
      if (this.panelScroll) this.#rebuildPanel();
    }

    #save() {
      prefs.set(PREFS_KEY, { o: this.o, piece: this.piece, cellSize: this.cellSize, exportScale: this.exportScale, tint: this.tint });
    }

    /** Snapshot de opciones para guardar en la capa del Composer. */
    getRecipe() {
      return {
        kind: "blocks",
        o: structuredClone(this.o),
        piece: structuredClone(this.piece),
        cellSize: this.cellSize,
        exportScale: this.exportScale,
        tint: structuredClone(this.tint),
      };
    }

    /** Carga una receta (desde Composer). */
    loadRecipe(recipe) {
      // Only what this generator makes: a plant, or a piece of furniture from when that lived here, is not a block.
      if (!recipe || (recipe.kind && recipe.kind !== "blocks")) return;


      try {
        this.o = E.merge(recipe.o || {});
        this.piece = mergePiece(recipe.piece || {});
        if (recipe.cellSize != null) this.cellSize = recipe.cellSize;
        if (recipe.exportScale != null) this.exportScale = recipe.exportScale;
        if (recipe.tint) this.tint = Tint.merge(recipe.tint);
        this.#save();
        if (this.modeSeg) this.#syncMode();
        this.#rebuildPanel?.();
        this.#schedule?.();
      } catch (err) {
        console.warn("loadRecipe blocks", err);
      }
    }

    clearEditTarget() { this.editTarget = null; }

    setEditTarget(target) { this.editTarget = target || null; }


    // ---------------------------------------------------------------------------------------------------------------
    // Layout

    #buildLayout() {
      // Left: sources and the cell picker.
      this.fileInput = h("input", { type: "file", accept: ".png,image/png", hidden: true, onchange: (e) => this.#openLoose(e.target.files) });
      this.filterInput = h("input", { type: "search", placeholder: "Filtrar hojas…", oninput: () => this.#renderList() });
      this.listEl = h("div", { class: "bk-items scroll" });
      this.slotSeg = segmented({
        label: "Cara a asignar", value: "all",
        options: [["all", "Todas"], ["top", "Arriba"], ["left", "Izq."], ["right", "Der."], ["ore", "Mineral"], ["rim", "Borde"]],
        onChange: (v) => { this.activeSlot = v; this.#updateSlotControls(); },
      });
      this.cellInput = h("input", { type: "number", min: 0, max: 1024, value: this.cellSize, title: "0 = la imagen entera es una cara",
        onchange: () => { this.cellSize = Math.max(0, Number(this.cellInput.value) || 0); this.#save(); this.#drawPicker(); this.#schedule(); } });
      // One row per face, so each face's texture is turned on its own; «Cara a asignar» only decides where a click goes.
      this.faceRot = {};
      this.pickerCanvas = h("canvas", { class: "bk-picker", onclick: (e) => this.#pickCell(e) });
      this.slotInfo = h("div", { class: "bk-slotinfo" });
      this.modeSeg = segmented({
        label: "Texturas", value: this.o.grid.enabled ? "grid" : "normal",
        options: [["normal", "Normal", "Una textura por cara"],
          ["grid", "Cuadrícula 3×3", "Cada cara en 3×3, con una textura distinta en cada cuadro; se mezclan entre sí"]],
        onChange: (v) => this.#setGridMode(v === "grid"),
      });
      this.gridBox = this.#buildGridBox();
      const left = h("div", { class: "bk-list" },
        h("div", { class: "head" },
          h("div", { class: "row" }, h("button", { class: "grow", onclick: () => this.fileInput.click() }, "Abrir textura suelta…"), this.fileInput),
          this.filterInput),
        this.listEl,
        h("div", { class: "bk-pick" },
          h("div", { class: "field" }, h("label", null, "Celda (px)"), this.cellInput),
          this.modeSeg.el,
          this.slotSeg.el,
          this.gridBox,
          h("div", { class: "bk-picker-wrap scroll" }, this.pickerCanvas),
          this.slotInfo));

      // Centre: the preview, its maps and the variants.
      this.viewSeg = segmented({ label: "Vista", value: this.view, options: VIEWS, onChange: (v) => { this.view = v; this.#drawPreview(); this.#drawStrip(); } });
      this.facingSeg = segmented({
        label: "Mirar", value: this.previewFacing,
        options: [["auto", "Auto", "La orientación de la variante elegida"], ...Object.entries(Sh.FACING_LABEL)],
        onChange: (v) => { this.previewFacing = v; this.#render(false); },
      });
      this.guideChk = checkbox({ label: "Guías", value: true, onChange: () => this.#drawPreview() });
      this.contextChk = checkbox({ label: "Contexto", value: prefs.get("blocks:context", false), title: "3 × 3 en el mundo: bioma, luz del día",
        onChange: (v) => { prefs.set("blocks:context", v); this.#showContext(v); } });
      this.previewCanvas = h("canvas", { class: "bk-preview" });
      this.previewLabel = h("div", { class: "bk-preview-label" });
      this.strip = h("div", { class: "bk-strip" });
      this.varStrip = h("div", { class: "bk-strip bk-varstrip" });
      // Dos paneles abajo: vistas de mapas | orientación de caras (vertical)
      this.faceRot = {};
      this.faceOrientBar = h("div", { class: "bk-facepanel-body" },
        ...SLOTS.map(([k, t, c]) => {
          const rot = select({
            label: t, value: String(this.slots[k].rot),
            options: [["0", "0°"], ["90", "90°"], ["180", "180°"], ["270", "270°"]],
            title: "Orientación textura " + t,
            onChange: (v) => { this.slots[k].rot = Number(v); this.#schedule(); },
          });
          const flip = checkbox({
            label: "Espejo", value: this.slots[k].flip,
            title: "Espejo " + t,
            onChange: (v) => { this.slots[k].flip = v; this.#schedule(); },
          });
          this.faceRot[k] = { rot, flip };
          return h("div", { class: "bk-face-row", style: { borderLeftColor: c } },
            rot.el, flip.el);
        }));

      const mapsPanel = h("div", { class: "bk-bottom-panel bk-maps-panel" },
        h("div", { class: "bk-bottom-panel-title" }, "Vistas"),
        this.strip,
        this.varStrip);

      const facesPanel = h("div", { class: "bk-bottom-panel bk-faces-panel" },
        h("div", { class: "bk-bottom-panel-title" }, "Orientación de caras"),
        this.faceOrientBar);

      const stage = h("div", { class: "bk-stage" },
        h("div", { class: "bk-toolbar" },
          this.viewSeg.el,
          this.facingSeg.el,
          h("span", { class: "grow" }),
          this.contextChk.el,
          this.guideChk.el),
        this.viewEl = h("div", { class: "bk-view" }, this.previewCanvas, this.previewLabel),
        h("div", { class: "bk-bottom-split" },
          mapsPanel,
          facesPanel));

      this.root = h("div", { class: "bk" }, left, stage, this.#buildPanel());
      return this.root;
    }

    // Controls bound to an option path ("shade.left", "hair.edges.corner"): every change re-renders and is remembered.
    #get(path) { return path.split(".").reduce((o, k) => o[k], this.o); }
    #set(path, v) {
      const keys = path.split(".");
      const last = keys.pop();
      keys.reduce((o, k) => o[k], this.o)[last] = v;
      this.#save();
      this.#schedule();
    }
    #slider(label, path, min, max, step, title = "") {
      const def = path.split(".").reduce((o, k) => o[k], E.DEFAULTS);
      return slider({ label, min, max, step, value: this.#get(path), defaultValue: def, title,
        onInput: (v) => this.#set(path, v) }).el;
    }
    #check(label, path, title = "") {
      return checkbox({ label, value: this.#get(path), title, onChange: (v) => this.#set(path, v) }).el;
    }
    #choice(label, path, options, rebuild = false) {
      return h("div", { class: "field" }, h("label", null, label),
        segmented({ label, value: this.#get(path), options, onChange: (v) => { this.#set(path, v); if (rebuild) this.#rebuildPanel(); } }).el);
    }

    // Piece controls: same idea, bound to this.piece.
    #setPiece(fn, rebuild = false) {
      fn(this.piece);
      this.#save();
      if (rebuild) this.#rebuildPanel();
      this.#schedule();
    }
    #pieceSlider(label, key, min, max, title = "", step = 1) {
      const unit = (key === "scale" || key.startsWith("scale")) ? "×" : "/16";
      return slider({ label, min, max, step, value: this.piece.params[key] ?? Sh.PARAM_DEFAULTS[key], defaultValue: Sh.PARAM_DEFAULTS[key], unit, title,
        onInput: (v) => this.#setPiece((p) => { p.params[key] = v; }) }).el;
    }
    #pieceCheck(label, get, put, title = "") {
      return checkbox({ label, value: get(), title, onChange: (v) => this.#setPiece(() => put(v)) }).el;
    }

    /** Rotación 3D: the whole tile turned like a model in a 3D editor (the engine turns the camera rays, so masks, hairs,
     *  AO and textures turn with it). Per-face texture orientation is a separate thing: «Orientación de cada cara». */
    #rot3dControls() {
      const axis = (key, label, title) => slider({ label, min: -180, max: 180, step: 1, value: this.piece.rot3d[key] ?? 0, defaultValue: 0,
        unit: "°", title, onInput: (v) => this.#setPiece((p) => { p.rot3d = { ...p.rot3d, [key]: v }; }) }).el;
      return h("div", { class: "bk-iso" },
        h("div", { class: "at-sub" }, "Rotación 3D ", h("span", { class: "faint" }, "(todo el tile, en sus ejes isométricos)")),
        axis("x", "X", "Gira alrededor del eje hacia el que mira la cara derecha"),
        axis("y", "Y", "Gira alrededor del eje vertical"),
        axis("z", "Z", "Gira alrededor del eje hacia el que mira la cara izquierda"));
    }

    #scale3dControls() {
      const p = this.piece.params || (this.piece.params = {});
      const axis = (key, label, title) => slider({
        label, min: 0.1, max: 1.25, step: 0.05,
        value: p[key] ?? 1, defaultValue: 1, unit: "×", title,
        onInput: (v) => this.#setPiece((pc) => { pc.params = { ...pc.params, [key]: v }; }),
      }).el;
      return h("div", { class: "bk-iso" },
        h("div", { class: "at-sub" }, "Escala 3D ", h("span", { class: "faint" }, "(por eje y general; puede llegar al borde del bloque)")),
        axis("scale", "General", "Escala uniforme multiplicada por X/Y/Z"),
        axis("scaleX", "X", "Ancho en el eje X del bloque"),
        axis("scaleY", "Y", "Alto vertical"),
        axis("scaleZ", "Z", "Profundidad en Z"));
    }



    /** Where the main shape sits in its cell: moved in sixteenths, mirrored, and the button that bakes everything
     *  (shape, scale, position, extra pieces) into editable boxes. */
    #placeControls() {
      const move = (key, label, title) => this.#pieceSlider(label, key, -16, 16, title, 0.5);
      const bake = h("button", { type: "button", title: "Convierte la forma, su escala, posición y piezas extra en cajas que puedes editar a mano",
        onclick: () => {
          const text = Sh.boxesToCustom(Sh.composeBoxes(this.piece));
          this.#resetPreview();
          this.#setPiece((p) => {
            p.shape = "custom";
            p.params = { ...p.params, custom: text, scale: 1, scaleX: 1, scaleY: 1, scaleZ: 1, offX: 0, offY: 0, offZ: 0, mirrorX: false };
            p.extras = [];
          }, true);
          this.studio.toast("Forma pasada a cajas: edítalas en «Personalizada».", { kind: "ok" });
        } }, "Pasar a cajas editables");
      return h("div", { class: "bk-iso" },
        h("div", { class: "at-sub" }, "Posición ", h("span", { class: "faint" }, "(dieciseisavos; lo que sale de la celda se recorta)")),
        move("offX", "X", "Mueve la forma a la derecha (+) o a la izquierda (−)"),
        move("offY", "Y", "Sube (+) o baja (−) la forma"),
        move("offZ", "Z", "Mueve la forma hacia atrás (+) o hacia delante (−)"),
        this.#pieceCheck("Espejo izquierda ↔ derecha", () => !!this.piece.params.mirrorX, (v) => { this.piece.params.mirrorX = v; },
          "Para formas que no son simétricas: esquina, alero, escalera…"),
        bake);
    }

    /** Extra pieces: more shapes joined to the main one (a cube with a slab on top, a pillar with a sphere) or carved
     *  out of it (a ramp-shaped notch, a round hollow). Each has its own size, position, turn and mirror. */
    #extrasSection() {
      const extras = this.piece.extras || (this.piece.extras = []);
      const rebuild = (fn) => { fn(); this.#save(); this.#schedule(); this.#rebuildPanel(); };
      const live = (fn) => { fn(); this.#save(); this.#schedule(); };
      const kids = [
        h("p", { class: "note" }, "Combina formas en un solo bloque: ", h("b", null, "Sumar"), " la une a la principal, ",
          h("b", null, "Restar"), " la talla dentro. Rampas, cilindros y esferas conservan sus superficies lisas."),
        h("div", { class: "row" },
          h("button", { type: "button", class: "primary", onclick: () => rebuild(() => extras.push(newExtra())) }, "+ Pieza"),
          h("button", { type: "button", title: "Añade una copia de la forma principal para combinarla consigo misma",
            onclick: () => rebuild(() => extras.push(newExtra({ shape: this.piece.shape === "custom" ? "small" : this.piece.shape, params: { ...this.piece.params } }))) }, "+ Copia de la principal")),
      ];
      extras.forEach((e, i) => {
        const slide = (label, get, put, min, max, step, title = "", unit = "/16") => slider({
          label, min, max, step, value: get(), unit, title, onInput: (v) => live(() => put(Number(v))) }).el;
        const params = shapeParamDefs(e.shape).map(([key, label, min, max, title]) =>
          slide(label, () => e.params[key] ?? Sh.PARAM_DEFAULTS[key], (v) => { e.params[key] = v; }, min, max, 1, title));
        kids.push(h("div", { class: "bk-hole" },
          h("div", { class: "bk-hole-head" },
            h("b", null, "Pieza " + (i + 1)),
            select({ label: "", value: e.shape, options: Sh.extraShapes(), onChange: (v) => rebuild(() => { e.shape = v; }) }).el,
            select({ label: "", value: e.mode, options: [["add", "Sumar"], ["subtract", "Restar"]], onChange: (v) => live(() => { e.mode = v; }) }).el,
            h("button", { type: "button", title: "Duplicar pieza", onclick: () => rebuild(() => extras.splice(i + 1, 0, newExtra(structuredClone(e)))) }, "⧉"),
            h("button", { type: "button", title: "Quitar pieza", onclick: () => rebuild(() => extras.splice(i, 1)) }, "×")),
          ...params,
          h("div", { class: "bk-hole-sub" }, "Posición"),
          slide("X", () => e.x, (v) => { e.x = v; }, -16, 16, 0.5),
          slide("Y", () => e.y, (v) => { e.y = v; }, -16, 16, 0.5),
          slide("Z", () => e.z, (v) => { e.z = v; }, -16, 16, 0.5),
          h("div", { class: "bk-hole-sub" }, "Escala"),
          slide("X", () => e.sx, (v) => { e.sx = v; }, 0.1, 1.25, 0.05, "", "×"),
          slide("Y", () => e.sy, (v) => { e.sy = v; }, 0.1, 1.25, 0.05, "", "×"),
          slide("Z", () => e.sz, (v) => { e.sz = v; }, 0.1, 1.25, 0.05, "", "×"),
          select({ label: "Girar", value: String(e.turn), options: [["0", "0°"], ["1", "90°"], ["2", "180°"], ["3", "270°"]],
            onChange: (v) => live(() => { e.turn = Number(v); }) }).el,
          checkbox({ label: "Espejo izquierda ↔ derecha", value: e.mirror, onChange: (v) => live(() => { e.mirror = v; }) }).el));
      });
      return section({ id: "bk-extras", title: "Piezas extra", extra: extras.length ? h("span", { class: "faint" }, String(extras.length)) : null }, ...kids);
    }

    #holesSection() {
      const holes = this.piece.holes || (this.piece.holes = []);
      const set = (fn) => { fn(); this.#save(); this.#schedule(); this.#rebuildPanel(); };
      const kids = [
        h("p", { class: "note" },
          "Boolean 3D: un volumen que atraviesa el bloque (como en Blender). ",
          "Muévelo, estíralo y rótalo; el interior se ve en 3D."),
        h("button", {
          type: "button", class: "primary",
          onclick: () => set(() => {
            holes.push({ cx: 8, cy: 8, cz: 8, sx: 8, sy: 8, sz: 8, rx: 0, ry: 0, rz: 0, solid: "box" });
          }),
        }, "+ Agujero"),
      ];
      holes.forEach((hole, i) => {
        const slide = (key, label, min, max, step = 1) => slider({
          label, min, max, step,
          value: hole[key] ?? min,
          onChange: (v) => {
            hole[key] = Number(v);
            this.#save();
            this.#schedule();
          },
        }).el;
        kids.push(h("div", { class: "bk-hole" },
          h("div", { class: "bk-hole-head" },
            h("b", null, "Agujero " + (i + 1)),
            select({
              label: "", value: hole.solid || "box",
              options: [["box", "Caja"], ["sphere", "Esfera"], ["cylinder", "Cilindro"]],
              onChange: (v) => { hole.solid = v; this.#save(); this.#schedule(); },
            }).el,
            h("button", {
              type: "button", title: "Quitar agujero",
              onclick: () => set(() => { holes.splice(i, 1); }),
            }, "×")),
          h("div", { class: "bk-hole-sub" }, "Posición (centro)"),
          slide("cx", "X", 0, 16, 0.5),
          slide("cy", "Y", 0, 16, 0.5),
          slide("cz", "Z", 0, 16, 0.5),
          h("div", { class: "bk-hole-sub" }, "Tamaño"),
          slide("sx", "Ancho X", 1, 16, 0.5),
          slide("sy", "Alto Y", 1, 16, 0.5),
          slide("sz", "Largo Z", 1, 16, 0.5),
          h("div", { class: "bk-hole-sub" }, "Rotación"),
          slide("rx", "Rot X", -180, 180, 5),
          slide("ry", "Rot Y", -180, 180, 5),
          slide("rz", "Rot Z", -180, 180, 5),
        ));
      });
      return section({ id: "bk-holes", title: "Agujeros (boolean)" }, ...kids);
    }


    #colorField(label, path, title = "") {
      const cp = colorPicker({
        label, value: this.#get(path) || "#FFFFFF", title,
        onInput: (v) => this.#set(path, v),
        onChange: (v) => this.#set(path, v),
      });
      return cp.el;
    }

    /** Piedra y mineral: what the stone is made of (atlas textures or two colours) and the mineral in it, from a colour or
     *  from its own texture («Mineral» in «Cara a asignar»). */
    #stoneSection() {
      const b = this.o.base, ore = this.o.ore;
      const items = [
        this.#choice("Piedra", "base.mode", [["texture", "Texturas"], ["color", "Colores"]], true),
      ];
      if (b.mode === "color") {
        items.push(
          select({ label: "Tipo", value: "", options: [["", "Elegir…"], ...BASE_PRESETS.map(([k, t]) => [k, t])],
            onChange: (v) => {
              const pr = BASE_PRESETS.find(([k]) => k === v);
              if (!pr) return;
              Object.assign(this.o.base, pr[2]);
              this.#save(); this.#rebuildPanel(); this.#schedule();
            } }).el,
          this.#colorField("Color oscuro", "base.color"), this.#colorField("Color claro", "base.color2"),
          this.#slider("Grano", "base.grain", 0, 1, 0.01, "0 = manchas suaves; 1 = ruido pixel a pixel"),
          this.#slider("Semilla", "base.seed", 1, 99, 1));
      } else {
        items.push(h("p", { class: "note" }, "Las texturas de cada cara se eligen a la izquierda (Arriba / Izquierda / Derecha)."));
      }
      items.push(h("div", { class: "bk-sep" }),
        checkbox({ label: "Mineral (mena)", value: ore.enabled, onChange: (v) => { this.o.ore.enabled = v; this.#save(); this.#rebuildPanel(); this.#schedule(); } }).el);
      if (ore.enabled) {
        items.push(
          select({ label: "Preset", value: "", options: [["", "Elegir…"], ...ORE_PRESETS.map(([k, t]) => [k, t])],
            onChange: (v) => {
              const pr = ORE_PRESETS.find(([k]) => k === v);
              if (!pr) return;
              Object.assign(this.o.ore, pr[2], { mode: "pattern", fill: "color" });
              this.#save(); this.#rebuildPanel(); this.#schedule();
            } }).el,
          h("div", { class: "field" }, h("label", null, "Dibujo"),
            segmented({ value: ore.mode, options: [["pattern", "Patrón"], ["overlay", "Textura encima"]],
              onChange: (v) => { this.o.ore.mode = v; this.#save(); this.#rebuildPanel(); this.#schedule(); } }).el));
        if (ore.mode === "overlay") {
          items.push(h("p", { class: "note" }, "Elige «Mineral» en «Cara a asignar» y haz clic en la celda con el mineral: se pinta donde esa textura no es transparente."));
        } else {
          items.push(
            this.#choice("Relleno", "ore.fill", [["color", "Color"], ["texture", "Textura del mineral"]], true),
            this.#choice("Forma", "ore.style", [["SPECKS", "Motas"], ["NUGGETS", "Pepitas"], ["VEINS", "Vetas"]]),
            this.#slider("Cantidad", "ore.amount", 0, 1, 0.01),
            this.#slider("Tamaño", "ore.size", 0.03, 0.5, 0.005, "En bloques: lo grande de cada mota o lo ancho que ondula la veta"),
            this.#colorField("Color", "ore.color"), this.#colorField("Color brillo", "ore.tip"),
            this.#slider("Brillo", "ore.shine", 0, 1, 0.01, "Cuánto llega el color de brillo al centro de cada mota o veta"),
            this.#slider("Semilla", "ore.seed", 1, 99, 1));
          if (ore.fill === "texture") items.push(h("p", { class: "note" }, "Elige «Mineral» en «Cara a asignar» y haz clic en su celda: el patrón se rellena con esa textura."));
        }
      }
      return section({ id: "bk-stone", title: "Piedra y mineral",
        extra: this.#sectionReset(() => { this.o.ore = { ...E.ORE_DEFAULTS }; this.o.base = { ...E.BASE_DEFAULTS }; this.#save(); this.#rebuildPanel(); this.#schedule(); }) },
        ...items);
    }

    /** The small ↺ in a section header: puts only that section back to its defaults. */
    #sectionReset(run) {
      return h("span", { class: "bk-reset", role: "button", tabindex: 0, title: "Restablecer esta sección",
        onclick: (e) => { e.stopPropagation(); run(); },
        onkeydown: (e) => { if (e.key === "Enter") { e.stopPropagation(); e.preventDefault(); run(); } } }, "↺");
    }
    #resetKeys(keys) {
      const d = E.merge({});
      for (const k of keys) this.o[k] = structuredClone(d[k]);
      this.#save();
      this.#rebuildPanel();
      this.#schedule();
    }

    #buildPanel() {
      const def = Sh.SHAPES[this.piece.shape] ?? Sh.SHAPES.cube;

      // Shape: which piece and its sizes.
      // Las formas no caben en un desplegable: se busca por nombre y se eligen en rejilla, agrupadas.
      const SHAPE_GROUP = {
        cube: "Básicas", slab: "Básicas", layer: "Básicas", small: "Básicas", quarter: "Básicas", corner: "Básicas",
        stair: "Escaleras y rampas",
        ramp: "Escaleras y rampas", rampLow: "Escaleras y rampas", rampHigh: "Escaleras y rampas",
        steps: "Escaleras y rampas",
        slopePanel: "Tejados y diagonales", diagonalWall: "Tejados y diagonales", gable: "Tejados y diagonales",
        roofEdge: "Tejados y diagonales", pyramid: "Tejados y diagonales",
        pillar: "Columnas y vigas", octagon: "Columnas y vigas", beam: "Columnas y vigas", pedestal: "Columnas y vigas",
        panel: "Paredes y cierres", fence: "Paredes y cierres", wall: "Paredes y cierres", door: "Puertas",
        trapdoor: "Puertas", ladder: "Paredes y cierres", frame: "Paredes y cierres", frameRound: "Paredes y cierres",
        doorPlanks: "Puertas", doorBraced: "Puertas", doorBarred: "Puertas", doorPanelled: "Puertas",
        gate: "Puertas",
        sphere: "Curvas", hemisphere: "Curvas", cylinder: "Curvas", semicircle: "Curvas", arch: "Curvas", tube: "Curvas",
        custom: "A mano",
      };
      const shapePicker = Aura.picker.gallery({
        items: Object.entries(Sh.SHAPES)
          .map(([k, s]) => ({ id: k, label: s.label, group: SHAPE_GROUP[k] ?? "Otras" }))
          .sort((a, b) => a.group.localeCompare(b.group)),
        value: this.piece.shape, columns: 2, placeholder: "Buscar forma…",
        onPick: (v) => { this.#resetPreview(); this.#setPiece((p) => { p.shape = v; }, true); },
      });
      const shapeSel = { el: shapePicker.el };
      const params = shapeParamDefs(this.piece.shape).map(([key, label, min, max, title]) => this.#pieceSlider(label, key, min, max, title));
      // Escala de casi todas las formas (no custom a mano).
      if (this.piece.shape !== "custom" && !def.connects) {
        params.push(this.#pieceSlider("Escala", "scale", 0.2, 1, "Tamaño de la forma dentro de la celda (1 = llena el bloque)", 0.05));
      }
      if (this.piece.shape === "custom") {
        const area = h("textarea", { rows: 6, spellcheck: false }, this.piece.params.custom);
        params.push(
          h("p", { class: "note" }, "Cajas como en el ", h("b", null, "\"collision\""), " del tile: min/max en 0..1 (o en dieciseisavos), y hacia arriba, mirando al frente. ",
            "Para inclinar: ", h("b", null, "\"cuts\""), ". Agujero: ", h("b", null, "\"hole\": true"), ". Curva: ", h("b", null, "\"solid\": \"sphere\"|\"cylinder\""), "."),
          area,
          h("button", { onclick: () => {
            try {
              Sh.parseCustom(area.value);
              this.#setPiece((p) => { p.params.custom = area.value; });
            } catch (err) {
              this.studio.toast(err.message, { kind: "warn" });
            }
          } }, "Aplicar cajas"));
      }
      const shape = section({ id: "bk-shape", title: "Forma",
        extra: this.#sectionReset(() => {
          this.piece = mergePiece();
          this.o.texMode = E.DEFAULTS.texMode;
          this.o.uvMode = E.DEFAULTS.uvMode;
          this.#resetPreview();
          this.#save(); this.#rebuildPanel(); this.#schedule();
        }) },
        shapeSel.el, ...params,
        this.#slider("Resolución", "res", 16, 64, 16, "Cubitos por lado del bloque: 32 = uno cada 2 px de un sprite de 64; 64 = uno por pixel (bordes y formas más finos)"),
        this.#rot3dControls(), this.#scale3dControls(), this.#placeControls(),
        this.#choice("Texturas", "texMode", [["auto", "Auto"], ["follow", "Giran"], ["world", "Fijas"]]),
        this.#choice("Ajuste", "uvMode", [["world", "Mundo"], ["fit", "Estirar"]]),
        h("p", { class: "note" }, h("b", null, "Auto:"), " la textura gira con la pieza en «horizontal» (troncos tumbados). La rotación 3D siempre lleva las texturas con ella. ",
          h("b", null, "Mundo:"), " el lado de una losa muestra media textura, como Minecraft; ", h("b", null, "Estirar"), " la aplasta entera."));

      const stone = this.#stoneSection();

      // Variants: which sprites the art map gets.
      const variantControls = [];
      if (def.connects) {
        variantControls.push(
          h("p", { class: "note" }, "El poste y sus cuatro brazos por separado: el juego monta la celda con los brazos que tengan a quién llegar, así que una valla nueva son cinco celdas y nunca dieciséis."),
          this.#pieceCheck("Las 16 uniones ya montadas", () => this.piece.combos, (v) => { this.piece.combos = v; },
            "Solo si quieres pegarlas a mano: el juego no las necesita"));
      } else {
        variantControls.push(h("div", { class: "bk-zones" }, def.states.map((st) =>
          this.#pieceCheck(Sh.STATE_LABEL[st], () => this.piece.states[st] ?? st === "default", (v) => { this.piece.states[st] = v; },
            { default: "", inverted: "Losa arriba / escalera boca abajo", vertical: "Losa de lado", horizontal: "Tumbado (tronco)" }[st]))));
        variantControls.push(this.#pieceCheck("Generar también «back»", () => this.piece.back, (v) => { this.piece.back = v; },
          "El juego dibuja las otras dos orientaciones espejando front y back"));
      }
      variantControls.push(select({ label: "Front mira a", value: this.piece.frontSide,
        options: [["left", "Cara izquierda (−Y)"], ["right", "Cara derecha (+X)"]],
        onChange: (v) => this.#setPiece((p) => { p.frontSide = v; }) }).el);
      const variants = section({ id: "bk-variants", title: "Variantes" }, ...variantControls);

      // Edge masks: the faces carry on past their edges in a ragged outline, painted with their own texture. Nothing is
      // read from the texture's brightness any more: the shape of the edge is procedural.
      const maskSection = section({ id: "bk-mask", title: "Bordes procedurales", extra: this.#sectionReset(() => this.#resetKeys(SECTION_KEYS.mask)) },
        this.#check("Bordes irregulares", "mask.enabled", "La textura sigue sin cortes en las lenguas que salen del borde"),
        h("p", { class: "note" }, "Atrás = las esquinas de arriba que marcaste; delante = cuelga sobre los lados; abajo = bajo los lados. ",
          "Se aplican a los bordes de cualquier forma (escalera, losa, valla…) y nunca pasan de los lados del sprite."),
        h("div", { class: "bk-zones" },
          this.#check("Atrás izq.", "mask.zones.backLeft"), this.#check("Atrás der.", "mask.zones.backRight"),
          this.#check("Delante izq.", "mask.zones.frontLeft"), this.#check("Delante der.", "mask.zones.frontRight"),
          this.#check("Abajo izq.", "mask.zones.bottomLeft"), this.#check("Abajo der.", "mask.zones.bottomRight"),
          this.#check("Lado izq.", "mask.zones.sideLeft"), this.#check("Lado der.", "mask.zones.sideRight")),
        this.#choice("Forma", "mask.style", [["spikes", "Fibras"], ["waves", "Ondas"], ["blocks", "Dientes"]]),
        this.#slider("Largo", "mask.length", 0, 10, 1, "En cubitos (con resolución 64, un cubito ≈ un pixel)"),
        this.#slider("Densidad", "mask.density", 0, 1, 0.01, "Cuánto del borde sale"),
        this.#slider("Variación", "mask.variation", 0, 1, 0.01),
        this.#slider("Ancho", "mask.width", 1, 6, 1, "Cubitos por lengua (fibras / dientes) o por onda"),
        h("div", { class: "row" }, this.#slider("Semilla bordes", "mask.seed", 1, 9999, 1),
          h("button", { onclick: () => { this.o.mask.seed = 1 + Math.floor(Math.random() * 9999); this.#save(); this.#rebuildPanel(); this.#schedule(); } }, "Otra")),
        h("div", { class: "bk-sep" }),
        this.#check("Ajustar dentro del sprite", "autoFit"),
        this.#slider("Desgaste aristas", "chips", 0, 1, 0.01),
        this.#slider("Semilla desgaste", "seed", 1, 9999, 1));

      const cover = section({ id: "bk-cover", title: "Cobertura", extra: this.#sectionReset(() => this.#resetKeys(SECTION_KEYS.cover)) },
        this.#check("La textura de arriba baja por los lados", "cover.enabled", "Nieve sobre tierra, césped sobre un acantilado…"),
        h("p", { class: "note" }, "La textura de arriba se dobla sobre el borde y baja por los lados hasta una línea irregular, sin corte con la cara de arriba. ",
          "En escaleras y losas baja desde cada borde de arriba."),
        h("div", { class: "bk-zones" }, this.#check("Lado izq.", "cover.left"), this.#check("Lado der.", "cover.right")),
        this.#slider("Baja", "cover.depth", 0, 40, 1, "Cubitos desde el borde de arriba (con resolución 64, 2 cubitos ≈ 1 px de alto)"),
        this.#slider("Irregular", "cover.ragged", 0, 30, 1, "Cuánto más baja en las partes irregulares"),
        this.#choice("Forma", "cover.style", [["waves", "Ondas"], ["spikes", "Goteo"], ["blocks", "Dientes"]]),
        this.#slider("Ancho", "cover.width", 1, 8, 1),
        this.#slider("Densidad", "cover.density", 0, 1, 0.01),
        this.#slider("Variación", "cover.variation", 0, 1, 0.01),
        this.#slider("Grosor", "cover.thickness", 0, 3, 1, "0 = pintada; 1–3 = capa que sobresale (nieve gruesa)"),
        h("div", { class: "row" }, this.#slider("Semilla", "cover.seed", 1, 9999, 1),
          h("button", { onclick: () => { this.o.cover.seed = 1 + Math.floor(Math.random() * 9999); this.#save(); this.#rebuildPanel(); this.#schedule(); } }, "Otra")));

      const hair = section({ id: "bk-hair", title: "Pelitos", extra: this.#sectionReset(() => this.#resetKeys(SECTION_KEYS.hair)) },
        this.#check("Pelitos en los bordes", "hair.enabled", "Hebras de 1 px: fibras de corteza, hierba, raíces"),
        h("p", { class: "note" }, "Usan la misma textura que la cara de la que salen, así no desentonan. Nunca pasan de los lados del sprite."),
        h("div", { class: "bk-zones" },
          this.#check("Atrás izq.", "hair.edges.backLeft"), this.#check("Atrás der.", "hair.edges.backRight"),
          this.#check("Delante arriba", "hair.edges.frontTop"), this.#check("Esquina", "hair.edges.corner"),
          this.#check("Abajo izq.", "hair.edges.bottomLeft"), this.#check("Abajo der.", "hair.edges.bottomRight")),
        this.#slider("Densidad", "hair.density", 0.05, 1.5, 0.01, "Hebras por pixel de borde"),
        this.#slider("Largo", "hair.length", 1, 16, 0.5, "En pixeles del sprite"),
        this.#slider("Variación", "hair.lengthVar", 0, 1, 0.01),
        this.#slider("Hacia fuera", "hair.lean", 0, 1, 0.01, "0 = rectas (arriba o colgando), 1 = salen de la cara"),
        this.#slider("Desorden", "hair.spread", 0, 1, 0.01),
        this.#slider("Caída", "hair.droop", 0, 2, 0.01, "Se doblan hacia abajo en la punta"),
        this.#slider("Grosor raíz", "hair.width", 1, 3, 1),
        this.#slider("Punta", "hair.tipShade", -0.8, 0.8, 0.01, "Negativo = punta más oscura, positivo = más clara"),
        h("div", { class: "row" }, this.#slider("Semilla", "hair.seed", 1, 9999, 1),
          h("button", { onclick: () => { this.o.hair.seed = 1 + Math.floor(Math.random() * 9999); this.#save(); this.#rebuildPanel(); this.#schedule(); } }, "Otra")));

      const light = section({ id: "bk-light", title: "Luz", extra: this.#sectionReset(() => this.#resetKeys(SECTION_KEYS.light)) },
        this.#check("Luz por caras (como los materiales)", "shading"),
        this.#slider("Arriba", "shade.top", 0, 1.5, 0.01),
        this.#slider("Izquierda", "shade.left", 0, 1.5, 0.01),
        this.#slider("Derecha", "shade.right", 0, 1.5, 0.01),
        this.#check("Oclusión ambiental (AO)", "ao"),
        this.#slider("Distancia AO", "aoDistance", 0.02, 1, 0.01, "En bloques"),
        this.#slider("Fuerza AO", "aoStrength", 0, 1, 0.01),
        this.#slider("Escalones AO", "aoSteps", 0, 8, 1, "0 = suave; pocos escalones se leen mejor en pixel art"),
        this.#slider("Muestras AO", "aoSamples", 4, 64, 1));

      const pixel = section({ id: "bk-pixel", title: "Pixel art", extra: this.#sectionReset(() => this.#resetKeys(SECTION_KEYS.pixel)) },
        this.#slider("Luz en aristas", "edgeLight", 0, 0.6, 0.01),
        this.#slider("Contorno", "outline", 0, 0.8, 0.01),
        this.#check("Quitar pixeles sueltos", "cleanup"),
        this.#check("Grises con el brillo de la textura", "grayFromTexture"));


      this.sizeSel = select({ label: "Tamaño sprite", value: String(this.o.size),
        options: [["32", "32 px"], ["48", "48 px"], ["64", "64 px"], ["96", "96 px"], ["128", "128 px"]],
        onChange: (v) => this.#set("size", Number(v)) });
      // Atlas / tile JSON: solo desde Composer. Aquí solo vista previa y descarga local.
      this.scaleSel = select({ label: "Escala descarga", value: String(this.exportScale),
        options: [["1", "×1"], ["2", "×2"], ["4", "×4"]],
        onChange: (v) => { this.exportScale = Number(v); this.#save(); } });
      this.mapChecks = MAPS.map(([k]) => checkbox({
        label: { color: "Color", normal: "Normales", depth: "Profundidad", ao: "AO", gray: "Grises" }[k],
        value: k === "color" || k === "normal",
      }));
      const output = section({ id: "bk-out", title: "Vista previa" },
        this.sizeSel.el,
        h("div", { class: "bk-maps" }, this.mapChecks.map((c) => c.el)),
        this.scaleSel.el,
        h("button", { class: "primary", onclick: () => this.applyToComposer() }, "Aplicar al Composer"),
        h("button", { onclick: () => this.#sendCurrentToAtlas() }, "Atlas (actual) →"),
        h("button", { onclick: () => this.#sendVariantsToAtlas() }, "Atlas (variantes) →"),
        h("button", { onclick: () => this.#download() }, "Descargar vista previa"),
        h("button", { onclick: () => this.#downloadVariants() }, "Descargar tira de variantes"));

      this.tintUi = TP.tintSection({ id: "bk-tint", state: this.tint, biomes: this.biomes,
        onChange: () => { this.#save(); this.#schedule(); } });
      this.panelScroll = h("div", { class: "scroll" }, shape.el, this.#extrasSection().el, this.#holesSection().el,
        stone.el, ...(this.o.grid.enabled ? [this.#gridSection().el] : []), variants.el, maskSection.el, cover.el, hair.el, light.el,
        pixel.el, this.tintUi.el, this.#edgeSection().el, output.el);
      for (const sec of [maskSection, cover, hair, light, pixel]) sec.el.classList.add("adv");
      const detail = h("span");
      this.panel = h("div", { class: "bk-panel" },
        h("div", { class: "bk-panel-head" }, h("span", null, "Ajustes"), detail,
          h("button", { title: "Volver todo a los valores por defecto", onclick: () => {
            this.o = E.merge({});
            this.piece = mergePiece();
            this.#resetPreview();
            this.#syncMode();
            this.#save(); this.#rebuildPanel(); this.#schedule();
          } }, "↺ Todo")),
        this.panelScroll);
      detail.replaceWith(detailSwitch(this.panel));
      return this.panel;
    }

    #rebuildPanel() {
      const top = this.panelScroll?.scrollTop ?? 0;
      const fresh = this.#buildPanel();
      this.root.replaceChild(fresh, this.root.children[2]);
      this.panelScroll.scrollTop = top;
      this.#fillTargets();
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Sources

    #renderList() {
      const q = this.filterInput.value.trim().toLowerCase();
      this.listEl.replaceChildren();
      const loose = [...this.images.values()].filter((i) => !i.sheet);
      for (const img of loose) this.listEl.appendChild(this.#listItem(img.key, img.name, "suelta"));
      for (const s of this.sheets) {
        if (q && !s.id.toLowerCase().includes(q) && !s.path.toLowerCase().includes(q)) continue;
        this.listEl.appendChild(this.#listItem(s.key, s.id, s.path, s));
      }
      if (!this.listEl.children.length) {
        this.listEl.appendChild(h("div", { class: "empty-state" }, "Abre la carpeta del proyecto para ver sus atlas, o abre una textura suelta."));
      }
    }

    #listItem(key, title, sub, sheet = null) {
      const used = SLOTS.filter(([k]) => this.slots[k].key === key || (this.o.grid.enabled && this.slots[k].cells.some((c) => c?.key === key))).map(([, , c]) => h("span", { class: "swatch", style: { background: c } }));
      if (this.slots.rim.key === key) used.push(h("span", { class: "swatch", style: { background: RIM_COLOUR } }));
      return h("div", { class: ["bk-sheet", this.pickerKey === key && "active"], onclick: () => this.#selectSource(key, sheet) },
        h("div", { class: "id" }, title, ...used), h("div", { class: "path" }, sub));
    }

    async #selectSource(key, sheet) {
      try {
        if (!this.images.has(key) && sheet) {
          const blob = await sheet.entry.handle.getFile();
          const img = await decodePng(blob);
          this.images.set(key, { key, name: sheet.id, ...img, sheet });
        }
        this.pickerKey = key;
        // A source with no face assigned yet takes all three, so one click shows a block straight away.
        if (!SLOTS.some(([k]) => this.slots[k].key)) for (const [k] of SLOTS) Object.assign(this.slots[k], { key, cx: 0, cy: 0 });
        if (sheet && this.targetSel && !(this.targetSel && this.targetSel.get())) this.targetSel && this.targetSel.set(key);
        this.#renderList();
        this.#drawPicker();
        this.#updateSlotControls();
        this.#schedule();
      } catch (err) {
        this.studio.toast("No pude abrir la imagen.", { kind: "bad", detail: err.message });
      }
    }

    async #openLoose(files) {
      const file = files?.[0];
      if (!file) return;
      const img = await decodePng(file);
      const key = "loose:" + file.name;
      this.images.set(key, { key, name: stripExt(file.name), ...img, sheet: null });
      // Only the face chosen in "Cara a asignar" takes it (all three with "Todas"), so each face can have its own file.
      if (!this.#assignGrid(key, 0, 0)) {
        const targets = this.activeSlot === "all" ? SLOTS.map(([k]) => k) : [this.activeSlot];
        for (const k of targets) Object.assign(this.slots[k], { key, cx: 0, cy: 0 });
      }
      // A square loose texture is usually one face (the whole image); anything else is probably a small atlas,
      // so keep the current cell size if it tiles the image and otherwise guess the largest common grid.
      const tiles = (cs) => cs > 0 && img.w % cs === 0 && img.h % cs === 0 && cs < Math.max(img.w, img.h);
      const guess = img.w === img.h && img.w <= 256 ? 0
        : tiles(this.cellSize) ? this.cellSize
        : [128, 64, 32, 16].find(tiles) ?? 0;
      if (guess !== this.cellSize) {
        this.cellSize = guess;
        this.cellInput.value = guess;
        this.#save();
      }
      this.fileInput.value = "";
      await this.#selectSource(key, null);
    }

    #cellRect(img, cx, cy) {
      const cs = this.cellSize;
      if (!cs || cs >= Math.max(img.w, img.h)) return { x: 0, y: 0, w: img.w, h: img.h };
      const x = Math.min(img.w - cs, Math.max(0, cx * cs)), y = Math.min(img.h - cs, Math.max(0, cy * cs));
      return { x, y, w: Math.min(cs, img.w), h: Math.min(cs, img.h) };
    }

    #pickCell(e) {
      const img = this.images.get(this.pickerKey);
      if (!img) return;
      const r = this.pickerCanvas.getBoundingClientRect();
      const scale = this.pickerCanvas.width / r.width / this.pickerScale;
      const x = (e.clientX - r.left) * scale, y = (e.clientY - r.top) * scale;
      // Cell size 0: the whole image is one face, so a click anywhere assigns it.
      const cx = this.cellSize ? Math.floor(x / this.cellSize) : 0, cy = this.cellSize ? Math.floor(y / this.cellSize) : 0;
      // «Todas» is the three faces; the mineral only when picked on its own.
      if (!this.#assignGrid(img.key, cx, cy)) {
        const targets = this.activeSlot === "all" ? SLOTS.map(([k]) => k) : [this.activeSlot];
        for (const k of targets) Object.assign(this.slots[k], { key: img.key, cx, cy });
      }
      this.#renderList();
      this.#drawPicker();
      this.#updateSlotControls();
      this.#schedule();
    }

    #updateSlotControls() {
      for (const [k] of SLOTS) {
        if (!this.faceRot?.[k]) continue;
        this.faceRot[k].rot.set(String(this.slots[k].rot));
        this.faceRot[k].flip.set(this.slots[k].flip);
      }
      const grid = this.o.grid.enabled;
      this.slotInfo.replaceChildren(...[...SLOTS, ["ore", "Mineral", "#e0b040"], ["rim", "Borde (set)", RIM_COLOUR]].map(([k, t, c]) => {
        const sl = this.slots[k];
        const img = sl.key ? this.images.get(sl.key) : null;
        const own = grid && sl.cells ? sl.cells.filter(Boolean).length : 0;
        return h("div", { class: "row" }, h("span", { class: "swatch", style: { background: c } }),
          h("span", { class: "grow" }, t),
          h("span", { class: "muted mono" }, (img ? `${img.name} [${sl.cx}, ${sl.cy}]` : "—") + (own ? ` · ${own}/9` : "")));
      }));
      if (this.gridBox) this.#refreshGrid();
    }

    // ── Grid mode ───────────────────────────────────────────────────────────────────────────────────────────────────

    /** Normal ↔ grid. In grid mode each face is a 3 × 3 of cells; a click on the sheet fills the chosen cell. */
    #setGridMode(on) {
      this.o.grid.enabled = on;
      this.#syncMode();
      this.#save();
      this.#rebuildPanel();
      this.#drawPicker();
      this.#schedule();
    }

    /** Puts the left panel in line with the mode: the face selector in normal mode, the nine-cell pickers in grid mode. */
    #syncMode() {
      const grid = this.o.grid.enabled;
      if (grid && this.activeSlot !== "ore" && this.activeSlot !== "rim") this.activeSlot = "grid";
      if (!grid && this.activeSlot === "grid") this.activeSlot = "all";
      this.modeSeg.set(grid ? "grid" : "normal");
      this.slotSeg.set(this.activeSlot === "grid" ? "all" : this.activeSlot);
      this.root?.classList.toggle("grid-on", grid);
      this.slotSeg.el.style.display = grid ? "none" : "";
      this.gridBox.style.display = grid ? "" : "none";
      this.#updateSlotControls();
    }

    #buildGridBox() {
      this.gridThumbs = {};
      const faces = SLOTS.map(([k, t, c]) => {
        const cells = [];
        for (let i = 0; i < 9; i++) {
          const canvas = h("canvas", { width: 32, height: 32 });
          const btn = h("button", { class: "bk-gcell", title: `${t} · fila ${Math.floor(i / 3) + 1}, columna ${(i % 3) + 1}`,
            onclick: () => this.#selectCell(k, i) }, canvas);
          this.gridThumbs[k + ":" + i] = { btn, canvas };
          cells.push(btn);
        }
        return h("div", { class: "bk-gface" }, h("span", { class: "t", style: { color: c } }, t),
          h("div", { class: "bk-ggrid", style: { borderColor: c } }, ...cells));
      });
      this.oreBtn = h("button", { class: "bk-gore", title: "La textura de la mena (opcional)",
        onclick: () => { this.activeSlot = "ore"; this.#updateSlotControls(); this.#drawPicker(); } }, "Mineral");
      this.rimBtn = h("button", { class: "bk-gore", title: "La parte oscura de la cara de arriba en el set de bordes",
        onclick: () => { this.activeSlot = "rim"; this.#updateSlotControls(); this.#drawPicker(); } }, "Borde (set)");
      this.cellLabel = h("div", { class: "muted bk-gcell-label" });
      this.cellRot = select({ label: "Giro", value: "0", options: [["0", "0°"], ["90", "90°"], ["180", "180°"], ["270", "270°"]],
        title: "Giro de la textura de este cuadro", onChange: (v) => this.#editCell((c) => { c.rot = Number(v); }) });
      this.cellFlip = checkbox({ label: "Espejo", value: false, title: "Espejo de la textura de este cuadro",
        onChange: (v) => this.#editCell((c) => { c.flip = v; }) });
      const act = (label, title, fn) => h("button", { title, onclick: fn }, label);
      this.scopeSeg = segmented({ label: "Al elegir textura", value: this.gridScope,
        options: [["cell", "Un cuadro", "Solo el cuadro elegido: pone su trozo de la textura"],
          ["face", "Cara 3×3", "La textura se divide en 3×3 y cada trozo va a su cuadro de la cara elegida"],
          ["all", "3 caras", "Lo mismo en las tres caras a la vez"]],
        onChange: (v) => { this.gridScope = v; } });
      return h("div", { class: "bk-gridbox" },
        h("div", { class: "field" }, h("label", null, "Al elegir textura"), this.scopeSeg.el),
        h("div", { class: "bk-gfaces" }, ...faces),
        h("div", { class: "row" }, this.oreBtn, this.rimBtn, h("span", { class: "grow" })),
        this.cellLabel,
        h("div", { class: "row" }, this.cellRot.el, this.cellFlip.el),
        h("div", { class: "row bk-gact" },
          act("Quitar", "Este cuadro vuelve a la textura de su cara", () => this.#gridAction((sl, i) => { sl.cells[i] = null; })),
          act("Llenar cara", "Los nueve cuadros de la cara con la textura de este cuadro (o la de la cara)", () => this.#gridAction((sl, i) => {
            const src = sl.cells[i] ?? (sl.key ? { key: sl.key, cx: sl.cx, cy: sl.cy, rot: sl.rot, flip: sl.flip } : null);
            if (src) sl.cells = Array.from({ length: 9 }, () => ({ ...src }));
          })),
          act("Limpiar cara", "Los nueve cuadros vuelven a la textura de su cara", () => this.#gridAction((sl) => { sl.cells = emptyCells(); }))));
    }

    #selectCell(face, cell) {
      this.gridSel = { face, cell };
      this.activeSlot = "grid";
      this.#updateSlotControls();
      this.#drawPicker();
    }

    /**
     * A click on the sheet in grid mode (true; the mineral and normal mode go the usual way). The texture is divided 3 × 3:
     * cell (row, column) of a face shows the (row, column) ninth of it, so the pieces meet exactly where the face's cells
     * do. «Cara 3×3» and «3 caras» fill all nine cells at once; «Un cuadro» only the chosen one, which shows its own
     * ninth of the texture (a later click on another cell can bring in a different texture).
     */
    #assignGrid(key, cx, cy) {
      if (!this.o.grid.enabled || this.activeSlot === "ore" || this.activeSlot === "rim") return false;
      const faces = this.gridScope === "all" ? SLOTS.map(([k]) => k) : [this.gridSel.face];
      for (const face of faces) {
        const sl = this.slots[face];
        const cells = this.gridScope === "cell" ? [this.gridSel.cell] : [0, 1, 2, 3, 4, 5, 6, 7, 8];
        for (const i of cells) {
          const prev = sl.cells[i];
          sl.cells[i] = { key, cx, cy, rot: prev?.rot ?? 0, flip: prev?.flip ?? false };
        }
        // The face's own texture is what empty cells show; a face with none yet takes this one.
        if (!sl.key) Object.assign(sl, { key, cx, cy });
      }
      return true;
    }

    /** Turns or mirrors the chosen cell's texture; a cell on the face's own texture starts from a copy of it. */
    #editCell(fn) {
      const { face, cell } = this.gridSel;
      const sl = this.slots[face];
      if (!sl.cells[cell]) {
        if (!sl.key) return;
        sl.cells[cell] = { key: sl.key, cx: sl.cx, cy: sl.cy, rot: sl.rot, flip: sl.flip };
      }
      fn(sl.cells[cell]);
      this.#updateSlotControls();
      this.#schedule();
    }

    #gridAction(fn) {
      const { face, cell } = this.gridSel;
      fn(this.slots[face], cell);
      this.#renderList();
      this.#updateSlotControls();
      this.#drawPicker();
      this.#schedule();
    }

    #refreshGrid() {
      const { face, cell } = this.gridSel;
      const onCell = this.activeSlot === "grid";
      for (const [k] of SLOTS) {
        const sl = this.slots[k];
        for (let i = 0; i < 9; i++) {
          const t = this.gridThumbs[k + ":" + i], own = sl.cells[i];
          t.btn.classList.toggle("own", !!own);
          t.btn.classList.toggle("sel", onCell && face === k && cell === i);
          this.#thumb(t.canvas, own ?? (sl.key ? sl : null), !own, i);
        }
      }
      this.oreBtn.classList.toggle("on", this.activeSlot === "ore");
      this.rimBtn.classList.toggle("on", this.activeSlot === "rim");
      const c = this.slots[face].cells[cell];
      const name = SLOTS.find(([k]) => k === face)[1];
      this.cellLabel.textContent = `${name} · fila ${Math.floor(cell / 3) + 1}, columna ${(cell % 3) + 1}${c ? "" : " · usa la textura de la cara"}`;
      this.cellRot.set(String(c?.rot ?? 0));
      this.cellFlip.set(!!c?.flip);
    }

    /** What cell `cell` (0–8) of a face shows: its ninth of the texture, turned and mirrored like the render does; faded when
     *  it is only the face's own texture standing in. */
    #thumb(canvas, src, faded, cell) {
      const W = canvas.width, H = canvas.height, ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, W, H);
      const img = src?.key ? this.images.get(src.key) : null;
      if (!img) return;
      const r = this.#cellRect(img, src.cx, src.cy);
      const row = Math.floor(cell / 3), col = cell % 3, turns = ((src.rot || 0) / 90) & 3;
      const out = new Uint8ClampedArray(W * H * 4);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const u = (col + (x + 0.5) / W) / 3, v = 1 - (row + (y + 0.5) / H) / 3;
        let a = src.flip ? 1 - u : u, b = v;
        for (let n = 0; n < turns; n++) [a, b] = [b, 1 - a];
        const tx = Math.min(r.w - 1, Math.max(0, Math.floor(a * r.w))), ty = Math.min(r.h - 1, Math.max(0, Math.floor((1 - b) * r.h)));
        const si = ((r.y + ty) * img.w + r.x + tx) * 4, di = (y * W + x) * 4;
        out[di] = img.rgba[si]; out[di + 1] = img.rgba[si + 1]; out[di + 2] = img.rgba[si + 2];
        out[di + 3] = img.rgba[si + 3] * (faded ? 0.4 : 1);
      }
      ctx.putImageData(new ImageData(out, W, H), 0, 0);
    }

    /** The panel for the grid mode: how the borders between the nine textures of a face blend. */
    #gridSection() {
      const items = [
        h("p", { class: "note" }, "Cada cara se divide en 3 × 3. Una textura elegida se divide también en 3 × 3 y cada trozo va a su cuadro, en su posición; cada cuadro puede llevar otra textura distinta. Los bordes entre cuadros no son rectos: se mezclan con la misma forma irregular de «Cobertura», así una textura entra en la otra sin corte. ",
          "Solo se mueven las líneas de dentro: el contorno de la cara no cambia, y el bloque sigue encajando con sus vecinos."),
      ];
      if (this.o.base.mode === "color") items.push(h("p", { class: "note" }, "Con la piedra en «Colores» no hay texturas que repartir: ponla en «Texturas» (sección Piedra y mineral)."));
      items.push(
        this.#slider("Mezcla", "grid.blend", 0, 20, 1, "Cubitos que se aparta cada borde de su línea recta (0 = líneas rectas)"),
        this.#choice("Forma", "grid.style", [["waves", "Ondas"], ["spikes", "Goteo"], ["blocks", "Dientes"]]),
        this.#slider("Ancho", "grid.width", 1, 8, 1),
        this.#slider("Densidad", "grid.density", 0, 1, 0.01),
        this.#slider("Variación", "grid.variation", 0, 1, 0.01),
        h("div", { class: "row" }, this.#slider("Semilla", "grid.seed", 1, 9999, 1),
          h("button", { onclick: () => { this.o.grid.seed = 1 + Math.floor(Math.random() * 9999); this.#save(); this.#rebuildPanel(); this.#schedule(); } }, "Otra")));
      return section({ id: "bk-grid", title: "Cuadrícula 3 × 3",
        extra: this.#sectionReset(() => { this.o.grid = { ...E.GRID_DEFAULTS, enabled: true }; this.#save(); this.#rebuildPanel(); this.#schedule(); }) }, ...items);
    }

    #drawPicker() {
      const img = this.images.get(this.pickerKey);
      const c = this.pickerCanvas;
      if (!img) { c.width = c.height = 0; return; }
      const avail = Math.max(120, c.parentElement.clientWidth - 2);
      const scale = Math.max(1, Math.floor(avail / img.w)) || 1;
      const fit = Math.min(scale, avail / img.w);
      this.pickerScale = fit;
      c.width = Math.round(img.w * fit);
      c.height = Math.round(img.h * fit);
      const ctx = c.getContext("2d");
      ctx.imageSmoothingEnabled = false;
      const tmp = new OffscreenCanvas(img.w, img.h);
      tmp.getContext("2d").putImageData(new ImageData(img.rgba, img.w, img.h), 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(tmp, 0, 0, c.width, c.height);
      const cs = this.cellSize;
      if (cs > 0 && cs < Math.max(img.w, img.h)) {
        ctx.strokeStyle = "rgba(255,255,255,.18)";
        ctx.lineWidth = 1;
        for (let x = cs; x < img.w; x += cs) { ctx.beginPath(); ctx.moveTo(x * fit + 0.5, 0); ctx.lineTo(x * fit + 0.5, c.height); ctx.stroke(); }
        for (let y = cs; y < img.h; y += cs) { ctx.beginPath(); ctx.moveTo(0, y * fit + 0.5); ctx.lineTo(c.width, y * fit + 0.5); ctx.stroke(); }
      }
      SLOTS.forEach(([k, t, colour], n) => {
        const sl = this.slots[k];
        if (sl.key !== img.key) return;
        const r = this.#cellRect(img, sl.cx, sl.cy);
        ctx.strokeStyle = colour;
        ctx.lineWidth = 2;
        const inset = 1 + n * 2;
        ctx.strokeRect(r.x * fit + inset, r.y * fit + inset, r.w * fit - inset * 2, r.h * fit - inset * 2);
        ctx.fillStyle = colour;
        ctx.font = "bold 11px sans-serif";
        ctx.fillText(t[0], r.x * fit + 4 + n * 10, r.y * fit + 13);
      });
      const rim = this.slots.rim;
      if (rim.key === img.key) {
        const r = this.#cellRect(img, rim.cx, rim.cy);
        ctx.strokeStyle = RIM_COLOUR;
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 3]);
        ctx.strokeRect(r.x * fit + 7, r.y * fit + 7, r.w * fit - 14, r.h * fit - 14);
        ctx.setLineDash([]);
        ctx.fillStyle = RIM_COLOUR;
        ctx.font = "bold 11px sans-serif";
        ctx.fillText("B", r.x * fit + 34, r.y * fit + 13);
      }
      // Grid mode: the cells that have a texture of their own on this sheet, numbered 1–9, and the one a click will fill.
      if (this.o.grid.enabled) {
        SLOTS.forEach(([k, t, colour]) => {
          this.slots[k].cells.forEach((c, i) => {
            if (!c || c.key !== img.key) return;
            const r = this.#cellRect(img, c.cx, c.cy);
            const sel = this.activeSlot === "grid" && this.gridSel.face === k && this.gridSel.cell === i;
            ctx.strokeStyle = sel ? "#ffffff" : colour;
            ctx.lineWidth = sel ? 2 : 1;
            ctx.setLineDash(sel ? [4, 3] : [2, 2]);
            ctx.strokeRect(r.x * fit + 2.5, r.y * fit + 2.5, r.w * fit - 5, r.h * fit - 5);
            ctx.setLineDash([]);
            ctx.fillStyle = colour;
            ctx.font = "bold 10px sans-serif";
            ctx.fillText(t[0] + (i + 1), r.x * fit + 5, r.y * fit + r.h * fit - 6);
          });
        });
        // The chosen cell's texture divided in thirds: the nine pieces that go to the nine cells of a face.
        if (this.activeSlot === "grid") {
          const sl = this.slots[this.gridSel.face], c = sl.cells[this.gridSel.cell] ?? sl;
          if (c.key === img.key) {
            const r = this.#cellRect(img, c.cx, c.cy);
            ctx.strokeStyle = "rgba(255,255,255,.7)";
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            for (let n = 1; n < 3; n++) {
              const x = (r.x + (r.w * n) / 3) * fit + 0.5, y = (r.y + (r.h * n) / 3) * fit + 0.5;
              ctx.beginPath(); ctx.moveTo(x, r.y * fit); ctx.lineTo(x, (r.y + r.h) * fit); ctx.stroke();
              ctx.beginPath(); ctx.moveTo(r.x * fit, y); ctx.lineTo((r.x + r.w) * fit, y); ctx.stroke();
            }
            ctx.setLineDash([]);
          }
        }
      }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Render

    #schedule() {
      const ticket = ++this.#pending;
      setTimeout(() => { if (ticket === this.#pending) this.#render(true); }, 30);
    }

    #textures() {
      const tex = {};
      const fromColors = this.o.base.mode === "color";
      const grid = this.o.grid.enabled && !fromColors;
      for (const [n, [k]] of SLOTS.entries()) {
        const sl = this.slots[k];
        if (fromColors) {
          tex[k] = E.faceTexture(this.#baseImage(k), { x: 0, y: 0, w: 16, h: 16 }, sl.rot, sl.flip);
          continue;
        }
        const img = sl.key ? this.images.get(sl.key) : null;
        const base = img ? E.faceTexture(img, this.#cellRect(img, sl.cx, sl.cy), sl.rot, sl.flip) : null;
        // Grid mode: nine textures per face; a cell with none of its own shows the face's.
        const cells = grid ? sl.cells.map((c) => {
          const ci = c?.key ? this.images.get(c.key) : null;
          return ci ? E.faceTexture(ci, this.#cellRect(ci, c.cx, c.cy), c.rot, c.flip) : null;
        }) : null;
        if (!cells || cells.every((c) => !c)) {
          if (!base) return null;
          tex[k] = base;
          continue;
        }
        if (!base && cells.some((c) => !c)) return null;
        tex[k] = E.gridTexture(cells, base, this.o.grid, this.o.res, n + 1);
      }
      const ore = this.slots.ore, oreImg = ore.key ? this.images.get(ore.key) : null;
      if (oreImg) tex.ore = E.faceTexture(oreImg, this.#cellRect(oreImg, ore.cx, ore.cy), ore.rot, ore.flip);
      return tex;
    }

    /** A 16 × 16 stone texture from the base colours: a few steps between the two, in soft patches plus grain. Each face
     *  gets its own seed so the three faces do not repeat each other. */
    #baseImage(face) {
      const b = this.o.base;
      const key = [face, b.color, b.color2, b.grain, b.seed].join("|");
      this.baseCache ??= new Map();
      const cached = this.baseCache.get(key);
      if (cached) return cached;
      if (this.baseCache.size > 24) this.baseCache.clear();
      const a = hexToRgb(b.color), c = hexToRgb(b.color2);
      const rnd = mulberry([...key].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619), 2166136261) >>> 0);
      const coarse = Array.from({ length: 25 }, () => rnd());
      const at = (x, y) => {
        // Soft patches: bilinear over a 5 × 5 lattice that wraps, so the face tiles with its neighbours.
        const gx = x / 4, gy = y / 4, x0 = Math.floor(gx), y0 = Math.floor(gy), fx = gx - x0, fy = gy - y0;
        const g = (i, j) => coarse[((j % 4) * 5 + (i % 4))];
        return (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
      };
      const rgba = new Uint8ClampedArray(16 * 16 * 4);
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const t = clamp01(at(x, y) * (1 - b.grain) + rnd() * b.grain);
        const s = Math.round(t * 3) / 3;     // four tones: reads as pixel art, not as a gradient
        const i = (y * 16 + x) * 4;
        for (let ch = 0; ch < 3; ch++) rgba[i + ch] = Math.round(a[ch] + (c[ch] - a[ch]) * s);
        rgba[i + 3] = 255;
      }
      const img = { key: "__base:" + face, name: "base", w: 16, h: 16, rgba };
      this.baseCache.set(key, img);
      return img;
    }

    /** The variants of the current shape, with the game's front pointed at the chosen camera face. */
    #variants() {
      try {
        const list = Sh.variants(this.piece);
        for (const v of list) v.rot3d = this.piece.rot3d;
        if (this.piece.frontSide === "right") {
          const turn = { front: "right", back: "left", right: "back", left: "front" };
          for (const v of list) v.facing = turn[v.facing];
        }
        return list;
      } catch (err) {
        this.studio.setStatus(err.message, "warn");
        return [];
      }
    }

    /** Back to the first variant, seen the way it will be saved. */
    #resetPreview() {
      this.previewId = null;
      this.previewFacing = "auto";
      this.facingSeg?.set("auto");
    }

    #previewPiece() {
      const v = this.variantList.find((x) => x.id === this.previewId) ?? this.variantList[0];
      if (!v) return null;
      this.previewId = v.id;
      return { ...v, facing: this.previewFacing === "auto" ? v.facing : this.previewFacing };
    }


    #render(all) {
      const tex = this.#textures();
      this.variantList = this.#variants();
      const piece = tex && this.#previewPiece();
      if (!piece) { this.result = null; this.#drawPreview(); this.#drawStrip(); this.#drawVariantStrip(); return; }
      const t0 = performance.now();
      try {
        this.result = this.#renderPiece(tex, piece);
      } catch (err) {
        this.studio.toast("No pude generar la pieza.", { kind: "bad", detail: err.message });
        return;
      }
      this.studio.slot?.("bk-time", Math.round(performance.now() - t0) + " ms", "Tiempo de generación");
      this.tintUi?.setStats(this.tint.enabled ? Tint.analyze(this.result.color) : null);
      this.#updateContext();
      this.previewLabel.textContent = `${piece.label} · ${Sh.FACING_LABEL[piece.facing]}`;
      this.#drawPreview();
      this.#drawStrip();
      if (all) this.#renderVariants(tex);
      else this.#drawVariantStrip();
      if (all && this.edgeOn?.get()) this.#renderEdgePreview();
    }

    // ── Edge set (autotile for Unity's Isometric Rule Tile) ─────────────────────────────────────────────────────────

    #edgeTicket = 0;

    /** The face's own texture, whatever the grid mode says (null while nothing is assigned). */
    #plainTexture(k) {
      const sl = this.slots[k], img = sl.key ? this.images.get(sl.key) : null;
      return img ? E.faceTexture(img, this.#cellRect(img, sl.cx, sl.cy), sl.rot, sl.flip) : null;
    }

    /** What the 16 tiles are made of: the light and the dark part of the top, and the sides as the preview has them. */
    #edgeParts() {
      const tex = this.#textures();
      if (!tex) return null;
      const fromColors = this.o.base.mode === "color";
      const light = fromColors ? tex.top : this.#plainTexture("top");
      if (!light) return null;
      const rim = fromColors ? null : this.#plainTexture("rim");
      return { tex, light, dark: rim ?? E.shadeTexture(light, E.EDGE_SHADE) };
    }

    /** The top of one tile: the light texture, with the dark one on the thirds that look at a missing neighbour. */
    #edgeTop(tile, parts) {
      if (!tile.dark.length) return parts.light;
      if (tile.dark.length === 9) return parts.dark;
      const cells = Array.from({ length: 9 }, (_, i) => (tile.dark.includes(i) ? parts.dark : null));
      return E.gridTexture(cells, parts.light, this.o.grid, this.o.res, 1);
    }

    #edgeRender(i, parts, piece) {
      return this.#renderPiece({ ...parts.tex, top: this.#edgeTop(E.EDGE_SET[i], parts) }, piece);
    }

    #edgeSection() {
      this.edgeOn = checkbox({ label: "Previsualizar el set aquí", value: false, onChange: (on) => {
        this.edgeCanvas.hidden = !on;
        if (on) this.#renderEdgePreview(); else this.#edgeTicket++;
      } });
      this.edgeRules = checkbox({ label: "Bajar también las reglas (.json)", value: true });
      this.edgeCanvas = h("canvas", { class: "bk-edge-canvas", width: 256, height: 256, hidden: true });
      return section({ id: "bk-edge", title: "Set de bordes · Unity" },
        h("p", { class: "note" }, "Los 16 tiles de un autotile isométrico en una hoja 4×4, en el orden de las reglas del Isometric Rule Tile. ",
          "En la cara de arriba, la parte clara usa la textura de «Arriba» y la oscura la de «Borde» (sin ella, la de Arriba más oscura); los lados usan Izquierda y Derecha. ",
          "Con Mezcla 0 los bordes salen rectos."),
        this.#slider("Mezcla", "grid.blend", 0, 20, 1, "Cubitos que se aparta cada borde entre claro y oscuro de su línea recta (0 = rectos)"),
        this.#choice("Forma", "grid.style", [["waves", "Ondas"], ["spikes", "Goteo"], ["blocks", "Dientes"]]),
        this.edgeOn.el, this.edgeCanvas, this.edgeRules.el,
        h("button", { class: "primary", onclick: () => this.#exportEdgeSet() }, "Exportar set de bordes"),
        h("button", { onclick: () => this.#exportEdgeRules() }, "Solo las reglas (.json)"));
    }

    /** The 16 tiles drawn small, one per tick so a slider never waits for them. */
    #renderEdgePreview() {
      if (!this.edgeCanvas) return;
      const ticket = ++this.#edgeTicket;
      const ctx = this.edgeCanvas.getContext("2d");
      ctx.clearRect(0, 0, this.edgeCanvas.width, this.edgeCanvas.height);
      const parts = this.#edgeParts(), piece = this.#previewPiece();
      if (!parts || !piece) return;
      const cell = this.edgeCanvas.width / 4;
      let i = 0;
      const next = () => {
        if (ticket !== this.#edgeTicket || i >= 16) return;
        try {
          const r = this.#edgeRender(i, parts, piece);
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(this.#imageCanvas(r.color, r.size), (i % 4) * cell, Math.floor(i / 4) * cell, cell, cell);
        } catch {
          return;
        }
        i++;
        setTimeout(next, 0);
      };
      setTimeout(next, 0);
    }

    /** A 4 × 4 sheet of the 16 results for one map, each tile scaled up nearest-neighbour by k. */
    async #edgeSheet(results, key, k) {
      const S = results[0].size, cell = S * k, W = cell * 4;
      const out = new Uint8ClampedArray(W * W * 4);
      results.forEach((r, i) => {
        const src = new Uint8ClampedArray(k > 1 ? E.upscale(r[key], S, k) : r[key]);
        const ox = (i % 4) * cell, oy = Math.floor(i / 4) * cell;
        for (let y = 0; y < cell; y++) out.set(src.subarray(y * cell * 4, (y + 1) * cell * 4), ((oy + y) * W + ox) * 4);
      });
      return encodePng(W, W, out);
    }

    /** The rule of every tile as data: what Unity's neighbour arrows say, in the order of the sheet. */
    #edgeRulesJson(cell) {
      const word = { this: "this", not: "notThis" };
      return JSON.stringify({
        format: "aura-edge-set",
        sheet: { columns: 4, rows: 4, cell, size: cell * 4, order: "de izquierda a derecha y de arriba abajo; en Unity: Slice > Grid By Cell Size" },
        neighbors: {
          this: "flecha verde: hay un tile del set al lado",
          notThis: "cruz roja: no hay ninguno",
          any: "sin marcar: da igual",
          arrows: "UL ↖  UR ↗  LR ↘  LL ↙ (los cuatro lados del rombo)  ·  T ↑  R →  B ↓  L ← (las cuatro esquinas)",
        },
        darkCells: "celdas oscuras de la cara de arriba (3×3, 0 a 8): fila = de la esquina ↑ a la ←, columna = de la esquina ↑ a la →",
        tiles: E.EDGE_SET.map((t, i) => ({
          index: i, column: i % 4, row: Math.floor(i / 4), id: t.id, name: t.label, darkCells: t.dark,
          rule: Object.fromEntries(Object.entries(t.rule).map(([d, v]) => [d, v ? word[v] : "any"])),
          ...(t.note ? { note: t.note } : {}),
        })),
      }, null, 2);
    }

    #edgeStem() {
      const top = this.slots.top.key ? this.images.get(this.slots.top.key) : null;
      return `${top?.name ?? "bloque"}_set_bordes`;
    }

    async #exportEdgeRules() {
      const cell = (this.result?.size ?? this.o.size) * this.exportScale;
      downloadBlob(new Blob([this.#edgeRulesJson(cell)], { type: "application/json" }), `${this.#edgeStem()}.reglas.json`);
      this.studio.setStatus("Reglas del set de bordes descargadas.", "ok");
    }

    /** One click: the 16 tiles with the chosen textures as a 4 × 4 sheet (one PNG per checked map) and their rules. */
    async #exportEdgeSet() {
      const parts = this.#edgeParts(), piece = this.#previewPiece();
      if (!parts || !piece) {
        this.studio.toast("Elige al menos la textura de Arriba.", { kind: "warn", detail: "La parte oscura usa «Borde»; sin ella, la de Arriba más oscura." });
        return;
      }
      await this.studio.busy((async () => {
        const results = [];
        for (let i = 0; i < 16; i++) {
          results.push(this.#edgeRender(i, parts, piece));
          await new Promise((r) => setTimeout(r, 0));
        }
        const k = this.exportScale, stem = this.#edgeStem();
        let n = 0;
        for (let m = 0; m < MAPS.length; m++) {
          if (!this.mapChecks[m].get()) continue;
          const [key, suffix] = MAPS[m];
          downloadBlob(await this.#edgeSheet(results, key, k), `${stem}${suffix}${k > 1 ? "@" + k + "x" : ""}.png`);
          n++;
        }
        if (this.edgeRules.get()) downloadBlob(new Blob([this.#edgeRulesJson(results[0].size * k)], { type: "application/json" }), `${stem}.reglas.json`);
        this.studio.setStatus(n ? `Set de bordes: ${n} hoja(s) de 16 tiles de ${results[0].size * k} px${this.edgeRules.get() ? " y las reglas" : ""}.` : "Marca qué mapas descargar.", n ? "ok" : "warn");
      })());
    }

    #renderVariants(tex) {
      const ticket = this.#pending;
      this.variantResults = new Map();
      this.#drawVariantStrip();
      const list = this.variantList;
      let n = 0;
      // One variant per tick, so dragging a slider never waits for the whole set.
      const next = () => {
        if (ticket !== this.#pending || n >= list.length) return;
        const v = list[n++];
        try {
          this.variantResults.set(v.id, this.#renderPiece(tex, v));
        } catch {
          return;
        }
        this.#drawVariantThumb(v);
        setTimeout(next, 0);
      };
      setTimeout(next, 0);
    }

    #showContext(on) {
      this.previewCanvas.hidden = on;
      this.previewLabel.hidden = on;
      this.ctx?.show(on);
      if (on) this.#updateContext();
      else this.#drawPreview();   // it was hidden (size 0) while the context view was up
    }

    // The preview piece 3 × 3: whether it tiles with itself is what the context view is for.
    #updateContext() {
      if (!this.ctx?.visible || !this.result) return;
      this.ctx.setContent({ kind: "block", size: this.result.size, variants: [{ parts: [this.result.color] }], tinted: this.tint.enabled, sways: false });
    }

    // biome_tinted: the saved colour is the grey art; "tinted" shows it under the preview biome, as the game draws it.
    #renderPiece(tex, piece) {
      const r = E.render(this.o, tex, piece);
      if (this.tint.enabled) r.color = Tint.toTinted(r.color, TP.resolve(this.tint, this.biomes));
      r.tinted = this.tint.enabled ? Tint.applyTint(r.color, TP.previewRgb(this.tint, this.biomes)) : r.color;
      return r;
    }

    /** Every variant, rendering whatever the background pass has not reached yet. */
    #allVariantResults() {
      const tex = this.#textures();
      if (!tex) return [];
      return this.variantList.map((v) => {
        if (!this.variantResults.has(v.id)) this.variantResults.set(v.id, this.#renderPiece(tex, v));
        return { variant: v, result: this.variantResults.get(v.id) };
      });
    }

    #imageCanvas(rgba, size) {
      const c = new OffscreenCanvas(size, size);
      c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(rgba), size, size), 0, 0);
      return c;
    }

    #drawPreview() {
      const c = this.previewCanvas;
      const box = c.parentElement;
      if (!box) return;
      c.width = box.clientWidth;
      c.height = box.clientHeight;
      const ctx = c.getContext("2d");
      ctx.clearRect(0, 0, c.width, c.height);
      if (!this.result) {
        ctx.fillStyle = "#98a0aa";
        ctx.font = "14px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("Elige una hoja o una textura y haz clic en una celda.", c.width / 2, c.height / 2);
        return;
      }
      const S = this.result.size;
      const zoom = Math.max(1, Math.floor(Math.min(c.width, c.height) * 0.9 / S));
      const ox = Math.floor((c.width - S * zoom) / 2), oy = Math.floor((c.height - S * zoom) / 2);
      // Checkerboard behind, so transparent pixels read as transparent.
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        ctx.fillStyle = (x >> 2 ^ y >> 2) & 1 ? "#2f3338" : "#383d43";
        ctx.fillRect(ox + x * zoom, oy + y * zoom, zoom, zoom);
      }
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.#imageCanvas(this.result[this.view], S), ox, oy, S * zoom, S * zoom);
      if (this.guideChk.get()) {
        ctx.strokeStyle = "rgba(255,255,255,.35)";
        ctx.lineWidth = 1;
        ctx.strokeRect(ox - 0.5, oy - 0.5, S * zoom + 1, S * zoom + 1);
        // The full block's outline: what sticks out of it is a ragged edge or a hair.
        const q = S * zoom / 4;
        ctx.beginPath();
        ctx.moveTo(ox + S * zoom / 2, oy);
        ctx.lineTo(ox + S * zoom, oy + q); ctx.lineTo(ox + S * zoom, oy + 3 * q);
        ctx.lineTo(ox + S * zoom / 2, oy + 4 * q); ctx.lineTo(ox, oy + 3 * q); ctx.lineTo(ox, oy + q); ctx.closePath();
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    #drawStrip() {
      if (!this.result) { this.strip.replaceChildren(); return; }
      const S = this.result.size;
      this.strip.replaceChildren(...VIEWS.map(([k, t]) => {
        const c = h("canvas", { width: S, height: S, title: t, class: k === this.view ? "on" : "",
          onclick: () => { this.view = k; this.viewSeg.set(k); this.#drawPreview(); this.#drawStrip(); } });
        c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(this.result[k]), S, S), 0, 0);
        return h("div", { class: "bk-thumb" }, c, h("span", null, t));
      }));
    }

    #drawVariantStrip() {
      this.variantThumbs = new Map();
      if (!this.result) { this.varStrip.replaceChildren(); return; }
      const S = this.result.size;
      this.varStrip.replaceChildren(h("div", { class: "bk-strip-title" }, `Variantes (${this.variantList.length})`),
        ...this.variantList.map((v) => {
          const c = h("canvas", { width: S, height: S, title: v.label, class: v.id === this.previewId ? "on" : "",
            onclick: () => { this.previewId = v.id; this.previewFacing = "auto"; this.facingSeg.set("auto"); this.#render(false); } });
          this.variantThumbs.set(v.id, c);
          return h("div", { class: "bk-thumb" }, c, h("span", null, v.label));
        }));
      for (const v of this.variantList) if (this.variantResults.has(v.id)) this.#drawVariantThumb(v);
    }

    #drawVariantThumb(v) {
      const c = this.variantThumbs?.get(v.id);
      const r = this.variantResults.get(v.id);
      if (!c || !r) return;
      if (c.width !== r.size) { c.width = c.height = r.size; }
      c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(r[this.view]), r.size, r.size), 0, 0);
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Output

    #fillTargets() {
      if (!this.targetSel) return;
      const current = (this.targetSel && this.targetSel.get());
      const options = this.sheets.length ? this.sheets.map((s) => [s.key, s.id]) : [["", "— abre la carpeta —"]];
      this.targetSel.input.replaceChildren(...options.map(([v, t]) => h("option", { value: v }, t)));
      if (options.some(([v]) => v === current)) this.targetSel && this.targetSel.set(current);
    }

    #baseName() {
      const top = this.slots.top.key ? this.images.get(this.slots.top.key) : null;
      return (top?.name ?? "bloque") + `_${this.piece.shape}_${this.slots.top.cx}_${this.slots.top.cy}`;
    }

    async #download() {
      if (!this.result) return;
      const S = this.result.size, k = this.exportScale;
      let n = 0;
      for (let i = 0; i < MAPS.length; i++) {
        if (!this.mapChecks[i].get()) continue;
        const [key, suffix] = MAPS[i];
        const rgba = k > 1 ? E.upscale(this.result[key], S, k) : this.result[key];
        downloadBlob(await encodePng(S * k, S * k, new Uint8ClampedArray(rgba)), `${this.#baseName()}_${this.previewId}${suffix}${k > 1 ? "@" + k + "x" : ""}.png`);
        n++;
      }
      this.studio.setStatus(n ? `Descargados ${n} PNG.` : "Marca qué mapas descargar.", n ? "ok" : "warn");
    }

    /** One PNG per checked map, the variants side by side in save order. */
    async #downloadVariants() {
      const all = this.#allVariantResults();
      if (!all.length) return;
      const k = this.exportScale;
      let n = 0;
      for (let m = 0; m < MAPS.length; m++) {
        if (!this.mapChecks[m].get()) continue;
        const [key, suffix] = MAPS[m];
        downloadBlob(await Cells.strip(all.map((a) => a.result), key, k), `${this.#baseName()}_variantes${suffix}${k > 1 ? "@" + k + "x" : ""}.png`);
        n++;
      }
      this.studio.setStatus(n ? `Descargadas ${n} tiras con ${all.length} variantes: ${all.map((a) => a.variant.id).join(", ")}.` : "Marca qué mapas descargar.", n ? "ok" : "warn");
    }

    #targetSheet() {
      const sheet = this.sheets.find((s) => s.key === (this.targetSel && this.targetSel.get()));
      if (!this.project || !sheet) {
        this.studio.toast("Abre la carpeta del proyecto y elige la hoja destino.", { kind: "warn" });
        return null;
      }
      return sheet;
    }

    async #saveToAtlas() {
      if (!this.result) return;
      const sheet = this.#targetSheet();
      if (!sheet) return;
      try {
        await this.studio.busy(this.#writeCells(sheet, [{ cell: this.targetCell.get(), result: this.result }]));
      } catch (err) {
        this.studio.toast("No pude guardar.", { kind: "bad", detail: err.message });
      }
    }

    /** Every variant in its own cell, row by row from the chosen cell, then the tile's "art" map for them. */
    async #saveVariantsToAtlas() {
      if (!this.result) return;
      const sheet = this.#targetSheet();
      if (!sheet) return;
      try {
        await this.studio.busy((async () => {
          const all = this.#allVariantResults();
          const S = all[0].result.size;
          const sheetImg = await decodePng(await sheet.entry.handle.getFile());
          const cells = Cells.layoutCells(this.targetCell.get(), all.length, Math.floor(sheetImg.w / S));
          const items = all.map(({ variant, result }, i) => ({ variant, result, cell: cells[i] }));
          await this.#writeCells(sheet, items, sheetImg);
          this.snippetEl.value = Sh.artSnippet(this.piece.shape, items);
          this.#copySnippet(true);
        })());
      } catch (err) {
        this.studio.toast("No pude guardar.", { kind: "bad", detail: err.message });
      }
    }

    /** Hands every variant to the Atlas tab, which places them where the user clicks and offers to make the tile. */


    /** Público: usado por el hub Crear (overlay). Devuelve true si se aplicó. */
    applyToComposer() {
      return this.#addToComposer(true);
    }

    /** facing del generador → etiqueta de vista del Composer */
    #facingToView(facing) {
      if (facing === "back") return "back";
      if (facing === "left" || facing === "right") return "horizontal";
      return "front";
    }

    /**
     * Aplica al Composer: cada variante (frente/atrás/…) = un grupo con su etiqueta de vista.
     * Si solo hay una, va al grupo seleccionado (o crea uno).
     */
    #addToComposer(fromHub = false) {
      if (!this.result) {
        this.studio.toast("Genera una pieza antes de añadirla", { kind: "warn" });
        return false;
      }
      const name = (this.#baseName && this.#baseName()) || ("bloque_" + (this.piece?.shape || "cube"));
      let all = [];
      try { all = this.#allVariantResults?.() || []; } catch { all = []; }
      const orientations = {};
      if (all.length > 1) {
        for (const { variant: v, result: r } of all) {
          if (!r?.color) continue;
          const view = this.#facingToView(v.facing);
          // primera de cada view gana; front/back prioritarios
          if (!orientations[view]) {
            orientations[view] = {
              color: r.color, normal: r.normal, depth: r.depth, size: r.size,
            };
          }
        }
      }
      const payload = all.length > 1 && Object.keys(orientations).length
        ? { size: this.result.size, color: this.result.color, normal: this.result.normal, orientations }
        : this.result;
      const meta = {
        name,
        source: "bloque",
        recipe: this.getRecipe(),
        replaceTarget: this.editTarget || null,
      };
      const ok = Aura.composerTool?.queueResult?.(payload, meta);
      if (!ok) {
        this.studio.toast("Composer no disponible", { kind: "warn" });
        return false;
      }
      const wasEdit = !!this.editTarget;
      this.editTarget = null;
      if (!fromHub) {
        try { Aura.storage.prefs.set("create:mode", "composer"); } catch {}
        this.studio.activate?.("create");
        this.studio.tools?.find?.((t) => t.id === "create")?.show?.("composer");
      }
      const n = Object.keys(orientations).length || 1;
      this.studio.toast(wasEdit
        ? "Capa actualizada en el Composer"
        : (n > 1
          ? ("Bloque: " + n + " orientaciones en el Composer")
          : "Bloque añadido al Composer"), { kind: "ok" });
      return true;
    }

    #sendCurrentToAtlas() {
      if (!this.result) {
        this.studio.toast("Genera una pieza primero", { kind: "warn" });
        return;
      }
      const S = this.result.size || 64;
      this.studio.pendingPlacement = {
        label: "Bloque",
        name: "",
        kind: "block",
        size: S,
        sheetKey: null,
        items: [{
          color: new Uint8ClampedArray(this.result.color),
          normal: this.result.normal ? new Uint8ClampedArray(this.result.normal) : null,
          label: "bloque",
        }],
        buildTile: (coords) => coords?.[0] ? { art: { default: { front: coords[0] } } } : null,
        snippet: (coords) => coords?.[0]
          ? '"art": { "default": { "front": [' + coords[0][0] + ", " + coords[0][1] + "] } }"
          : "",
      };
      this.studio.toast("Elige una celda en el Atlas", { kind: "ok" });
      this.studio.activate("atlas");
    }

    #sendVariantsToAtlas() {
      if (!this.result) {
        this.studio.toast("Genera una pieza primero", { kind: "warn" });
        return;
      }
      let all = [];
      try { all = this.#allVariantResults(); } catch { all = []; }
      if (!all.length) {
        this.#sendCurrentToAtlas();
        return;
      }
      const S = all[0].result.size || 64;
      const items = all.map(({ variant: v, result: r }) => ({
        color: new Uint8ClampedArray(r.color),
        normal: r.normal ? new Uint8ClampedArray(r.normal) : null,
        label: v.label || v.id || "var",
      }));
      this.studio.pendingPlacement = {
        label: "Bloque variantes",
        name: "",
        kind: "block",
        size: S,
        sheetKey: null,
        items,
        buildTile: (coords) => {
          if (!coords?.length) return null;
          const art = { default: {} };
          all.forEach(({ variant: v }, i) => {
            const key = v.facing || "front";
            if (coords[i]) art.default[key] = coords[i];
          });
          return { art };
        },
        snippet: (coords) => {
          if (!coords?.length) return "";
          const lines = all.map(({ variant: v }, i) => {
            const cell = coords[i] || coords[0];
            const key = v.facing || "front";
            return '    "' + key + '": [' + cell[0] + ", " + cell[1] + "]";
          });
          return '"art": { "default": {\n' + lines.join(",\n") + "\n  } }";
        },
      };
      this.studio.toast("Atlas: " + items.length + " variantes. Haz clic en una celda.", { kind: "ok" });
      this.studio.activate("atlas");
    }

        async #copySnippet(quiet = false) {
      if (!this.snippetEl.value) { if (!quiet) this.studio.toast("Guarda las variantes primero.", { kind: "warn" }); return; }
      try {
        await navigator.clipboard.writeText(this.snippetEl.value);
        if (!quiet) this.studio.toast("\"art\" copiado.", { kind: "ok" });
      } catch {
        // Clipboard needs a focused, permitted page; the text stays selectable in the box.
        this.snippetEl.select();
      }
    }

    /** Pastes results into cells of the sheet (and the normals into its _n), keeping a backup to restore. */
    async #writeCells(sheet, items, sheetImg = null) {
      const ctx = { project: this.project, studio: this.studio };
      const done = await Cells.writeCells(ctx, sheet, items, { saveN: this.saveN.get(), sheetImg });
      this.images.delete(sheet.key);
      if (this.pickerKey === sheet.key) await this.#selectSource(sheet.key, sheet);
      Cells.announce(ctx, sheet, items, done);
    }
  }

  Aura.blocksTool = { blocksTool };
})(window.Aura ??= {});
