"use strict";

(function (Aura) {
  const { clear, h } = Aura.dom;

  const SHOWN_ERRORS = 8;

  /** Inicio: where you left off, what is unsaved and what is wrong. */
  function homeTool() {
    let studio = null;
    let body = null;

    const card = (title, rows, empty) => h("div", { class: "card" }, h("h3", null, title), rows.length ? rows : h("p", null, empty));
    const row = (icon, text, note, onclick) => h("button", { onclick },
      Aura.icons.get(icon), h("span", null, text), h("small", null, note));

    const STATS = [["tiles", "Tiles", "atlas"], ["items", "Items", "atlas"], ["recipes", "Recetas", "recipes"],
      ["biomes", "Biomas", "biomes"], ["structures", "Estructuras", "structures"], ["particles", "Partículas", "particles"]];

    /** Warnings by file: hundreds of rows say less than "this file has 40". */
    function byFile(errors) {
      const files = new Map();
      for (const e of errors) {
        const file = String(e.where ?? "Data").split(" · ")[0];
        const seen = files.get(file) ?? { count: 0, what: e.what };
        seen.count++;
        files.set(file, seen);
      }
      return [...files].sort((a, b) => b[1].count - a[1].count);
    }

    function render() {
      if (!body) return;
      const go = (id) => () => studio.activate(id);
      const files = byFile(Aura.extras.errors());
      const counts = Aura.extras.counts();
      const openFolder = () => (studio.lastHandle ? studio.reopenProject() : studio.pickProject());
      clear(body).append(...[
        h("h2", null, studio.project ? studio.project.name : "Aura Studio"),
        h("p", { class: "lead" }, studio.project ? "Todo el contenido del juego, en un solo sitio." : "Abre la carpeta del proyecto para empezar: todas las herramientas usan la misma."),
        counts ? h("div", { class: "stats" }, STATS.map(([key, label, tool]) => h("button", { onclick: go(tool) }, h("b", null, String(counts[key])), label))) : null,
        h("div", { class: "cols" },
          card("Accesos", [
            studio.project ? null : row("folder", "Abrir carpeta", "Ctrl+O", openFolder),
            row("search", "Buscar en todo", "Ctrl+K", () => studio.commands.openPalette()),
            row("create", "Crear un sprite", "", go("create")),
            row("atlas", "Editar tiles e items", "", go("atlas")),
            row("recipes", "Recetas", "", go("recipes")),
            row("biomes", "Biomas", "", go("biomes")),
          ].filter(Boolean), ""),
          card("Lo último que abriste", Aura.extras.recent().map((r) => row(r.tool, r.title, r.group, () => Aura.extras.open(r))),
            "Lo que abras desde el buscador aparece aquí."),
          card("Sin guardar", studio.dirtyNames.map((n) => row("folder", n, "Guardar todo", () => studio.saveAll())), "Todo guardado."),
          card("Avisos por archivo", [
            ...files.slice(0, SHOWN_ERRORS).map(([file, f]) => h("button", { title: `${file}: ${f.what}`, onclick: () => studio.errorButton.click() },
              Aura.icons.get("doctor"), h("span", null, file.split("/").pop()), h("small", null, String(f.count)))),
            files.length > SHOWN_ERRORS ? row("doctor", "Ver todos en Revisión", "", () => studio.errorButton.click()) : null,
          ].filter(Boolean), studio.project ? "Sin avisos." : "Se revisan al abrir la carpeta.")),
      ].filter(Boolean));
    }

    return {
      id: "home",
      title: "Inicio",
      mount(host, owner) {
        studio = owner;
        body = h("div", { class: "home" });
        host.appendChild(body);
        for (const event of ["project", "indexed", "dirty"]) studio.on(event, render);
      },
      activate: render,
      onProject: render,
      isDirty: () => false,
    };
  }

  Aura.homeTool = { homeTool };
})(window.Aura ??= {});
