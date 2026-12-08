"use strict";

(function (Aura) {
  const { joinPath } = Aura.fs;

  // The File System Access API (Chrome / Edge) lets a page read AND write a folder. Firefox and Safari only have a read-only
  // folder picker (<input webkitdirectory>) and nothing there can write into the user's folder. For them the folder is
  // loaded into a virtual one that answers like the native handles every tool already uses (entries, getFile, getFileHandle,
  // getDirectoryHandle, createWritable, removeEntry…). Reads come from the picked files; every write lands in memory, so the
  // project works the same, and the changes leave as a .zip with the changed files at their paths («Exportar cambios»),
  // to unzip over the folder.

  // Folders the project scan never walks: not worth keeping in memory either.
  const SKIP_FOLDERS = new Set(["bin", "obj", "node_modules", "packages", ".git", ".vs", ".idea", ".vscode", "dist", "testresults"]);

  const MIME = { png: "image/png", json: "application/json", txt: "text/plain", md: "text/markdown", cs: "text/plain", mgcb: "text/plain" };
  const mimeOf = (name) => MIME[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "";

  const notFound = (name) => new DOMException(`«${name}» no existe.`, "NotFoundError");
  const wrongKind = (name) => new DOMException(`«${name}» no es de ese tipo.`, "TypeMismatchError");

  function checkName(name) {
    if (!name || name === "." || name === ".." || /[\\/]/.test(name)) throw new TypeError(`Nombre no válido: «${name}».`);
  }

  const toBlob = (data) => (data instanceof Blob ? data : new Blob([data]));
  const isCommand = (c) => c && typeof c === "object" && !(c instanceof Blob) && !(c instanceof ArrayBuffer)
    && !ArrayBuffer.isView(c) && typeof c.type === "string";

  // ── Handles ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** What createWritable() returns. Appends are kept as parts; a write at another position works on the bytes. */
  class VirtualWritable {
    #node;
    #parts = [];
    #size = 0;
    #pos = 0;
    #closed = false;

    constructor(node, keepExistingData) {
      this.#node = node;
      if (keepExistingData && node.file.size) {
        this.#parts.push(node.file);
        this.#size = this.#pos = node.file.size;
      }
    }

    async #flat() {
      return new Uint8Array(await new Blob(this.#parts).arrayBuffer());
    }

    #set(bytes) {
      this.#parts = [bytes];
      this.#size = bytes.length;
    }

    async write(chunk) {
      if (this.#closed) throw new TypeError("El archivo ya está cerrado.");
      let data = chunk, at = this.#pos;
      if (isCommand(chunk)) {
        if (chunk.type === "seek") { this.#pos = chunk.position; return; }
        if (chunk.type === "truncate") {
          const old = await this.#flat();
          const bytes = new Uint8Array(chunk.size);
          bytes.set(old.subarray(0, Math.min(old.length, chunk.size)));
          this.#set(bytes);
          this.#pos = Math.min(this.#pos, chunk.size);
          return;
        }
        data = chunk.data;
        if (chunk.position != null) at = chunk.position;
      }
      const blob = toBlob(data);
      if (at === this.#size) {
        this.#parts.push(blob);
        this.#size += blob.size;
        this.#pos = this.#size;
        return;
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const old = await this.#flat();
      const out = new Uint8Array(Math.max(old.length, at + bytes.length));
      out.set(old);
      out.set(bytes, at);
      this.#set(out);
      this.#pos = at + bytes.length;
    }

    async seek(position) { this.#pos = position; }

    async truncate(size) { return this.write({ type: "truncate", size }); }

    async close() {
      if (this.#closed) return;
      this.#closed = true;
      const node = this.#node;
      node.file = new File(this.#parts, node.name, { type: mimeOf(node.name), lastModified: Date.now() });
      node.volume.changed(node.path, node.file);
    }

    async abort() {
      this.#closed = true;
      this.#parts = [];
    }
  }

  class VirtualFile {
    kind = "file";

    constructor(volume, parent, name, file) {
      this.volume = volume;
      this.parent = parent;
      this.name = name;
      this.file = file;
    }

    get path() { return joinPath(this.parent.path, this.name); }

    async getFile() { return this.file; }

    async createWritable(options = {}) { return new VirtualWritable(this, options.keepExistingData); }

    async isSameEntry(other) { return other === this; }

    async queryPermission() { return "granted"; }

    async requestPermission() { return "granted"; }
  }

  class VirtualDirectory {
    kind = "directory";
    children = new Map();   // lowercase name -> node (Windows folders do not tell «Tile.png» from «tile.png»)

    constructor(volume, parent, name) {
      this.volume = volume;
      this.parent = parent;
      this.name = name;
    }

    get path() { return this.parent ? joinPath(this.parent.path, this.name) : ""; }

    async *entries() {
      for (const node of [...this.children.values()]) yield [node.name, node];
    }

    async *keys() {
      for (const node of [...this.children.values()]) yield node.name;
    }

    async *values() {
      for (const node of [...this.children.values()]) yield node;
    }

    [Symbol.asyncIterator]() { return this.entries(); }

    async getFileHandle(name, { create = false } = {}) {
      const node = this.children.get(name.toLowerCase());
      if (node) {
        if (node.kind !== "file") throw wrongKind(name);
        return node;
      }
      if (!create) throw notFound(name);
      checkName(name);
      const file = new VirtualFile(this.volume, this, name, new File([], name, { type: mimeOf(name) }));
      this.children.set(name.toLowerCase(), file);
      this.volume.changed(file.path, file.file);
      return file;
    }

    async getDirectoryHandle(name, { create = false } = {}) {
      const node = this.children.get(name.toLowerCase());
      if (node) {
        if (node.kind !== "directory") throw wrongKind(name);
        return node;
      }
      if (!create) throw notFound(name);
      checkName(name);
      const dir = new VirtualDirectory(this.volume, this, name);
      this.children.set(name.toLowerCase(), dir);
      return dir;
    }

    async removeEntry(name, { recursive = false } = {}) {
      const node = this.children.get(name.toLowerCase());
      if (!node) throw notFound(name);
      if (node.kind === "directory" && node.children.size && !recursive) {
        throw new DOMException(`La carpeta «${name}» no está vacía.`, "InvalidModificationError");
      }
      this.children.delete(name.toLowerCase());
      this.volume.removed(node);
    }

    async isSameEntry(other) { return other === this; }

    async queryPermission() { return "granted"; }

    async requestPermission() { return "granted"; }
  }

  // ── Volume: the tree and what changed in it ─────────────────────────────────────────────────────────────────────────

  class VirtualVolume {
    constructor(name) {
      this.name = name;
      this.root = new VirtualDirectory(this, null, name);
      this.original = new Set();    // lowercase paths of the files that came with the folder
      this.changes = new Map();     // lowercase path -> { path, file | null (deleted) }
      this.pending = new Set();     // changed since the last export
      this.listeners = new Set();
    }

    /** Subscribes to changes; returns the function that unsubscribes. */
    onChange(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    #notify() {
      for (const fn of this.listeners) {
        try { fn(this); } catch (err) { console.warn("vfs listener", err); }
      }
    }

    changed(path, file) {
      const key = path.toLowerCase();
      this.changes.set(key, { path, file });
      this.pending.add(key);
      this.#notify();
    }

    removed(node) {
      const drop = (n) => {
        if (n.kind === "directory") { for (const child of n.children.values()) drop(child); return; }
        const key = n.path.toLowerCase();
        if (this.original.has(key)) {
          this.changes.set(key, { path: n.path, file: null });
          this.pending.add(key);
        } else {
          // Born and died in this session: nothing to tell the folder.
          this.changes.delete(key);
          this.pending.delete(key);
        }
      };
      drop(node);
      this.#notify();
    }

    get pendingCount() { return this.pending.size; }

    /** A file in the tree, creating the folders on the way (used while loading). */
    add(parts, file) {
      let dir = this.root;
      for (const part of parts.slice(0, -1)) {
        const key = part.toLowerCase();
        let next = dir.children.get(key);
        if (!next) { next = new VirtualDirectory(this, dir, part); dir.children.set(key, next); }
        if (next.kind !== "directory") return;
        dir = next;
      }
      const name = parts[parts.length - 1];
      const node = new VirtualFile(this, dir, name, file);
      dir.children.set(name.toLowerCase(), node);
      this.original.add(node.path.toLowerCase());
    }

    /** Every change since the folder was opened as one .zip (so a second export is still complete). */
    async exportZip() {
      const files = [], deleted = [];
      for (const c of this.changes.values()) {
        if (c.file) files.push({ path: c.path, blob: c.file });
        else deleted.push(c.path);
      }
      if (deleted.length) {
        const text = "Archivos que se borraron en Aura Studio. Bórralos a mano de la carpeta:\r\n\r\n" + deleted.join("\r\n") + "\r\n";
        files.push({ path: "_BORRAR.txt", blob: new Blob([text], { type: "text/plain" }) });
      }
      const blob = await zip(files);
      this.pending.clear();
      this.#notify();
      return { blob, name: `${this.name}-cambios.zip`, files: files.length - (deleted.length ? 1 : 0), deleted: deleted.length };
    }
  }

  // ── Opening ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Builds the volume from the File list of an <input webkitdirectory> (paths in webkitRelativePath: «folder/sub/file»). */
  function fromFiles(files) {
    const first = (files[0]?.webkitRelativePath || "").split("/");
    const volume = new VirtualVolume(first.length > 1 ? first[0] : "Proyecto");
    for (const file of files) {
      const rel = (file.webkitRelativePath || file.name).split("/");
      const parts = rel.length > 1 ? rel.slice(1) : rel;
      if (parts.slice(0, -1).some((p) => SKIP_FOLDERS.has(p.toLowerCase()) || p.startsWith("."))) continue;
      volume.add(parts, file);
    }
    return volume;
  }

  /** The browser's own folder picker. Must be called from a click (the input only opens with a user gesture). */
  function pickFolder() {
    return new Promise((resolve, reject) => {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.webkitdirectory = true;
      input.style.display = "none";
      document.body.appendChild(input);
      input.addEventListener("change", () => {
        const files = [...input.files];
        input.remove();
        if (!files.length) return reject(new Error("La carpeta está vacía o el navegador no pudo leerla."));
        try {
          resolve(fromFiles(files));
        } catch (err) {
          reject(err);
        }
      });
      input.addEventListener("cancel", () => {
        input.remove();
        reject(new DOMException("Cancelado.", "AbortError"));
      });
      input.click();
    });
  }

  // ── Zip (stored, no compression: the files are mostly png, already compressed) ─────────────────────────────────────

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /** files: [{ path, blob }] -> a .zip Blob. Names are UTF-8. */
  async function zip(files) {
    if (files.length > 65000) throw new Error("Demasiados archivos cambiados para un solo .zip.");
    const encoder = new TextEncoder();
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const parts = [], central = [];
    let offset = 0, centralSize = 0;
    for (const f of files) {
      const name = encoder.encode(f.path);
      const data = new Uint8Array(await f.blob.arrayBuffer());
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true);          // UTF-8 names
      local.setUint16(10, dosTime, true);
      local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      parts.push(local.buffer, name, data);
      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, 0x02014b50, true);
      entry.setUint16(4, 20, true);
      entry.setUint16(6, 20, true);
      entry.setUint16(8, 0x0800, true);
      entry.setUint16(12, dosTime, true);
      entry.setUint16(14, dosDate, true);
      entry.setUint32(16, crc, true);
      entry.setUint32(20, data.length, true);
      entry.setUint32(24, data.length, true);
      entry.setUint16(28, name.length, true);
      entry.setUint32(42, offset, true);
      central.push(entry.buffer, name);
      offset += 30 + name.length + data.length;
      centralSize += 46 + name.length;
      if (offset > 0xfff00000) throw new Error("Los cambios no caben en un solo .zip (más de 4 GB).");
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
  }

  Aura.vfs = { VirtualVolume, VirtualDirectory, VirtualFile, fromFiles, pickFolder, zip, crc32 };
})(window.Aura ??= {});
