"use strict";

(function (Aura) {
  /** Line icons on a 24 px grid, one per tool plus the few the frame needs. Inline, so the app stays offline. */
  const PATHS = {
    home: "M4 11l8-7 8 7M6 10v10h12V10M10 20v-6h4v6",
    create: "M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3",
    atlas: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
    particles: "M12 3v5M12 16v5M3 12h5M16 12h5M6 6l3 3M15 15l3 3M18 6l-3 3M9 15l-3 3",
    biomes: "M3 19l6-11 4 7 3-4 5 8zM17 5.5a1.5 1.5 0 100 .1",
    structures: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9",
    recipes: "M6 4h12v16H6zM9 8h6M9 12h6M9 16h4",
    doctor: "M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6zM8.5 12l2.5 2.5 4.5-5",
    search: "M11 4a7 7 0 100 14 7 7 0 000-14M20 20l-4-4",
    fold: "M4 5h16v14H4zM9 5v14M16 9l-3 3 3 3",
    folder: "M3 6h6l2 2h10v11H3z",
    other: "M5 5h14v14H5z",
  };
  const NS = "http://www.w3.org/2000/svg";

  function svg(size, parts) {
    const el = document.createElementNS(NS, "svg");
    el.setAttribute("viewBox", "0 0 24 24");
    el.setAttribute("width", size);
    el.setAttribute("height", size);
    el.setAttribute("aria-hidden", "true");
    for (const [d, attrs] of parts) {
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", d);
      for (const [name, value] of Object.entries(attrs)) path.setAttribute(name, value);
      el.appendChild(path);
    }
    return el;
  }

  const get = (name, size = 17) => svg(size, [[PATHS[name] ?? PATHS.other,
    { fill: "none", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round", "stroke-linejoin": "round" }]]);

  /** The mark: an isometric block, the unit the game is built of. */
  const logo = () => svg(22, [["M12 2l9 5-9 5-9-5z", { fill: "#aeb6ff" }], ["M3 7l9 5v10l-9-5z", { fill: "#6470d8" }],
    ["M21 7l-9 5v10l9-5z", { fill: "#4650a8" }]]);

  Aura.icons = { get, logo };
})(window.Aura ??= {});
