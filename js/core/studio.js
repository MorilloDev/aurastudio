"use strict";

(function (Aura) {
  const { clear, h } = Aura.dom;
  const { Emitter } = Aura.emitter;
  const { hasFolderAccess, virtualFolders, downloadBlob } = Aura.fs;
  const { Project } = Aura.project;
  const { prefs } = Aura.storage;
  const { Commands, prettyKey } = Aura.commands;
  const { confirmDialog, promptDialog, unsavedDialog } = Aura.dialog;
  const { toast } = Aura.toast;

  /**
   * The frame every tool lives in. It owns what tools share — the project folder, the command list, notifications, the
   * status bar — and switches between tools. A tool is an object:
   *
   *   { id, title, legacy?,
   *     mount(host, studio)      called once, the first time the tool is shown
   *     activate() / deactivate()
   *     onProject(project)       a project was opened or rescanned (also called at mount if one is open)
   *     isDirty() -> bool        unsaved work (tab dot, close warning)
   *     dirtyLabel() -> string   what has unsaved work, for the warning }
   *
   * Tools talk to the studio through this object and to each other through its events, never directly.
   */
  class Studio extends Emitter {
    tools = [];
    active = null;
    project = null;
    commands = new Commands();
    #busy = 0;
    #slots = new Map();

    constructor(root) {
      super();
      this.root = root;
      this.#build();
      this.commands.attach();
      this.#registerCommands();
      window.addEventListener("beforeunload", (e) => {
        if (Aura.lang?.dirty || this.tools.some((t) => t.mounted && t.isDirty?.()) || this.project?.volume?.pendingCount) {
          e.preventDefault();
          e.returnValue = "";
        }
      });
      window.addEventListener("hashchange", () => this.#fromHash());
    }

    // -------------------------------------------------------------------------------------------------------------------
    // Layout

    #build() {
      this.tabs = h("nav", { class: "shell-rail", role: "tablist", "aria-label": "Herramientas" },
        h("div", { class: "shell-logo" }, Aura.icons.logo(), h("span", { class: "label" }, "Aura Studio")));
      this.foldButton = h("button", { class: "ghost rail-fold", title: "Plegar el menú (Ctrl+B)", onclick: () => this.foldRail() },
        Aura.icons.get("fold"), h("span", { class: "label" }, "Plegar menú"));
      this.tabs.appendChild(this.foldButton);
      this.root.classList.toggle("rail-small", prefs.get("railSmall", false));
      this.title = h("h1", { class: "shell-title" });
      this.findButton = h("button", { class: "shell-find", title: "Buscar tiles, items, biomas y comandos (Ctrl+K)", onclick: () => this.commands.openPalette() },
        Aura.icons.get("search"), "Buscar en todo", h("span", { class: "kbd" }, prettyKey("Ctrl+K")));
      this.errorButton = h("button", { class: "shell-errors", hidden: true });
      this.projectName = h("span", { class: "name" });
      this.openButton = h("button", { class: "ghost", onclick: () => this.pickProject(), title: "Abrir la carpeta del proyecto (Ctrl+O)" }, "Abrir carpeta");
      this.reopenButton = h("button", { class: "primary", hidden: true, onclick: () => this.reopenProject() });
      this.rescanButton = h("button", { class: "icon ghost", hidden: true, title: "Volver a leer la carpeta (archivos nuevos o cambiados fuera)", onclick: () => this.rescan() }, "⟳");
      // Firefox / Safari cannot write into the folder: changes stay in memory and leave as a .zip.
      this.exportButton = h("button", { hidden: true, onclick: () => this.exportChanges(),
        title: "Descarga un .zip con los archivos cambiados; descomprímelo encima de la carpeta del proyecto (Ctrl+Alt+S)" }, "Exportar cambios");
      this.saveButton = h("button", { class: "primary", disabled: true, onclick: () => this.saveAll() }, "Guardar");
      this.body = h("main", { class: "shell-body" });
      this.message = h("span", { class: "msg" }, "Listo.");
      this.slotsEl = h("span", { class: "row", style: "gap: 14px" });
      this.statusBar = h("footer", { class: "shell-status" },
        h("span", { class: "spinner" }),
        this.message,
        this.slotsEl,
        h("span", { class: "help", title: "Paleta de comandos", onclick: () => this.commands.openPalette() }, h("span", { class: "kbd" }, prettyKey("Ctrl+K")), " comandos"),
        h("span", { class: "help", title: "Atajos de teclado", onclick: () => this.openKeysheet() }, h("span", { class: "kbd" }, "?"), " atajos"));

      clear(this.root).append(
        this.tabs,
        h("header", { class: "shell-head" },
          this.title,
          h("div", { class: "shell-project" }, this.projectName, this.rescanButton, this.openButton, this.reopenButton, this.exportButton),
          h("span", { class: "shell-spacer" }),
          this.findButton, this.errorButton, this.saveButton),
        this.body,
        this.statusBar);
    }

    foldRail() {
      prefs.set("railSmall", this.root.classList.toggle("rail-small"));
    }

    /** Hides the side panels of the current tools, to work on the canvas alone. */
    canvasOnly() {
      this.root.classList.toggle("canvas-only");
    }

    addTool(tool) {
      tool.host = h("section", { class: "tool-host", role: "tabpanel", "aria-label": tool.title });
      tool.tab = h("button", {
        class: "shell-tab", role: "tab", title: tool.title + (tool.legacy ? " (versión anterior, aún sin migrar)" : ""),
        onclick: () => this.activate(tool.id),
      }, Aura.icons.get(tool.id), h("span", { class: "label" }, tool.title), h("span", { class: "dot" }),
        tool.legacy ? h("span", { class: "legacy label" }, "v1") : null);
      if (tool.group && tool.group !== this.tools.at(-1)?.group) this.tabs.insertBefore(h("h4", null, tool.group), this.foldButton);
      this.tabs.insertBefore(tool.tab, this.foldButton);
      this.body.appendChild(tool.host);
      this.tools.push(tool);
    }

    activate(id) {
      const tool = this.tools.find((t) => t.id === id) ?? this.tools[0];
      if (!tool || tool === this.active) return;
      this.active?.deactivate?.();
      this.setStatus("");   // a message about the tool being left reads as if it were about the new one
      for (const t of this.tools) {
        t.host.classList.toggle("active", t === tool);
        t.tab.classList.toggle("active", t === tool);
        t.tab.setAttribute("aria-selected", String(t === tool));
      }
      if (!tool.mounted) {
        tool.mounted = true;
        tool.mount(tool.host, this);
        if (this.project) tool.onProject?.(this.project);
      }
      this.active = tool;
      this.title.textContent = tool.title;
      this.commands.setScope(tool.id);
      this.refreshDirty();
      this.#clearSlots();
      tool.activate?.();
      prefs.set("tool", tool.id);
      if (location.hash !== "#" + tool.id) history.replaceState(null, "", "#" + tool.id);
      this.emit("tool", tool);
    }

    start() {
      this.#fromHash(prefs.get("tool", this.tools[0]?.id));
      this.#offerReopen();
    }

    #fromHash(fallback) {
      const id = location.hash.slice(1) || fallback;
      if (id) this.activate(id);
    }

    /** Tools call this when their unsaved state may have changed. */
    refreshDirty() {
      const dirty = [];
      for (const t of this.tools) {
        const is = !!(t.mounted && t.isDirty?.());
        t.tab.classList.toggle("dirty", is);
        if (is) dirty.push(t);
      }
      // Work is saved per tool, so unsaved changes in a tab nobody is looking at used to be invisible until the
      // browser asked about them on the way out. The bar names them and saves the lot.
      const names = dirty.map((t) => t.dirtyLabel?.() ?? t.title);
      if (Aura.lang?.dirty) names.push("Textos");
      this.saveButton.disabled = !names.length;
      this.saveButton.textContent = names.length ? `Guardar (${names.length})` : "Guardar";
      this.saveButton.title = names.length ? `Sin guardar: ${names.join(" · ")}` : "No hay nada sin guardar";
      this.dirtyNames = names;
      this.#dirtyTools = dirty;
      this.emit("dirty", names);
    }

    #dirtyTools = [];
    dirtyNames = [];

    /** Saves every tool with unsaved work, one after another: two tools may write the same file. */
    async saveAll() {
      this.refreshDirty();
      const todo = this.#dirtyTools.filter((t) => typeof t.save === "function");
      if (!todo.length && !Aura.lang?.dirty) { toast("No hay nada sin guardar."); return; }
      const done = [], failed = [];
      for (const tool of todo) {
        try {
          await this.busy(tool.save());
          done.push(tool.dirtyLabel?.() ?? tool.title);
        } catch (err) {
          failed.push(`${tool.dirtyLabel?.() ?? tool.title}: ${err.message ?? err}`);
        }
      }
      if (Aura.lang?.dirty) {
        try {
          await this.busy(Aura.lang.save());
          done.push("Textos");
        } catch (err) {
          failed.push(`Textos: ${err.message ?? err}`);
        }
      }
      this.refreshDirty();
      if (failed.length) toast("No pude guardar todo.", { kind: "bad", detail: failed.join("\n") });
      else toast(`Guardado: ${done.join(" · ")}`, { kind: "ok" });
    }

    // -------------------------------------------------------------------------------------------------------------------
    // Project

    async #offerReopen() {
      if (!hasFolderAccess) {
        this.openButton.disabled = true;
        this.openButton.title = "Este navegador no puede abrir carpetas (usa Chrome, Edge o Firefox)";
        return;
      }
      const handle = await Project.recall();
      if (!handle || this.project) return;
      this.reopenButton.hidden = false;
      this.reopenButton.textContent = "Reabrir «" + handle.name + "»";
      this.reopenButton.title = "Abrir de nuevo la última carpeta (Ctrl+O)";
      this.lastHandle = handle;
    }

    async pickProject() {
      if (!hasFolderAccess) {
        toast("Este navegador no deja abrir carpetas.", { kind: "warn", detail: "Usa Chrome, Edge o Firefox. Puedes abrir archivos sueltos en cada herramienta." });
        return;
      }
      if (this.project?.volume?.pendingCount) {
        const go = await confirmDialog({ title: "Hay cambios sin exportar", danger: true, confirm: "Abrir otra carpeta",
          message: `${this.project.volume.pendingCount} archivo(s) cambiados solo existen en el navegador. Si abres otra carpeta se pierden: usa «Exportar cambios» antes.` });
        if (!go) return;
      }
      try {
        await this.#load(await Project.pick());
      } catch (err) {
        if (err.name !== "AbortError") toast("No pude abrir la carpeta.", { kind: "bad", detail: err.message });
      }
    }

    /** Firefox / Safari: the changed files of the open folder as a .zip to unzip over it. */
    async exportChanges() {
      const volume = this.project?.volume;
      if (!volume) return;
      if (!volume.changes.size) { toast("No hay cambios que exportar."); return; }
      try {
        const out = await this.busy(volume.exportZip());
        downloadBlob(out.blob, out.name);
        const parts = [`${out.files} archivo(s)`];
        if (out.deleted) parts.push(`${out.deleted} para borrar (lista en _BORRAR.txt)`);
        toast(`Descargado «${out.name}»`, { kind: "ok", detail: `${parts.join(" · ")}. Descomprímelo dentro de la carpeta «${volume.name}», reemplazando los archivos.` });
      } catch (err) {
        toast("No pude crear el .zip.", { kind: "bad", detail: err.message });
      }
    }

    #unwatchVolume = null;

    /** Shows the export button and keeps its count in step with the writes. */
    #watchVolume(project) {
      this.#unwatchVolume?.();
      this.#unwatchVolume = null;
      const volume = project.volume;
      this.exportButton.hidden = !volume;
      if (!volume) return;
      const update = () => {
        const n = volume.pendingCount;
        this.exportButton.textContent = n ? `Exportar cambios (${n})` : "Exportar cambios";
        this.exportButton.classList.toggle("primary", n > 0);
        this.exportButton.disabled = !volume.changes.size;
      };
      this.#unwatchVolume = volume.onChange(update);
      update();
    }

    async reopenProject() {
      if (!this.lastHandle) return this.pickProject();
      try {
        await this.#load(await Project.reopen(this.lastHandle));
      } catch (err) {
        toast("No pude reabrir la carpeta.", { kind: "bad", detail: err.message });
      }
    }

    async rescan() {
      if (!this.project) return;
      await this.#load(this.project, true);
    }

    async #load(project, rescan = false) {
      this.setStatus(rescan ? "Releyendo la carpeta…" : "Leyendo la carpeta…");
      await this.busy(project.scan());
      // The game's texts, shared by every tool. Unsaved text edits survive a rescan instead of being read over.
      if (!Aura.lang.dirty || this.project !== project) await this.busy(Aura.lang.load(project));
      const firstTime = this.project !== project;
      this.project = project;
      this.#watchVolume(project);
      if (project.volume && firstTime) {
        toast("Este navegador no puede escribir en tu carpeta.", { kind: "warn", duration: 12000,
          detail: "Los cambios se guardan en el navegador. Pulsa «Exportar cambios» para bajar un .zip con los archivos modificados y descomprímelo encima de la carpeta." });
      }
      this.reopenButton.hidden = true;
      this.rescanButton.hidden = false;
      this.openButton.textContent = "Cambiar carpeta";
      clear(this.projectName).append(h("b", null, project.name));
      this.projectName.title = `${project.files.size} archivos · ${project.mgcbs.length} .mgcb · ${project.atlases.length} atlas`;
      for (const t of this.tools) if (t.mounted) t.onProject?.(project);
      this.refreshDirty();
      this.emit("project", project);
      this.setStatus(`${rescan ? "Releída" : "Abierta"} «${project.name}»: ${project.files.size} archivos, ${project.atlases.length} atlas, ${project.mgcbs.length} .mgcb.`, "ok");
    }

    // -------------------------------------------------------------------------------------------------------------------
    // Feedback

    setStatus(text, kind = "") {
      this.message.textContent = text;
      this.message.className = "msg " + kind;
      this.message.title = text;
    }

    /** Spinner on while the promise runs (nested calls are counted). */
    async busy(promise) {
      this.#busy++;
      this.statusBar.classList.add("busy");
      try {
        return await promise;
      } finally {
        if (--this.#busy === 0) this.statusBar.classList.remove("busy");
      }
    }

    /** A named value in the status bar for the active tool (zoom, cursor…). Cleared when the tool changes. */
    slot(name, text, title = "") {
      let el = this.#slots.get(name);
      if (!el) {
        el = h("span", { class: "slot" });
        this.#slots.set(name, el);
        this.slotsEl.appendChild(el);
      }
      el.textContent = text;
      el.title = title;
      el.hidden = !text;
    }

    #clearSlots() {
      this.#slots.clear();
      clear(this.slotsEl);
    }

    toast = toast;
    confirm = confirmDialog;
    prompt = promptDialog;
    askUnsaved = unsavedDialog;

    openKeysheet() {
      this.commands.openKeysheet(this.active?.extraKeys?.() ?? []);
    }

    #registerCommands() {
      this.commands.registerAll([
        { id: "studio.palette", title: "Paleta de comandos", group: "Studio", keys: ["Ctrl+K", "Ctrl+Shift+P"], whileTyping: true, hidden: true, run: () => this.commands.openPalette() },
        { id: "studio.keys", title: "Ver atajos de teclado", group: "Studio", keys: ["?"], run: () => this.openKeysheet() },
        { id: "studio.open", title: "Abrir carpeta del proyecto", group: "Studio", keys: ["Ctrl+O"], whileTyping: true, run: () => (this.lastHandle && !this.project ? this.reopenProject() : this.pickProject()) },
        { id: "studio.saveAll", title: "Guardar todo", group: "Studio", keys: ["Ctrl+Shift+S"], whileTyping: true, enabled: () => !this.saveButton.disabled, run: () => this.saveAll() },
        { id: "studio.export", title: "Exportar cambios (.zip)", group: "Studio", keys: ["Ctrl+Alt+S"], whileTyping: true, enabled: () => !!this.project?.volume, run: () => this.exportChanges() },
        { id: "studio.rescan", title: "Volver a leer la carpeta", group: "Studio", enabled: () => !!this.project, run: () => this.rescan() },
      ]);
    }

    /** Registers Alt+1…9 to switch tools, once all tools are added. */
    registerToolSwitching() {
      this.tools.forEach((tool, i) => {
        this.commands.register({
          id: "studio.tool." + tool.id, title: "Ir a " + tool.title, group: "Herramientas", keys: [`Alt+${i + 1}`],
          whileTyping: true, run: () => this.activate(tool.id),
        });
      });
    }
  }

  Aura.studio = { Studio };
})(window.Aura ??= {});
