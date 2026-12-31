"use strict";

// Aura Studio: the shell and its tools. A new tool is one <script> in index.html and one addTool line here.
(function (Aura) {
  const studio = new Aura.studio.Studio(document.getElementById("app"));
  const add = (group, tool) => studio.addTool(Object.assign(tool, { group }));
  add("", Aura.homeTool.homeTool());
  add("Arte", Aura.createTool.createTool());
  add("Arte", Aura.atlasTool.atlasTool());
  add("Arte", Aura.particlesTool.particlesTool());
  add("Mundo", Aura.biomesTool.biomesTool());
  add("Mundo", Aura.structuresTool.structuresTool());
  add("Juego", Aura.recipesTool.recipesTool());
  add("Juego", Aura.doctorTool.doctorTool());
  Aura.extras.attach(studio);
  studio.registerToolSwitching();
  studio.start();

  // For poking at from the console.
  window.auraStudio = studio;
})(window.Aura ??= {});
