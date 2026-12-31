"use strict";

// Atlas: the tile sheets as the game uses them. Cells are selected, moved, swapped, copied and emptied right on the PNG,
// and every move takes the sheet's normal maps along (_n, _d…) and rewrites the [x, y] of every tile JSON that points
// at those cells, so sprites, maps and data never disagree. The inspector edits the tiles themselves (form or raw JSON),
// creates new ones on a cell, and receives what the Crear tab sends ("Enviar al Atlas"). One undo history covers pixels
// and JSON together; Ctrl+S writes only the files that changed, with a backup to put them back.
(function (Aura) {
  const { h, clear, rafThrottle } = Aura.dom;
  const { History } = Aura.history;
  const { Viewport } = Aura.viewport;
  const { prefs } = Aura.storage;
  const { readText, writeHandle, writeInDir, stripExt } = Aura.fs;
  const { section, select, segmented, checkbox } = Aura.controls;
  const { listSheets } = Aura.sheetFiles;
  const { addToMgcb } = Aura.mgcb;
  const { COMPANIONS, SheetImage } = Aura.atlasLayers;
  const T = Aura.atlasTiles;
  const PV = Aura.atlasPreview;
  const FLOAT_PREVIEW_PX = 220;   // widest the floating preview draws a piece
  const IC = Aura.atlasIcons;
  const Tint = Aura.tint;
  const TP = Aura.tintPanel;

  const ck = (x, y) => x + "," + y;
  const pk = (key) => key.split(",").map(Number);
  const sortCells = (cells) => cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  // Maps whose pixels point somewhere: mirroring the picture has to mirror the direction too, or the light comes from
  // the wrong side. The generator writes R = screen right, G = screen up (blocks/engine.js), so a horizontal flip
  // inverts R and a vertical one inverts G.
  const DIRECTIONAL_LAYERS = new Set(["_n", "_d"]);

  function flipBlock(src, w, h, flipX, flipY, directional) {
    const out = new Uint8ClampedArray(src.length);
    for (let y = 0; y < h; y++) {
      const sy = flipY ? h - 1 - y : y;
      for (let x = 0; x < w; x++) {
        const sx = flipX ? w - 1 - x : x;
        const s = (sy * w + sx) * 4, d = (y * w + x) * 4;
        const lit = directional && src[s + 3] > 0;
        out[d] = lit && flipX ? 255 - src[s] : src[s];
        out[d + 1] = lit && flipY ? 255 - src[s + 1] : src[s + 1];
        out[d + 2] = src[s + 2];
        out[d + 3] = src[s + 3];
      }
    }
    return out;
  }

  const TINT_TAG = "biome_tinted";
  const isTinted = (tile) => Array.isArray(tile?.tags) && tile.tags.some((t) => String(t).toLowerCase() === TINT_TAG);

  // Starting points for "Nuevo tile": the keys a fresh tile of that kind needs, nothing the game already defaults.
  const TILE_KINDS = [
    ["block", "Bloque", { type: "solid", hardness: 1 }],
    ["plant", "Planta", { type: "solid", hardness: 0, collision: "none", shaderEffect: "wind" }],
    ["art", "Solo arte", {}],
  ];

  const FORM_FIELDS = [
    { key: "name", label: "Nombre", kind: "text" },
    { key: "id", label: "Id", kind: "text", hint: "del nombre" },
    { key: "type", label: "Tipo", kind: "select", options: ["", "solid", "liquid", "air"] },
    { key: "hardness", label: "Dureza", kind: "number", hint: "-1 = irrompible" },
    { key: "tags", label: "Etiquetas", kind: "tags", hint: "wood, flammable…" },
    { key: "shaderEffect", label: "Efecto", kind: "select", options: ["", "none", "wind", "wind_tall", "water", "glass"] },
    { key: "collision", label: "Colisión", kind: "select", options: ["", "none", "full"] },
    { key: "luminosity", label: "Luz", kind: "number", hint: "0" },
  ];

  // Every key TileInfo reads from a tile (TileData.ParseTileList), grouped like the game thinks of them. "path" is the key,
  // dotted for objects ("placement.on"); a value equal to "def" is left out of the file, as the game falls back to it.
  // kinds: text · number · check · select · tags · list (strings) · color · range ([a, b]) · vec3 · attach · drops ·
  // collision · json (the rare structured keys: layers, flow, colour variants, snowfall).
  const KNOWN_TAGS = ["fragile", "stackable", "transparent", "see_through", "no_collision", "liquid", "requires_solid_ground",
    "leaf", "log", "slab", "flammable", "biome_tinted", "herb", "wood", "snow", "flicker", "needs_pickaxe", "needs_axe",
    "needs_shovel", "gravity", "anchor", "heat", "danger", "tiny", "door", "trapdoor"];
  // "conditions" (TileConditions.cs): the same rules for each moment — place, spawn (world generation), grow and work
  // (stations). Every rule is optional; together they must all hold.
  const conditionFields = (moment) => [
    { path: `conditions.${moment}.light`, label: "Luz (0–1)", kind: "range", hint: ["mín", "máx"], title: "1 = cielo abierto. Una seta quiere poca: 0 – 0,3" },
    { path: `conditions.${moment}.sky`, label: "Cielo", kind: "select", options: ["", "open", "covered"], labels: { "": "da igual", open: "abierto encima", covered: "con techo encima" } },
    { path: `conditions.${moment}.temperature`, label: "Temperatura", kind: "range", hint: ["mín", "máx"], title: "La del bioma, 0–1" },
    { path: `conditions.${moment}.humidity`, label: "Humedad", kind: "range", hint: ["mín", "máx"], title: "La del bioma, 0–1" },
    { path: `conditions.${moment}.water`, label: "Agua a ≤ celdas", kind: "number", hint: "1–8", title: "Agua en ese radio, a su nivel o el de abajo" },
    { path: `conditions.${moment}.on`, label: "Sobre (bloque de abajo)", kind: "list", hint: "ids o #tags" },
    { path: `conditions.${moment}.notOn`, label: "Nunca sobre", kind: "list", hint: "ids o #tags" },
    { path: `conditions.${moment}.height`, label: "Altura (tiles)", kind: "levels", hint: ["mín", "máx"], title: "El nivel de la celda. Solo mínimo = «al menos»" },
    { path: `conditions.${moment}.depth`, label: "Techo encima (tiles)", kind: "levels", hint: ["mín", "máx"], title: "Tiles entre la celda y el cielo abierto: 0 = a cielo abierto; una cueva profunda, 10 o más" },
    { path: `conditions.${moment}.biomes`, label: "Solo en biomas", kind: "list", hint: "ids; «ocean» = mar abierto" },
    { path: `conditions.${moment}.notBiomes`, label: "Nunca en biomas", kind: "list", hint: "ids" },
    { path: `conditions.${moment}.seasons`, label: "Estaciones", kind: "seasons", title: "Velocidad por estación: vacío = 1 (normal), 0,5 = la mitad, 0 = no. Sin estaciones en el juego todavía, cuenta como 1" },
  ];
  const TILE_GROUPS = [
    { id: "basic", title: "Básico", open: true, fields: [
      { path: "name", label: "Nombre", kind: "text" },
      { path: "id", label: "Id", kind: "text", hint: "del nombre" },
      { path: "type", label: "Tipo", kind: "select", options: ["", "solid", "liquid", "air"], free: true, title: "«liquid» fluye; el resto es libre (se usa para polvo y sonidos)" },
      { path: "hardness", label: "Dureza", kind: "number", hint: "-1 = irrompible", def: -1 },
      { path: "harvestTier", label: "Tier mínimo", kind: "number", hint: "0", def: 0, title: "Tier de herramienta necesario para que suelte sus drops" },
      { path: "tags", label: "Etiquetas", kind: "tags" },
      { path: "drops", label: "Suelta", kind: "drops" },
    ] },
    { id: "light", title: "Luz", fields: [
      { path: "luminosity", label: "Luz", kind: "number", hint: "0", def: 0 },
      { path: "lightColor", label: "Color", kind: "color" },
      { path: "lightRadius", label: "Radio", kind: "number", hint: "400", def: 400 },
      { path: "lightVerticalFalloff", label: "Caída vertical", kind: "number", hint: "4", def: 4 },
      { path: "lightOpacity", label: "Opacidad a luz", kind: "number", hint: "auto", title: "Cuánto frena la luz de antorchas (0–15). Vacío = según el tile" },
      { path: "sunOpacity", label: "Opacidad al sol", kind: "number", hint: "auto", title: "Cuánto frena el sol (0–15). Vacío = según el tile" },
    ] },
    { id: "shape", title: "Forma y dibujo", fields: [
      { path: "collision", label: "Colisión", kind: "collision" },
      { path: "rotatable", label: "Se puede girar (R)", kind: "check", def: false },
      { path: "rotatableVertical", label: "Se puede poner boca abajo", kind: "check", def: false },
      { path: "shaderEffect", label: "Efecto", kind: "select", options: ["", "none", "wind", "wind_tall", "water", "glass"] },
      { path: "sheetId", label: "Hoja propia", kind: "text", hint: "la del archivo", title: "Atlas de este tile si no es el de su archivo" },
      { path: "pathMalus", label: "Coste al pisar (IA)", kind: "number", hint: "0", def: 0 },
    ] },
    { id: "place", title: "Colocación y hábitat", fields: [
      { path: "placement.attach", label: "Se apoya en", kind: "attach" },
      { path: "placement.on", label: "Solo sobre", kind: "list", hint: "ids o #tags; vacío = cualquier sólido" },
      { path: "placement.notOn", label: "Nunca sobre", kind: "list", hint: "ids o #tags" },
      { path: "placement.dropsWithoutSupport", label: "Se rompe si pierde el apoyo", kind: "check", def: true },
      { path: "habitat", label: "Hábitat", kind: "select", options: ["", "land", "submerged", "emergent", "floating"] },
      { path: "spawnOn", label: "Aparece sobre", kind: "list", hint: "ids o #tags (generación)" },
      { path: "tillsTo", label: "La azada lo convierte en", kind: "text", hint: "id de tile" },
    ] },
    { id: "growth", title: "Crecimiento", fields: [
      { path: "growth.type", label: "Tipo", kind: "select", options: ["", "column", "revert"], labels: { "": "por etapas", column: "columna", revert: "revertir" } },
      { path: "growth.next", label: "Siguiente etapa", kind: "text", hint: "id de tile" },
      { path: "growth.middle", label: "Tile del medio", kind: "text", hint: "columna" },
      { path: "growth.top", label: "Tile de arriba", kind: "text", hint: "columna" },
      { path: "growth.maxHeight", label: "Altura máx.", kind: "number", hint: "0 = hasta topar" },
      { path: "growth.into", label: "Se convierte en", kind: "text", hint: "revertir" },
      { path: "growth.days", label: "Días por paso", kind: "range", hint: ["mín", "máx"] },
      { path: "growth.light", label: "Luz (0–1)", kind: "range", hint: ["mín", "máx"], title: "Forma antigua: mejor en «Condiciones: crecer»" },
      { path: "growth.climate.temperature", label: "Temperatura", kind: "range", hint: ["mín", "máx"], title: "Forma antigua: mejor en «Condiciones: crecer»" },
      { path: "growth.climate.humidity", label: "Humedad", kind: "range", hint: ["mín", "máx"], title: "Forma antigua: mejor en «Condiciones: crecer»" },
      { path: "growth.nearWater", label: "Agua a ≤ celdas", kind: "number" },
      { path: "growth.waterBoost", label: "Acelera con agua ×", kind: "number" },
      { path: "growth.fertilizer", label: "Abonos", kind: "list", hint: "ids de items" },
      { path: "growth.unlessPlanted", label: "No revierte si tiene planta", kind: "check", def: false },
      { path: "growth.unlessWater", label: "No revierte con agua a ≤", kind: "number" },
    ] },
    { id: "cond-place", title: "Condiciones: colocar", fields: conditionFields("place") },
    { id: "cond-spawn", title: "Condiciones: generar", fields: conditionFields("spawn") },
    { id: "cond-grow", title: "Condiciones: crecer", fields: conditionFields("grow") },
    { id: "cond-work", title: "Condiciones: funcionar", fields: conditionFields("work") },
    { id: "station", title: "Estación y almacén", fields: [
      { path: "interactable", label: "Se puede usar (clic)", kind: "check", def: false },
      { path: "stationType", label: "Estación", kind: "select", options: ["", "workbench", "furnace", "crucible", "cauldron", "campfire", "engraving_table", "scribe_table", "smithing_table", "storage"], free: true },
      { path: "stationSlots", label: "Ranuras", kind: "number", def: 0 },
      { path: "openSound", label: "Sonido al abrir", kind: "text", hint: "id de sonido" },
      { path: "closeSound", label: "Sonido al cerrar", kind: "text", hint: "id de sonido" },
      { path: "storage.columns", label: "Almacén: columnas", kind: "number" },
      { path: "storage.rows", label: "Almacén: filas", kind: "number" },
      { path: "storage.double", label: "Cofre doble", kind: "double" },
    ] },
    { id: "emitter", title: "Emisor (llama, sonido)", fields: [
      { path: "emitter.effect", label: "Efecto", kind: "text", hint: "sprite_effects.json" },
      { path: "emitter.sound", label: "Sonido en bucle", kind: "text", hint: "id de sonido" },
      { path: "emitter.default", label: "Punto", kind: "vec3" },
      { path: "emitter.wall", label: "Punto en pared", kind: "vec3" },
    ] },
    { id: "more", title: "Avanzado", fields: [
      { path: "layers", label: "Capas (nieve…)", kind: "json", title: "[{ \"name\", \"height\", \"art\", \"drops\" }, …]" },
      { path: "snowfall", label: "Nevada", kind: "json" },
      { path: "flow", label: "Flujos (líquidos)", kind: "json" },
      { path: "colorVariants", label: "Variantes de color", kind: "json" },
      { path: "allowedTiles", label: "allowedTiles (antiguo)", kind: "list", title: "Forma antigua de placement.on: muévelo allí" },
    ] },
  ];

  // Every key ItemRegistry.ParseItem reads, by item type ("types": the groups that only apply to some). Enum lists hold
  // the values the project uses; the selects marked free take any other a mod or a new enum value needs.
  const ITEM_TYPES = ["MiscItem", "Material", "ConsumableItem", "TileItem", "ToolItem", "EquipItem", "MeleeWeapon", "RangedWeapon", "MagicWeapon", "RuneItem", "MagicPaperItem"];
  const WEAPONS = ["MeleeWeapon", "RangedWeapon", "MagicWeapon"];
  const ITEM_GROUPS = [
    { id: "common", title: "Básico", open: true, fields: [
      { path: "name", label: "Nombre", kind: "text" },
      { path: "id", label: "Id", kind: "text", hint: "del nombre" },
      { path: "desc", label: "Descripción", kind: "text" },
      { path: "type", label: "Tipo", kind: "select", options: ITEM_TYPES, required: true },
      { path: "maxStack", label: "Pila máx.", kind: "number", hint: "1", def: 1 },
      { path: "sheetId", label: "Hoja del icono", kind: "text", hint: "la del archivo" },
    ] },
    { id: "misc", title: "Material", types: ["MiscItem", "Material"], fields: [
      { path: "itemType", label: "Clase", kind: "select", options: ["", "Material", "None", "Key", "Quest"], free: true },
    ] },
    { id: "tile", title: "Coloca", types: ["TileItem"], open: true, fields: [
      { path: "tile", label: "Tile", kind: "text", hint: "id del tile" },
      { path: "tileType", label: "tileType", kind: "text", title: "Grupo del tile (antiguo; se sigue leyendo)" },
    ] },
    { id: "consumable", title: "Consumible", types: ["ConsumableItem"], open: true, fields: [
      { path: "consumableType", label: "Clase", kind: "select", options: ["Food", "Potion"], free: true, required: true },
      { path: "consumeDuration", label: "Tarda (s)", kind: "number", hint: "0", def: 0 },
      { path: "effects", label: "Efectos", kind: "effects" },
    ] },
    { id: "tool", title: "Herramienta", types: ["ToolItem"], open: true, fields: [
      { path: "toolType", label: "Herramienta", kind: "select", options: ["Pickaxe", "Axe", "Shovel", "Hoe", "Hammer"], free: true, required: true },
      { path: "tier", label: "Tier", kind: "number", hint: "0", def: 0 },
      { path: "maxDurability", label: "Durabilidad", kind: "number", hint: "0 = infinita", def: 0 },
    ] },
    { id: "weapon", title: "Arma", types: WEAPONS, open: true, fields: [
      { path: "meleeType", label: "Cuerpo a cuerpo", kind: "select", options: ["Dagger", "Sword", "Spear", "Greatsword"], free: true, onlyFor: ["MeleeWeapon"], required: true },
      { path: "rangedType", label: "A distancia", kind: "select", options: ["Bow", "Longbow", "Crossbow"], free: true, onlyFor: ["RangedWeapon"], required: true },
      { path: "magicType", label: "Mágica", kind: "select", options: ["Staff", "Grimoire", "Wand"], free: true, onlyFor: ["MagicWeapon"], required: true },
      { path: "baseDamage", label: "Daño", kind: "number", required: true },
      { path: "grip", label: "Agarre", kind: "select", options: ["", "OneHanded", "TwoHanded", "Versatile", "Bow"], labels: { "": "(según el tipo)" } },
      { path: "material", label: "Material", kind: "text", hint: "wood" },
      { path: "maxDurability", label: "Durabilidad", kind: "number", hint: "0", def: 0 },
      { path: "attackSpeed", label: "Velocidad", kind: "number", hint: "1", def: 1, onlyFor: ["MeleeWeapon"] },
      { path: "basePenetration", label: "Penetración", kind: "number", def: 0, onlyFor: ["MeleeWeapon"] },
      { path: "baseCritChance", label: "Prob. crítico", kind: "number", def: 0, onlyFor: ["MeleeWeapon"] },
      { path: "baseCritDamage", label: "Daño crítico", kind: "number", def: 0, onlyFor: ["MeleeWeapon"] },
      { path: "baseAttackRange", label: "Alcance extra", kind: "number", def: 0, onlyFor: ["MeleeWeapon"] },
      { path: "baseKnockbackForce", label: "Empuje", kind: "number", def: 0, onlyFor: ["MeleeWeapon"] },
      { path: "baseMagicDamageBonus", label: "Bonus mágico", kind: "number", def: 0, onlyFor: ["MeleeWeapon"] },
      { path: "baseRuneAmplification", label: "Amplif. de runas", kind: "number", def: 0, onlyFor: ["MeleeWeapon"] },
      { path: "maxAmmo", label: "Munición máx.", kind: "number", def: 0, onlyFor: ["RangedWeapon"] },
      { path: "spellPower", label: "Poder mágico", kind: "number", def: 0, onlyFor: ["MagicWeapon"] },
      { path: "spellSlotCount", label: "Hechizos", kind: "number", hint: "1", def: 1, onlyFor: ["MagicWeapon"] },
    ] },
    { id: "equip", title: "Equipo", types: ["EquipItem"], open: true, fields: [
      { path: "equipSlot", label: "Ranura", kind: "select", options: ["Head", "Chest", "Legs", "Feet", "Hands", "Arms", "Necklace", "Earring", "Bag"], free: true, required: true },
      { path: "maxDurability", label: "Durabilidad", kind: "number", def: 0 },
      { path: "runeSlotCount", label: "Ranuras de runa", kind: "number", def: 0 },
      { path: "modSlotCount", label: "Ranuras de mod", kind: "number", def: 0 },
      { path: "baseDefense", label: "Defensa", kind: "number", def: 0 },
      { path: "basePhysicalResist", label: "Resist. física", kind: "number", def: 0 },
      { path: "baseMagicResist", label: "Resist. mágica", kind: "number", def: 0 },
      { path: "baseMovementSpeed", label: "Velocidad", kind: "number", def: 0 },
      { path: "baseStaminaRegenBonus", label: "Regen. estamina", kind: "number", def: 0 },
      { path: "baseManaRegenBonus", label: "Regen. maná", kind: "number", def: 0 },
    ] },
    { id: "rune", title: "Runa", types: ["RuneItem"], open: true, fields: [
      { path: "categories", label: "Categorías", kind: "list", hint: "Fire, Area…" },
      { path: "role", label: "Rol", kind: "select", options: ["", "Effect", "Modifier"], labels: { "": "(Effect)" } },
      { path: "isPassive", label: "Pasiva", kind: "check", def: false },
      { path: "adjective", label: "Adjetivo", kind: "text", hint: "Mighty…" },
      { path: "effectData.amount", label: "Cantidad", kind: "number" },
      { path: "effectData.duration", label: "Duración (s)", kind: "number" },
      { path: "effectData.tickInterval", label: "Cada (s)", kind: "number" },
    ] },
    { id: "hold", title: "En la mano y modelo", fields: [
      { path: "model", label: "Modelo", kind: "list", hint: "archivo.glb|Nodo, …", single: true },
      { path: "textureSheet", label: "Textura del modelo", kind: "text", hint: "materials" },
      { path: "offhand", label: "Va en la mano secundaria", kind: "check", def: false },
      { path: "holdPose", label: "Pose", kind: "text", hint: "TorchInHand…" },
      { path: "heldEffect.node", label: "Efecto: nodo", kind: "text", hint: "Torch_Flame" },
      { path: "heldEffect.effect", label: "Efecto: nombre", kind: "text", hint: "el del tile" },
      { path: "heldEffect.offset", label: "Efecto: desplazamiento", kind: "vec3" },
      { path: "light", label: "Luz en la mano", kind: "json", title: "La de su tile en los items de tile" },
    ] },
  ];

  // What "Nuevo item" writes: a stackable material, the most common kind of icon added to a sheet.
  const NEW_ITEM = { type: "MiscItem", maxStack: 64, itemType: "Material" };

  const getPath = (obj, path) => path.split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), obj);

  function atlasTool() {
    return new AtlasTool();
  }

  class AtlasTool {
    id = "atlas";
    title = "Atlas";
    project = null;
    docs = [];
    refs = [];
    sheets = [];
    sheet = null;           // the open sheet (sheetFiles entry of an atlas)
    img = null;             // its SheetImage
    grid = { w: 64, h: 64 };
    view = "";              // layer shown: "" colour, "_n", "_d"…
    showMarks = true;
    selection = new Set();  // "x,y" grid cells
    tile = null;            // tile object open in the inspector
    pending = null;         // a placement sent from Crear, waiting for its cell
    placed = null;          // the last placement, until a tile is made for it
    picking = null;         // { label, apply(cell) } while the next click sets an art coordinate
    history = new History({ limit: 200 });
    tint = Tint.merge(prefs.get("atlas:tint", {}));
    biomes = [Tint.DEFAULT_TINT];
    grayPreview = false;    // show the selection converted to grey before applying it
    #version = 0;           // bumped on every change, for the drawing caches below
    #tintCache = null;
    #grayCache = null;
    #hover = null;
    #drag = null;
    #sheetRefs = [];
    #groups = { cells: new Map(), groups: [] };
    #cellRefs = new Map();
    #artCells = new Set();
    #pendingDestWrites = []; // hojas destino pendientes de guardar tras mover celdas

    // -----------------------------------------------------------------------------------------------------------------
    // Setup

    mount(host, studio) {
      this.studio = studio;
      this.showMarks = prefs.get("atlas:marks", true);
      this.showCoords = prefs.get("atlas:coords", false);
      this.showGroups = prefs.get("atlas:groups", true);
      // Moves and swaps carry only the pixels: no tile or item JSON is rewritten. Off by default — following the art is
      // what keeps sprites and data in step; this is for re-arranging what is drawn without touching what uses it.
      this.pixelsOnly = prefs.get("atlas:pixelsOnly", false);
      host.appendChild(this.#buildLayout());
      this.vp = new Viewport(this.canvas);
      this.vp.on("change", () => this.#draw());
      new ResizeObserver(() => this.#draw()).observe(this.viewEl);
      this.history.on("change", () => this.#changed());
      this.#bindPointer();
      this.#bindImageImport();
      this.#registerCommands();
      this.#renderAll();
    }

    async activate() {
      this.active = true;
      this.#draw();
      const p = this.studio.pendingPlacement;
      this.studio.pendingPlacement = null;
      await this.#refreshIfChanged();
      if (p) this.#beginPlacement(p);
    }

    // Crear's "Guardar en el atlas", Aseprite or a text editor may have written the files while this tab held them.
    // Untouched here, they are simply read again; with edits pending, saving asks before overwriting (#confirmOverwrite).
    async #refreshIfChanged() {
      if (!this.img || this.history.dirty) return;
      const changed = await this.#changedOnDisk();
      if (!changed.length) return;
      await this.studio.busy(this.#loadDocs());
      await this.#loadSheet(this.sheet, false);
      this.studio.setStatus("Releído (cambió fuera del Atlas): " + changed.join(", ") + ".", "ok");
    }

    async #changedOnDisk() {
      return [...(await this.img.changedOnDisk()), ...(await T.docsChangedOnDisk(this.docs))];
    }

    deactivate() {
      this.active = false;
      this.picking = null;
    }

    isDirty() { return this.history.dirty || Aura.lang.dirty || !!(this.#pendingDestWrites && this.#pendingDestWrites.length); }
    dirtyLabel() { return "El atlas"; }

    async onProject(project) {
      this.project = project;
      this.biomes = await Tint.listBiomes(project);
      this.sheets = listSheets(project).filter((s) => s.atlas);
      if (this.history.dirty) {
        // Reloading would throw away the edits; the list is refreshed and the open sheet stays as it is.
        this.studio.toast("Carpeta releída. El atlas tiene cambios sin guardar: los mantengo.", { kind: "warn" });
        this.#renderSheets();
        return;
      }
      await this.studio.busy(this.#loadDocs());
      const keep = this.sheet && this.sheets.find((s) => s.key === this.sheet.key);
      const first = keep ?? this.sheets.find((s) => this.refs.some((r) => r.sheet === T.sheetKey(s.id))) ?? this.sheets[0];
      if (first) await this.#loadSheet(first, !keep);
      else this.#renderAll();
    }

    async #loadDocs() {
      this.docs = await T.loadDocs(this.project);
      this.refs = T.collectRefs(this.docs);
      const broken = this.docs.filter((d) => d.error);
      if (broken.length) {
        this.studio.toast(`${broken.length} archivo(s) de tiles o items no se pueden leer.`, {
          kind: "bad", detail: broken.map((d) => `${d.name}: ${d.error}`).join(" · "),
        });
      }

      // A comment at the head of a file is put back on save; one in the middle of an entry has nowhere to go once the
      // file is written again from the parsed tree, so that file stays read-only.
      const commented = this.docs.filter((d) => d.commented);
      if (commented.length) {
        this.studio.toast(`${commented.length} archivo(s) tienen comentarios por el medio.`, {
          kind: "info", detail: `${commented.map((d) => d.name).join(", ")} — se guardan igual: solo se reescribe lo que cambia, y lo demás queda como está. ` +
            "Un comentario dentro de un tile que cambie por algo que no sean sus coordenadas sí se pierde, y el guardado avisa de cuál.",
        });
      }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Layout

    #buildLayout() {
      this.sheetList = h("div", { class: "at-sheets scroll" });
      this.tileFilter = h("input", { type: "search", placeholder: "Buscar tile…", oninput: () => this.#renderTileList() });
      this.tileList = h("div", { class: "at-tiles scroll" });
      const left = h("div", { class: "at-left" },
        h("div", { class: "at-head" }, h("strong", null, "Hojas")),
        this.sheetList,
        h("div", { class: "at-head" }, this.tileFilter),
        this.tileList);

      this.viewSeg = h("div", { class: "seg" });
      this.marksBtn = h("button", { class: this.showMarks ? "on" : "", title: "Marcas: celdas usadas, referencias rotas, arte sin usar (M)",
        onclick: () => this.#toggleMarks() }, "Marcas");
      this.coordsBtn = h("button", { class: this.showCoords ? "on" : "", title: "Coordenadas [x, y] de cada celda, como van en el JSON (C)",
        onclick: () => this.#toggleCoords() }, "Coords");
      this.groupsBtn = h("button", { class: this.showGroups ? "on" : "",
        title: "Marca cada familia de tiles (arena, arena negra, cada madera, cada piedra…) según su JSON (G)",
        onclick: () => this.#toggleGroups() }, "Grupos");
      this.pixelsBtn = h("button", { class: this.pixelsOnly ? "on" : "",
        title: "Solo píxeles: mover e intercambiar celdas sin cambiar las coordenadas de los JSON (P)",
        onclick: () => this.#togglePixelsOnly() }, "Solo píxeles");
      this.undoBtn = h("button", { class: "icon", title: "Deshacer (Ctrl+Z)", onclick: () => this.history.undo() }, "↶");
      this.redoBtn = h("button", { class: "icon", title: "Rehacer (Ctrl+Y)", onclick: () => this.history.redo() }, "↷");
      this.saveBtn = h("button", { class: "primary", title: "Guardar la hoja, sus mapas y los JSON cambiados (Ctrl+S)", onclick: () => this.save() }, "Guardar");
      this.banner = h("div", { class: "at-banner", hidden: true });
      this.canvas = h("canvas", { class: "at-canvas", tabindex: 0 });
      this.float = h("div", { class: "at-float", hidden: true });
      this.viewEl = h("div", { class: "at-view" }, this.canvas, this.banner, this.float);
      const stage = h("div", { class: "at-stage" },
        h("div", { class: "at-toolbar" },
          this.viewSeg, this.marksBtn, this.coordsBtn, this.groupsBtn, this.pixelsBtn,
          h("button", { title: "Ver la hoja entera (F)", onclick: () => this.#fit() }, "Encajar"),
          h("button", { title: "Agrupar por material y familia, y ajustar el tamaño de la hoja",
            onclick: () => this.#reorganize() }, "Reorganizar"),
          h("span", { class: "grow" }),
          this.undoBtn, this.redoBtn, this.saveBtn),
        this.viewEl);

      this.panel = h("div", { class: "at-panel scroll" });
      this.root = h("div", { class: "at" }, left, stage, this.panel);
      return this.root;
    }

    #renderAll() {
      this.#renderSheets();
      this.#renderTileList();
      this.#renderViews();
      this.#renderPanel();
      this.#renderBanner();
      this.#updateToolbar();
      this.#draw();
    }

    #renderSheets() {
      clear(this.sheetList);
      if (!this.sheets.length) {
        this.sheetList.appendChild(h("div", { class: "empty-state" },
          this.project ? "Ningún atlases.json declara una hoja con su PNG." : "Abre la carpeta del proyecto para ver sus hojas."));
        return;
      }
      for (const s of this.sheets) {
        const key = T.sheetKey(s.id);
        const count = this.refs.filter((r) => r.sheet === key).length;
        this.sheetList.appendChild(h("div", {
          class: ["at-sheet", this.sheet?.key === s.key && "active"], title: s.path,
          onclick: () => this.#openSheet(s),
        },
          h("div", { class: "id" }, s.id, h("span", { class: "grow" }),
            s.has.n ? h("span", { class: "badge plain", title: "Tiene _n.png" }, "_n") : null,
            s.has.d ? h("span", { class: "badge plain", title: "Tiene _d.png" }, "_d") : null,
            h("span", { class: "badge plain", title: "Referencias de los JSON a esta hoja" }, count)),
          h("div", { class: "path" }, s.path)));
      }
    }

    #renderTileList() {
      clear(this.tileList);
      if (!this.sheet) return;
      const q = this.tileFilter.value.trim().toLowerCase();
      const byTile = new Map();
      for (const r of this.#sheetRefs) {
        if (!byTile.has(r.tile)) byTile.set(r.tile, []);
        byTile.get(r.tile).push(r);
      }
      // Items of this sheet without an "iconCoord" have no ref, but they belong here: listed last, so they can be opened
      // and given a cell. Tile items are left out — without an icon of their own they show their tile.
      const key = T.sheetKey(this.sheet.id);
      for (const doc of this.docs) {
        if (!T.isItemDoc(doc) || !doc.root) continue;
        for (const it of doc.root.tiles) {
          if (!it || byTile.has(it) || it.type === "TileItem" || T.docSheet(doc, it) !== key) continue;
          byTile.set(it, []);
        }
      }
      const rows = [...byTile].filter(([tile]) => !q || T.tileId(tile).includes(q) || T.tileLabel(tile).toLowerCase().includes(q));
      if (!rows.length) {
        this.tileList.appendChild(h("div", { class: "empty-state" }, q ? "Ningún tile coincide." : "Ningún tile usa esta hoja todavía."));
        return;
      }
      for (const [tile, refs] of rows) {
        const broken = refs.some((r) => !this.#refHasArt(r));
        const noIcon = !refs.length;
        this.tileList.appendChild(h("div", {
          class: ["at-tile", tile === this.tile && "active"],
          title: `${T.tileId(tile)} · ${this.#docOf(tile)?.name ?? ""}` + (noIcon ? " · sin iconCoord" : ""),
          onclick: () => this.#openTile(tile, true),
        }, h("span", { class: ["grow", noIcon && "faint"] }, T.tileLabel(tile)),
          broken ? h("span", { class: "badge bad", title: "Apunta a una celda vacía" }, "!") : null,
          noIcon ? h("span", { class: "badge warn", title: "Sin \"iconCoord\": el juego muestra el cuadrado de color. Selecciona una celda y usa «Usar la selección como icono»." }, "sin icono")
            : h("span", { class: "faint" }, refs.length)));
      }
    }

    #renderViews() {
      clear(this.viewSeg);
      const views = [["", "Color"], ["tint", "Bioma", "Los tiles biome_tinted como los pinta el juego, con el bioma de «Ver con»"],
        ...COMPANIONS.filter(([s]) => this.img?.has(s)).map(([s, label, title]) => [s, label, title])];
      if (!views.some(([v]) => v === this.view)) this.view = "";
      for (const [v, label, title] of views) {
        this.viewSeg.appendChild(h("button", { class: v === this.view ? "on" : "", title: title ?? "La hoja de color",
          onclick: () => { this.view = v; this.#renderViews(); this.#draw(); } }, label));
      }
    }

    #updateToolbar() {
      this.undoBtn.disabled = !this.history.canUndo;
      this.redoBtn.disabled = !this.history.canRedo;
      this.undoBtn.title = "Deshacer" + (this.history.undoLabel ? ": " + this.history.undoLabel : "") + " (Ctrl+Z)";
      this.redoBtn.title = "Rehacer" + (this.history.redoLabel ? ": " + this.history.redoLabel : "") + " (Ctrl+Y)";
      this.saveBtn.disabled = !this.history.dirty;
    }

    #toggleMarks() {
      this.showMarks = !this.showMarks;
      prefs.set("atlas:marks", this.showMarks);
      this.marksBtn.classList.toggle("on", this.showMarks);
      this.#draw();
    }

    #togglePixelsOnly() {
      this.pixelsOnly = !this.pixelsOnly;
      prefs.set("atlas:pixelsOnly", this.pixelsOnly);
      this.pixelsBtn.classList.toggle("on", this.pixelsOnly);
      this.studio.setStatus(this.pixelsOnly
        ? "Solo píxeles: mover no cambia ningún JSON — los tiles e items siguen apuntando a sus celdas."
        : "Mover lleva las coordenadas de los JSON con el arte.", this.pixelsOnly ? "warn" : "ok");
    }

    #toggleGroups() {
      this.showGroups = !this.showGroups;
      prefs.set("atlas:groups", this.showGroups);
      this.groupsBtn.classList.toggle("on", this.showGroups);
      this.#draw();
    }

    #toggleCoords() {
      this.showCoords = !this.showCoords;
      prefs.set("atlas:coords", this.showCoords);
      this.coordsBtn.classList.toggle("on", this.showCoords);
      this.#draw();
    }

    // Each family of tiles gets a tint, a border round its outside edge and its name, all read from the JSON: nothing
    // in the sheet or the files changes. Item sheets have no families.
    #drawGroups(g, rect, cw) {
      const { cells, groups } = this.#groups;
      for (const group of groups) {
        g.fillStyle = `hsla(${group.hue},80%,60%,.10)`;
        for (const [x, y] of group.cells) g.fillRect(...rect(x, y));
        g.strokeStyle = `hsla(${group.hue},85%,65%,.95)`;
        g.lineWidth = 2;
        g.beginPath();
        for (const [x, y] of group.cells) {
          const [rx, ry, rw, rh] = rect(x, y);
          const edge = (dx, dy, x0, y0, x1, y1) => {
            if (cells.get(ck(x + dx, y + dy)) !== group) { g.moveTo(x0, y0); g.lineTo(x1, y1); }
          };
          edge(0, -1, rx, ry + 1, rx + rw, ry + 1);
          edge(0, 1, rx, ry + rh - 1, rx + rw, ry + rh - 1);
          edge(-1, 0, rx + 1, ry, rx + 1, ry + rh);
          edge(1, 0, rx + rw - 1, ry, rx + rw - 1, ry + rh);
        }
        g.stroke();
      }
      if (cw < 18) return;
      g.font = "600 11px system-ui, sans-serif";
      g.textBaseline = "bottom";
      for (const group of groups) {
        const [x, y] = group.cells[0];
        const [rx, ry, , rh] = rect(x, y);
        const w = g.measureText(group.label).width + 8;
        g.fillStyle = `hsla(${group.hue},60%,22%,.92)`;
        g.fillRect(rx + 2, ry + rh - 16, w, 14);
        g.fillStyle = "#fff";
        g.fillText(group.label, rx + 6, ry + rh - 3);
      }
    }

    // "x,y" in each cell's corner. Brighter where the cell has art or a tile points at it; below ~26 px a label would
    // cover the art, so it is left out until the user zooms in (the status bar still shows the hovered cell).
    #drawCoords(g, rect, cw) {
      if (cw < 26) return;
      const size = Math.max(9, Math.min(13, Math.floor(cw / 6)));
      g.font = `600 ${size}px ui-monospace, Consolas, monospace`;
      g.textBaseline = "top";
      for (let y = 0; y < this.rows; y++) {
        for (let x = 0; x < this.cols; x++) {
          const k = x + "," + y;
          const used = this.#artCells.has(k) || this.#cellRefs.has(k);
          const [rx, ry] = rect(x, y);
          const label = `${x},${y}`;
          const w = g.measureText(label).width + 6;
          g.fillStyle = used ? "rgba(0,0,0,.72)" : "rgba(0,0,0,.35)";
          g.fillRect(rx + 1, ry + 1, w, size + 4);
          g.fillStyle = used ? "rgba(255,255,255,.95)" : "rgba(255,255,255,.4)";
          g.fillText(label, rx + 4, ry + 3);
        }
      }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Sheets

    async #openSheet(sheet) {
      if (sheet.key === this.sheet?.key) return;
      if (!(await this.#settleUnsaved())) return;
      await this.#loadSheet(sheet, true);
    }

    /** Before something that drops the edits in memory: save, discard (reloading the JSON from disk) or stay. */
    async #settleUnsaved() {
      if (!this.history.dirty) return true;
      const choice = await this.studio.askUnsaved("El atlas «" + (this.sheet?.id ?? "") + "»");
      if (choice === "save") return this.save();
      if (choice === "discard") {
        await this.studio.busy(this.#loadDocs());
        this.history.clear();
        return true;
      }
      return false;
    }

    async #loadSheet(sheet, fit) {
      try {
        const img = await this.studio.busy(new SheetImage(sheet).load(this.project));
        this.sheet = sheet;
        this.img = img;
      } catch (err) {
        this.studio.toast("No pude abrir la hoja.", { kind: "bad", detail: err.message });
        return;
      }
      this.history.clear();
      this.selection.clear();
      this.tile = null;
      this.placed = null;
      this.grid = this.#gridFor(sheet);
      this.#version++;
      this.#index();
      this.#renderAll();
      if (fit) requestAnimationFrame(() => this.#fit());
      for (const w of this.img.warnings) this.studio.toast(w, { kind: "warn" });
      if (this.#asepriteOf(sheet)) {
        this.studio.toast("Esta hoja tiene su .aseprite al lado.", {
          kind: "warn", detail: "Lo que cambies aquí se pisa si vuelves a exportar el PNG desde Aseprite. Edita en un solo sitio.",
        });
      }
      this.studio.setStatus(`«${sheet.id}»: ${this.img.w}×${this.img.h}, ${this.#sheetRefs.length} referencias, ${this.img.layers.size - 1} mapa(s) acompañando.`, "ok");
    }

    #asepriteOf(sheet) {
      const stem = sheet.path.replace(/\.png$/i, "");
      return this.project.get(stem + ".aseprite") ?? this.project.get(stem + ".ase");
    }

    // The size most of the sheet's references use; remembered per sheet once changed by hand.
    #gridFor(sheet) {
      const saved = prefs.get("atlas:grid:" + sheet.key, null);
      if (saved) return saved;
      const key = T.sheetKey(sheet.id), counts = new Map();
      for (const r of this.refs) if (r.sheet === key) counts.set(r.tw + "x" + r.th, (counts.get(r.tw + "x" + r.th) ?? 0) + 1);
      const best = [...counts].sort((a, b) => b[1] - a[1])[0];
      const [w, h] = best ? best[0].split("x").map(Number) : [T.CELL, T.CELL];
      return { w, h };
    }

    #setGrid(w, h) {
      if (!(w >= 4 && h >= 4)) return;
      this.grid = { w, h };
      prefs.set("atlas:grid:" + this.sheet.key, this.grid);
      this.selection.clear();
      this.#index();
      this.#renderAll();
    }

    get cols() { return this.img ? Math.floor(this.img.w / this.grid.w) : 0; }
    get rows() { return this.img ? Math.floor(this.img.h / this.grid.h) : 0; }

    // -----------------------------------------------------------------------------------------------------------------
    // Index: which references and which art each grid cell has. Rebuilt after every change — cheap next to a frame.

    #index() {
      this.refs = T.collectRefs(this.docs);
      this.#sheetRefs = [];
      this.#cellRefs = new Map();
      this.#artCells = new Set();
      if (!this.img) return;
      const key = T.sheetKey(this.sheet.id);
      for (const r of this.refs) {
        if (r.sheet !== key) continue;
        this.#sheetRefs.push(r);
        for (const c of this.#cellsOf(r)) {
          const k = ck(c[0], c[1]);
          if (!this.#cellRefs.has(k)) this.#cellRefs.set(k, []);
          this.#cellRefs.get(k).push(r);
        }
      }
      const { w, h } = this.grid;
      for (let y = 0; y < this.rows; y++) {
        for (let x = 0; x < this.cols; x++) if (this.img.hasArt(x * w, y * h, w, h)) this.#artCells.add(ck(x, y));
      }
      this.#indexGroups();
    }

    /** Which family each referenced cell belongs to; a cell two tiles share stays with the first one. */
    #indexGroups() {
      const cells = new Map(), byKey = new Map();
      for (const r of this.#sheetRefs) {
        if (T.isItemDoc(r.doc)) continue;
        const { key, label } = Aura.tileGroups.tileGroup(r.tile);
        for (const [x, y] of this.#cellsOf(r)) {
          if (cells.has(ck(x, y))) continue;
          let group = byKey.get(key);
          // The golden angle keeps neighbouring families apart in colour.
          if (!group) byKey.set(key, (group = { label, hue: Math.round(byKey.size * 137.5) % 360, cells: [] }));
          group.cells.push([x, y]);
          cells.set(ck(x, y), group);
        }
      }
      for (const group of byKey.values()) group.cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      this.#groups = { cells, groups: [...byKey.values()] };
    }

    #cellsOf(ref) {
      const r = T.refRect(ref), { w, h } = this.grid, out = [];
      for (let y = Math.floor(r.y / h); y < Math.ceil((r.y + r.h) / h); y++) {
        for (let x = Math.floor(r.x / w); x < Math.ceil((r.x + r.w) / w); x++) out.push([x, y]);
      }
      return out;
    }

    #refHasArt(ref) {
      const r = T.refRect(ref);
      return !!this.img && r.x + r.w <= this.img.w && r.y + r.h <= this.img.h && this.img.hasArt(r.x, r.y, r.w, r.h);
    }

    #changed() {
      this.#version++;
      this.#index();
      if (this.#hover) this.#hoverStatus(this.#hover);
      this.#renderSheets();
      this.#renderTileList();
      this.#renderViews();
      this.#renderPanel();
      this.#updateToolbar();
      this.#draw();
      this.studio.refreshDirty();
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Drawing

    #draw = rafThrottle(() => {
      const c = this.canvas;
      if (!c?.isConnected || !c.offsetWidth) return;
      const dpr = window.devicePixelRatio || 1;
      const W = c.clientWidth, H = c.clientHeight;
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
        c.width = Math.round(W * dpr);
        c.height = Math.round(H * dpr);
      }
      const g = c.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      if (!this.img) return;

      const z = this.vp.zoom, ox = this.vp.panX, oy = this.vp.panY;
      const iw = this.img.w * z, ih = this.img.h * z;
      g.fillStyle = this.#checker(g);
      g.fillRect(ox, oy, iw, ih);
      g.imageSmoothingEnabled = false;
      g.drawImage(this.view === "tint" ? this.#tintedCanvas() : this.img.canvasOf(this.view), ox, oy, iw, ih);
      if (this.grayPreview && this.selection.size) this.#drawGrayPreview(g, ox, oy, z);

      const cw = this.grid.w * z, chh = this.grid.h * z;
      const rect = (x, y, w = 1, hh = 1) => [ox + x * cw, oy + y * chh, w * cw, hh * chh];

      if (cw >= 6) {
        g.strokeStyle = "rgba(255,255,255,.08)";
        g.lineWidth = 1;
        g.beginPath();
        for (let x = 0; x <= this.cols; x++) { g.moveTo(Math.round(ox + x * cw) + 0.5, oy); g.lineTo(Math.round(ox + x * cw) + 0.5, oy + this.rows * chh); }
        for (let y = 0; y <= this.rows; y++) { g.moveTo(ox, Math.round(oy + y * chh) + 0.5); g.lineTo(ox + this.cols * cw, Math.round(oy + y * chh) + 0.5); }
        g.stroke();
      }

      if (this.showMarks) {
        // Art no tile points at (yellow corner) and tiles pointing at nothing (red frame): what to look at first.
        g.fillStyle = "rgba(240,180,90,.85)";
        for (const k of this.#artCells) {
          if (this.#cellRefs.has(k)) continue;
          const [x, y] = pk(k);
          const [rx, ry, rw] = rect(x, y);
          const s = Math.max(3, Math.min(8, cw / 6));
          g.fillRect(rx + rw - s - 1, ry + 1, s, s);
        }
        g.strokeStyle = "rgba(239,111,108,.95)";
        g.lineWidth = 2;
        for (const r of this.#sheetRefs) {
          if (this.#refHasArt(r)) continue;
          const rr = T.refRect(r);
          g.strokeRect(ox + rr.x * z + 1, oy + rr.y * z + 1, rr.w * z - 2, rr.h * z - 2);
        }
      }

      if (this.showGroups) this.#drawGroups(g, rect, cw);
      if (this.showCoords) this.#drawCoords(g, rect, cw);

      // The open tile's cells.
      if (this.tile) {
        g.strokeStyle = "rgba(127,178,255,.95)";
        g.lineWidth = 2;
        for (const r of this.#sheetRefs) {
          if (r.tile !== this.tile) continue;
          const rr = T.refRect(r);
          g.strokeRect(ox + rr.x * z + 1, oy + rr.y * z + 1, rr.w * z - 2, rr.h * z - 2);
        }
      }

      g.fillStyle = "rgba(95,211,176,.22)";
      g.strokeStyle = "rgba(95,211,176,.95)";
      g.lineWidth = 2;
      for (const k of this.selection) {
        const [x, y] = pk(k);
        const r = rect(x, y);
        g.fillRect(...r);
        g.strokeRect(r[0] + 1, r[1] + 1, r[2] - 2, r[3] - 2);
      }

      const d = this.#drag;
      if (d?.kind === "move" && (d.dx || d.dy)) this.#drawMoveGhost(g, rect, d);
      if (d?.kind === "marquee") {
        const [x0, y0, x1, y1] = this.#marqueeCells(d);
        g.strokeStyle = "rgba(95,211,176,.9)";
        g.setLineDash([4, 3]);
        g.strokeRect(...rect(x0, y0, x1 - x0 + 1, y1 - y0 + 1));
        g.setLineDash([]);
      }
      if (this.crossMove && this.#hover) this.#drawCrossMoveGhost(g, rect);
      if (this.pending && this.#hover) this.#drawPlacementGhost(g, rect);

      if (this.#hover && !this.pending && !d) {
        g.strokeStyle = this.picking ? "rgba(127,178,255,.95)" : "rgba(255,255,255,.55)";
        g.lineWidth = 1;
        const r = rect(this.#hover[0], this.#hover[1]);
        g.strokeRect(r[0] + 0.5, r[1] + 0.5, r[2] - 1, r[3] - 1);
      }
    });

    // The colour sheet with every biome_tinted tile's cells under the preview biome, the rest as painted — the game's
    // rule (BiomeTint.a is 0 for any other tile). Rebuilt only when the sheet or the biome changed.
    #tintedCanvas() {
      const key = this.#version + "|" + this.tint.preview;
      if (this.#tintCache?.key === key) return this.#tintCache.canvas;
      const color = this.img.color, out = new Uint8ClampedArray(color.rgba);
      const rgb = TP.previewRgb(this.tint, this.biomes);
      const done = new Set();
      for (const r of this.#sheetRefs) {
        if (!isTinted(r.tile)) continue;
        const rr = T.refRect(r), k = rr.x + "," + rr.y;
        if (done.has(k)) continue;
        done.add(k);
        pasteInto(out, color.w, color.h, rr, Tint.applyTint(this.img.read(color, rr.x, rr.y, rr.w, rr.h), rgb));
      }
      const canvas = new OffscreenCanvas(color.w, color.h);
      canvas.getContext("2d").putImageData(new ImageData(out, color.w, color.h), 0, 0);
      this.#tintCache = { key, canvas };
      return canvas;
    }

    // The selected cells as "Pasar a gris" would leave them (under the preview biome in the Bioma view).
    #drawGrayPreview(g, ox, oy, z) {
      const key = [this.#version, [...this.selection].join(";"), JSON.stringify(this.tint), this.view].join("|");
      if (this.#grayCache?.key !== key) {
        const { w, h } = this.grid, color = this.img.color;
        const rgb = TP.previewRgb(this.tint, this.biomes), opts = TP.resolve(this.tint, this.biomes);
        const blocks = this.#selectedCells().map(([x, y]) => {
          let px = Tint.toTinted(this.img.read(color, x * w, y * h, w, h), opts);
          if (this.view === "tint") px = Tint.applyTint(px, rgb);
          const c = new OffscreenCanvas(w, h);
          c.getContext("2d").putImageData(new ImageData(px, w, h), 0, 0);
          return { x, y, c };
        });
        this.#grayCache = { key, blocks };
      }
      const { w, h } = this.grid;
      for (const b of this.#grayCache.blocks) {
        g.clearRect(ox + b.x * w * z, oy + b.y * h * z, w * z, h * z);
        g.fillStyle = this.#checker(g);
        g.fillRect(ox + b.x * w * z, oy + b.y * h * z, w * z, h * z);
        g.drawImage(b.c, ox + b.x * w * z, oy + b.y * h * z, w * z, h * z);
      }
    }

    #drawMoveGhost(g, rect, d) {
      const { w, h } = this.grid, src = this.img.canvasOf(this.view);
      g.globalAlpha = 0.8;
      for (const k of this.selection) {
        const [x, y] = pk(k);
        g.drawImage(src, x * w, y * h, w, h, ...rect(x + d.dx, y + d.dy));
      }
      g.globalAlpha = 1;
      g.strokeStyle = d.copy ? "rgba(127,178,255,.95)" : "rgba(95,211,176,.95)";
      g.setLineDash([4, 3]);
      for (const k of this.selection) {
        const [x, y] = pk(k);
        const r = rect(x + d.dx, y + d.dy);
        g.strokeRect(r[0] + 1, r[1] + 1, r[2] - 2, r[3] - 2);
      }
      g.setLineDash([]);
    }


    #drawCrossMoveGhost(g, rect) {
      const tr = this.crossMove;
      if (!tr?.stamps?.length || !this.#hover) return;
      const { w, h } = this.grid;
      const [hx, hy] = this.#hover;
      g.save();
      g.globalAlpha = 0.75;
      for (const s of tr.stamps) {
        if (!s.color) continue;
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(s.color), w, h), 0, 0);
        const r = rect(hx + s.dx, hy + s.dy);
        g.drawImage(c, ...r);
      }
      g.globalAlpha = 1;
      g.lineWidth = 2;
      for (const s of tr.stamps) {
        const x = hx + s.dx, y = hy + s.dy;
        const r = rect(x, y);
        const out = x < 0 || y < 0 || x >= this.cols || y >= this.rows;
        const busy = this.#artCells.has(ck(x, y));
        g.strokeStyle = out ? "rgba(240,180,90,.95)" : busy ? "rgba(239,111,108,.95)" : "rgba(95,211,176,.95)";
        g.strokeRect(r[0] + 1, r[1] + 1, r[2] - 2, r[3] - 2);
      }
      g.restore();
    }

    #drawPlacementGhost(g, rect) {
      const cells = this.#placementCells(this.#hover);
      for (let i = 0; i < cells.length; i++) {
        const [x, y] = cells[i];
        const r = rect(x, y);
        const item = this.pending.items[i];
        item.canvas ??= toCanvas(item.color, this.pending.size);
        g.globalAlpha = 0.85;
        g.drawImage(item.canvas, ...r);
        g.globalAlpha = 1;
        const out = x >= this.cols || y >= this.rows;
        const busy = this.#artCells.has(ck(x, y));
        g.strokeStyle = out ? "rgba(240,180,90,.95)" : busy ? "rgba(239,111,108,.95)" : "rgba(95,211,176,.95)";
        g.lineWidth = 2;
        g.strokeRect(r[0] + 1, r[1] + 1, r[2] - 2, r[3] - 2);
      }
    }

    #checker(g) {
      if (!this.checkerPattern) {
        const c = new OffscreenCanvas(16, 16), cg = c.getContext("2d");
        cg.fillStyle = "#2b2e33"; cg.fillRect(0, 0, 16, 16);
        cg.fillStyle = "#33363c"; cg.fillRect(0, 0, 8, 8); cg.fillRect(8, 8, 8, 8);
        this.checkerPattern = g.createPattern(c, "repeat");
      }
      return this.checkerPattern;
    }

    #fit() {
      if (this.img) this.vp.fit(this.img.w, this.img.h);
    }

    #reveal(cells) {
      if (!cells.length) return;
      const [x, y] = cells[0];
      const s = this.vp.toScreen((x + 0.5) * this.grid.w, (y + 0.5) * this.grid.h), size = this.vp.size();
      if (s.x < 0 || s.y < 0 || s.x > size.w || s.y > size.h) this.vp.centerOn((x + 0.5) * this.grid.w, (y + 0.5) * this.grid.h);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Pointer: click selects (Shift adds, Ctrl toggles), dragging art moves it (swapping with what is there; Alt copies),
    // dragging from empty space draws a selection box. Wheel / middle drag / Space pan, as in every canvas of the studio.

    #cellAt(e) {
      const p = this.vp.toImage(e.clientX, e.clientY);
      return [Math.floor(p.x / this.grid.w), Math.floor(p.y / this.grid.h)];
    }

    #inside([x, y]) { return x >= 0 && y >= 0 && x < this.cols && y < this.rows; }

    #bindPointer() {
      const c = this.canvas;
      c.addEventListener("pointerdown", (e) => {
        if (!this.img || e.button !== 0 || this.vp.wantsPan(e)) return;
        c.focus();
        const cell = this.#cellAt(e);
        if (this.crossMove) { this.#commitCrossMove(cell); return; }
        if (this.pending) { this.#placeAt(cell); return; }
        if (this.picking) {
          if (this.#inside(cell)) { const p = this.picking; this.picking = null; p.apply(cell); }
          return;
        }
        const k = ck(...cell);
        const additive = e.shiftKey || e.ctrlKey || e.metaKey;
        if (!this.#inside(cell) || (!this.#artCells.has(k) && !this.selection.has(k) && !e.altKey)) {
          if (!additive) this.selection.clear();
          this.#drag = { kind: "marquee", start: cell, end: cell, base: new Set(this.selection) };
        } else {
          if (e.ctrlKey || e.metaKey) {
            if (this.selection.has(k)) this.selection.delete(k); else this.selection.add(k);
            this.#selectionChanged();
            return;
          }
          if (e.shiftKey) this.selection.add(k);
          else if (!this.selection.has(k)) { this.selection.clear(); this.selection.add(k); }
          this.#drag = { kind: "move", start: cell, dx: 0, dy: 0, copy: e.altKey, clicked: k, additive };
        }
        c.setPointerCapture(e.pointerId);
        this.#draw();
      });
      c.addEventListener("pointermove", (e) => {
        if (!this.img) return;
        const cell = this.#cellAt(e);
        const d = this.#drag;
        if (d?.kind === "marquee") d.end = cell;
        if (d?.kind === "move") { d.dx = cell[0] - d.start[0]; d.dy = cell[1] - d.start[1]; d.copy = e.altKey; }
        const changed = !this.#hover || this.#hover[0] !== cell[0] || this.#hover[1] !== cell[1];
        this.#hover = cell;
        if (changed) this.#hoverStatus(cell);
        this.#draw();
      });
      c.addEventListener("pointerleave", () => { this.#hover = null; this.studio.slot("cell", ""); this.#draw(); });
      c.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (!this.img) return;
        const cell = this.#cellAt(e);
        this.#openAtlasCtx(e, cell);
      });

      c.addEventListener("pointerup", (e) => {
        const d = this.#drag;
        this.#drag = null;
        if (!d) return;
        if (d.kind === "marquee") {
          const [x0, y0, x1, y1] = this.#marqueeCells(d);
          this.selection = new Set(d.base);
          for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (this.#inside([x, y])) this.selection.add(ck(x, y));
          this.#selectionChanged();
        } else if (d.dx || d.dy) {
          this.#moveSelection(d.dx, d.dy, d.copy);
        } else {
          // A plain click on a cell of a bigger selection picks just that cell.
          if (!d.additive && this.selection.size > 1) { this.selection.clear(); this.selection.add(d.clicked); }
          this.#selectionChanged(true);
        }
        this.#draw();
      });
      c.addEventListener("dblclick", (e) => {
        const refs = this.#cellRefs.get(ck(...this.#cellAt(e)));
        if (refs?.length) this.#openTile(refs[0].tile, false);
      });
    }

    #marqueeCells(d) {
      const clampX = (v) => Math.max(0, Math.min(this.cols - 1, v)), clampY = (v) => Math.max(0, Math.min(this.rows - 1, v));
      return [clampX(Math.min(d.start[0], d.end[0])), clampY(Math.min(d.start[1], d.end[1])),
        clampX(Math.max(d.start[0], d.end[0])), clampY(Math.max(d.start[1], d.end[1]))];
    }

    #hoverStatus(cell) {
      if (!this.#inside(cell)) { this.studio.slot("cell", ""); return; }
      const refs = this.#cellRefs.get(ck(...cell)) ?? [];
      const what = refs.length ? `${T.tileLabel(refs[0].tile)} (${T.refLabel(refs[0])})${refs.length > 1 ? ` +${refs.length - 1}` : ""}`
        : this.#artCells.has(ck(...cell)) ? "arte sin usar" : "vacía";
      this.studio.slot("cell", `[${cell[0]}, ${cell[1]}] · ${what}`);
    }

    /** After the selection changed: the inspector follows, and a cell used by one tile opens that tile. */
    #selectionChanged(fromClick = false) {
      if (fromClick && this.selection.size === 1) {
        const tiles = [...new Set((this.#cellRefs.get([...this.selection][0]) ?? []).map((r) => r.tile))];
        if (tiles.length === 1) this.tile = tiles[0];
      }
      this.#renderPanel();
      this.#renderTileList();
      this.#draw();
    }

    #selectedCells() { return sortCells([...this.selection].map(pk)); }

    // -----------------------------------------------------------------------------------------------------------------
    // Pixel edits. Each is one undo step over every layer (colour and maps) and the JSON coordinates it moves.

    /**
     * Moves the selection by (dx, dy) cells. Without copy it is a permutation: what was in the way goes to the cells
     * left behind, so nothing is ever lost, and every reference follows its art. With copy, the targets are overwritten
     * and no reference changes.
     */
    async #moveSelection(dx, dy, copy = false) {
      const src = this.#selectedCells();
      if (!src.length || (!dx && !dy)) return;
      const dst = src.map(([x, y]) => [x + dx, y + dy]);
      if (dst.some((c) => !this.#inside(c))) {
        this.studio.toast("Se sale de la hoja.", { kind: "warn", detail: "Agranda la hoja (panel Hoja) o mueve a otro sitio." });
        return;
      }
      const { w, h } = this.grid;

      if (copy) {
        const hits = dst.filter(([x, y]) => this.#artCells.has(ck(x, y)) && !this.selection.has(ck(x, y)));
        if (hits.length && !(await this.studio.confirm({
          title: "Copiar encima", danger: true, confirm: "Sobrescribir",
          message: `${hits.length} celda(s) de destino ya tienen arte y se perderá (Ctrl+Z lo devuelve).`,
        }))) return;
        const layers = [...this.img.layers.values()];
        const before = layers.map((l) => dst.map(([x, y]) => this.img.read(l, x * w, y * h, w, h)));
        const after = layers.map((l) => src.map(([x, y]) => this.img.read(l, x * w, y * h, w, h)));
        this.#run(`Copiar ${src.length} celda(s)`, () => this.#writeBlocks(layers, dst, after), () => this.#writeBlocks(layers, dst, before));
        this.#select(dst);
        return;
      }

      // The cells taken over hand their content to the cells vacated, in reading order.
      const srcSet = new Set(src.map((c) => ck(...c))), dstSet = new Set(dst.map((c) => ck(...c)));
      const displaced = sortCells(dst.filter((c) => !srcSet.has(ck(...c))));
      const vacated = sortCells(src.filter((c) => !dstSet.has(ck(...c))));
      const pairs = src.map((c, i) => [c, dst[i]]).concat(displaced.map((c, i) => [c, vacated[i]]));
      // Pixels only: no reference follows, so nothing can be split either.
      const plan = this.pixelsOnly ? { moves: [], conflicts: [] } : this.#refPlan(pairs);
      if (plan.conflicts.length) {
        this.studio.toast("No puedo mover sin partir un tile.", {
          kind: "bad", detail: plan.conflicts.slice(0, 4).map((r) => `${T.tileLabel(r.tile)} (${T.refLabel(r)})`).join(" · ")
            + " ocupa varias celdas o no encaja en esta cuadrícula. Selecciona todas sus celdas o cambia la cuadrícula.",
        });
        return;
      }
      const inverse = pairs.map(([a, b]) => [b, a]);
      const layers = [...this.img.layers.values()];
      this.#run(`Mover ${src.length} celda(s)${this.pixelsOnly ? " (solo píxeles)" : ""}`,
        () => { this.#permute(layers, pairs); for (const m of plan.moves) { m.coord[0] = m.to[0]; m.coord[1] = m.to[1]; } },
        () => { this.#permute(layers, inverse); for (const m of plan.moves) { m.coord[0] = m.from[0]; m.coord[1] = m.from[1]; } });
      this.#select(dst);
      const n = new Set(plan.moves.map((m) => m.ref.doc)).size;
      if (plan.moves.length) this.studio.setStatus(`Movido: ${plan.moves.length} coordenada(s) actualizadas en ${n} archivo(s).`, "ok");
    }

    // Where every reference into the moved cells ends up. A reference covering several cells moves only when they all
    // move together; one that would be split, or land off its own file's grid, is a conflict.
    #refPlan(pairs) {
      const delta = new Map(pairs.map(([a, b]) => [ck(...a), [b[0] - a[0], b[1] - a[1]]]));
      const moves = [], conflicts = [];
      for (const ref of this.#sheetRefs) {
        const ds = this.#cellsOf(ref).map((c) => delta.get(ck(...c)) ?? [0, 0]);
        if (ds.every(([x, y]) => !x && !y)) continue;
        const [dx, dy] = ds[0];
        if (!ds.every(([x, y]) => x === dx && y === dy)) { conflicts.push(ref); continue; }
        const nx = ref.coord[0] + (dx * this.grid.w) / ref.tw, ny = ref.coord[1] + (dy * this.grid.h) / ref.th;
        if (!Number.isInteger(nx) || !Number.isInteger(ny)) { conflicts.push(ref); continue; }
        moves.push({ ref, coord: ref.coord, from: [ref.coord[0], ref.coord[1]], to: [nx, ny] });
      }
      return { moves, conflicts };
    }

    #permute(layers, pairs) {
      const { w, h } = this.grid;
      for (const l of layers) {
        const blocks = pairs.map(([[x, y]]) => this.img.read(l, x * w, y * h, w, h));
        pairs.forEach(([, [x, y]], i) => this.img.write(l, x * w, y * h, w, h, blocks[i]));
      }
    }

    #writeBlocks(layers, cells, blocksPerLayer) {
      const { w, h } = this.grid;
      layers.forEach((l, li) => cells.forEach(([x, y], i) => this.img.write(l, x * w, y * h, w, h, blocksPerLayer[li][i])));
    }


    /** Mueve de verdad: elige atlas → clic en celdas destino (como Enviar al Atlas). */
    async #promptMoveToOtherAtlas() {
      const srcCells = this.#selectedCells();
      if (!srcCells.length) {
        this.studio.toast("Selecciona al menos una celda.", { kind: "warn" });
        return;
      }
      if (!this.sheet || !this.img) return;
      const others = (this.sheets || []).filter((s) => s.key !== this.sheet.key && s.atlas);
      if (!others.length) {
        this.studio.toast("No hay otro atlas en el proyecto.", { kind: "warn" });
        return;
      }
      const touched = [...new Set(srcCells.flatMap((c) => this.#cellRefs.get(ck(...c)) ?? []))];
      for (const ref of touched) {
        const need = this.#cellsOf(ref);
        if (need.some((c) => !this.selection.has(ck(...c)))) {
          this.studio.toast("Selecciona todas las celdas del tile multipart.", {
            kind: "bad",
            detail: `${T.tileLabel(ref.tile)} (${T.refLabel(ref)}) ocupa más celdas.`,
          });
          return;
        }
      }

      const destSheet = await this.#pickTargetSheetOnly(others);
      if (!destSheet) return;

      // Congelar píxeles y plan JSON en el origen antes de cambiar de hoja
      const { w, h } = this.grid;
      const minX = Math.min(...srcCells.map((c) => c[0]));
      const minY = Math.min(...srcCells.map((c) => c[1]));
      const srcImg = this.img;
      const srcSheet = this.sheet;
      const srcLayers = [...srcImg.layers.values()];
      const payload = srcLayers.map((l) => srcCells.map(([x, y]) => srcImg.read(l, x * w, y * h, w, h)));
      const srcBefore = srcLayers.map((l) => srcCells.map(([x, y]) => srcImg.read(l, x * w, y * h, w, h)));
      const colorLayer = srcImg.layers.get("");
      const stamps = srcCells.map(([x, y], i) => ({
        dx: x - minX,
        dy: y - minY,
        color: colorLayer ? srcImg.read(colorLayer, x * w, y * h, w, h) : null,
      }));

      const transfer = {
        srcSheet, srcImg, srcCells, srcLayers, payload, srcBefore,
        touchedRefs: touched, minX, minY, w, h, stamps,
      };

      if (!(await this.#settleUnsaved())) return;
      await this.#loadSheet(destSheet, true);
      if (!this.img) {
        this.studio.toast("No se pudo abrir el atlas destino.", { kind: "bad" });
        return;
      }
      const dg = this.grid;
      if (dg.w !== w || dg.h !== h) {
        this.studio.toast("La cuadrícula del destino no coincide.", {
          kind: "bad",
          detail: `Origen ${w}×${h}, destino ${dg.w}×${dg.h}.`,
        });
        // volver al origen si se puede
        await this.#loadSheet(srcSheet, true);
        return;
      }

      this.crossMove = transfer;
      this.pending = null;
      this.picking = null;
      this.selection.clear();
      this.#renderBanner();
      this.#renderPanel();
      this.#draw();
      this.canvas?.focus?.();
      this.studio.setStatus(
        `Mover ${srcCells.length} celda(s) → «${destSheet.id}»: haz clic donde quieras colocar el bloque. Esc cancela.`,
        "ok",
      );
      this.studio.toast("Clic en el atlas destino para colocar", { kind: "ok" });
    }

    /** Solo lista de atlas (sin coordenadas): el destino se elige con clic. */
    #pickTargetSheetOnly(others) {
      return new Promise((resolve) => {
        const host = h("div", {
          style: {
            position: "fixed", inset: "0", zIndex: "80", background: "rgba(0,0,0,.55)",
            display: "flex", alignItems: "center", justifyContent: "center", padding: "16px",
          },
        });
        const box = h("div", { class: "dialog", style: { maxWidth: "400px", width: "100%" } });
        const close = (v) => { host.remove(); resolve(v); };
        const list = h("div", { class: "col", style: { gap: "6px", maxHeight: "50vh", overflow: "auto" } },
          ...others.map((s) => h("button", {
            style: { textAlign: "left", width: "100%" },
            onclick: () => close(s),
          }, s.id || s.path || s.key,
            s.has?.n ? h("span", { class: "badge plain", style: { marginLeft: "8px" } }, "_n") : null,
          )),
        );
        box.append(
          h("h2", null, "¿A qué atlas?"),
          h("p", null, "Elige el atlas destino. Luego haz clic en las celdas donde quieras poner el bloque."),
          list,
          h("div", { class: "actions" },
            h("button", { onclick: () => close(null) }, "Cancelar")),
        );
        host.append(box);
        host.addEventListener("click", (e) => { if (e.target === host) close(null); });
        document.body.append(host);
      });
    }

    async #commitCrossMove(destOrigin) {
      const tr = this.crossMove;
      if (!tr || !this.img) return;
      const { srcImg, srcCells, srcLayers, payload, srcBefore, touchedRefs, minX, minY, w, h } = tr;
      const destImg = this.img;
      const destSheetEntry = this.sheet;
      const destGrid = this.grid;

      const destCells = srcCells.map(([x, y]) => [destOrigin[0] + (x - minX), destOrigin[1] + (y - minY)]);
      if (destCells.some(([x, y]) =>
        x < 0 || y < 0 || (x + 1) * destGrid.w > destImg.w || (y + 1) * destGrid.h > destImg.h)) {
        this.studio.toast("Se sale de la hoja.", { kind: "warn", detail: "Elige otra celda o agranda el atlas." });
        return;
      }

      const hits = destCells.filter(([x, y]) =>
        destImg.hasArt(x * destGrid.w, y * destGrid.h, destGrid.w, destGrid.h));
      if (hits.length && !(await this.studio.confirm({
        title: "Sobrescribir en destino", danger: true, confirm: "Mover",
        message: `${hits.length} celda(s) del destino ya tienen arte y se perderán al guardar.`,
      }))) return;

      for (const l of srcLayers) {
        if (l.suffix && !destImg.has(l.suffix)) destImg.ensure(l.suffix);
      }

      const destBefore = srcLayers.map((l) => {
        const dl = destImg.layers.get(l.suffix);
        return destCells.map(([x, y]) => dl
          ? destImg.read(dl, x * destGrid.w, y * destGrid.h, destGrid.w, destGrid.h)
          : new Uint8ClampedArray(w * h * 4));
      });
      const empty = new Uint8ClampedArray(w * h * 4);

      const coordMoves = [];
      const sheetIdMoves = [];
      const tilesSeen = new Set();
      for (const ref of touchedRefs) {
        coordMoves.push({
          coord: ref.coord,
          from: [ref.coord[0], ref.coord[1]],
          to: [ref.coord[0] - minX + destOrigin[0], ref.coord[1] - minY + destOrigin[1]],
        });
        if (!tilesSeen.has(ref.tile)) {
          tilesSeen.add(ref.tile);
          sheetIdMoves.push({
            tile: ref.tile,
            prev: ref.tile.sheetId,
            had: Object.prototype.hasOwnProperty.call(ref.tile, "sheetId"),
            next: destSheetEntry.id,
          });
        }
      }

      const applyPixels = (toDest) => {
        srcLayers.forEach((l, li) => {
          const dl = destImg.layers.get(l.suffix);
          destCells.forEach(([x, y], i) => {
            if (!dl) return;
            destImg.write(dl, x * destGrid.w, y * destGrid.h, destGrid.w, destGrid.h,
              toDest ? payload[li][i] : destBefore[li][i]);
          });
          srcCells.forEach(([x, y], i) => {
            srcImg.write(l, x * w, y * h, w, h, toDest ? empty : srcBefore[li][i]);
          });
        });
      };
      const applyJson = (toDest) => {
        for (const m of coordMoves) {
          m.coord[0] = toDest ? m.to[0] : m.from[0];
          m.coord[1] = toDest ? m.to[1] : m.from[1];
        }
        for (const m of sheetIdMoves) {
          if (toDest) m.tile.sheetId = m.next;
          else if (m.had) m.tile.sheetId = m.prev;
          else delete m.tile.sheetId;
        }
      };

      applyPixels(true);
      applyJson(true);

      // Origen (otra hoja) + destino actual deben guardarse
      this.#pendingDestWrites = this.#pendingDestWrites.filter(
        (x) => x.sheet.key !== tr.srcSheet.key && x.sheet.key !== destSheetEntry.key);
      this.#pendingDestWrites.push({ img: srcImg, sheet: tr.srcSheet });
      // destino es this.img — history/dirty lo cubre

      this.crossMove = null;
      this.#run(
        `Mover ${srcCells.length} celda(s) → ${destSheetEntry.id}`,
        () => {
          applyPixels(true); applyJson(true);
          this.#pendingDestWrites = this.#pendingDestWrites.filter(
            (x) => x.sheet.key !== tr.srcSheet.key);
          this.#pendingDestWrites.push({ img: srcImg, sheet: tr.srcSheet });
          this.#index(); this.#draw(); this.#renderPanel(); this.#renderBanner();
        },
        () => {
          applyPixels(false); applyJson(false);
          this.#pendingDestWrites = this.#pendingDestWrites.filter(
            (x) => x.sheet.key !== tr.srcSheet.key);
          this.#index(); this.#draw(); this.#renderPanel(); this.#renderBanner();
        },
      );

      this.#select(destCells);
      this.#renderBanner();
      this.#renderPanel();
      this.studio.setStatus(
        `Movido a «${destSheetEntry.id}» [${destOrigin.join(", ")}]. Ctrl+S guarda origen y destino.`,
        "ok",
      );
      this.studio.toast(`Movido a ${destSheetEntry.id}`, { kind: "ok" });
    }


    #closeAtlasCtx() {
      this._atlasCtx?.remove();
      this._atlasCtx = null;
    }

    #openAtlasCtx(e, cell) {
      this.#closeAtlasCtx();
      if (!this.img || !this.sheet) return;

      if (this.#inside(cell)) {
        const k = ck(...cell);
        if (!this.selection.has(k)) {
          this.selection = new Set([k]);
          if (typeof this.#selectionChanged === "function") this.#selectionChanged();
          this.#renderPanel();
          this.#draw();
        }
      }

      const cells = this.#selectedCells();
      const hasSel = cells.length > 0;
      const refs = hasSel
        ? [...new Set(cells.flatMap((c) => this.#cellRefs.get(ck(...c)) ?? []))]
        : [];
      const tiles = [...new Set(refs.map((r) => r.tile))];
      const hasArt = hasSel && cells.some((c) => this.#artCells.has(ck(...c)));
      const otherAtlases = (this.sheets || []).filter((s) => s.key !== this.sheet.key && s.atlas);

      const items = [];
      items.push({
        label: hasSel ? (`Selección · ${cells.length} celda` + (cells.length === 1 ? "" : "s")) : "Sin selección",
        disabled: true,
      });
      items.push({ sep: true });
      items.push({
        label: "Vaciar celdas (arte)",
        danger: true,
        disabled: !hasSel || !hasArt,
        action: () => this.#emptySelection(),
      });
      items.push({
        label: "Voltear horizontal",
        disabled: !hasSel || !hasArt,
        action: () => this.#flipSelection(true, false),
      });
      items.push({
        label: "Voltear vertical",
        disabled: !hasSel || !hasArt,
        action: () => this.#flipSelection(false, true),
      });
      items.push({
        label: "Voltear las dos",
        disabled: !hasSel || !hasArt,
        action: () => this.#flipSelection(true, true),
      });
      items.push({
        label: "Mover a otro atlas…",
        disabled: !hasSel || !otherAtlases.length,
        action: () => this.#promptMoveToOtherAtlas(),
      });

      if (tiles.length === 1) {
        const tile = tiles[0];
        items.push({ sep: true });
        items.push({
          label: "Abrir «" + T.tileLabel(tile) + "»",
          action: () => this.#openTile(tile, true),
        });
        items.push({
          label: "Seleccionar todas sus celdas",
          action: () => {
            const all = this.#sheetRefs.filter((r) => r.tile === tile).flatMap((r) => this.#cellsOf(r));
            this.#select(all);
          },
        });
        items.push({
          label: "Quitar tile del JSON",
          danger: true,
          action: () => this.#deleteTile(tile),
        });
      } else if (tiles.length > 1) {
        items.push({ sep: true });
        for (const tile of tiles.slice(0, 6)) {
          items.push({
            label: "Abrir «" + T.tileLabel(tile) + "»",
            action: () => this.#openTile(tile, true),
          });
        }
        items.push({
          label: "Quitar " + tiles.length + " tiles del JSON",
          danger: true,
          action: async () => { for (const tile of tiles) await this.#deleteTile(tile); },
        });
      }

      items.push({ sep: true });
      items.push({ label: "Añadir fila", action: () => this.#growSheet(0, 1) });
      items.push({ label: "Añadir columna", action: () => this.#growSheet(1, 0) });
      items.push({ label: "Ordenar JSON por Y", action: () => this.#sortDocsByY() });
      items.push({ sep: true });
      items.push({ label: "Ajustar vista", action: () => this.#fit() });

      const menu = h("div", { class: "cp-ctx at-ctx" },
        ...items.map((it) => {
          if (it.sep) return h("div", { class: "cp-ctx-sep" });
          return h("button", {
            type: "button",
            class: ["cp-ctx-item", it.danger && "danger", it.disabled && "disabled"],
            disabled: it.disabled || null,
            onclick: () => { this.#closeAtlasCtx(); if (!it.disabled) it.action(); },
          }, it.label);
        }));
      menu.style.position = "fixed";
      menu.style.left = "0px";
      menu.style.top = "0px";
      menu.style.visibility = "hidden";
      document.body.appendChild(menu);
      const mw = menu.offsetWidth || 220;
      const mh = menu.offsetHeight || 200;
      let left = e.clientX, top = e.clientY;
      if (left + mw > window.innerWidth - 8) left = Math.max(8, window.innerWidth - mw - 8);
      if (top + mh > window.innerHeight - 8) top = Math.max(8, window.innerHeight - mh - 8);
      if (left < 8) left = 8;
      if (top < 8) top = 8;
      menu.style.left = left + "px";
      menu.style.top = top + "px";
      menu.style.visibility = "visible";
      this._atlasCtx = menu;
      const closer = (ev) => {
        if (menu.contains(ev.target)) return;
        this.#closeAtlasCtx();
        document.removeEventListener("pointerdown", closer, true);
      };
      setTimeout(() => document.addEventListener("pointerdown", closer, true), 0);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Laying the sheet out again

    /** Groups the sheet by material and family, moves the pixels and the JSON together, and resizes to fit. */
    async #reorganize() {
      if (!this.img || !this.sheet) return;
      // A file that did not parse has references nobody can move: reorganizing would leave it pointing at old cells.
      const broken = this.docs.filter((d) => d.error);
      if (broken.length) {
        this.studio.toast("Hay JSON que no se pueden leer.", {
          kind: "warn", detail: `Arregla ${broken.map((d) => d.name).join(", ")} antes de reorganizar.`,
        });
        return;
      }
      const { w, h } = this.grid;
      const odd = this.#sheetRefs.find((r) => r.tw !== w || r.th !== h);
      if (odd) {
        this.studio.toast("Esta hoja mezcla tamaños de celda.", {
          kind: "warn", detail: `«${T.tileLabel(odd.tile)}» usa ${odd.tw}×${odd.th} y la cuadrícula es ${w}×${h}.`,
        });
        return;
      }
      if (!this.#sheetRefs.length) {
        this.studio.toast("Ningún tile apunta a esta hoja.", { kind: "warn" });
        return;
      }

      const used = new Set(this.#sheetRefs.flatMap((r) => this.#cellsOf(r).map((c) => ck(...c))));
      const orphans = [...this.#artCells].filter((k) => !used.has(k)).map(pk);
      const plan = Aura.atlasLayout.plan({ refs: this.#sheetRefs, idOf: T.tileId, cell: { w, h }, orphans });
      if (!plan) {
        this.studio.toast("No cabe en una textura.", { kind: "warn", detail: "Esta hoja tiene demasiadas celdas para reorganizarla." });
        return;
      }

      const newW = plan.cols * w, newH = plan.rows * h;
      const moved = plan.moves.filter((m) => m.from[0] !== m.to[0] || m.from[1] !== m.to[1]).length;
      const bands = plan.bands.map((b) => `${b.material} (${b.cells})`).join(", ");
      const ok = await Aura.dialog.confirmDialog({
        title: "Reorganizar la hoja",
        message: `${this.img.w}×${this.img.h} → ${newW}×${newH}. Se mueven ${moved} de ${plan.moves.length} celdas` +
          `${orphans.length ? ` y ${orphans.length} sin referencia, que quedan debajo` : ""}.\n\n` +
          `Bandas: ${bands}.\n\nSe mueven el color y sus mapas a la vez, y las coordenadas de los JSON con ellos. ` +
          "Nada sale de esta hoja. Se puede deshacer.",
        confirm: "Reorganizar",
      });
      if (!ok) return;

      const layers = [...this.img.layers.values()];
      const before = { w: this.img.w, h: this.img.h, data: layers.map((l) => new Uint8ClampedArray(l.rgba)) };
      const all = [...plan.moves, ...plan.orphanMoves];
      const blocks = layers.map((l) => all.map((m) => this.img.read(l, m.from[0] * w, m.from[1] * h, w, h)));
      const coords = plan.moves.map((m) => ({ coord: m.ref.coord, from: m.from, to: m.to }));

      const redo = () => {
        this.img.resize(newW, newH);
        for (const l of layers) this.img.clear(l, 0, 0, newW, newH);
        layers.forEach((l, li) => all.forEach((m, i) => this.img.write(l, m.to[0] * w, m.to[1] * h, w, h, blocks[li][i])));
        for (const c of coords) { c.coord[0] = c.to[0]; c.coord[1] = c.to[1]; }
      };
      const undo = () => {
        this.img.resize(before.w, before.h);
        layers.forEach((l, li) => l.rgba.set(before.data[li]));
        for (const l of layers) l.stale = true;
        for (const c of coords) { c.coord[0] = c.from[0]; c.coord[1] = c.from[1]; }
      };

      this.#run(`Reorganizar «${this.sheet.id}» (${newW}×${newH})`, redo, undo);
      this.selection.clear();
      this.#changed();
      this.#fit();
      this.studio.setStatus(`«${this.sheet.id}» reorganizada: ${plan.cols}×${plan.rows} celdas, ${newW}×${newH} px, ` +
        `${plan.bands.length} banda(s). Guarda para escribirlo.`, "ok");
    }

    async #emptySelection() {
      const cells = this.#selectedCells();
      if (!cells.length) return;
      const refs = [...new Set(cells.flatMap((c) => this.#cellRefs.get(ck(...c)) ?? []))];
      if (refs.length && !(await this.studio.confirm({
        title: "Vaciar celdas", danger: true, confirm: "Vaciar",
        message: `${refs.length} referencia(s) seguirán apuntando aquí y se verán vacías en el juego: `
          + [...new Set(refs.map((r) => T.tileLabel(r.tile)))].slice(0, 8).join(", ") + ". Ctrl+Z lo devuelve.",
      }))) return;
      const { w, h } = this.grid;
      const layers = [...this.img.layers.values()];
      const before = layers.map((l) => cells.map(([x, y]) => this.img.read(l, x * w, y * h, w, h)));
      this.#run(`Vaciar ${cells.length} celda(s)`,
        () => { for (const l of layers) for (const [x, y] of cells) this.img.clear(l, x * w, y * h, w, h); },
        () => this.#writeBlocks(layers, cells, before));
    }

    /** Mirrors the art of every selected cell, in the colour sheet and in its maps, as one undo step. */
    #flipSelection(flipX, flipY) {
      const cells = this.#selectedCells();
      if (!cells.length) return;
      const { w, h } = this.grid;
      const layers = [...this.img.layers.values()];
      const before = layers.map((l) => cells.map(([x, y]) => this.img.read(l, x * w, y * h, w, h)));
      const after = layers.map((l, li) =>
        before[li].map((block) => flipBlock(block, w, h, flipX, flipY, DIRECTIONAL_LAYERS.has(l.suffix))));
      const what = flipX && flipY ? "Voltear" : flipX ? "Voltear horizontal" : "Voltear vertical";
      this.#run(`${what} ${cells.length} celda(s)`,
        () => this.#writeBlocks(layers, cells, after),
        () => this.#writeBlocks(layers, cells, before));
      this.#draw();
    }

    /** Adds whole rows or columns of cells (transparent) to the sheet and its maps. */
    #growSheet(addCols, addRows) {
      const oldW = this.img.w, oldH = this.img.h;
      const newW = oldW + addCols * this.grid.w, newH = oldH + addRows * this.grid.h;
      this.#run(`Agrandar la hoja a ${newW}×${newH}`, () => this.img.resize(newW, newH), () => this.img.resize(oldW, oldH));
      this.studio.setStatus(`Hoja ${newW}×${newH}. Si el juego usa ResizeToPowerOfTwo no hace falta nada más.`, "ok");
    }

    #select(cells) {
      this.selection = new Set(cells.map((c) => ck(...c)));
      this.#renderPanel();
      this.#draw();
    }

    #run(label, redo, undo) {
      this.history.run({ label, redo, undo });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Tile edits. A tile's keys are swapped as values, never cloned on undo, so the [x, y] arrays earlier steps hold stay
    // the ones in the file whatever is undone in between.

    #replaceTile(tile, next, label) {
      const before = Object.entries(tile), after = Object.entries(next);
      const put = (entries) => {
        for (const k of Object.keys(tile)) delete tile[k];
        for (const [k, v] of entries) tile[k] = v;
      };
      this.#run(label, () => put(after), () => put(before));
    }

    #setField(tile, key, value) {
      const next = {};
      let placed = false;
      for (const [k, v] of Object.entries(tile)) {
        if (k === key) { if (value !== undefined) next[k] = value; placed = true; } else next[k] = v;
      }
      if (!placed && value !== undefined) {
        // New keys go before "art", where a person would write them.
        const entries = Object.entries(next), at = entries.findIndex(([k]) => k === "art" || k === "parts");
        entries.splice(at < 0 ? entries.length : at, 0, [key, value]);
        this.#replaceTile(tile, Object.fromEntries(entries), `${T.tileLabel(tile)}: ${key}`);
        return;
      }
      this.#replaceTile(tile, next, `${T.tileLabel(tile)}: ${key}`);
    }

    #setCoord(coord, x, y, label) {
      const from = [coord[0], coord[1]];
      this.#run(label, () => { coord[0] = x; coord[1] = y; }, () => { coord[0] = from[0]; coord[1] = from[1]; });
    }

    #docOf(tile) {
      return this.docs.find((d) => d.root?.tiles.includes(tile)) ?? null;
    }

    /** From the search: shows the tile with this id on its sheet. */
    async openRef({ id }) {
      const ref = this.refs?.find((r) => r.tile && (r.tile.id === id || T.tileId(r.tile) === id));
      const sheet = ref && this.sheets?.find((s) => T.sheetKey(s.id) === ref.sheet);
      if (!sheet) return false;
      await this.#openSheet(sheet);
      if (this.sheet?.key === sheet.key) this.#openTile(ref.tile, true);
      return true;
    }

    #openTile(tile, reveal) {
      this.tile = tile;
      if (reveal) {
        const cells = this.#sheetRefs.filter((r) => r.tile === tile).flatMap((r) => this.#cellsOf(r));
        if (cells.length) { this.#select(cells); this.#reveal(cells); }
      }
      this.#renderPanel();
      this.#renderTileList();
      this.#draw();
    }

    async #deleteTile(tile) {
      const doc = this.#docOf(tile);
      if (!doc || !(await this.studio.confirm({
        title: "Quitar tile", danger: true, confirm: "Quitar",
        message: T.isItemDoc(doc)
          ? `«${T.tileLabel(tile)}» sale de ${doc.name}. Su icono se queda en la hoja. Si algo lo usa (recetas, drops, combustibles), el juego avisará al cargar.`
          : `«${T.tileLabel(tile)}» sale de ${doc.name}. Su arte se queda en la hoja. Si algo lo usa (estructuras, drops, crecimiento), el juego avisará al cargar.`,
      }))) return;
      const list = doc.root.tiles, index = list.indexOf(tile);
      this.tile = null;
      this.#run(`Quitar ${T.tileLabel(tile)}`, () => list.splice(index, 1), () => list.splice(index, 0, tile));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Placement from Crear

    #beginPlacement(p) {
      if (!this.project) {
        this.studio.toast("Abre la carpeta del proyecto para colocar en una hoja.", { kind: "warn" });
        return;
      }
      const go = async () => {
        if (p.sheetKey && p.sheetKey !== this.sheet?.key) {
          const target = this.sheets.find((s) => s.key === p.sheetKey);
          if (target) {
            if (!(await this.#settleUnsaved())) return;
            await this.#loadSheet(target, true);
          }
        }
        if (!this.img) {
          this.studio.toast("Elige una hoja para colocar.", { kind: "warn" });
          return;
        }
        if (p.size !== this.grid.w || p.size !== this.grid.h) {
          this.studio.toast(`Los sprites miden ${p.size} px y la cuadrícula de «${this.sheet.id}» ${this.grid.w}×${this.grid.h}.`, {
            kind: "warn", detail: "Cambia el tamaño del sprite en Crear o la cuadrícula en el panel Hoja.",
          });
          return;
        }
        this.pending = p;
        this.picking = null;
        this.#renderBanner();
        this.#findGap(false);
        this.canvas.focus();
      };
      go();
    }

    // Cells for n sprites from a start cell, in reading order, wrapping at the sheet's width.
    #placementCells([sx, sy]) {
      const cols = Math.max(1, this.cols);
      return Array.from({ length: this.pending.items.length }, (_, i) => {
        const flat = sy * cols + sx + i;
        return [flat % cols, Math.floor(flat / cols)];
      });
    }

    /** First start cell with room for every sprite, all empty. With go, places there at once. */
    #findGap(go) {
      const n = this.pending.items.length;
      for (let y = 0; y < this.rows; y++) {
        for (let x = 0; x < this.cols; x++) {
          const cells = this.#placementCells([x, y]);
          if (cells.every((c) => this.#inside(c) && !this.#artCells.has(ck(...c)) && !this.#cellRefs.has(ck(...c)))) {
            this.#hover = [x, y];
            this.#reveal(cells);
            if (go) this.#placeAt([x, y]);
            else this.#draw();
            return true;
          }
        }
      }
      if (go) {
        this.studio.toast(`No hay ${n} celda(s) libres seguidas.`, { kind: "warn", detail: "Usa «Añadir fila» o haz clic donde quieras sobrescribir." });
      }
      return false;
    }

    async #placeAt(start) {
      const p = this.pending;
      if (!p || start[0] < 0 || start[1] < 0) return;
      const cells = this.#placementCells(start);
      const rowsNeeded = Math.max(...cells.map(([, y]) => y)) + 1 - this.rows;
      if (rowsNeeded > 0) {
        if (!(await this.studio.confirm({ title: "Falta sitio", confirm: `Añadir ${rowsNeeded} fila(s)`,
          message: `No caben en la hoja desde [${start.join(", ")}]. ¿La agrando?` }))) return;
        this.#growSheet(0, rowsNeeded);
      }
      const busy = cells.filter((c) => this.#artCells.has(ck(...c)) || this.#cellRefs.has(ck(...c)));
      if (busy.length && !(await this.studio.confirm({
        title: "Colocar encima", danger: true, confirm: "Sobrescribir",
        message: `${busy.length} celda(s) ya tienen arte o un tile que las usa. Ctrl+Z lo devuelve.`,
      }))) return;

      const { w, h } = this.grid;
      const created = !this.img.has("_n") && p.items.some((i) => i.normal);
      const layersNow = () => [...this.img.layers.values()];
      let before = null;
      this.#run(`Colocar ${p.label}`, () => {
        if (created) this.img.ensure("_n");
        const layers = layersNow();
        before ??= layers.map((l) => cells.map(([x, y]) => this.img.read(l, x * w, y * h, w, h)));
        for (const l of layers) {
          cells.forEach(([x, y], i) => {
            const item = p.items[i];
            // The colour and its shape normals; the detail map and the old normals tool's inputs are emptied there, so
            // nothing of the sprite that was in the cell before is left in the maps.
            const data = l.suffix === "" ? item.color : l.suffix === "_n" ? item.normal : null;
            if (data) this.img.write(l, x * w, y * h, w, h, new Uint8ClampedArray(data));
            else this.img.clear(l, x * w, y * h, w, h);
          });
        }
      }, () => {
        const layers = layersNow();
        if (created) {
          this.img.drop("_n");
          this.#writeBlocks(layersNow(), cells, before.filter((_, i) => layers[i].suffix !== "_n"));
        } else {
          this.#writeBlocks(layers, cells, before);
        }
      });
      this.pending = null;
      this.placed = { p, cells };
      this.#select(cells);
      this.#renderBanner();
      this.#renderPanel();
      this.studio.setStatus(`Colocado ${p.label} en ${cells.length} celda(s) desde [${cells[0].join(", ")}]${created ? " · _n nuevo" : ""}. Crea su tile en el panel o guarda (Ctrl+S).`, "ok");
    }

    #cancel() {
      if (this.crossMove) { this.crossMove = null; this.#renderBanner(); this.#draw(); this.studio.setStatus("Movimiento cancelado.", "ok"); return; }
      if (this.pending) { this.pending = null; this.#renderBanner(); this.#draw(); return; }
      if (this.picking) { this.picking = null; this.#renderPanel(); this.#draw(); return; }
      if (this.selection.size) { this.selection.clear(); this.#renderPanel(); this.#draw(); }
    }

    #renderBanner() {
      clear(this.banner);
      this.banner.hidden = !this.pending && !this.picking;
      if (this.pending) {
        const p = this.pending;
        this.banner.append(
          h("span", null, h("b", null, p.label), ` · ${p.items.length} celda(s) de ${p.size} px. Haz clic en la primera celda.`),
          h("button", { onclick: () => this.#findGap(true) }, "Primer hueco libre"),
          h("button", { class: "ghost", onclick: () => this.#cancel() }, "Cancelar (Esc)"));
      } else if (this.picking) {
        this.banner.append(h("span", null, `Haz clic en la celda para ${this.picking.label}.`),
          h("button", { class: "ghost", onclick: () => this.#cancel() }, "Cancelar (Esc)"));
      }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Inspector

    #renderPanel() {
      // Removing a focused field fires its change event, which edits and renders again from inside clear(): committing
      // it first lets that inner render finish before this one starts.
      if (this.panel.contains(document.activeElement)) document.activeElement.blur();
      const top = this.panel.scrollTop;
      clear(this.panel);
      if (!this.img) {
        this.panel.appendChild(h("div", { class: "empty-state" }, h("h3", null, "Atlas"),
          "Abre la carpeta del proyecto y elige una hoja. Aquí mueves, cambias y vacías celdas; sus mapas (_n, _d) y las coordenadas de los JSON se actualizan solos."));
        this.#updateFloat();
        return;
      }
      this.panel.append(this.#sheetSection().el);
      if (this.placed) this.panel.append(this.#placedSection().el);
      this.panel.append(this.#selectionSection().el);
      // Item icons are never tinted by the biome: the grey workflow only belongs on tile sheets.
      if (this.#isItemSheet()) {
        this.panel.append(this.#iconSection().el);
        this.panel.append(this.#batchIconsSection().el);
      }
      else this.panel.append(this.#tintSection().el);
      if (this.tile && this.#docOf(this.tile)) this.panel.append(this.#tileSection(this.tile).el);
      else this.tile = null;
      this.panel.append(this.#reviewSection().el);
      this.panel.append(this.#missingItemsSection().el);
      this.panel.scrollTop = top;
      this.#renderBanner();
      this.#updateFloat();
    }

    #sheetSection() {
      const s = this.sheet, img = this.img;
      const gw = h("input", { type: "number", min: 4, max: 1024, value: this.grid.w, title: "Ancho de celda" });
      const gh = h("input", { type: "number", min: 4, max: 1024, value: this.grid.h, title: "Alto de celda" });
      const apply = () => this.#setGrid(Number(gw.value) | 0, Number(gh.value) | 0);
      gw.onchange = apply; gh.onchange = apply;
      const maps = [...img.layers.values()].filter((l) => l.suffix).map((l) =>
        h("span", { class: ["badge", l.exists ? "plain" : "warn"], title: l.exists ? "Se mueve con la hoja" : "Nuevo: se crea al guardar" }, l.suffix));
      const ase = this.#asepriteOf(s);
      return section({ id: "at-sheet", title: "Hoja", extra: s.id },
        h("div", { class: "note mono" }, s.path),
        h("div", { class: "note" }, `${img.w}×${img.h} px · ${this.cols}×${this.rows} celdas · `, maps.length ? maps : "sin mapas"),
        ase ? h("p", { class: "note warn" }, "Tiene ", h("b", null, ase.name), ": si vuelves a exportar desde Aseprite, se pisa lo de aquí.") : null,
        h("div", { class: "field" }, h("label", null, "Cuadrícula"), h("div", { class: "pair" }, gw, gh)),
        h("p", { class: "note" }, "Clic derecho en el lienzo: añadir fila/columna, ordenar JSON, vaciar, mover a otro atlas…"));
    }

    // One undo step for every file that has art on this sheet. Entries with no art keep their order, at the end.
    #sortDocsByY() {
      const key = T.sheetKey(this.sheet.id);
      const docs = this.docs.filter((d) => d.root && this.refs.some((r) => r.doc === d && r.sheet === key));
      const changes = docs.map((doc) => ({ doc, before: [...doc.root.tiles], after: T.orderByCoord(doc, this.refs) })).filter((c) => c.after);
      if (!changes.length) { this.studio.toast("Ya están ordenados por Y."); return; }
      const put = (list, order) => { list.length = 0; list.push(...order); };
      this.#run(`Ordenar por Y (${changes.map((c) => c.doc.name).join(", ")})`,
        () => { for (const c of changes) put(c.doc.root.tiles, c.after); },
        () => { for (const c of changes) put(c.doc.root.tiles, c.before); });
      this.studio.setStatus(`${changes.length} archivo(s) reordenado(s) por Y. Guarda para escribirlos (Ctrl+S).`, "ok");
    }

    #selectionSection() {
      const cells = this.#selectedCells();
      if (!cells.length) {
        return section({ id: "at-sel", title: "Selección" },
          h("p", { class: "note" }, "Clic en una celda para ver qué tiles la usan. Arrastra para mover (cambia el sitio con lo que haya; ",
            h("b", null, "Alt"), " copia). Arrastra en vacío para seleccionar varias. ", h("b", null, "Supr"), " vacía, flechas mueven."));
      }
      const refs = [...new Set(cells.flatMap((c) => this.#cellRefs.get(ck(...c)) ?? []))];
      const list = h("div", { class: "at-refs" }, refs.length ? refs.map((r) => h("div", {
        class: ["at-ref", r.tile === this.tile && "active"], title: `${T.tileId(r.tile)} · ${r.doc.name}`,
        onclick: () => this.#openTile(r.tile, false),
      }, h("span", { class: "grow" }, T.tileLabel(r.tile)), h("span", { class: "faint" }, `[${r.coord.join(", ")}] ${T.refLabel(r)}`)))
        : h("p", { class: "note" }, cells.some((c) => this.#artCells.has(ck(...c))) ? "Arte que ningún tile usa." : "Celda vacía."));
      const single = cells.length === 1;
      return section({ id: "at-sel", title: "Selección", extra: single ? `[${cells[0].join(", ")}]` : `${cells.length} celdas` },
        list,
        single ? this.#newTileForm(cells, null) : null,
        this.#importControls(cells),
        h("p", { class: "note" }, "Clic derecho: vaciar arte, mover a otro atlas, quitar tile… · ", h("b", null, "Supr"), " también vacía."));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Image into a cell: from a file, a link, the clipboard or a file dropped on the sheet. The picture is scaled to the
    // cell (or to the rectangle the selection covers, for a multipart piece) and written into the colour sheet as one
    // undo step; the maps (_n…) are left as they are.

    #importOpts() {
      this.importOpts ??= { fit: "contain", align: "center", scale: "auto", keyBg: false, tolerance: 40, ...prefs.get("atlas:import", {}) };
      return this.importOpts;
    }
    #setImportOpt(key, value) {
      this.#importOpts()[key] = value;
      prefs.set("atlas:import", this.importOpts);
    }

    #importControls(cells) {
      const o = this.#importOpts();
      const file = h("input", { type: "file", accept: "image/*", hidden: true,
        onchange: () => { const f = file.files?.[0]; file.value = ""; if (f) this.#importImage(f, cells); } });
      const opt = (label, key, options, title = "") => select({ label, value: o[key], options, title, onChange: (v) => this.#setImportOpt(key, v) }).el;
      const tol = h("input", { type: "number", min: 0, max: 255, step: 5, value: o.tolerance, title: "Cuánto puede diferir un color del de la esquina para borrarse",
        onchange: () => this.#setImportOpt("tolerance", Math.max(0, Math.min(255, Number(tol.value) || 0))) });
      const rect = this.#importRect(cells);
      const where = rect.cols * rect.rows > 1 ? `${rect.cols}×${rect.rows} celdas` : "la celda";
      return h("details", { class: "at-import", open: prefs.get("atlas:importOpen", false), ontoggle: (e) => prefs.set("atlas:importOpen", e.target.open) },
        h("summary", null, "Poner una imagen en " + where),
        h("div", { class: "row" },
          h("button", { onclick: () => file.click(), title: "Una imagen de tu PC (PNG, JPG, WebP, GIF…)" }, "Desde archivo…"), file,
          h("button", { onclick: () => this.#importFromLink(cells), title: "La dirección de una imagen en internet" }, "Desde link…")),
        h("p", { class: "note" }, "También: ", h("b", null, "Ctrl+V"), " pega una imagen copiada, o arrastra un archivo sobre una celda de la hoja."),
        opt("Ajuste", "fit", [["contain", "Encajar (entera)"], ["cover", "Llenar (recorta)"], ["stretch", "Estirar"]],
          "Encajar: cabe entera y sobra borde transparente. Llenar: cubre la celda y recorta lo que sobra. Estirar: la deforma a la celda."),
        opt("Alinear", "align", [["center", "Centro"], ["bottom", "Abajo (plantas, objetos en el suelo)"]]),
        opt("Escalado", "scale", [["auto", "Auto"], ["pixel", "Pixel art (sin suavizar)"], ["smooth", "Suave (fotos)"]],
          "Auto: suave al reducir una foto grande, sin suavizar al agrandar pixel art pequeño."),
        checkbox({ label: "Quitar el fondo (el color de las esquinas)", value: o.keyBg, onChange: (v) => this.#setImportOpt("keyBg", v),
          title: "Para fotos con fondo liso: ese color se vuelve transparente" }).el,
        h("div", { class: "field" }, h("label", null, "Tolerancia del fondo"), tol));
    }

    /** The rectangle the image goes into: the selection when it is a full rectangle of cells, else its first cell. */
    #importRect(cells) {
      if (!cells.length) return { x: 0, y: 0, cols: 1, rows: 1 };
      const xs = cells.map((c) => c[0]), ys = cells.map((c) => c[1]);
      const x0 = Math.min(...xs), y0 = Math.min(...ys), cols = Math.max(...xs) - x0 + 1, rows = Math.max(...ys) - y0 + 1;
      return cols * rows === cells.length ? { x: x0, y: y0, cols, rows } : { x: cells[0][0], y: cells[0][1], cols: 1, rows: 1 };
    }

    async #importFromLink(cells) {
      const url = await this.studio.prompt({ title: "Imagen desde un link", message: "La dirección de la imagen (que acabe en .png, .jpg… o que abra solo la imagen).",
        placeholder: "https://…", validate: (v) => (/^(https?:|data:image\/)/i.test(v) ? "" : "Una dirección que empiece por http:// o https://") });
      if (url) this.#importImage(url, cells);
    }

    #bindImageImport() {
      // A file dragged from the desktop onto a cell of the sheet.
      this.canvas.addEventListener("dragover", (e) => {
        if (!this.img || ![...(e.dataTransfer?.types ?? [])].includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      });
      this.canvas.addEventListener("drop", (e) => {
        const f = [...(e.dataTransfer?.files ?? [])].find((x) => x.type.startsWith("image/"));
        if (!this.img || !f) return;
        e.preventDefault();
        const cell = this.#cellAt(e);
        if (!this.#inside(cell)) return;
        const inSel = this.selection.has(ck(...cell));
        const cells = inSel ? this.#selectedCells() : [cell];
        if (!inSel) this.#select([cell]);
        this.#importImage(f, cells);
      });
      // Ctrl+V with an image on the clipboard, while the Atlas is showing and a cell is selected.
      window.addEventListener("paste", (e) => {
        if (!this.active || !this.img || !this.selection.size) return;
        if (/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? "")) return;
        const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith("image/"));
        const blob = item?.getAsFile();
        if (!blob) return;
        e.preventDefault();
        this.#importImage(blob, this.#selectedCells());
      });
    }

    /** Reads a Blob or a link into an ImageBitmap. A link the site does not let the page read says so plainly. */
    async #loadBitmap(source) {
      if (source instanceof Blob) return createImageBitmap(source);
      try {
        const res = await fetch(source, { mode: "cors" });
        if (!res.ok) throw new Error(`el servidor respondió ${res.status}`);
        const blob = await res.blob();
        if (!blob.type.startsWith("image/") && !/\.(png|jpe?g|gif|webp|bmp|avif)(\?|$)/i.test(source)) throw new Error("ese link no es una imagen");
        return await createImageBitmap(blob);
      } catch (err) {
        // Many sites refuse other pages reading their images (CORS); a direct <img> load cannot be read back either.
        throw new Error(`No pude leer la imagen de ese link (${err.message}). Muchos sitios no dejan que otra página la lea: ábrela, `
          + "guárdala en tu PC y usa «Desde archivo…», o cópiala y pégala con Ctrl+V.");
      }
    }

    async #importImage(source, cells) {
      if (!this.img || !cells.length) return;
      let bmp;
      try {
        bmp = await this.studio.busy(this.#loadBitmap(source));
      } catch (err) {
        this.studio.toast("No pude cargar la imagen.", { kind: "bad", detail: err.message });
        return;
      }
      const o = this.#importOpts();
      const rect = this.#importRect(cells);
      const W = rect.cols * this.grid.w, H = rect.rows * this.grid.h;

      // The source at its own size (capped), with its background keyed out before scaling so no fringe is left.
      const cap = 2048, k0 = Math.min(1, cap / Math.max(bmp.width, bmp.height));
      const sw = Math.max(1, Math.round(bmp.width * k0)), sh = Math.max(1, Math.round(bmp.height * k0));
      const src = new OffscreenCanvas(sw, sh), sg = src.getContext("2d");
      sg.drawImage(bmp, 0, 0, sw, sh);
      bmp.close?.();
      if (o.keyBg) {
        const d = sg.getImageData(0, 0, sw, sh);
        keyBackground(d.data, sw, sh, o.tolerance);
        sg.putImageData(d, 0, 0);
      }

      let dw = W, dh = H;
      if (o.fit !== "stretch") {
        const k = o.fit === "cover" ? Math.max(W / sw, H / sh) : Math.min(W / sw, H / sh);
        dw = Math.max(1, Math.round(sw * k)); dh = Math.max(1, Math.round(sh * k));
      }
      const dx = Math.round((W - dw) / 2), dy = o.align === "bottom" ? H - dh : Math.round((H - dh) / 2);
      const out = new OffscreenCanvas(W, H), og = out.getContext("2d");
      og.imageSmoothingEnabled = o.scale === "smooth" || (o.scale === "auto" && dw < sw);
      og.imageSmoothingQuality = "high";
      og.drawImage(src, dx, dy, dw, dh);
      const after = og.getImageData(0, 0, W, H).data;
      const color = this.img.color, px = rect.x * this.grid.w, py = rect.y * this.grid.h;
      const before = this.img.read(color, px, py, W, H);
      const where = rect.cols * rect.rows > 1 ? `${rect.cols}×${rect.rows} celdas desde [${rect.x}, ${rect.y}]` : `[${rect.x}, ${rect.y}]`;
      this.#run(`Imagen en ${where}`, () => this.img.write(color, px, py, W, H, after), () => this.img.write(color, px, py, W, H, before));
      this.studio.setStatus(`Imagen puesta en ${where} (${sw}×${sh} → ${dw}×${dh}). Ctrl+Z la quita; Ctrl+S guarda la hoja.`, "ok");
    }

    // "Bioma": the selected cells turned into the grey a biome_tinted tile needs, previewed on the sheet first.
    // A sheet an item file draws from, or whose every reference is an item icon.
    #isItemSheet() {
      const key = T.sheetKey(this.sheet.id);
      if (this.docs.some((d) => T.isItemDoc(d) && d.root && T.docSheet(d) === key)) return true;
      return this.#sheetRefs.length > 0 && this.#sheetRefs.every((r) => T.isItemDoc(r.doc));
    }

    #tintSection() {
      const cells = this.#selectedCells();
      const ui = TP.tintSection({ id: "at-tint", title: "Bioma · pasar a gris", state: this.tint, biomes: this.biomes, withToggle: false,
        onChange: () => { prefs.set("atlas:tint", this.tint); this.#updateTintStats(); this.#draw(); } });
      this.tintUi = ui;
      const previewChk = h("input", { type: "checkbox", checked: this.grayPreview,
        onchange: () => { this.grayPreview = previewChk.checked; this.#draw(); } });
      const markChk = h("input", { type: "checkbox", checked: true });
      const apply = h("button", { class: "primary", disabled: !cells.length,
        onclick: () => this.#grayCells(cells, markChk.checked) }, cells.length ? `Pasar a gris ${cells.length} celda(s)` : "Selecciona celdas");
      ui.el.querySelector(".section-body").append(
        h("label", { class: "field check" }, previewChk, h("span", null, "Ver el resultado sobre la selección")),
        h("label", { class: "field check" }, markChk, h("span", null, "Marcar sus tiles como biome_tinted")),
        apply);
      this.#updateTintStats();
      return ui;
    }

    // Counts for the selection as it would come out (or, with nothing selected, for every biome_tinted cell as it is).
    #updateTintStats() {
      if (!this.tintUi || !this.img) return;
      const { w, h } = this.grid, color = this.img.color, opts = TP.resolve(this.tint, this.biomes);
      const cells = this.#selectedCells();
      const sum = { full: 0, partial: 0, kept: 0, total: 0 };
      for (const [x, y] of cells) {
        const s = Tint.analyze(Tint.toTinted(this.img.read(color, x * w, y * h, w, h), opts));
        for (const k in sum) sum[k] += s[k];
      }
      this.tintUi.setStats(cells.length ? sum : null);
    }

    #grayCells(cells, mark) {
      const { w, h } = this.grid, color = this.img.color, opts = TP.resolve(this.tint, this.biomes);
      const before = cells.map(([x, y]) => this.img.read(color, x * w, y * h, w, h));
      const after = before.map((b) => Tint.toTinted(b, opts));
      this.#run(`Pasar a gris ${cells.length} celda(s)`,
        () => cells.forEach(([x, y], i) => this.img.write(color, x * w, y * h, w, h, after[i])),
        () => cells.forEach(([x, y], i) => this.img.write(color, x * w, y * h, w, h, before[i])));
      if (mark) {
        const tiles = [...new Set(cells.flatMap((c) => this.#cellRefs.get(ck(...c)) ?? []).map((r) => r.tile))].filter((t) => !isTinted(t));
        for (const tile of tiles) this.#setField(tile, "tags", [...(Array.isArray(tile.tags) ? tile.tags : []), TINT_TAG]);
        if (tiles.length) this.studio.setStatus(`En gris; ${tiles.length} tile(s) marcados biome_tinted.`, "ok");
      }
      this.grayPreview = false;
    }

    // The tile files that can hold a tile drawing from this sheet: those whose sheet it is first.
    #docOptions() {
      const key = T.sheetKey(this.sheet.id);
      const ok = this.docs.filter((d) => d.root);
      ok.sort((a, b) => (T.docSheet(b) === key) - (T.docSheet(a) === key) || a.name.localeCompare(b.name));
      return ok.map((d) => [d.path, (T.isItemDoc(d) ? "Items/" : "") + d.name + (T.docSheet(d) === key ? "" : " (con sheetId)")]);
    }

    /**
     * "Nuevo tile" on cells: one cell for a selection, or what a placement put down (builder makes the art from its
     * cells). The art is written in the file's own cell size, so it must line up with the file's grid.
     */
    #newTileForm(cells, placement) {
      const details = h("details", { class: "at-new", open: !!placement });
      const opts = this.#docOptions();
      if (!opts.length) return h("p", { class: "note" }, "No hay archivos de tiles ni de items (Data/Tiles, Data/Items) donde crear uno.");
      const base = placement?.p.name ?? "";
      // The JSON "name" is the English fallback and gives the id; what the player reads comes from Data/Lang (es_es is
      // the base language, en_us its translation), written when the tile is created.
      const nameIn = h("input", { type: "text", value: base, placeholder: "Name in English (p. ej. Oak Leaves)", spellcheck: false });
      const esIn = h("input", { type: "text", value: "", placeholder: "Nombre en español (p. ej. Hojas de roble)", spellcheck: true });
      const L = Aura.lang;
      const { contentKey } = Aura.langKeys;
      const placeables = this.docs.find((d) => d.root && T.isItemDoc(d) && /(^|\/)placeables\.json$/i.test(d.path));
      const itemChk = h("input", { type: "checkbox", checked: !!placeables && (placement?.p.kind ?? "block") === "block" });
      const idIn = h("input", { type: "text", value: placement?.p.id ?? "", placeholder: "id: del nombre", spellcheck: false });
      const fileSel = select({ options: opts, value: opts[0][0] });
      const kindSel = select({ options: TILE_KINDS.map(([k, t]) => [k, t]), value: placement?.p.kind ?? "block" });
      const preview = h("pre", { class: "at-json" });
      const error = h("p", { class: "note bad" });

      const build = () => {
        const doc = this.docs.find((d) => d.path === fileSel.get());
        const [tw, th] = T.docCell(doc);
        const coords = cells.map(([x, y]) => [(x * this.grid.w) / tw, (y * this.grid.h) / th]);
        if (coords.some(([x, y]) => !Number.isInteger(x) || !Number.isInteger(y))) {
          throw new Error(`${doc.name} usa celdas de ${tw}×${th}: estas celdas no caen en su cuadrícula.`);
        }
        const name = nameIn.value.trim();
        if (!name) throw new Error("Ponle un nombre.");
        const id = idIn.value.trim() || T.deriveIdPath(name);
        if (!/^[a-z0-9_]+(:[a-z0-9_/]+)?$/.test(id)) throw new Error("El id solo lleva minúsculas, números y _ .");
        const onOtherSheet = T.docSheet(doc) !== T.sheetKey(this.sheet.id);
        if (T.isItemDoc(doc)) {
          if (placement?.p.buildTiles || placement?.p.buildTile) throw new Error("Esto es arte de tiles: elige un archivo de Data/Tiles.");
          const item = { id, name, ...structuredClone(NEW_ITEM), iconCoord: coords[0] };
          if (onOtherSheet) item.sheetId = this.sheet.id;
          return { doc, tiles: [item] };
        }
        // A growth export is a whole set (every stage, or base / middle / top), each built complete by its sender.
        if (placement?.p.buildTiles) {
          const tiles = placement.p.buildTiles(coords, { id, name });
          if (onOtherSheet) for (const t of tiles) t.sheetId = this.sheet.id;
          return { doc, tiles };
        }
        const tile = { id, name, ...structuredClone(TILE_KINDS.find(([k]) => k === kindSel.get())[2]) };
        if (onOtherSheet) tile.sheetId = this.sheet.id;
        Object.assign(tile, placement?.p.buildTile ? placement.p.buildTile(coords) : { art: { default: { front: coords[0] } } });
        // The item that places it, in placeables.json: the same shape as the game's own block items (no icon of its own,
        // the game draws the tile).
        const item = itemChk.checked && placeables ? { id, name, desc: "", type: "TileItem", maxStack: 256, tileType: id, tile: id } : null;
        return { doc, tiles: [tile], item };
      };
      const refresh = () => {
        try {
          const { tiles } = build();
          preview.textContent = tiles.length === 1 ? T.formatJson(tiles[0]) : T.formatJson(tiles);
          const doc = this.docs.find((d) => d.path === fileSel.get());
          const sameKind = (d) => T.isItemDoc(d) === T.isItemDoc(doc);
          const taken = tiles.find((tile) => this.docs.some((d) => sameKind(d) && d.root?.tiles.some((t) => t && T.tileId(t) === T.tileId(tile))));
          const built = build();
          const itemTaken = built.item && placeables.root.tiles.some((t) => t && T.tileId(t) === T.tileId(built.item));
          error.textContent = taken ? `Ya existe ${T.isItemDoc(doc) ? "un item" : "un tile"} «${T.tileId(taken)}».`
            : itemTaken ? `Ya hay un item «${T.tileId(built.item)}» en ${placeables.name}: desmarca «Crear su item».` : "";
          kindSel.el.hidden = T.isItemDoc(doc);
          itemRow.hidden = !placeables || T.isItemDoc(doc) || !!placement?.p.buildTiles;
        } catch (err) {
          preview.textContent = "";
          error.textContent = err.message;
        }
      };
      const itemRow = h("label", { class: "field check", title: placeables ? `Añade a ${placeables.name} el item que coloca este bloque` : "" },
        itemChk, h("span", null, "Crear también su item (placeables)"));
      itemChk.addEventListener("change", refresh);
      for (const el of [nameIn, idIn]) el.addEventListener("input", refresh);
      fileSel.input.addEventListener("change", refresh);
      kindSel.input.addEventListener("change", refresh);
      const create = () => {
        refresh();
        if (error.textContent) return;
        const { doc, tiles, item } = build();
        const list = doc.root.tiles;
        const itemList = item ? placeables.root.tiles : null;
        this.tile = tiles[0];
        if (placement) this.placed = null;
        const what = T.isItemDoc(doc) ? "item" : "tile";
        this.#run(tiles.length === 1 ? `Nuevo ${what} ${tiles[0].name}` : `${tiles.length} ${what}s nuevos`,
          () => { list.push(...tiles); if (item) itemList.push(item); },
          () => { if (item) itemList.splice(itemList.indexOf(item), 1); list.splice(list.indexOf(tiles[0]), tiles.length); });
        // Texts: Spanish (base) and English. A growth set names every stage; the last one is the plant's own name.
        const es = esIn.value.trim(), en = nameIn.value.trim();
        if (L.available) {
          const kind = T.isItemDoc(doc) ? "item" : "tile";
          tiles.forEach((t, i) => {
            const stage = tiles.length > 1 && i < tiles.length - 1 ? ` (${i + 1}/${tiles.length})` : "";
            if (es) L.set(contentKey(kind, T.tileId(t), "name"), "es_es", es + stage);
            if (en) L.set(contentKey(kind, T.tileId(t), "name"), "en_us", en + stage);
          });
          if (item) {
            if (es) L.set(contentKey("item", T.tileId(item), "name"), "es_es", es);
            if (en) L.set(contentKey("item", T.tileId(item), "name"), "en_us", en);
          }
          this.studio.refreshDirty();
        }
        const extra = item ? ` + item en ${placeables.name}` : "";
        this.studio.setStatus(`${tiles.map((t) => "«" + t.id + "»").join(", ")} añadido(s) a ${doc.name}${extra}${es ? " · textos ES/EN" : ""}. Guarda para escribirlo (Ctrl+S).`, "ok");
      };
      refresh();
      details.append(
        h("summary", null, placement ? "Crear su tile" : "Nuevo tile o item en esta celda"),
        h("div", { class: "field", title: "Lo que lee el jugador en español (Data/Lang/es_es.json)" }, h("label", null, "Nombre (ES)"), esIn),
        h("div", { class: "field", title: "Name in English: the JSON \"name\", the id and Data/Lang/en_us.json" }, h("label", null, "Nombre (EN)"), nameIn),
        h("div", { class: "field" }, h("label", null, "Id"), idIn),
        itemRow,
        h("div", { class: "field" }, h("label", null, "Archivo"), fileSel.el),
        placement?.p.buildTiles ? null : h("div", { class: "field" }, h("label", null, "Clase"), kindSel.el),
        preview, error,
        h("button", { class: "primary", onclick: create }, "Crear"));
      return details;
    }

    #placedSection() {
      const { p, cells } = this.placed;
      const snippet = p.snippet?.(cells) ?? "";
      return section({ id: "at-placed", title: "Recién colocado", extra: h("button", { class: "ghost", title: "Cerrar", onclick: () => { this.placed = null; this.#renderPanel(); } }, "×") },
        h("p", { class: "note" }, h("b", null, p.label), ` en ${cells.length} celda(s) desde [${cells[0].join(", ")}].`),
        p.buildTile || p.buildTiles ? this.#newTileForm(cells, this.placed)
          : h("div", null, h("p", { class: "note" }, p.why ?? "Esto no es un solo tile: copia su arte al JSON que toque."),
            h("textarea", { class: "at-raw", rows: 6, readonly: true, value: snippet })),
        // Items the tiles need (seeds, the harvest) live in the items files, which this tab does not edit.
        p.itemsText ? h("div", null, h("div", { class: "at-sub" }, "Items para tu archivo de items"),
          h("textarea", { class: "at-raw", rows: 6, readonly: true, value: p.itemsText() })) : null);
    }

    #tileSection(tile) {
      const doc = this.#docOf(tile);
      const isItem = T.isItemDoc(doc);
      const fields = [...(isItem ? this.#itemGroups(tile) : this.#tileGroups(tile)), this.#textsGroup(tile, isItem)];

      // The art: every state and side of the tile and its parts, with their cells. Built from the file's own sheet and
      // cell size (a spread of the root would drop the item file's hidden list and default sheet).
      const root = { sheetId: doc.root.sheetId, tileWidth: doc.root.tileWidth, tileHeight: doc.root.tileHeight, tiles: [tile] };
      const rows = T.collectRefs([{ ...doc, root }]);
      const artRows = rows.map((r) => {
        const xIn = h("input", { type: "number", min: 0, value: r.coord[0] });
        const yIn = h("input", { type: "number", min: 0, value: r.coord[1] });
        const set = () => this.#setCoord(r.coord, Number(xIn.value) | 0, Number(yIn.value) | 0, `${T.tileLabel(tile)}: arte ${T.refLabel(r)}`);
        xIn.onchange = set; yIn.onchange = set;
        const pick = h("button", { class: "icon", title: "Elegir la celda en la hoja", onclick: () => {
          this.picking = { label: `${T.tileLabel(tile)} · ${T.refLabel(r)}`, apply: (cell) => {
            const x = (cell[0] * this.grid.w) / r.tw, y = (cell[1] * this.grid.h) / r.th;
            if (!Number.isInteger(x) || !Number.isInteger(y)) { this.studio.toast("Esa celda no cae en la cuadrícula del archivo.", { kind: "warn" }); return; }
            this.#setCoord(r.coord, x, y, `${T.tileLabel(tile)}: arte ${T.refLabel(r)}`);
          } };
          this.#renderBanner();
        } }, "⌖");
        const off = r.sheet !== T.sheetKey(this.sheet.id);
        return h("div", { class: ["at-art", off && "off"], title: off ? "En otra hoja" : "" },
          h("span", { class: "lbl" }, T.refLabel(r)), xIn, yIn, pick);
      });

      const raw = h("textarea", { class: "at-raw", rows: 12, spellcheck: false, value: T.formatJson(tile) });
      const rawErr = h("p", { class: "note bad" });
      const applyRaw = () => {
        let next;
        try {
          next = JSON.parse(raw.value);
        } catch (err) {
          rawErr.textContent = "JSON no válido: " + err.message;
          return;
        }
        const problems = isItem ? T.validateItem(next) : T.validateTile(next);
        if (problems.length) { rawErr.textContent = problems.join(" "); return; }
        rawErr.textContent = "";
        this.#replaceTile(tile, next, `${T.tileLabel(tile)}: JSON`);
      };

      const tinted = h("input", { type: "checkbox", checked: isTinted(tile), onchange: () => {
        const tags = (Array.isArray(tile.tags) ? tile.tags : []).filter((t) => String(t).toLowerCase() !== TINT_TAG);
        if (tinted.checked) tags.push(TINT_TAG);
        this.#setField(tile, "tags", tags.length ? tags : undefined);
      } });
      return section({ id: "at-tile", title: isItem ? "Item" : "Tile", extra: T.tileId(tile) },
        h("p", { class: "note" }, "En ", h("b", null, (isItem ? "Items/" : "") + doc.name), "."),
        fields,
        isItem ? null : h("label", { class: "field check", title: "El juego tiñe sus pixeles grises con el color del bioma" }, tinted, h("span", null, "Teñido por bioma (biome_tinted)")),
        h("div", { class: "at-sub" }, isItem ? "Icono " : "Arte ", h("span", { class: "faint" }, "(x, y en celdas del archivo)")),
        artRows.length ? artRows : h("p", { class: "note" }, isItem ? "Sin icono propio (no tiene \"iconCoord\")." : "Sin arte."),
        isItem ? this.#itemIconRow(tile, doc) : this.#addArtRow(tile, doc),
        isItem ? null : this.#partsBlock(tile, doc),
        h("div", { class: "at-sub" }, "JSON"),
        raw, rawErr,
        h("div", { class: "row" },
          h("button", { class: "grow", onclick: applyRaw, title: "Sustituye la entrada por este JSON (se puede deshacer)" }, "Aplicar JSON"),
          h("button", { onclick: () => this.#openTile(tile, true), title: "Seleccionar sus celdas" }, "Ver celdas"),
          h("button", { class: "danger", onclick: () => this.#deleteTile(tile) }, "Quitar")));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Preview: the piece put together the way the game puts it. Half a table on its own says nothing about whether the
    // legs land on its corners, whether the top meets in the middle, or whether the back is just the front again.

    // The tile the floating preview shows: the one the selected cells belong to (the open one when they share cells),
    // else the open tile.
    #floatTile() {
      if (!this.img || this.#isItemSheet()) return null;
      const first = [...this.selection][0];
      if (first === undefined) return this.tile;
      const refs = this.#cellRefs.get(first) ?? [];
      if (!refs.length) return null;
      return refs.some((r) => r.tile === this.tile) ? this.tile : refs[0].tile;
    }

    // The preview in the top right corner of the sheet: the whole piece, multiparts put together as the game draws them.
    #updateFloat() {
      const box = this.float;
      if (!box) return;
      clear(box);
      const tile = this.#floatTile();
      const doc = tile && this.#docOf(tile);
      box.hidden = !doc;
      if (!doc) return;

      const [tw, th] = T.docCell(doc);
      const canvas = h("canvas", { class: "at-prev" });
      const note = h("p", { class: "note" });
      let cam = this.previewCam | 0;

      const render = () => {
        const comp = PV.compose(tile, { dir: 0, cam });
        canvas.hidden = !comp.cells.length;
        if (!comp.cells.length) { note.textContent = "Sin arte que componer."; return; }
        const xs = comp.cells.map((c) => c.x), ys = comp.cells.map((c) => c.y);
        const size = Math.max(Math.max(...xs) - Math.min(...xs) + tw, Math.max(...ys) - Math.min(...ys) + th);
        const zoom = Math.max(1, Math.min(3, Math.floor(FLOAT_PREVIEW_PX / size)));
        PV.draw(canvas, this.img.canvasOf(""), comp, { tw, th, zoom });
        note.textContent = `${comp.cells.length} celda(s)`;
      };

      const turns = [0, 1, 2, 3].map((n) => h("button", {
        class: ["icon", cam === n && "on"],
        title: "Girar la cámara",
        onclick: () => {
          cam = n;
          this.previewCam = n;
          turns.forEach((button, i) => button.classList.toggle("on", i === n));
          render();
        },
      }, PV.DIR_LABEL[PV.DIRS[n]]));

      box.append(
        h("div", { class: "at-float-name", title: T.tileId(tile) }, T.tileLabel(tile)),
        h("div", { class: "at-prev-wrap" }, canvas),
        h("div", { class: "row" }, turns),
        note);
      render();
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Tile inspector: every key the game reads, in groups. A group opens by itself when the tile uses any of its keys.

    #tileGroups(tile) {
      return TILE_GROUPS.map((g) => {
        const used = g.fields.some((f) => getPath(tile, f.path) !== undefined);
        const body = g.fields.map((f) => (f.path === "name" || f.path === "id"
          ? this.#formField(tile, { key: f.path, label: f.label, kind: f.kind, hint: f.hint })
          : this.#tileField(tile, f)));
        return h("details", { class: "at-group", open: g.open || used || undefined },
          h("summary", null, g.title, used && !g.open ? h("span", { class: "faint" }, " ●") : null), body);
      });
    }

    // What the player reads for this tile or item, from Data/Lang: its name (and an item's description) in Spanish, the
    // game's base language, and in English. The JSON "name" only gives the id and is the fallback for a missing text.
    // Saved with the atlas (Ctrl+S); not part of the undo history.
    #textsGroup(tile, isItem) {
      const L = Aura.lang;
      const { contentKey } = Aura.langKeys;
      const kind = isItem ? "item" : "tile";
      const id = T.tileId(tile);
      if (!L.available) {
        return h("details", { class: "at-group", open: true }, h("summary", null, "Textos del juego"),
          h("p", { class: "note" }, "No encontré Data/Lang: el juego muestra el \"name\" del JSON."));
      }

      const fields = isItem ? [["name", "Nombre", tile.name], ["desc", "Descripción", tile.desc]] : [["name", "Nombre", tile.name]];
      const rows = [];
      let missing = 0;
      for (const [field, label, fallback] of fields) {
        for (const { code, label: language } of L.languages) {
          const key = contentKey(kind, id, field);
          const value = L.get(key, code);
          if (value === undefined && (field === "name" || fallback)) missing++;
          const input = h("input", { type: "text", value: value ?? "", spellcheck: true,
            placeholder: value === undefined ? `falta · el juego muestra «${fallback ?? ""}»` : "" });
          input.addEventListener("change", () => {
            if (L.set(key, code, input.value.trim())) { this.studio.refreshDirty(); this.#renderPanel(); }
          });
          rows.push(h("div", { class: "field", title: key }, h("label", { title: language }, `${label} (${code.slice(0, 2).toUpperCase()})`), input));
        }
      }

      return h("details", { class: "at-group", open: true },
        h("summary", null, "Textos del juego", missing ? h("span", { class: "badge warn", title: "Sin traducir: el juego usa el texto del JSON" }, `faltan ${missing}`) : null),
        rows);
    }

    // Item inspector: the common groups, plus the one for its type. Fields of other types are not shown, but stay in the
    // file if they are there (the JSON box shows everything).
    #itemGroups(item) {
      const type = item.type;
      return ITEM_GROUPS.filter((g) => !g.types || g.types.includes(type)).map((g) => {
        const fields = g.fields.filter((f) => !f.onlyFor || f.onlyFor.includes(type));
        const used = fields.some((f) => getPath(item, f.path) !== undefined);
        const body = fields.map((f) => (f.path === "name" || f.path === "id"
          ? this.#formField(item, { key: f.path, label: f.label, kind: f.kind, hint: f.hint })
          : this.#tileField(item, f)));
        const missing = fields.filter((f) => f.required && getPath(item, f.path) === undefined);
        return h("details", { class: "at-group", open: g.open || used || undefined },
          h("summary", null, g.title, used && !g.open ? h("span", { class: "faint" }, " ●") : null,
            missing.length ? h("span", { class: "badge bad", title: "El juego lo necesita: " + missing.map((f) => f.label).join(", ") }, "falta") : null),
          body);
      });
    }

    // Writes one (possibly dotted) key. Objects emptied by the edit are removed, so the file never keeps "growth": {}.
    #setPath(tile, path, value) {
      const keys = path.split(".");
      if (keys.length === 1) { this.#setField(tile, path, value); return; }
      const root = structuredClone(tile[keys[0]] ?? {});
      let node = root;
      const trail = [root];
      for (let i = 1; i < keys.length - 1; i++) {
        node = node[keys[i]] = typeof node[keys[i]] === "object" && node[keys[i]] !== null ? node[keys[i]] : {};
        trail.push(node);
      }
      if (value === undefined) delete node[keys[keys.length - 1]];
      else node[keys[keys.length - 1]] = value;
      for (let i = trail.length - 1; i > 0; i--) if (!Object.keys(trail[i]).length) delete trail[i - 1][keys[i]];
      this.#setField(tile, keys[0], Object.keys(root).length ? root : undefined);
    }

    #tileField(tile, f) {
      const current = getPath(tile, f.path);
      const commit = (v) => this.#setPath(tile, f.path, v === f.def ? undefined : v);
      const num = (text) => (text.trim() === "" ? undefined : Number(text));
      const field = (input, extraClass) => h("div", { class: ["field", extraClass], title: f.title ?? "" }, h("label", null, f.label), input);
      const textInput = (value, hint, onChange, type = "text") => {
        const el = h("input", { type, value: value ?? "", placeholder: hint ?? "", spellcheck: false, step: "any" });
        if (onChange) el.addEventListener("change", () => onChange(el.value));
        return el;
      };

      switch (f.kind) {
        case "check": {
          const value = current ?? f.def ?? false;
          return h("label", { class: "field check", title: f.title ?? "" },
            h("input", { type: "checkbox", checked: !!value, onchange: (e) => commit(e.target.checked) }), h("span", null, f.label));
        }
        case "number":
          return field(textInput(current, f.hint, (t) => commit(num(t)), "number"));
        case "text":
          return field(textInput(current, f.hint, (t) => commit(t.trim() || undefined)));
        case "select": {
          const opts = f.options.map((o) => [o, f.labels?.[o] ?? (o || "(por defecto)")]);
          if (current !== undefined && !f.options.includes(current)) opts.push([String(current), String(current)]);
          if (current === undefined && !f.options.includes("")) opts.unshift(["", "— elige —"]);
          const sel = select({ options: opts, value: current === undefined ? "" : String(current), onChange: (v) => commit(v || undefined) }).input;
          if (!f.free) return field(sel);
          // Free selects: the list for the usual values, a text box for anything else a mod uses.
          const other = textInput(f.options.includes(current ?? "") ? "" : current, "otro…", (t) => commit(t.trim() || undefined));
          return field(h("div", { class: "at-pair" }, sel, other));
        }
        case "list": {
          const shown = Array.isArray(current) ? current.join(", ") : typeof current === "string" ? current : "";
          return field(textInput(shown, f.hint, (t) => {
            const list = t.trim() ? t.split(",").map((x) => x.trim()).filter(Boolean) : [];
            // "single": one value is written as a plain string, the way the files write a one-node "model".
            commit(!list.length ? undefined : f.single && list.length === 1 ? list[0] : list);
          }));
        }
        case "effects":
          return field(this.#effectsEditor(current, commit), "wide");
        case "color": {
          const hex = typeof current === "string" ? current : "";
          const cp = Aura.controls.colorPicker({
            value: hex || "#FFFFFF",
            onChange: (v) => commit(v),
          });
          const clearBtn = h("button", { class: "icon", title: "Sin color (luz blanca)", onclick: () => commit(undefined) }, "✕");
          return field(h("div", { class: "at-pair" }, cp.el, clearBtn));
        }
        case "range": {
          const pair = Array.isArray(current) ? current : [];
          const a = textInput(pair[0], f.hint?.[0], null, "number"), b = textInput(pair[1], f.hint?.[1], null, "number");
          const write = () => {
            const x = num(a.value), y = num(b.value);
            commit(x === undefined && y === undefined ? undefined : [x ?? y, y ?? x]);
          };
          a.onchange = write; b.onchange = write;
          return field(h("div", { class: "at-pair" }, a, b));
        }
        case "levels": {
          // Tiles, not 0–1: one number means "at least" in the game, so a lone minimum is written as a number; a lone
          // maximum starts at 0, the bottom of the world.
          const pair = Array.isArray(current) ? current : typeof current === "number" ? [current] : [];
          const a = textInput(pair[0], f.hint?.[0], null, "number"), b = textInput(pair[1], f.hint?.[1], null, "number");
          const write = () => {
            const x = num(a.value), y = num(b.value);
            commit(x === undefined && y === undefined ? undefined : y === undefined ? Math.round(x) : [Math.round(x ?? 0), Math.round(y)]);
          };
          a.onchange = write; b.onchange = write;
          return field(h("div", { class: "at-pair" }, a, b));
        }
        case "seasons": {
          // A list in the file means "only these" (the rest 0); the editor always writes the speed form, leaving out 1.
          const names = [["spring", "Prim."], ["summer", "Ver."], ["autumn", "Otoño"], ["winter", "Inv."]];
          const rateOf = (key) => (Array.isArray(current)
            ? (current.map((s) => String(s).toLowerCase()).includes(key) || (key === "autumn" && current.includes("fall")) ? undefined : 0)
            : current && typeof current === "object" ? current[key] : undefined);
          const ins = names.map(([key, label]) => textInput(rateOf(key), label, null, "number"));
          const write = () => {
            const out = {};
            names.forEach(([key], i) => { const v = num(ins[i].value); if (v !== undefined && v !== 1) out[key] = Math.max(0, v); });
            commit(Object.keys(out).length ? out : undefined);
          };
          for (const el of ins) el.onchange = write;
          return field(h("div", { class: "at-quad" }, ...ins), "wide");
        }
        case "vec3": {
          const v = Array.isArray(current) ? current : [];
          const ins = [0, 1, 2].map((i) => textInput(v[i], ["x", "y", "z"][i], null, "number"));
          const write = () => {
            const vals = ins.map((el) => num(el.value));
            commit(vals.every((x) => x === undefined) ? undefined : vals.map((x) => x ?? 0.5));
          };
          for (const el of ins) el.onchange = write;
          return field(h("div", { class: "at-trio" }, ...ins));
        }
        case "attach": {
          const list = Array.isArray(current) ? current : ["floor", "wall"];
          const box = (key, label) => h("label", { class: "check" },
            h("input", { type: "checkbox", checked: list.includes(key), onchange: (e) => {
              const next = ["floor", "wall"].filter((k) => (k === key ? e.target.checked : list.includes(k)));
              if (!next.length) { this.studio.toast("Tiene que apoyarse en algo.", { kind: "warn" }); this.#renderPanel(); return; }
              commit(next.length === 2 ? undefined : next);
            } }), h("span", null, label));
          return field(h("div", { class: "at-pair" }, box("floor", "suelo"), box("wall", "pared")));
        }
        case "tags": {
          const tags = Array.isArray(current) ? current : [];
          const lower = tags.map((t) => String(t).toLowerCase());
          const chips = KNOWN_TAGS.map((t) => h("button", { class: ["at-chip", lower.includes(t) && "on"], title: t,
            onclick: () => commit(lower.includes(t) ? (tags.filter((x) => String(x).toLowerCase() !== t).length ? tags.filter((x) => String(x).toLowerCase() !== t) : undefined) : [...tags, t]) }, t));
          const extra = tags.filter((t) => !KNOWN_TAGS.includes(String(t).toLowerCase()));
          const free = textInput(extra.join(", "), "otras, separadas por coma", (t) => {
            const known = tags.filter((x) => KNOWN_TAGS.includes(String(x).toLowerCase()));
            const next = [...known, ...t.split(",").map((x) => x.trim()).filter(Boolean)];
            commit(next.length ? next : undefined);
          });
          return field(h("div", null, h("div", { class: "at-chips" }, chips), free), "wide");
        }
        case "drops":
          return field(this.#dropsEditor(tile, current, commit), "wide");
        case "collision": {
          const mode = current === undefined ? "" : typeof current === "string" ? current : "boxes";
          const area = h("textarea", { class: "at-raw small", rows: 3, spellcheck: false, hidden: mode !== "boxes",
            value: mode === "boxes" ? JSON.stringify(current) : "[ { \"min\": [0, 0, 0], \"max\": [1, 0.5, 1] } ]" });
          area.onchange = () => {
            try { commit(JSON.parse(area.value)); } catch (err) { this.studio.toast("Cajas no válidas: " + err.message, { kind: "warn" }); }
          };
          const sel = select({ options: [["", "completa (por defecto)"], ["none", "ninguna"], ["boxes", "cajas…"]], value: mode === "full" ? "" : mode,
            onChange: (v) => { if (v === "boxes") { area.hidden = false; area.onchange(); } else commit(v || undefined); } }).input;
          return field(h("div", null, sel, area), "wide");
        }
        case "double": {
          const mode = current === undefined ? "" : current === true ? "true" : typeof current === "string" ? "id" : "parts";
          const idIn = textInput(typeof current === "string" ? current : "", "id del tile doble", (t) => commit(t.trim() || undefined));
          idIn.hidden = mode !== "id";
          const sel = select({ options: [["", "no"], ["true", "sí, mismo arte"], ["id", "otro tile…"], ...(mode === "parts" ? [["parts", "con partes (JSON)"]] : [])],
            value: mode, onChange: (v) => {
              if (v === "id") { idIn.hidden = false; idIn.focus(); return; }
              if (v === "parts") return;
              commit(v === "true" ? true : undefined);
            } }).input;
          return field(h("div", { class: "at-pair" }, sel, idIn));
        }
        case "json": {
          const area = h("textarea", { class: "at-raw small", rows: current === undefined ? 2 : 5, spellcheck: false,
            placeholder: "vacío = no tiene", value: current === undefined ? "" : JSON.stringify(current, null, 1) });
          area.onchange = () => {
            const text = area.value.trim();
            if (!text) { commit(undefined); return; }
            try { commit(JSON.parse(text)); } catch (err) { this.studio.toast(`${f.label}: JSON no válido (${err.message})`, { kind: "warn" }); }
          };
          return field(area, "wide");
        }
        default:
          return null;
      }
    }

    // What a tile leaves when broken: one row per item, with its chance and amount. The item list offers every item id
    // the open item files declare.
    #dropsEditor(tile, current, commit) {
      const list = Array.isArray(current) ? current : [];
      const listId = "at-items-" + (this.#dropsListSeq = (this.#dropsListSeq ?? 0) + 1);
      const ids = [...new Set(this.docs.filter((d) => T.isItemDoc(d) && d.root).flatMap((d) => d.root.tiles.filter(Boolean).map((it) => it.id ?? T.deriveIdPath(it.name ?? ""))))].sort();
      const dataList = h("datalist", { id: listId }, ids.map((id) => h("option", { value: id })));
      const write = (next) => commit(next.length ? next : undefined);
      const rows = list.map((d, i) => {
        const set = (key, value) => write(list.map((x, j) => (j === i ? { ...x, [key]: value } : x)));
        const item = h("input", { type: "text", value: d.item ?? "", list: listId, placeholder: "item", spellcheck: false });
        item.onchange = () => set("item", item.value.trim());
        const n = (key, value, hint) => {
          const el = h("input", { type: "number", value: value ?? "", placeholder: hint, step: "any" });
          el.onchange = () => set(key, el.value === "" ? undefined : Number(el.value));
          return el;
        };
        return h("div", { class: "at-drop" }, item, n("chance", d.chance, "1"), n("minQty", d.minQty, "1"), n("maxQty", d.maxQty, "1"),
          h("button", { class: "icon danger", title: "Quitar", onclick: () => write(list.filter((_, j) => j !== i)) }, "✕"));
      });
      return h("div", { class: "at-drops" },
        list.length ? h("div", { class: "at-drop head faint" }, h("span", null, "item"), h("span", null, "prob."), h("span", null, "mín"), h("span", null, "máx"), h("span")) : null,
        rows, dataList,
        h("button", { onclick: () => write([...list, { item: "", chance: 1, minQty: 1, maxQty: 1 }]) }, "+ Añadir drop"));
    }

    #dropsListSeq = 0;

    // A consumable's effects: one row each, a type and an amount (plus a duration for the ones over time).
    #effectsEditor(current, commit) {
      const TYPES = ["AddHunger", "AddHealth", "AddStamina", "AddRegen", "AddManaRegen", "AddSpeed", "AddResist"];
      const list = Array.isArray(current) ? current : [];
      const write = (next) => commit(next);
      const rows = list.map((e, i) => {
        const set = (key, value) => write(list.map((x, j) => (j === i ? { ...x, [key]: value } : x)));
        const opts = TYPES.map((t) => [t, t]);
        if (e.type && !TYPES.includes(e.type)) opts.push([e.type, e.type]);
        const type = select({ options: opts, value: e.type ?? TYPES[0], onChange: (v) => set("type", v) }).input;
        const n = (key, value, hint) => {
          const el = h("input", { type: "number", value: value ?? "", placeholder: hint, step: "any" });
          el.onchange = () => set(key, el.value === "" ? undefined : Number(el.value));
          return el;
        };
        return h("div", { class: "at-effect" }, type, n("amount", e.amount, "cant."), n("duration", e.duration, "dur."),
          h("button", { class: "icon danger", title: "Quitar", onclick: () => write(list.filter((_, j) => j !== i)) }, "✕"));
      });
      return h("div", { class: "at-drops" }, rows,
        h("button", { onclick: () => write([...list, { type: "AddHunger", amount: 5 }]) }, "+ Añadir efecto"));
    }

    #formField(tile, f) {
      const current = tile[f.key];
      let input;
      const commit = (value) => {
        if (f.key === "id" || f.key === "name") {
          const next = { ...tile, [f.key]: value };
          if (!next.id && !next.name) { this.studio.toast("Un tile necesita id o nombre.", { kind: "warn" }); this.#renderPanel(); return; }
          const kindOf = T.isItemDoc(this.#docOf(tile));
          const clash = this.docs.some((d) => T.isItemDoc(d) === kindOf && d.root?.tiles.some((t) => t && t !== tile && T.tileId(t) === T.tileId(next)));
          if (clash) { this.studio.toast(`Ya existe «${T.tileId(next)}».`, { kind: "bad" }); this.#renderPanel(); return; }
          if (f.key === "id" || !tile.id) {
            this.studio.toast("Id cambiado: lo que lo nombre (estructuras, crecimiento, biomas, drops) hay que cambiarlo a mano.", { kind: "warn" });
          }
          // Its texts in Data/Lang are keyed by the id: they follow it (not part of the undo history).
          Aura.lang.renameContent(kindOf ? "item" : "tile", T.tileId(tile), T.tileId(next));
          this.studio.refreshDirty();
        }
        this.#setField(tile, f.key, value);
      };
      if (f.kind === "select") {
        const opts = f.options.map((o) => [o, o || "(por defecto)"]);
        if (current !== undefined && !f.options.includes(current)) opts.push([String(current), String(current)]);
        input = select({ options: opts, value: current === undefined ? "" : String(current), onChange: (v) => commit(v || undefined) }).input;
      } else {
        const text = f.kind === "tags" ? (Array.isArray(current) ? current.join(", ") : "") : current ?? "";
        input = h("input", { type: f.kind === "number" ? "number" : "text", value: String(text), placeholder: f.hint ?? "", spellcheck: false, step: "any" });
        input.addEventListener("change", () => {
          const v = input.value.trim();
          if (f.kind === "number") commit(v === "" ? undefined : Number(v));
          else if (f.kind === "tags") commit(v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined);
          else commit(v || undefined);
        });
      }
      return h("div", { class: "field" }, h("label", null, f.label), input);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Parts: one tile that fills several cells of the world (a tall plant, a bed). The game reads only "default" art on a
    // part (front and back), and takes the tile's own coord from the anchor — the part at offset 0, 0, 0 — so the anchor
    // is always kept and its offsets are fixed.

    #partsBlock(tile, doc) {
      const parts = Array.isArray(tile.parts) ? tile.parts : null;
      if (!parts) {
        return h("div", { class: "at-parts" },
          h("div", { class: "at-sub" }, "Partes"),
          h("button", { onclick: () => this.#toMultipart(tile), title: "Mueve el arte por defecto a una parte ancla (0, 0, 0) para añadirle más partes" },
            "Convertir en multipart"));
      }

      const isAnchor = (p) => (p.offsetX | 0) === 0 && (p.offsetY | 0) === 0 && (p.offsetZ | 0) === 0;
      const rows = parts.map((part, i) => {
        if (!part || typeof part !== "object") return null;
        const anchor = isAnchor(part);
        const axis = (key) => {
          const input = h("input", { type: "number", step: 1, value: part[key] | 0, disabled: anchor, title: key });
          input.onchange = () => this.#setPartOffset(tile, i, key, Number(input.value) | 0);
          return input;
        };
        const remove = h("button", { class: "icon danger", disabled: anchor, title: anchor ? "El ancla no se quita" : "Quitar esta parte",
          onclick: () => this.#removePart(tile, i) }, "✕");
        return h("div", { class: "at-part" }, h("span", { class: "lbl" }, anchor ? "ancla" : `parte ${i}`),
          axis("offsetX"), axis("offsetY"), axis("offsetZ"), remove);
      });

      // The new part defaults to the cell above the highest one: the common case is a plant or a door growing upward.
      const top = Math.max(0, ...parts.filter((p) => p && typeof p === "object").map((p) => p.offsetY | 0));
      const nx = h("input", { type: "number", step: 1, value: 0, title: "offsetX" });
      const ny = h("input", { type: "number", step: 1, value: top + 1, title: "offsetY (niveles hacia arriba)" });
      const nz = h("input", { type: "number", step: 1, value: 0, title: "offsetZ" });
      const add = h("button", { class: "icon", title: "Añadir parte (usa la celda seleccionada en la hoja; si no hay, copia la del ancla)",
        onclick: () => this.#addPart(tile, doc, Number(nx.value) | 0, Number(ny.value) | 0, Number(nz.value) | 0) }, "+");

      return h("div", { class: "at-parts" },
        h("div", { class: "at-sub" }, "Partes ", h("span", { class: "faint" }, "(X, Y nivel, Z)")),
        rows,
        h("div", { class: "at-part new" }, h("span", { class: "lbl" }, "nueva"), nx, ny, nz, add),
        h("p", { class: "note" }, "La celda de cada parte se elige arriba, en Arte, con ⌖."),
        parts.length <= 1
          ? h("button", { onclick: () => this.#toSinglePart(tile), title: "Devuelve el arte del ancla al tile y quita \"parts\"" }, "Volver a una sola pieza")
          : null);
    }

    #toMultipart(tile) {
      const art = tile.art && typeof tile.art === "object" && !Array.isArray(tile.art) ? tile.art : null;
      const def = art?.default;
      if (!def) { this.studio.toast("El tile necesita arte por defecto antes de tener partes.", { kind: "warn" }); return; }

      // Other states (inverted, wall…) don't exist on parts: they stay on the tile, where they were.
      const rest = Object.fromEntries(Object.entries(art).filter(([k]) => k !== "default"));
      const anchor = { offsetX: 0, offsetY: 0, offsetZ: 0, art: { default: structuredClone(def) } };
      const next = this.#withKeyAt(tile, "art", [
        ...(Object.keys(rest).length ? [["art", rest]] : []),
        ["parts", [anchor]],
      ]);
      if (Object.keys(rest).length) this.studio.toast("Los estados que no son «por defecto» se quedan en el tile: las partes solo usan el arte por defecto.", { kind: "warn" });
      this.#replaceTile(tile, next, `${T.tileLabel(tile)}: a multipart`);
    }

    #toSinglePart(tile) {
      const anchor = tile.parts?.find((p) => p && (p.offsetX | 0) === 0 && (p.offsetY | 0) === 0 && (p.offsetZ | 0) === 0);
      const def = anchor?.art?.default;
      if (!def) { this.studio.toast("El ancla no tiene arte por defecto.", { kind: "warn" }); return; }
      const rest = tile.art && typeof tile.art === "object" && !Array.isArray(tile.art) ? tile.art : {};
      const art = { default: structuredClone(def), ...Object.fromEntries(Object.entries(rest).filter(([k]) => k !== "default")) };
      this.#replaceTile(tile, this.#withKeyAt(tile, "parts", [["art", art]]), `${T.tileLabel(tile)}: a una pieza`);
    }

    #addPart(tile, doc, x, y, z) {
      const parts = tile.parts;
      if (parts.some((p) => p && (p.offsetX | 0) === x && (p.offsetY | 0) === y && (p.offsetZ | 0) === z)) {
        this.studio.toast(`Ya hay una parte en (${x}, ${y}, ${z}).`, { kind: "warn" });
        return;
      }

      let front = parts.find((p) => p && !(p.offsetX | 0) && !(p.offsetY | 0) && !(p.offsetZ | 0))?.art?.default?.front;
      const cell = this.#selectedCells()[0];
      if (cell) {
        const [tw, th] = T.docCell(doc);
        const coord = [(cell[0] * this.grid.w) / tw, (cell[1] * this.grid.h) / th];
        if (!coord.every(Number.isInteger)) { this.studio.toast("Esa celda no cae en la cuadrícula del archivo.", { kind: "warn" }); return; }
        front = coord;
      }
      if (!front) { this.studio.toast("Selecciona la celda de la parte en la hoja.", { kind: "warn" }); return; }

      const part = { offsetX: x, offsetY: y, offsetZ: z, art: { default: { front: [...front] } } };
      this.#setField(tile, "parts", [...parts.map((p) => structuredClone(p)), part]);
      if (!cell) this.studio.toast("Parte añadida con la celda del ancla: elige la suya en Arte con ⌖.");
    }

    #setPartOffset(tile, index, key, value) {
      const parts = tile.parts.map((p) => structuredClone(p));
      const p = parts[index];
      const probe = { offsetX: p.offsetX | 0, offsetY: p.offsetY | 0, offsetZ: p.offsetZ | 0, [key]: value };
      const clash = parts.some((o, i) => i !== index && o && (o.offsetX | 0) === probe.offsetX && (o.offsetY | 0) === probe.offsetY && (o.offsetZ | 0) === probe.offsetZ);
      if (clash || (probe.offsetX === 0 && probe.offsetY === 0 && probe.offsetZ === 0)) {
        this.studio.toast(clash ? "Ya hay una parte en ese sitio." : "(0, 0, 0) es el ancla.", { kind: "warn" });
        this.#renderPanel();
        return;
      }
      p[key] = value;
      this.#setField(tile, "parts", parts);
    }

    #removePart(tile, index) {
      this.#setField(tile, "parts", tile.parts.filter((_, i) => i !== index).map((p) => structuredClone(p)));
    }

    // The tile's entries with `key` swapped for `entries` in the same spot, so the JSON keeps the order a person wrote.
    #withKeyAt(tile, key, entries) {
      const out = [];
      let placed = false;
      for (const [k, v] of Object.entries(tile)) {
        if (k === key) { out.push(...entries); placed = true; }
        else if (v !== undefined && !entries.some(([e]) => e === k)) out.push([k, v]);
      }
      if (!placed) out.push(...entries);
      return Object.fromEntries(out);
    }

    // An item without an icon of its own (no "iconCoord") takes the selected cell; one with an icon can drop it again.
    #itemIconRow(tile, doc) {
      const hasIcon = T.isCoord(tile.iconCoord);
      const assign = () => {
        const cell = this.#selectedCells()[0];
        if (!cell) { this.studio.toast("Selecciona antes la celda en la hoja.", { kind: "warn" }); return; }
        const [tw, th] = T.docCell(doc);
        const coord = [(cell[0] * this.grid.w) / tw, (cell[1] * this.grid.h) / th];
        if (!coord.every(Number.isInteger)) { this.studio.toast("Esa celda no cae en la cuadrícula del archivo.", { kind: "warn" }); return; }
        if (T.docSheet(doc, tile) !== T.sheetKey(this.sheet.id)) {
          this.studio.toast(`El icono de este item se lee de «${T.docSheet(doc, tile) || T.DEFAULT_ITEM_SHEET}», no de esta hoja.`, { kind: "warn",
            detail: "Abre esa hoja, o pon \"sheetId\" en el item desde el JSON." });
          return;
        }
        this.#setField(tile, "iconCoord", coord);
      };
      return h("div", { class: "row" },
        h("button", { class: "grow", onclick: assign, title: "Usa la celda seleccionada como icono" }, hasIcon ? "Mover icono a la selección" : "Usar la selección como icono"),
        hasIcon ? h("button", { onclick: () => this.#setField(tile, "iconCoord", undefined), title: "Quita \"iconCoord\": el juego mostrará el cuadrado de color (o el tile, en un item de tile)" }, "Quitar icono") : null);
    }

    // Adds a state the tile has no art for yet, on the selected cell.
    #addArtRow(tile, doc) {
      const have = new Set(Object.keys(tile.art ?? {}).map((s) => s.toLowerCase()));
      const free = T.STATES.filter((s) => !have.has(s));
      const options = [["", "+ Añadir arte…"], ...free.map((s) => [s, T.STATE_LABEL[s]]),
        ...[...have].filter((s) => tile.art[s] && !tile.art[s].back && !Array.isArray(tile.art[s])).map((s) => [s + ":back", T.STATE_LABEL[s] + " · espalda"])];
      if (options.length === 1 || tile.parts) return null;
      const sel = select({ options, value: "", onChange: (v) => {
        if (!v) return;
        const cell = this.#selectedCells()[0];
        if (!cell) { this.studio.toast("Selecciona antes la celda en la hoja.", { kind: "warn" }); sel.set(""); return; }
        const [tw, th] = T.docCell(doc);
        const coord = [(cell[0] * this.grid.w) / tw, (cell[1] * this.grid.h) / th];
        if (!coord.every(Number.isInteger)) { this.studio.toast("Esa celda no cae en la cuadrícula del archivo.", { kind: "warn" }); sel.set(""); return; }
        const [state, side] = v.split(":");
        const art = { ...(tile.art ?? {}) };
        art[state] = side ? { ...art[state], back: coord } : { front: coord };
        this.#setField(tile, "art", art);
      } });
      sel.input.title = "Usa la celda seleccionada";
      return sel.el;
    }

    // biome_tinted tiles whose art the shader would tint halfway somewhere, or not at all.
    #tintIssues() {
      const byTile = new Map();
      for (const r of this.#sheetRefs) {
        if (!isTinted(r.tile) || !this.#refHasArt(r)) continue;
        const rr = T.refRect(r), s = Tint.analyze(this.img.read(this.img.color, rr.x, rr.y, rr.w, rr.h));
        const acc = byTile.get(r.tile) ?? { full: 0, partial: 0, cells: [] };
        acc.full += s.full; acc.partial += s.partial; acc.cells.push(...this.#cellsOf(r));
        byTile.set(r.tile, acc);
      }
      const out = [];
      for (const [tile, s] of byTile) {
        if (!s.full) out.push([`${T.tileLabel(tile)}: biome_tinted sin nada gris (el bioma no lo tiñe)`, s.cells]);
        else if (s.partial) out.push([`${T.tileLabel(tile)}: ${s.partial} px teñidos a medias`, s.cells]);
      }
      return out;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Tiles without an item: every tile a player could hold but no TileItem places. Global (all files), not per sheet.

    /**
     * { missing: [{ tile, doc }], skipped } — tiles of every tile file that no item places. Skipped: air, and the tiles
     * only reached by growing (a later stage, a column's middle or top): the seed or the base places those.
     */
    #tilesWithoutItem() {
      const tileDocs = this.docs.filter((d) => !T.isItemDoc(d) && d.root);
      const itemDocs = this.docs.filter((d) => T.isItemDoc(d) && d.root);

      // What items place, as the game resolves "tile": an id (bare or qualified) or, during migration, a display name.
      const placed = new Set();
      for (const d of itemDocs) for (const it of d.root.tiles) {
        if (!it || it.type !== "TileItem") continue;
        const key = String(it.tile ?? it.name ?? "").trim();
        if (!key) continue;
        placed.add(key.includes(":") ? key : `${T.NAMESPACE ?? "aura"}:${key}`);
        placed.add("name:" + key.toLowerCase());
      }

      const grown = new Set();
      for (const d of tileDocs) for (const t of d.root.tiles) {
        const g = t?.growth;
        if (!g) continue;
        for (const k of [g.next, g.middle, g.top]) if (k) grown.add(k.includes(":") ? k : `${T.NAMESPACE ?? "aura"}:${k}`);
      }

      const missing = [];
      let skipped = 0;
      for (const d of tileDocs) for (const t of d.root.tiles) {
        if (!t) continue;
        const id = T.tileId(t);
        if (placed.has(id) || placed.has("name:" + String(t.name ?? "").toLowerCase())) continue;
        if (t.type === "air" || grown.has(id)) { skipped++; continue; }
        missing.push({ tile: t, doc: d, id });
      }
      return { missing, skipped, target: itemDocs.find((d) => d.name.toLowerCase() === "placeables.json") ?? null };
    }

    #missingItemsSection() {
      const { missing, skipped, target } = this.#tilesWithoutItem();
      const chosen = new Set(missing.map((m) => m.id));
      const rows = missing.map((m) => {
        const box = h("input", { type: "checkbox", checked: true, onchange: (e) => { if (e.target.checked) chosen.add(m.id); else chosen.delete(m.id); } });
        return h("label", { class: "field check at-missing", title: `${m.id} · ${m.doc.name}` }, box,
          h("span", { class: "grow" }, T.tileLabel(m.tile)), h("span", { class: "faint" }, m.doc.name));
      });
      const create = () => {
        if (!target) { this.studio.toast("No hay Data/Items/placeables.json donde crearlos.", { kind: "warn" }); return; }
        const picked = missing.filter((m) => chosen.has(m.id));
        if (!picked.length) return;
        const ids = new Set(this.docs.filter((d) => T.isItemDoc(d) && d.root).flatMap((d) => d.root.tiles.filter(Boolean).map((it) => T.tileId(it))));
        const clashes = [];
        const items = [];
        for (const m of picked) {
          const path = m.id.split(":").pop();
          // An item already uses that id for something else: left for a hand-made name instead of guessing one.
          if (ids.has(m.id)) { clashes.push(m.id); continue; }
          items.push({
            id: path,
            name: m.tile.name ?? path,
            type: "TileItem",
            maxStack: 256,
            tileType: m.tile.type ?? m.doc.root.category ?? "solid",
            tile: path,
          });
        }
        if (items.length) {
          const list = target.root.tiles;
          this.#run(`${items.length} item(s) de tile en placeables.json`,
            () => list.push(...items),
            () => list.splice(list.length - items.length, items.length));
          this.studio.setStatus(`Creados ${items.length} item(s) en placeables.json. Guarda para escribirlo (Ctrl+S).`, "ok");
        }
        if (clashes.length) this.studio.toast(`${clashes.length} no se crearon: ya hay un item con ese id.`, { kind: "warn", detail: clashes.join(", ") });
        this.#renderPanel();
      };
      return section({ id: "at-missing", title: "Tiles sin item", extra: missing.length ? String(missing.length) : "todos tienen", collapsed: !missing.length },
        missing.length
          ? [h("p", { class: "note" }, "Tiles que ningún item coloca. Se saltan el aire y las etapas que solo se alcanzan creciendo" + (skipped ? ` (${skipped})` : "") + "."),
            h("div", { class: "row" },
              h("button", { onclick: () => { for (const m of missing) chosen.add(m.id); this.panel.querySelectorAll(".at-missing input").forEach((c) => { c.checked = true; }); } }, "Todos"),
              h("button", { onclick: () => { chosen.clear(); this.panel.querySelectorAll(".at-missing input").forEach((c) => { c.checked = false; }); } }, "Ninguno")),
            h("div", { class: "at-missing-list" }, rows),
            h("button", { class: "primary", onclick: create, disabled: !target, title: target ? "" : "Falta Data/Items/placeables.json" }, "Crear los marcados en placeables.json")]
          : h("p", { class: "note" }, "Cada tile tiene un item que lo coloca" + (skipped ? ` (sin contar ${skipped} etapas o aire).` : ".")));
    }

    // Tiles and items without their name in a language of Data/Lang: the game then shows the JSON's English "name".
    #textIssues() {
      if (!Aura.lang.available) return [];
      const out = [];
      for (const [kind, isItem] of [["tile", false], ["item", true]]) {
        const ids = this.docs.filter((d) => !d.error && T.isItemDoc(d) === isItem).flatMap((d) => d.root.tiles.filter(Boolean).map(T.tileId));
        for (const { code, label } of Aura.lang.languages) {
          const lacking = Aura.lang.missing(kind, ids).filter((m) => m.code === code);
          if (lacking.length) out.push(`${lacking.length} ${isItem ? "item(s)" : "tile(s)"} sin nombre en ${label} (sale el del JSON): ${lacking.slice(0, 4).map((m) => m.id).join(", ")}${lacking.length > 4 ? "…" : ""}`);
        }
      }
      return out;
    }

    #reviewSection() {
      const broken = this.#sheetRefs.filter((r) => !this.#refHasArt(r));
      const orphans = [...this.#artCells].filter((k) => !this.#cellRefs.has(k));
      const dupes = T.duplicateIds(this.docs);
      const errors = this.docs.filter((d) => d.error);
      const item = (text, cells, kind) => h("div", { class: ["at-issue", kind], onclick: cells ? () => { this.#select(cells); this.#reveal(cells); } : null }, text);
      const list = [
        // An item pointing at an empty cell only lacks its art (the game shows the colour square); a tile there is broken.
        ...broken.map((r) => T.isItemDoc(r.doc)
          ? item(`${T.tileLabel(r.tile)}: su icono [${r.coord.join(", ")}] está vacío (sale el cuadrado de color)`, this.#cellsOf(r), "warn")
          : item(`${T.tileLabel(r.tile)} (${T.refLabel(r)}) → [${r.coord.join(", ")}] vacía`, this.#cellsOf(r), "bad")),
        orphans.length ? item(`${orphans.length} celda(s) con arte que ningún tile usa`, orphans.map(pk), "warn") : null,
        ...this.#tintIssues().map(([text, cells]) => item(text, cells, "warn")),
        ...dupes.map((id) => item(`Id repetido: ${id} (el juego no carga)`, null, "bad")),
        ...this.#textIssues().map((text) => item(text, null, "warn")),
        ...errors.map((d) => item(`${d.name}: ${d.error}`, null, "bad")),
      ].filter(Boolean);
      return section({ id: "at-review", title: "Revisión", extra: list.length ? String(list.length) : "todo bien" },
        list.length ? list : h("p", { class: "note" }, "Cada tile de esta hoja apunta a arte, y no hay ids repetidos."));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Item icons

    /**
     * Draws an icon straight into the selected cell. Forge parts, ingots, plates and arrows are the same few shapes in
     * a different metal, and drawing each one by hand in an external editor is how they ended up missing: here the
     * shape and the metal are picked and the pixels land in the sheet, inside the same undo as everything else.
     */
    #iconSection() {
      const cells = this.#selectedCells();
      const canvas = h("canvas", { width: 64, height: 64, class: "at-icon-preview" });
      const state = this.iconState ??= { shape: IC.SHAPES[0].id, material: IC.MATERIALS[0].id, shine: null };

      const pixels = () => IC.makeIcon({ shape: state.shape, material: state.material, shine: state.shine ?? undefined });
      const paint = () => canvas.getContext("2d").putImageData(new ImageData(pixels(), 64, 64), 0, 0);

      const shape = select({
        label: "Forma", value: state.shape, options: IC.SHAPES.map((x) => [x.id, x.label]),
        onChange: (v) => { state.shape = v; state.shine = null; shine.input.value = String(IC.SHAPES.find((x) => x.id === v).shine); paint(); },
      });
      const material = select({
        label: "Material", value: state.material, options: IC.MATERIALS.map((x) => [x.id, x.label]),
        onChange: (v) => { state.material = v; paint(); },
      });
      const shine = { input: h("input", { type: "range", min: 0, max: 0.8, step: 0.05,
        value: state.shine ?? IC.SHAPES.find((x) => x.id === state.shape).shine,
        oninput: (e) => { state.shine = Number(e.target.value); paint(); } }) };

      const write = h("button", {
        class: "primary", disabled: cells.length !== 1,
        title: cells.length === 1 ? "Escribe el icono en la celda seleccionada" : "Selecciona una sola celda",
        onclick: () => this.#writeIcon(cells[0], pixels()),
      }, "Pintar en la celda");

      paint();
      return section({ id: "at-icon", title: "Icono", extra: cells.length === 1 ? `[${cells[0].join(", ")}]` : "—", collapsed: true },
        h("div", { class: "at-icon-row" }, canvas, h("div", { class: "grow" }, shape.el, material.el,
          h("div", { class: "field" }, h("label", null, "Brillo"), shine.input))),
        write,
        h("p", { class: "note" }, "Pinta solo la capa de color. Queda en el historial: Ctrl+Z lo deshace."));
    }

    // The id says what most of these are: forge_iron_blade is a blade in iron, and guessing it saves picking both for
    // thirty items in a row. Wrong guesses are changed in the row itself.
    #guessIcon(id) {
      const material = IC.MATERIALS.find((m) => id.includes(m.id))?.id
        ?? (/bone|antler/.test(id) ? "bone" : /hide|leather/.test(id) ? "leather" : /wood|plank|log/.test(id) ? "wood" : "iron");
      const shape = /_blade$|sword|dagger|spear/.test(id) ? "blade"
        : /_head$|axe|pick|hammer/.test(id) ? "head"
        : /_plate$|armor|chest|helmet/.test(id) ? "plate"
        : /ingot|bar$/.test(id) ? "ingot"
        : /arrow|bolt/.test(id) ? "arrow"
        : /rod|stick|handle|shaft/.test(id) ? "rod"
        : /gem|crystal|coin/.test(id) ? "disc"
        : "sheet";
      return { shape, material };
    }

    /**
     * Every item of this sheet whose icon points at an empty cell, with a guess at what it should look like. Drawing
     * them one by one is why so many of them are still blank; here the whole list is drawn in one step.
     */
    #batchIconsSection() {
      const blanks = this.#sheetRefs.filter((r) => !this.#refHasArt(r) && T.isItemDoc(r.doc));
      if (!blanks.length) {
        return section({ id: "at-batch", title: "Iconos en lote", extra: "nada" , collapsed: true },
          h("p", { class: "note" }, "Ningún item de esta hoja apunta a una celda vacía."));
      }
      const plan = blanks.map((r) => ({ ref: r, id: T.tileId(r.tile), ...this.#guessIcon(T.tileId(r.tile)), on: true }));
      const rows = plan.map((p) => {
        const box = h("input", { type: "checkbox", checked: true, onchange: (e) => { p.on = e.target.checked; } });
        const shape = select({ value: p.shape, options: IC.SHAPES.map((x) => [x.id, x.label]), onChange: (v) => { p.shape = v; } });
        const material = select({ value: p.material, options: IC.MATERIALS.map((x) => [x.id, x.label]), onChange: (v) => { p.material = v; } });
        return h("label", { class: "field check at-batch-row", title: `${p.id} → [${p.ref.coord.join(", ")}]` },
          box, h("span", { class: "grow" }, p.id), shape.el, material.el);
      });
      const run = h("button", { class: "primary", onclick: () => this.#writeIconBatch(plan.filter((p) => p.on)) }, `Dibujar los marcados`);
      return section({ id: "at-batch", title: "Iconos en lote", extra: String(plan.length), collapsed: true },
        h("p", { class: "note" }, "La forma y el metal salen del id; cámbialos en la fila que se equivoque."),
        h("div", { class: "at-batch-list scroll" }, rows), run);
    }

    #writeIconBatch(plan) {
      if (!plan.length) return;
      const { w, h: ch } = this.grid;
      if (w !== 64 || ch !== 64) {
        this.studio.toast("El generador dibuja celdas de 64×64.", { kind: "warn", detail: `Esta hoja usa ${w}×${ch}.` });
        return;
      }
      const color = this.img.color;
      const cells = plan.map((p) => [p.ref.coord[0], p.ref.coord[1]]);
      const before = cells.map(([x, y]) => this.img.read(color, x * w, y * ch, w, ch));
      const after = plan.map((p) => IC.makeIcon({ shape: p.shape, material: p.material }));
      this.#run(`Dibujar ${plan.length} icono(s)`,
        () => this.#writeBlocks([color], cells, [after]),
        () => this.#writeBlocks([color], cells, [before]));
      this.#draw();
      this.#renderPanel();
      this.studio.setStatus(`${plan.length} icono(s) dibujados. Ctrl+S los guarda.`, "ok");
    }

    #writeIcon(cell, rgba) {
      const { w, h } = this.grid;
      if (w !== 64 || h !== 64) {
        this.studio.toast("El generador dibuja celdas de 64×64.", { kind: "warn", detail: `Esta hoja usa ${w}×${h}.` });
        return;
      }
      const color = this.img.color;
      const [x, y] = cell;
      const before = this.img.read(color, x * w, y * h, w, h);
      this.#run(`Icono en [${cell.join(", ")}]`,
        () => this.#writeBlocks([color], [cell], [[rgba]]),
        () => this.#writeBlocks([color], [cell], [[before]]));
      this.#draw();
      this.studio.setStatus(`Icono pintado en [${cell.join(", ")}]. Ctrl+S lo guarda.`, "ok");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Saving

    /** Writes the sheet's changed layers and every changed tile file. Resolves true when everything was written. */
    async save() {
      if (!this.img || !this.isDirty()) return true;
      const dupes = T.duplicateIds(this.docs);
      if (dupes.length && !(await this.studio.confirm({ title: "Ids repetidos", confirm: "Guardar igual", danger: true,
        message: `${dupes.join(", ")} está más de una vez: el juego no cargará hasta que lo arregles.` }))) return false;
      const changed = await this.#changedOnDisk();
      if (changed.length && !(await this.studio.confirm({ title: "Cambiado fuera del Atlas", confirm: "Guardar igual", danger: true,
        message: `${changed.join(", ")} cambió en disco después de abrirlo aquí (Crear, Aseprite, un editor…). Guardar pisa esos cambios; cancela para guardarlos aparte o descartar los de aquí.` }))) return false;
      const backups = [];
      try {
        const written = await this.studio.busy(this.#write(backups));
        this.history.markSaved();
        this.studio.refreshDirty();
        this.studio.toast("Guardado " + (written.length ? written.join(", ") : "(nada cambió)"), {
          kind: "ok", action: backups.length ? { label: "Restaurar anterior", run: () => this.#restore(backups) } : undefined,
        });
        this.studio.setStatus("Guardado: " + written.join(", ") + ".", "ok");
        return true;
      } catch (err) {
        this.studio.toast("No pude guardar todo.", { kind: "bad", detail: err.message + (backups.length ? " · Lo ya escrito se puede restaurar." : ""),
          action: backups.length ? { label: "Restaurar", run: () => this.#restore(backups) } : undefined });
        return false;
      }
    }

    async #write(backups) {
      const { written, created } = await this.img.save(this.project, backups);
      if (this.#pendingDestWrites?.length) {
        for (const { img } of this.#pendingDestWrites) {
          const r = await img.save(this.project, backups);
          written.push(...(r.written || []));
          created.push(...(r.created || []));
        }
        this.#pendingDestWrites = [];
      }
      // A map the sheet did not have must also be built by the content pipeline, with the sheet's own settings.
      for (const suffix of created) {
        const s = this.sheet;
        if (!s.mgcb || !s.rel) { written.push(`(añade ${stripExt(s.name)}${suffix}.png al .mgcb a mano)`); continue; }
        const before = await readText(s.mgcb.handle);
        const { text, result } = addToMgcb(before, s.rel, stripExt(s.name) + suffix + ".png");
        if (result !== "already") {
          backups.push({ name: s.mgcb.name, path: s.mgcb.path, dir: s.mgcb.dir, previous: await s.mgcb.handle.getFile() });
          await writeHandle(s.mgcb.handle, text);
          written.push(s.mgcb.name);
        }
      }
      var lost = [];
      for (const doc of this.docs) {
        if (!T.isDocDirty(doc)) continue;
        const text = T.docText(doc);
        backups.push({ name: doc.entry.name, path: doc.path, dir: doc.entry.dir, previous: await doc.entry.handle.getFile() });
        await writeHandle(doc.entry.handle, text);
        // A file with comments keeps its own text: only the coordinates were replaced in it.
        if (doc.commented) { lost.push(...T.commentsAtRisk(doc)); T.markCoordsSaved(doc, text); }
        else doc.baseline = text;
        doc.stamp = (await doc.entry.handle.getFile()).lastModified;
        written.push(doc.name);
      }
      // The game texts edited in the inspector (Data/Lang), written with the rest.
      written.push(...(await Aura.lang.save()));
      if (lost.length) {
        this.studio.toast(`${lost.length} tile(s) perdieron su comentario al guardarse.`, {
          kind: "warn", detail: `${lost.join(", ")} — cambiaron por algo que no son sus coordenadas, así que su bloque se escribió de nuevo.`,
        });
      }
      this.sheet.has = Object.fromEntries(["n", "d", "faces", "height"].map((k) => [k, this.img.has("_" + k)]));
      this.#renderSheets();
      return written;
    }

    // Puts the files back as they were before the save, then reloads, since memory now holds the newer state.
    async #restore(backups) {
      try {
        for (const b of backups.slice().reverse()) {
          if (b.previous) {
            const handle = await writeInDir(b.dir, b.name, b.previous);
            this.project.addFile(b.path, handle, b.dir);
          } else {
            await b.dir.removeEntry(b.name).catch(() => {});
            this.project.files.delete(b.path.toLowerCase());
          }
        }
        this.history.clear();
        await this.studio.busy(this.#loadDocs());
        const sheet = this.sheets.find((s) => s.key === this.sheet?.key);
        if (sheet) await this.#loadSheet(sheet, false);
        this.studio.toast("Archivos restaurados.", { kind: "ok" });
      } catch (err) {
        this.studio.toast("No pude restaurar.", { kind: "bad", detail: err.message });
      }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Commands

    #registerCommands() {
      const has = () => !!this.img;
      const sel = () => this.selection.size > 0 && !this.pending;
      const arrow = (dx, dy) => () => this.#moveSelection(dx, dy, false);
      this.studio.commands.registerAll([
        { id: "atlas.save", title: "Guardar hoja y JSON", group: "Atlas", keys: ["Ctrl+S"], whileTyping: true, enabled: () => this.isDirty(), run: () => this.save() },
        { id: "atlas.undo", title: "Deshacer", group: "Atlas", keys: ["Ctrl+Z"], enabled: () => this.history.canUndo, run: () => this.history.undo() },
        { id: "atlas.redo", title: "Rehacer", group: "Atlas", keys: ["Ctrl+Y", "Ctrl+Shift+Z"], enabled: () => this.history.canRedo, run: () => this.history.redo() },
        { id: "atlas.empty", title: "Vaciar celdas seleccionadas", group: "Atlas", keys: ["Delete", "Backspace"], enabled: sel, run: () => this.#emptySelection() },
        { id: "atlas.cancel", title: "Cancelar / quitar selección", group: "Atlas", keys: ["Escape"], hidden: true, run: () => this.#cancel() },
        { id: "atlas.fit", title: "Ver la hoja entera", group: "Atlas", keys: ["F"], enabled: has, run: () => this.#fit() },
        { id: "atlas.marks", title: "Mostrar/ocultar marcas", group: "Atlas", keys: ["M"], enabled: has, run: () => this.#toggleMarks() },
        { id: "atlas.coords", title: "Mostrar/ocultar coordenadas", group: "Atlas", keys: ["C"], enabled: has, run: () => this.#toggleCoords() },
        { id: "atlas.groups", title: "Mostrar/ocultar familias de tiles", group: "Atlas", keys: ["G"], enabled: has, run: () => this.#toggleGroups() },
        { id: "atlas.pixelsOnly", title: "Solo píxeles (mover sin cambiar los JSON)", group: "Atlas", keys: ["P"], enabled: has, run: () => this.#togglePixelsOnly() },
        { id: "atlas.all", title: "Seleccionar todo el arte", group: "Atlas", keys: ["Ctrl+A"], enabled: has, run: () => this.#select([...this.#artCells].map(pk)) },
        { id: "atlas.left", title: "Mover selección a la izquierda", group: "Atlas", keys: ["ArrowLeft"], enabled: sel, hidden: true, run: arrow(-1, 0) },
        { id: "atlas.right", title: "Mover selección a la derecha", group: "Atlas", keys: ["ArrowRight"], enabled: sel, hidden: true, run: arrow(1, 0) },
        { id: "atlas.up", title: "Mover selección arriba", group: "Atlas", keys: ["ArrowUp"], enabled: sel, hidden: true, run: arrow(0, -1) },
        { id: "atlas.down", title: "Mover selección abajo", group: "Atlas", keys: ["ArrowDown"], enabled: sel, hidden: true, run: arrow(0, 1) },
        { id: "atlas.gap", title: "Colocar en el primer hueco libre", group: "Atlas", enabled: () => !!this.pending, run: () => this.#findGap(true) },
        { id: "atlas.reorganize", title: "Reorganizar la hoja (agrupar y ajustar el tamaño)", group: "Atlas", enabled: has, run: () => this.#reorganize() },
      ], this.id);
    }

    extraKeys() {
      const group = "Atlas · ratón";
      return [
        { group, title: "Mover celdas (intercambia con lo que haya)", keys: ["Arrastrar"] },
        { group, title: "Copiar celdas", keys: ["Alt+Arrastrar"] },
        { group, title: "Añadir / quitar de la selección", keys: ["Shift+Clic", "Ctrl+Clic"] },
        { group, title: "Abrir el tile de la celda", keys: ["Doble clic"] },
      ];
    }
  }

  /**
   * Makes the background transparent: the colour most of the four corners share, and every pixel within tolerance of it
   * (max channel difference) that is connected to the border — a white shirt in the middle of a white-background photo
   * stays.
   */
  function keyBackground(rgba, w, h, tolerance) {
    const at = (x, y) => (y * w + x) * 4;
    const corners = [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)].map((i) => [rgba[i], rgba[i + 1], rgba[i + 2]]);
    const near = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) <= tolerance;
    const bg = corners.reduce((best, c) => (corners.filter((d) => near(c, d)).length > corners.filter((d) => near(best, d)).length ? c : best), corners[0]);
    const seen = new Uint8Array(w * h), stack = [];
    for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
    for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
    while (stack.length) {
      const p = stack.pop();
      if (seen[p]) continue;
      seen[p] = 1;
      const i = p * 4;
      if (!rgba[i + 3] || !near([rgba[i], rgba[i + 1], rgba[i + 2]], bg)) continue;
      rgba[i + 3] = 0;
      const x = p % w, y = (p - x) / w;
      if (x > 0) stack.push(p - 1);
      if (x < w - 1) stack.push(p + 1);
      if (y > 0) stack.push(p - w);
      if (y < h - 1) stack.push(p + w);
    }
  }

  function pasteInto(out, W, H, r, block) {
    for (let y = 0; y < r.h; y++) {
      if (r.y + y >= H) break;
      const n = Math.min(r.w, W - r.x);
      if (n > 0) out.set(block.subarray(y * r.w * 4, (y * r.w + n) * 4), ((r.y + y) * W + r.x) * 4);
    }
  }

  function toCanvas(rgba, size) {
    const c = new OffscreenCanvas(size, size);
    c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(rgba), size, size), 0, 0);
    return c;
  }

  Aura.atlasTool = { atlasTool };
})(window.Aura ??= {});
