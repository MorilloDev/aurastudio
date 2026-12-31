# Aura Studio

Las herramientas de desarrollo de Aura en una sola página: abres la carpeta del proyecto una vez y todas la usan.
Solo HTML, CSS y JavaScript: nada que instalar ni compilar.

**Para usarla** abre `index.html` en Chrome, Edge o Firefox.

- **Chrome y Edge** abren la carpeta del proyecto y escriben en ella directamente, como siempre.
- **Firefox** (y Safari) no dejan que una página escriba en tus carpetas. «Abrir carpeta» sigue funcionando: la carpeta se lee con el
  selector del navegador y se guarda en memoria, y todas las herramientas funcionan igual (guardar, nuevos archivos, borrar…). Los cambios
  se quedan en el navegador hasta que pulses **Exportar cambios** (o `Ctrl+Alt+S`): baja un `.zip` con los archivos cambiados, en sus
  rutas, para descomprimirlo **encima de la carpeta** del proyecto, reemplazando. Los archivos borrados van en `_BORRAR.txt`. El contador del
  botón dice cuántos archivos llevan cambios sin exportar, y el navegador avisa si cierras la pestaña con cambios pendientes. «Volver a
  leer la carpeta» relee lo que hay en memoria; para traer cambios hechos fuera hay que volver a abrir la carpeta. Mejor con un Firefox
  reciente (la lectura exacta de números como `2.0` en los JSON de tiles necesita la versión 135 o posterior).
**Para cambiarla** edita los archivos y recarga la página (F5).

**La interfaz.** Menú lateral por grupos (Arte, Mundo, Juego; `Ctrl+B` lo pliega), **Inicio** con el resumen del
contenido, lo último abierto, lo que está sin guardar y los avisos, búsqueda de tiles, items, biomas, estructuras,
partículas y comandos (`Ctrl+K`), **Guardar (n)** siempre arriba, paneles laterales que se ensanchan arrastrando su
borde (doble clic: ancho normal) y solo lienzo con `Ctrl+.`. Al volver a la ventana, si un archivo de `Data/` cambió
fuera y no hay nada sin guardar, se relee la carpeta. Los colores y medidas salen de `css/base.css`.

| Pestaña | Qué hace |
|---|---|
| Crear | Genera sprites con su `_n`: modo **Bloque** (cubos, losas, escaleras… con caras de una hoja) y **Planta** (hierba, flores, cultivos, plantas de agua, hojas de 16 especies, semillas). Sección Bioma (escala de grises para `biome_tinted`), vista Contexto (3 × 3 con bioma, luz y viento), Básico/Avanzado, Crecimiento (etapas y columnas). «Enviar al Atlas» lo coloca en una hoja. |
| Atlas | Edita las hojas de tiles: mover, intercambiar, copiar y vaciar celdas arrastrando. Los mapas (`_n`, `_d`…) y las coordenadas de los JSON de tiles se actualizan solos. Inspector con formulario y JSON, tiles nuevos (también juegos completos de crecimiento), vista Bioma y pasar a gris, revisión de referencias rotas. **Vista previa multiparte**: un tile de varias celdas montado como lo monta el juego, en las cuatro cámaras, para ver si su arte aguanta el espejado. **Voltear** el arte de las celdas elegidas en horizontal y/o vertical desde el menú contextual (los mapas `_n` y `_d` invierten su dirección con la imagen). **Icono**: dibuja el icono de un item en la celda (forma × material) y, en «Iconos en lote», todos los items de la hoja que apuntan a una celda vacía de una vez, adivinando forma y metal por el id. Deshacer/rehacer y Ctrl+S. |
| Biomas | Crea y edita los biomas de `Data/Worldgen/Biomes`: mapa de clima (qué bioma gana, huecos y solapes), muestra con los tiles reales, **vista 3D** (un trozo con sus árboles y casas, cada tile con el color de su sprite, para girar), materiales, decoración, **estructuras** (cuáles y con qué densidad), colores, revisión de tiles y estructuras que no existen. |
| Estructuras | Un solo editor para `Data/Worldgen/Structures` y `Data/Worldgen/Templates`, con dos vistas: **iso 2D** (los sprites del juego) y **3D** (cada tile con el color de su sprite). **🗑** (o Supr) borra una estructura o plantilla de la carpeta, avisando de lo que aún la usa. **Formas** (panel «Forma», tecla T): línea, caja, paredes, disco, anillo, esfera, cúpula, cilindro, cono y pirámide, macizas o huecas, con radio, alto y grosor (+ / − cambian el tamaño); clic las pone, clic derecho las vacía. Las formas redondas y puntiagudas aceptan **Alto** (0 = automático, la forma de siempre): un anillo con alto es un muro redondo, un disco con alto un cilindro macizo, una esfera con alto distinto del diámetro se estira como un huevo. El grid del nivel de trabajo ya no se ve a través de los bloques. **Oclusión ambiental (AO)**, la del juego (`TileInstanced.fx` + `Chunk.cs`): sombra de contacto en las esquinas y al pie de las paredes, por vértice (dos lados cerrados = esquina cerrada), con follaje, muebles y vallas como oclusores débiles (0,1), líquidos y cristal sin sombra, fuerza 0,30 y la misma meseta (0,45). Interruptor «AO» en la barra de Estructuras; en iso se pinta sobre los píxeles del sprite y gira con la cámara, en 3D se mezcla en el shader. Biomas la usa también en su 3D. **Seleccionar, copiar y mover** (herramienta «Seleccionar», panel «Selección»): clic elige un bloque (una puerta o cama, entera), Ctrl+clic suma, Shift+arrastrar una caja, Ctrl+A todo. Ctrl+C copia la selección o, sin selección, la plantilla entera (también una estructura generada, con el botón «Copiar para pegar»); Ctrl+V la pega entera, seleccionada y siguiendo el ratón (clic o Enter la suelta, R la gira, W / S suben o bajan el plano, Esc cancela); G levanta lo seleccionado para llevarlo a otro sitio; Ctrl+X corta, Ctrl+D duplica y los botones «Desplazar» mueven la selección bloque a bloque. Cada soltar es un solo paso de deshacer. **+ A mano** crea una estructura desde cero (una plantilla vacía y la estructura que la usa) para construirla tile a tile. Las plantillas se construyen bloque a bloque en cualquiera de las dos: clic pone, clic derecho quita, Alt+clic copia el tile, Shift+arrastrar rellena o vacía un rectángulo; nivel de trabajo (W/S), orientación (R), forma (F), ver todo / fantasma / cortar (1 2 3), ocultar (H), anclaje (A), deshacer. Los árboles y casas se ven como los genera el juego (mismos generadores, misma semilla), de 1 a 9 a la vez, se ajustan con controles y se pueden **pasar a plantilla** para terminarlos a mano. Dónde pueden ir, qué biomas las usan, revisión y JSON. |
| Recetas | Las recetas de `Data/Crafting` por estación y por nivel de mesa, con sus ingredientes y su salida. Guarda los archivos conservando comentarios y el estilo de los números. |
| Revisión | Lo que cruza archivos y nadie comprobaba. **Problemas**: referencias a items o tiles que no existen, iconos que apuntan fuera de la hoja o a una celda vacía, textos que faltan, claves de idioma huérfanas, items que no se obtienen de nada e items que ninguna receta usa. **Dónde se usa**: todo sobre un id — qué recetas lo hacen y lo usan, qué criatura lo suelta, de qué tile sale al romperlo, qué tile coloca y sus textos. **Crafteo**: qué puede hacer cada estación en cada nivel (crude / sturdy / mastered). |
| Partículas | versión anterior dentro del Studio (v1). Incluye «Rayo en segmentos» (`render.beamSegmented`) y «Comportamiento (mod)» (`behaviors.custom`). |

**Textos del juego (Data/Lang).** El juego muestra los nombres por clave (`item.aura.raw_meat.name`), con el español
(`es_es.json`) como base y el inglés (`en_us.json`) como traducción; el `"name"` de cada JSON solo da el id y es el
respaldo si falta la clave. El Studio lee esos archivos al abrir la carpeta (`js/core/lang.js`, `Aura.lang`):

- **Atlas**: el inspector de un tile o item tiene «Textos del juego» con su nombre (y la descripción de un item) en
  ES y EN; la Revisión cuenta los que no tienen texto. Cambiar el id mueve sus textos.
- **Atlas · Crear su tile** (lo que llega de Crear o una celda nueva): Nombre (ES) y Nombre (EN) se escriben en Data/Lang
  al crear (cada etapa de un crecimiento con su «(n/N)»); «Crear también su item» añade a `placeables.json` el
  `TileItem` que coloca el bloque. Ctrl+Z quita el tile y el item.
- **Biomas**: nombre ES / EN del bioma; la lista muestra el nombre en español.
- **Recetas**: los items salen con su nombre en español y se buscan por él o por el del JSON.

Los textos se guardan con el Ctrl+S de la pestaña donde se cambiaron. No entran en el deshacer.

**Sin guardar.** Cada pestaña guarda lo suyo, así que un cambio en una pestaña que no estás mirando era invisible hasta
que el navegador avisaba al cerrar. Ahora una barra bajo la cabecera dice qué tiene trabajo sin guardar y
**Guardar todo** (Ctrl+Mayús+S) escribe todas esas pestañas de una vez.

**Crear · Bloque.** Además de las formas, cada bloque se puede montar con varias:
- **Posición** (dieciseisavos) y **espejo** de la forma principal; lo que sale de la celda se recorta.
- **Piezas extra**: más formas que se **suman** o se **restan** a la principal, cada una con sus medidas, posición,
  escala, giro y espejo. Rampas, cilindros y esferas conservan sus superficies lisas al sumarse.
- **Pasar a cajas editables**: convierte todo en la forma «Personalizada» para retocar las cajas a mano.

**Crear · Bloque · Cuadrícula 3×3.** Dos modos de texturas (selector «Texturas», arriba a la izquierda):
- **Normal**: una textura por cara (Arriba / Izquierda / Derecha), como siempre.
- **Cuadrícula 3×3**: cada cara se divide en nueve cuadros y cada cuadro puede llevar una textura distinta. Se elige el
  cuadro en los tres selectores 3×3 (uno por cara, con la miniatura de su trozo) y se hace clic en una celda de la
  hoja o en una textura suelta. **La textura elegida se divide en 3×3** (líneas de puntos sobre la hoja) y cada trozo va
  al cuadro que ocupa su posición, así los trozos encajan justo donde se juntan los cuadros. «Al elegir textura» decide
  si el clic rellena un cuadro, la cara entera (3×3) o las tres caras. Un cuadro sin textura propia usa la de su cara
  (se ve tenue en el selector). Cada cuadro
  tiene su giro y su espejo, y «Quitar», «Llenar cara» y «Limpiar cara» ahorran clics. Las celdas con textura propia
  aparecen numeradas 1–9 sobre la hoja.
- **Mezcla**: los bordes entre cuadros no son rectos. Siguen la misma forma irregular de «Cobertura» (Ondas / Goteo /
  Dientes, con Mezcla, Ancho, Densidad, Variación y Semilla), así una textura entra en la otra sin corte. Solo se
  mueven las líneas de dentro de la cara: el contorno no cambia, y el bloque sigue encajando con sus vecinos. Los
  bordes procedurales, la cobertura y los pelitos leen las mismas texturas por cuadro, así que también se mezclan.
- Las texturas de los cuadros se colocan a escala de la cara entera (cada cuadro enseña su trozo de la textura), no
  encogidas dentro del cuadro, para que el grano de todas siga teniendo el mismo tamaño.

**Crear · Bloque · Set de bordes (Unity).** Un clic exporta los 16 tiles de un autotile isométrico para el *Isometric Rule Tile*
de Unity, con las texturas que elijas, en una hoja 4×4 con el mismo orden que las reglas:
- La cara de arriba es un 3×3: **una banda por cada lado sin vecino** (↖ ↗ ↘ ↙) y **un cuadrito por cada esquina sin vecino**
  (↑ → ↓ ←). La parte clara usa la textura de «Arriba»; la oscura, la de «Borde» (botón nuevo junto a «Mineral»; sin ella
  se usa la de Arriba al 84 %, la misma proporción de la hoja de prueba). Los lados usan «Izquierda» y «Derecha».
- Los 16 tiles, por filas: dos lados a la izquierda · lado ↖ · dos lados a la derecha · sin vecinos (todo oscuro) · lados ↖↗ ·
  lado ↗ · lados ↘↙ · marco con centro claro · lado ↙ · lado ↘ · rodeado (todo claro) · esquinas → y ← · esquina → · esquina ← ·
  esquina ↓ · esquina ↑.
- **Mezcla** y **Forma** controlan el borde entre claro y oscuro, igual que en el modo cuadrícula: con 0 salen rectos; con más,
  una textura entra en la otra de forma irregular. Solo se mueven las líneas de dentro de la cara, así que el contorno de los
  tiles no cambia y encajan entre sí.
- «Previsualizar el set aquí» dibuja los 16 tiles en el panel y se actualiza al cambiar cualquier ajuste. «Exportar set de
  bordes» baja una hoja PNG por cada mapa marcado (color, normales…) a la «Escala descarga» elegida, y, si lo dejas marcado,
  `…reglas.json` con lo que dice cada flecha de Unity para cada tile (`this` = flecha verde, `notThis` = cruz roja, `any` =
  sin marcar) y qué celdas son oscuras. Respeta la pieza, la orientación y los ajustes de la vista previa (bordes irregulares,
  cobertura, pelitos, luz…).
- En Unity: importa el PNG, *Sprite Mode = Multiple*, *Slice > Grid By Cell Size* con el tamaño de tile que dice el `.json`
  (el orden de los sprites coincide con el de las reglas). Si ya tienes el Rule Tile montado con tu hoja de prueba, basta con
  sustituir la imagen manteniendo el troceado.

**Crear · Planta.** Cultivos con etapas: trigo, zanahoria, patata, maíz, calabaza, **tomatera** (mata tumbada, sin
tutor: flores, frutos verdes y maduros en el suelo) y **arroz** (plántula, macolla, espiga y grano dorado; variedad
«En arrozal» con agua). Las hojas, bayas y cactus se hacen como bloques.

**Biomas · Decoración por bloques.** El juego tira una vez por columna y solo suman las entradas que pueden crecer en
ella, así que la decoración son bloques separados: **Tierra** (columnas secas) y **Agua** (ríos, lagos y mar; con un
bloque de agua compiten sumergidas, emergentes y flotantes, más hondo solo sumergidas y flotantes). El inspector los
muestra por separado con su total (orilla / hondo en el agua), «Auto-ajustar» reparte una cobertura para cada bloque,
«Sugerir por hábitat» y «Repartir» (todos los biomas) dejan cada planta en su bloque y la lista ordenada, y la Muestra
tira la decoración como el juego.

**Partículas.** El tamaño sigue la fórmula del juego (frame × escala × 16 px); vista isométrica o lateral, zoom y
referencias (un bloque de 64 px y el jugador, 2,75 bloques).

## Desde la línea de comandos (`tools/`)

Los generadores de plantas, el constructor de malla y el rasterizador no tienen nada de DOM a propósito, así que el
mismo código que dibuja la vista previa en la página puede dibujar sprites fuera del navegador. `tools/plant-lib.js`
los carga bajo Node y añade lo justo para trabajar con las hojas: un lector y un escritor de PNG sin dependencias que
nada hay que instalar, y una clase `Sheet` que pega celdas y hace crecer la hoja hacia abajo si hace falta.

```
node tools/make-flowers.js <carpeta del proyecto Aura>          dibuja las flores y los iconos de pétalos
node tools/make-flowers.js <carpeta del proyecto Aura> --dry    dice qué dibujaría y en qué celda, sin tocar nada
```

`make-flowers.js` tiene la lista de flores y de iconos con su celda; cada una se describe con la variedad del
generador (`PRESETS.FLOWER`) y lo poco que cambia. Las formas comunes —el matojo pequeño y derecho que cabe en la
celda, y los pétalos sueltos vistos desde arriba— están una sola vez arriba del archivo, así que una flor nueva se
añade con tres líneas y sale colocada como las demás. Volver a ejecutarlo después de retocar una variedad **redibuja
todas** las que la usan, que es lo que la pestaña Plantas no puede hacer porque va de una en una.

El icono de los pétalos se saca de la propia flor —sin tallo, la cabeza tumbada y repartida—, así que un icono
siempre tiene el color de la planta de la que cae, también después de retocar esa variedad.

## Estructura

```
index.html              carga los estilos y los scripts, en orden
css/                    base.css (colores y controles), shell.css (marco), uno por herramienta
js/core/                lo que comparten todas
  dom.js                h() para crear elementos, utilidades
  studio.js             marco: pestañas, carpeta del proyecto, barra de estado, avisos, comandos
  project.js            la carpeta: un solo recorrido, búsquedas, atlases.json, .mgcb
  history.js            deshacer/rehacer por pasos (cada paso guarda solo lo que cambió)
  viewport.js           zoom y desplazamiento de un lienzo de píxeles
  ui/commands.js        atajos + paleta (Ctrl+K) + hoja de atajos (?) desde una sola lista
  ui/controls.js        controles de panel (deslizador, selector, casilla…)
  ui/dialog.js          diálogos (sustituyen confirm/prompt)
  ui/toast.js           avisos apilados
js/tools/<herramienta>/ cada herramienta en su carpeta
js/main.js              registra las herramientas
legacy/*.js             herramientas aún no migradas, tal cual (su HTML como texto)
```

Cada archivo es un script normal que se registra en `window.Aura` (`Aura.dom`, `Aura.history`…) y toma de ahí lo que
usa, así que el orden de los `<script>` en `index.html` importa: un archivo solo puede usar los de encima.

`js/tools/shared/` tiene lo que usan varias herramientas: `sheets.js` (las hojas del proyecto y sus mapas `_n`, `_d`…),
`mgcb.js` (añadir un mapa nuevo al `.mgcb` copiando la entrada de su hoja) y `cells.js` (escribir sprites en celdas).
El Atlas está en `js/tools/atlas/`: `tiles.js` (los JSON de tiles y su formato), `layers.js` (la hoja y sus mapas como
píxeles) y `tool.js` (la interfaz).

```
node tools/make-wild.js <carpeta del proyecto Aura>            dibuja las plantas silvestres (Wild.png y Wild_n.png)
node tools/make-wild.js <carpeta> --only cactus,berry_bush     redibuja solo esas
```

Una planta silvestre nueva es una línea en `PLANTS` de `make-wild.js` y su tile en `Data/Tiles/wild_plants.json`, en la misma celda.
Los cactus son bloques (lista `BLOCKS`). Los tipos Arbusto, Estrella de mar, Concha y Esponja tubular (`generators-wild.js`) también están en Crear · Planta.

### Añadir una herramienta

1. Crea `js/tools/mi-herramienta/tool.js`:
   ```js
   "use strict";
   (function (Aura) {
     const { h } = Aura.dom;
     function miHerramienta() {
       return {
         id: "mia", title: "Mi herramienta",
         mount(host, studio) { /* construir la interfaz en host */ },
         activate() {}, deactivate() {},
         onProject(project) { /* se abrió o releyó la carpeta */ },
         isDirty: () => false,
       };
     }
     Aura.miHerramienta = { miHerramienta };
   })(window.Aura ??= {});
   ```
2. Registra sus comandos con `studio.commands.registerAll([...], id)`: así tienen atajo, aparecen en Ctrl+K y en `?`.
3. Añade su `<script>` en `index.html` (antes de `main.js`), su línea `studio.addTool(...)` en `js/main.js` y, si hace
   falta, `css/mi-herramienta.css`.
