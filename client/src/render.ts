import { hierarchy, tree, type HierarchyNode, type HierarchyPointNode } from "d3-hierarchy";
import { select, type Selection } from "d3-selection";
import { linkRadial } from "d3-shape";
// Efecto secundario: registra `.transition()` en Selection (aumenta el tipo
// vía d3-transition/index.d.ts) — sin este import, aunque el runtime lo
// trajera transitivamente, TypeScript no vería el método.
import "d3-transition";
import { zoom, zoomIdentity, type D3ZoomEvent } from "d3-zoom";
import type { RefEdge } from "./data.js";
import { DIRECTION_VECTORS, type LayoutMode, type Vec2 } from "./layout.js";
import { mix, type Palette } from "./theme.js";
import type { Graph, GraphNode, RenderConfig, TreeNode } from "./types.js";

const LINE_COUNT_CAP = 2000; // debe coincidir con extractor::classify::LINE_COUNT_CAP
const NODE_SCALE = 2; // factor de tamaño de todos los nodos (íconos, texto, padding, figuras) — no toca la separación entre ellos
const LEVEL_GAP = 90; // separación extra entre niveles/anillos
const ICON_SIZE = 16 * NODE_SCALE;
const PADDING_X = 12 * NODE_SCALE;
const MIN_BOX_HEIGHT = 24 * NODE_SCALE;
const BASE_PADDING_Y = 6 * NODE_SCALE;
const MAX_EXTRA_PADDING_Y = 14 * NODE_SCALE; // padding vertical extra para archivos grandes (hasta LINE_COUNT_CAP)
const MAX_LABEL_WIDTH = 200 * NODE_SCALE; // un solo label larguísimo no debe inflar el espaciado de las 8 orientaciones
const FONT_SIZE = 13 * NODE_SCALE;
const RADIAL_SEPARATION_SCALE = 2.2; // ajuste empírico para que los anillos internos no se amontonen
const SUB_LANE_GAP = 16; // separación entre sub-filas dentro de un mismo nivel (menor que LEVEL_GAP)
const SIBLING_FLOW_GAP = 14; // separación entre cajas consecutivas dentro de una sub-fila
const CENTERED_INNER_PAD_Y = 8 * NODE_SCALE;
const ICON_TEXT_GAP = 4 * NODE_SCALE; // separación ícono/texto en el layout centrado (vertical, no el de fila)
const SHAPE_SIZE_GROWTH = 0.7; // crecimiento máximo (fracción) por tamaño de archivo, en figuras centradas
const REGULAR_SHAPE_MARGIN = 1.15; // margen del radio sobre el contenido — el texto puede salirse, esto es solo para que el ícono no quede pegado al borde
const OVERFLOW_RESERVE = 16 * NODE_SCALE; // margen extra que el layout reserva alrededor de una etiqueta que se sale de su figura, para que no toque al vecino
const TEXT_HALO_WIDTH = 3 * NODE_SCALE;
const LAYOUT_TRANSITION_MS = 600; // duración del reacomodo animado al colapsar/expandir o cambiar de dirección
const LAYOUT_TRANSITION_NAME = "ariadne-layout"; // nombrada para que un render nuevo interrumpa limpio al anterior en vez de competir
const DIMMED_OPACITY = 0.18; // opacidad de los nodos no relacionados al enfocar uno
const STAR_BADGE_SIZE = 13 * NODE_SCALE; // tamaño del badge de "tiene documentación"
const STAR_BADGE_INSET = 3 * NODE_SCALE; // separación del badge respecto al borde de la figura
const NODE_FILL_TINT = 0.2; // cuánto color de categoría lleva el relleno (el resto es el fondo): cámaras de vidrio teñido, no bloques sólidos
const THREAD_DRAW_MS = 700; // el hilo de las referencias enfocadas se dibuja de punta a punta en este tiempo
const MAX_AGE_FADE = 0.6; // fracción máxima hacia el fondo para el archivo más viejo al "colorear por antigüedad"

interface BoxGeom {
  width: number;
  height: number;
  /** Alto de la pestaña de carpeta (0 si la forma no es "folder") — el
   * texto/ícono se corren hacia abajo esta distancia/2 para quedar
   * centrados en el cuerpo, no en la pestaña. */
  tabHeight: number;
  /** Alto del bloque ícono+texto (0 para "folder"/"book", que no lo
   * usan) — sirve para centrar ese bloque dentro de las figuras "centradas"
   * (círculo, hexágono, rombo, etc.), donde el texto puede salirse de la
   * figura sin problema. */
  contentHeight: number;
  /** Radio (circunradio) de la figura, solo para formas centradas — hace
   * falta guardarlo aparte de width/height porque un polígono regular no
   * tiene por qué medir exactamente 2*radio de alto (p. ej. un triángulo
   * mide 1.5*radio), y hay que volver a generar los mismos puntos al dibujar. */
  radius: number;
}

/** Posición de un nodo dentro del flow-wrap de un nivel: en qué sub-fila
 * cayó y dónde queda su centro a lo largo del eje "hermanos". */
interface FlowPos {
  row: number;
  breadthCenter: number;
}

type ShapeKind = "book" | "folder" | "circle" | "hexagon" | "diamond" | "triangle" | "pentagon" | "octagon";

/** root y directory son conceptualmente "contenedores", así que comparten
 * la silueta de carpeta; library (dependencia externa, no viene del disco)
 * se dibuja como un "libro" (rectángulo con lomo) para distinguirla de los
 * archivos; los tipos reservados sin uso real todavía (object/attribute/
 * method) caen al círculo genérico; class (reservado) ya tiene forma
 * asignada (hexágono) aunque todavía no se emitan nodos de ese tipo. */
const NODE_TYPE_SHAPE: Partial<Record<GraphNode["node_type"], ShapeKind>> = {
  root: "folder",
  directory: "folder",
  library: "book",
  class: "hexagon",
};

/** Para archivos: la familia visual por formato (`metadata.shape`, ver
 * extractor::classify::file_shape en Rust) decide la forma; sin ella, un
 * archivo es un círculo por defecto — distinto de la carpeta/libro, para
 * diferenciar visualmente archivos del mismo color. */
const FILE_SHAPE_BY_METADATA: Record<string, ShapeKind> = {
  data: "diamond",
  image: "triangle",
  text: "pentagon",
  markup: "octagon",
};

function shapeFor(node: GraphNode): ShapeKind {
  const byType = NODE_TYPE_SHAPE[node.node_type];
  if (byType) return byType;
  if (node.node_type === "file") {
    const metaShape = node.metadata.shape;
    return (metaShape && FILE_SHAPE_BY_METADATA[metaShape]) || "circle";
  }
  return "circle";
}

/** Cantidad de lados y rotación (grados) de cada figura regular — todas
 * inscritas en el mismo circunradio, así que el "peso" visual es
 * consistente entre ellas. La rotación decide la orientación (vértice vs.
 * arista arriba): hexágono y octágono quedan con arista plana arriba/abajo,
 * rombo/triángulo/pentágono quedan apuntando hacia arriba. */
const REGULAR_SHAPE_SPEC: Partial<Record<ShapeKind, { sides: number; rotationDeg: number }>> = {
  diamond: { sides: 4, rotationDeg: -90 },
  triangle: { sides: 3, rotationDeg: -90 },
  pentagon: { sides: 5, rotationDeg: -90 },
  hexagon: { sides: 6, rotationDeg: 0 },
  octagon: { sides: 8, rotationDeg: 22.5 },
};

/** "folder"/"book" usan el layout de fila (ícono a la izquierda, texto a la
 * derecha, todo alineado a la izquierda de la caja) — el resto usa un
 * layout centrado (ícono arriba, texto abajo, todo centrado) porque una
 * fila angosta no se ve bien inscrita en un círculo/hexágono/rombo/etc. */
function isRowShape(kind: ShapeKind): boolean {
  return kind === "book" || kind === "folder";
}

interface PositionedNode {
  hnode: HierarchyNode<TreeNode>;
  center: Vec2;
  geom: BoxGeom;
  /** Para el modo radial: ángulo (rad) y radio del nodo, usados por el
   * generador de links polares. Ausente en los modos lineales. */
  polar?: { angle: number; radius: number };
}

export interface RenderCallbacks {
  onToggleCollapse: (nodeId: string) => void;
  /** Se dispara al enfocar/desenfocar un nodo (click en una hoja, o click
   * en el fondo/el mismo nodo para quitar el focus) — `null` al desenfocar. */
  onFocusChange?: (node: GraphNode | null) => void;
}

export class DiagramRenderer {
  private svg: Selection<SVGSVGElement, unknown, null, undefined>;
  private viewport: Selection<SVGGElement, unknown, null, undefined>;
  private readonly config: RenderConfig;
  private readonly callbacks: RenderCallbacks;
  /** Paleta ya resuelta (ver theme.ts): puede cambiar en vivo si el
   * anfitrión cambia de tema, por eso no se lee de `config`. */
  private palette: Palette;
  private readonly zoomBehavior = zoom<SVGSVGElement, unknown>().scaleExtent([0.05, 8]);
  private direction: LayoutMode = "left-right";
  private lastTree: TreeNode | null = null;
  private lastRefEdges: RefEdge[] = [];
  private showReferences = false;
  private focusedId: string | null = null;
  private graph: Graph | null = null;
  private colorByAge = false;
  /** Rango de fechas (`Date.parse`) entre todos los nodos con
   * `last_modified` — calculado una sola vez en `setGraph`, no en cada
   * render filtrado, para que el rango no salte al cambiar filtros. */
  private ageRange: { oldest: number; newest: number } | null = null;
  /** Centro de cada nodo en el render anterior, por id — permite animar de
   * la posición vieja a la nueva en vez de saltar de golpe, y decidir de
   * dónde "aparece" un nodo que no existía antes (desde su padre). Vacío
   * en el primer render, que por eso sale instantáneo. */
  private lastPositionById = new Map<string, Vec2>();
  /** Último nodo cuyo hilo ya se animó, para no volver a dibujarlo en cada
   * repintado mientras siga enfocado. */
  private lastDrawnFocus: string | null = null;

  constructor(svgEl: SVGSVGElement, config: RenderConfig, palette: Palette, callbacks: RenderCallbacks) {
    this.svg = select(svgEl);
    this.config = config;
    this.palette = palette;
    this.callbacks = callbacks;

    this.viewport = this.svg.append("g").attr("class", "ariadne-viewport");

    this.zoomBehavior.on("zoom", (event: D3ZoomEvent<SVGSVGElement, unknown>) => {
      this.viewport.attr("transform", event.transform.toString());
    });
    this.svg.call(this.zoomBehavior);

    // Click en el fondo (no en un nodo): quita el focus actual.
    this.svg.on("click", (event: MouseEvent) => {
      if (event.target === svgEl) this.setFocusedNode(null);
    });
  }

  /** Click o Enter/Espacio sobre un nodo: las carpetas se colapsan o
   * expanden; las hojas no tienen nada que colapsar, así que enfocan sus
   * referencias directas (imports entrantes/salientes). */
  private activate(d: HierarchyNode<TreeNode>): void {
    const node = this.graphNode(d);
    if (this.hasChildren(d)) this.callbacks.onToggleCollapse(node.id);
    else this.setFocusedNode(node.id);
  }

  /** Resalta las referencias directas (entrantes y salientes) de un nodo,
   * atenuando el resto del diagrama. `null` quita el focus. Pasar el mismo
   * id ya enfocado lo quita (toggle). */
  setFocusedNode(id: string | null): void {
    this.focusedId = this.focusedId === id ? null : id;
    const focusedNode = this.focusedId && this.graph ? (this.graph.nodes.find((n) => n.id === this.focusedId) ?? null) : null;
    this.callbacks.onFocusChange?.(focusedNode);
    if (this.lastTree) this.render(this.lastTree, this.lastRefEdges);
  }

  /** Debe llamarse una vez con el `Graph` completo (no el árbol filtrado)
   * antes del primer render — calcula el rango de fechas para "colorear
   * por antigüedad" y guarda una referencia para resolver el nodo enfocado
   * por id en `setFocusedNode`. */
  setGraph(graph: Graph): void {
    this.graph = graph;
    let oldest = Infinity;
    let newest = -Infinity;
    for (const node of graph.nodes) {
      if (!node.metadata.last_modified) continue;
      const ts = Date.parse(node.metadata.last_modified);
      if (Number.isNaN(ts)) continue;
      if (ts < oldest) oldest = ts;
      if (ts > newest) newest = ts;
    }
    this.ageRange = Number.isFinite(oldest) && Number.isFinite(newest) ? { oldest, newest } : null;
  }

  /** Cambia la paleta (el anfitrión pasó a claro/oscuro, por ejemplo) y
   * repinta sin mover nada de lugar. */
  setPalette(palette: Palette): void {
    this.palette = palette;
    if (this.lastTree) this.render(this.lastTree, this.lastRefEdges);
  }

  setColorByAge(enabled: boolean): void {
    this.colorByAge = enabled;
    if (this.lastTree) this.render(this.lastTree, this.lastRefEdges);
  }

  setDirection(direction: LayoutMode): void {
    this.direction = direction;
    if (this.lastTree) this.render(this.lastTree, this.lastRefEdges, { refit: true });
  }

  getDirection(): LayoutMode {
    return this.direction;
  }

  /** Reajusta el zoom/pan para que todo el diagrama entre en pantalla, sin
   * tocar el árbol ni la orientación actual. */
  fit(): void {
    if (this.lastTree) this.render(this.lastTree, this.lastRefEdges, { refit: true });
  }

  setShowReferences(show: boolean): void {
    this.showReferences = show;
    if (this.lastTree) this.render(this.lastTree, this.lastRefEdges);
  }

  render(rootTree: TreeNode, refEdges: RefEdge[] = [], opts: { refit?: boolean } = {}): void {
    this.lastTree = rootTree;
    this.lastRefEdges = refEdges;

    const rootHierarchy = hierarchy<TreeNode>(rootTree, (d) => d.children);
    // Estructura (sin x/y todavía) para la pasada de medición: el espaciado
    // real depende del tamaño de las cajas, que solo se conoce después de
    // medir el texto — el layout de d3 corre más abajo.
    const nodes = rootHierarchy.descendants();
    // Primer render (nada que animar desde dónde): sale instantáneo en vez
    // de hacer que todo el árbol se desvanezca desde el centro.
    const isFirstRender = this.lastPositionById.size === 0;

    // Nodos relacionados al focus actual (si hay uno) — se calcula ACÁ,
    // antes de animar la opacidad de los nodos más abajo, porque esa misma
    // transición necesita saber a qué opacidad final debe llegar cada nodo
    // (si se calculara después, la transición ya habría fijado opacidad 1
    // en todos vía estilo inline, que le gana en especificidad CSS a la
    // clase `ariadne-dimmed` — así se rompió el oscurecido la primera vez).
    const relatedIds: Set<string> | null = this.focusedId
      ? (() => {
          const related = refEdges.filter((e) => e.source === this.focusedId || e.target === this.focusedId);
          const ids = new Set<string>([this.focusedId]);
          for (const e of related) {
            ids.add(e.source);
            ids.add(e.target);
          }
          return ids;
        })()
      : null;
    const isDimmed = (d: HierarchyNode<TreeNode>) => relatedIds !== null && !relatedIds.has(this.graphNode(d).id);

    // Las capas de referencias/focus son 100% condicionales (aparecen y
    // desaparecen según filtros/estado) — se recrean desde cero en cada
    // render, a diferencia de nodos/links de abajo que ahora persisten
    // entre renders para poder animarse.
    this.viewport.selectAll(".ariadne-ref-links, .ariadne-focus-links").remove();

    let linkLayer = this.viewport.select<SVGGElement>(".ariadne-links");
    if (linkLayer.empty()) {
      linkLayer = this.viewport
        .append("g")
        .attr("class", "ariadne-links")
        .attr("fill", "none")
        .attr("stroke-width", 1.5)
        .attr("stroke-linecap", "round");
    }
    // Fuera del `if`: la capa persiste entre renders pero la paleta puede
    // haber cambiado desde que se creó.
    linkLayer.attr("stroke", this.palette.line);
    let nodeLayer = this.viewport.select<SVGGElement>(".ariadne-nodes");
    if (nodeLayer.empty()) {
      nodeLayer = this.viewport.append("g").attr("class", "ariadne-nodes");
    }

    // Join con clave por id de nodo (no por índice): así un nodo que
    // sobrevive entre renders (aunque cambie de posición en el árbol al
    // colapsar un hermano) se reconoce como EL MISMO elemento del DOM y se
    // puede animar de su posición vieja a la nueva, en vez de que todo el
    // diagrama se destruya y reconstruya de golpe en cada cambio.
    const keyFn = (d: HierarchyNode<TreeNode>) => this.graphNode(d).id;
    const nodeJoin = nodeLayer.selectAll<SVGGElement, HierarchyNode<TreeNode>>("g.ariadne-node").data(nodes, keyFn as never);

    // Además de desvanecerse, encoge hacia su propio centro — un cambio de
    // tamaño se nota mucho más a simple vista que solo la opacidad,
    // sobre todo cuando el nodo que desaparece no es grande en pantalla.
    nodeJoin
      .exit<HierarchyNode<TreeNode>>()
      .transition(LAYOUT_TRANSITION_NAME)
      .duration(isFirstRender ? 0 : LAYOUT_TRANSITION_MS)
      .style("opacity", 0)
      .attr("transform", function () {
        const current = (this as SVGGElement).getAttribute("transform") ?? "translate(0,0)";
        const base = current.replace(/\s*scale\([^)]*\)/, "");
        return `${base} scale(0.35)`;
      })
      .remove();

    const nodeGroupsEnter = nodeJoin
      .enter()
      .append("g")
      .attr("class", "ariadne-node")
      .style("cursor", "pointer")
      .style("opacity", 0)
      // Cada nodo es un botón de teclado (Tab + Enter/Espacio) con su
      // anillo de foco propio (ver .ariadne-node:focus-visible en el CSS).
      .attr("tabindex", 0)
      .attr("role", "button")
      .on("click", (_event: MouseEvent, d: HierarchyNode<TreeNode>) => this.activate(d))
      .on("keydown", (event: KeyboardEvent, d: HierarchyNode<TreeNode>) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        this.activate(d);
      });

    const nodeGroups = nodeGroupsEnter.merge(nodeJoin as never);
    nodeGroups.attr("aria-label", (d) => {
      const node = this.graphNode(d);
      if (!this.hasChildren(d)) return `${node.label}: ver referencias`;
      return `${node.label}: ${d.children ? "colapsar" : "expandir"}`;
    });
    // El contenido interno (forma/ícono/texto) se reconstruye desde cero en
    // cada render — es barato, y así no hay que actualizar cada pieza por
    // separado; lo único que se anima es la posición/opacidad del grupo
    // completo, más abajo.
    nodeGroups.selectAll("*").remove();

    // Paso 1: texto primero (sin caja aún) para poder medirlo con getBBox().
    const textSel = nodeGroups
      .append("text")
      .attr("class", "ariadne-node-label")
      .attr("dy", "0.32em")
      .style("font", `500 ${FONT_SIZE}px var(--ariadne-font)`)
      .text((d) => this.graphNode(d).label);

    // Truncar con elipsis las etiquetas larguísimas: sin esto, un solo
    // nombre largo infla el espaciado uniforme compartido por todo el árbol
    // y termina forzando un zoom-out extremo. El tooltip (nombre completo
    // si se truncó, y/o autor/fecha del último commit si hay datos de git)
    // se guarda acá pero se agrega más abajo sobre la FORMA del nodo, no
    // sobre este texto — el texto tiene `pointer-events: none` (para que no
    // se pueda seleccionar ni intercepte clicks), así que un <title> colgado
    // de él nunca dispara el tooltip nativo al pasar el mouse.
    const tooltipTextById = new Map<string, string>();
    textSel.each((d, i, groups) => {
      const textEl = groups[i] as SVGTextElement;
      const node = this.graphNode(d);
      const truncated = truncateToWidth(textEl, node.label, MAX_LABEL_WIDTH);
      const tooltipLines: string[] = [];
      if (truncated) tooltipLines.push(node.label);
      if (node.metadata.last_author && node.metadata.last_modified) {
        tooltipLines.push(`Último commit: ${node.metadata.last_author} (${formatRelativeDate(node.metadata.last_modified)})`);
      }
      if (tooltipLines.length > 0) {
        tooltipTextById.set(node.id, tooltipLines.join("\n"));
      }
    });

    const geomById = new Map<string, BoxGeom>();
    textSel.each((d, i, groups) => {
      const node = this.graphNode(d);
      const textEl = groups[i] as SVGTextElement;
      const bbox = textEl.getBBox();
      const kind = shapeFor(node);
      const hasIcon = this.hasIcon(node);

      if (isRowShape(kind)) {
        const iconGap = hasIcon ? ICON_SIZE + 6 : 0;
        const paddingY = BASE_PADDING_Y + this.extraPaddingFor(node);
        const bodyHeight = Math.max(MIN_BOX_HEIGHT, bbox.height + paddingY * 2);
        const tabHeight = kind === "folder" ? Math.min(bodyHeight * 0.4, 10 * NODE_SCALE) : 0;
        geomById.set(node.id, {
          width: PADDING_X * 2 + iconGap + bbox.width,
          height: bodyHeight + tabHeight,
          tabHeight,
          contentHeight: 0,
          radius: 0,
        });
        return;
      }

      // Figuras centradas y regulares: ícono arriba, texto abajo, todo
      // centrado. El tamaño (circunradio) sale del alto del contenido —
      // nunca de su ancho, que puede salirse de la figura sin problema — y
      // crece con el conteo de líneas del archivo (hasta el tope) para que
      // la diferencia de tamaño entre archivos sea visualmente obvia.
      const contentHeight = bbox.height + (hasIcon ? ICON_SIZE + ICON_TEXT_GAP : 0);
      const baseDiameter = Math.max(contentHeight + CENTERED_INNER_PAD_Y * 2, MIN_BOX_HEIGHT);
      const growth = 1 + this.sizeScaleT(node) * SHAPE_SIZE_GROWTH;
      const radius = (baseDiameter / 2) * growth * REGULAR_SHAPE_MARGIN;

      let shapeWidth: number;
      let shapeHeight: number;
      if (kind === "circle") {
        shapeWidth = shapeHeight = radius * 2;
      } else {
        const spec = REGULAR_SHAPE_SPEC[kind]!;
        const poly = regularPolygonExtent(spec.sides, radius, spec.rotationDeg);
        shapeWidth = poly.width;
        shapeHeight = poly.height;
      }

      // El texto puede salirse de la figura (a propósito), pero el espacio
      // que el layout reserva para el nodo (width/height, usado para
      // separar hermanos y niveles) sí tiene que ser al menos tan ancho
      // como la etiqueta — si no, un nodo vecino queda lo bastante cerca
      // como para taparle la parte que sobresale. La figura que se dibuja
      // (radius) no cambia, solo el espacio reservado alrededor.
      const width = Math.max(shapeWidth, bbox.width + OVERFLOW_RESERVE);
      const height = Math.max(shapeHeight, contentHeight);
      geomById.set(node.id, { width, height, tabHeight: 0, contentHeight, radius });
    });

    const { positioned, links, pathFor } =
      this.direction === "radial"
        ? this.layoutRadial(rootHierarchy, geomById)
        : this.layoutLinear(rootHierarchy, geomById, DIRECTION_VECTORS[this.direction]);

    const positionById = new Map<string, PositionedNode>();
    for (const p of positioned) positionById.set(this.graphNode(p.hnode).id, p);

    // Los nodos que entran aparecen chiquitos desde la posición de su padre
    // en el render anterior (o su propia posición final si es la raíz, o si
    // el padre tampoco existía antes) y crecen a su tamaño real — un cambio
    // de tamaño se nota mucho más a simple vista que solo el desvanecido,
    // igual que al salir (arriba). Los que ya existían se dejan donde
    // estaban por ahora; la transición de abajo anima a TODOS hacia su
    // posición final, así un nodo nuevo se ve "salir" de su padre en vez de
    // aparecer de la nada, y uno que sobrevive se desliza en vez de saltar
    // de golpe cuando el resto del árbol se reacomoda.
    nodeGroupsEnter.attr("transform", (d) => {
      const node = this.graphNode(d);
      const finalPos = positionById.get(node.id)!.center;
      const parentId = d.parent ? this.graphNode(d.parent).id : null;
      const startPos = (parentId && this.lastPositionById.get(parentId)) || finalPos;
      return `translate(${startPos.x},${startPos.y}) scale(0.35)`;
    });

    nodeGroups
      .transition(LAYOUT_TRANSITION_NAME)
      .duration(isFirstRender ? 0 : LAYOUT_TRANSITION_MS)
      .style("opacity", (d) => (isDimmed(d) ? DIMMED_OPACITY : 1))
      .attr("transform", (d) => {
        const p = positionById.get(this.graphNode(d).id)!;
        return `translate(${p.center.x},${p.center.y}) scale(1)`;
      });

    // Paso 2: la forma (carpeta, libro, círculo, o un polígono regular),
    // insertada detrás del texto.
    nodeGroups.each((d, i, groups) => {
      const node = this.graphNode(d);
      const geom = geomById.get(node.id)!;
      const group = select(groups[i]);
      const kind = shapeFor(node);
      let shape: Selection<SVGGraphicsElement, unknown, null, undefined>;
      if (kind === "folder") {
        shape = group
          .insert("path", "text")
          .attr("d", folderShapePath(geom.width, geom.height, geom.tabHeight)) as unknown as Selection<SVGGraphicsElement, unknown, null, undefined>;
      } else if (kind === "book") {
        shape = group
          .insert("rect", "text")
          .attr("x", -geom.width / 2)
          .attr("y", -geom.height / 2)
          .attr("width", geom.width)
          .attr("height", geom.height)
          .attr("rx", 4 * NODE_SCALE) as unknown as Selection<SVGGraphicsElement, unknown, null, undefined>;
      } else if (kind === "circle") {
        shape = group
          .insert("ellipse", "text")
          .attr("rx", geom.radius)
          .attr("ry", geom.radius) as unknown as Selection<SVGGraphicsElement, unknown, null, undefined>;
      } else {
        const spec = REGULAR_SHAPE_SPEC[kind]!;
        shape = group
          .insert("polygon", "text")
          .attr("points", regularPolygonPoints(spec.sides, geom.radius, spec.rotationDeg)) as unknown as Selection<SVGGraphicsElement, unknown, null, undefined>;
      }
      shape
        .attr("class", "ariadne-node-box")
        .attr("fill", mix(this.colorFor(node), this.palette.bg, 1 - NODE_FILL_TINT))
        .attr("stroke", this.colorFor(node));
      // El grosor del contorno vive en el CSS (.ariadne-node-box), no aquí:
      // así :hover y :focus-visible pueden engrosarlo sin JS.

      // El tooltip vive acá (sobre la forma, que sí recibe eventos de
      // mouse) y no sobre el texto — ver comentario en el Paso 1.
      const tooltipText = tooltipTextById.get(node.id);
      if (tooltipText) {
        shape.append("title").text(tooltipText);
      }

      // Estrella: el nodo tiene una página de documentación asociada
      // ([[docs.pages]] de conf.ariadne) — badge en la esquina superior
      // derecha, aparte del ícono de lenguaje (que ya ocupa la izquierda).
      if (node.metadata.doc_url) {
        const badgeCenter = isRowShape(kind)
          ? { x: geom.width / 2 - STAR_BADGE_SIZE / 2 - STAR_BADGE_INSET, y: -geom.height / 2 + geom.tabHeight / 2 + STAR_BADGE_SIZE / 2 + STAR_BADGE_INSET }
          : { x: geom.radius * 0.72, y: -geom.radius * 0.72 };
        group
          .append("use")
          .attr("class", "ariadne-node-doc-star")
          .attr("href", "#icon-doc-star")
          .attr("width", STAR_BADGE_SIZE)
          .attr("height", STAR_BADGE_SIZE)
          .attr("x", badgeCenter.x - STAR_BADGE_SIZE / 2)
          .attr("y", badgeCenter.y - STAR_BADGE_SIZE / 2);
      }

      // El "lomo" del libro: un par de líneas verticales cerca del borde
      // izquierdo, para distinguir de un archivo/rectángulo cualquiera.
      if (kind === "book") {
        const spineStroke = this.colorFor(node);
        for (const frac of [0.16, 0.24]) {
          group
            .insert("line", "text")
            .attr("x1", -geom.width / 2 + geom.width * frac)
            .attr("x2", -geom.width / 2 + geom.width * frac)
            .attr("y1", -geom.height / 2 + 3 * NODE_SCALE)
            .attr("y2", geom.height / 2 - 3 * NODE_SCALE)
            .attr("stroke", spineStroke)
            .attr("stroke-width", 1.2 * NODE_SCALE)
            .attr("opacity", 0.7);
        }
      }
    });

    textSel
      .attr("x", (d) => {
        const node = this.graphNode(d);
        const geom = geomById.get(node.id)!;
        const kind = shapeFor(node);
        if (!isRowShape(kind)) return 0;
        const iconGap = this.hasIcon(node) ? ICON_SIZE + 6 : 0;
        return -geom.width / 2 + PADDING_X + iconGap;
      })
      .attr("text-anchor", (d) => (isRowShape(shapeFor(this.graphNode(d))) ? "start" : "middle"))
      .attr("y", (d) => {
        const node = this.graphNode(d);
        const geom = geomById.get(node.id)!;
        if (isRowShape(shapeFor(node))) return geom.tabHeight / 2;
        // Centrada: el bloque ícono+texto (contentHeight) va centrado en el
        // origen; el texto ocupa la parte de abajo del bloque, debajo del
        // ícono si lo hay.
        const top = -geom.contentHeight / 2;
        const iconBlock = this.hasIcon(node) ? ICON_SIZE + ICON_TEXT_GAP : 0;
        const textTop = top + iconBlock;
        const textHeight = geom.contentHeight - iconBlock;
        return textTop + textHeight / 2;
      })
      // El texto puede salirse de las figuras centradas (círculo, hexágono,
      // rombo, etc. — a propósito, para no forzar el tamaño de la figura a
      // la longitud del label) y terminar sobre el fondo de la página en
      // vez de sobre el color del nodo. `mix-blend-mode: difference` se
      // probó primero para invertir el color automáticamente, pero en SVG
      // cada `<g>` transformado arma su propio grupo de blending aislado:
      // el texto solo invierte contra su propia figura/ícono, y en cuanto
      // sale de ese grupo (fondo de página) deja de haber nada contra qué
      // invertir — se vuelve blanco liso, invisible sobre un tema claro.
      // En su lugar: color de texto fijo (el del tema, ya pensado para
      // contrastar con el fondo) más un halo — un stroke grueso del color
      // de fondo pintado detrás del fill — así el texto se lee igual de
      // bien sobre la figura que sobre la página, sin depender de blending.
      .attr("fill", this.palette.text)
      .attr("stroke", this.palette.bg)
      .attr("stroke-width", TEXT_HALO_WIDTH)
      .style("paint-order", "stroke")
      .style("stroke-linejoin", "round");

    nodeGroups
      .filter((d) => this.hasIcon(this.graphNode(d)))
      .insert("use", "text")
      .attr("href", (d) => `#icon-${this.graphNode(d).metadata.icon_key}`)
      .attr("width", ICON_SIZE)
      .attr("height", ICON_SIZE)
      .attr("x", (d) => {
        const node = this.graphNode(d);
        const kind = shapeFor(node);
        if (isRowShape(kind)) return -geomById.get(node.id)!.width / 2 + PADDING_X - 2;
        return -ICON_SIZE / 2;
      })
      .attr("y", (d) => {
        const node = this.graphNode(d);
        const geom = geomById.get(node.id)!;
        if (isRowShape(shapeFor(node))) return geom.tabHeight / 2 - ICON_SIZE / 2;
        return -geom.contentHeight / 2;
      })
      // Los íconos de carpeta estándar (test/config/src/docs) son dibujos
      // propios en "currentColor", a diferencia de los de Devicon (que ya
      // traen su propia paleta) — necesitan un color explícito que
      // contraste contra el relleno de la carpeta.
      .attr("color", (d) => {
        const node = this.graphNode(d);
        return node.node_type === "directory" ? this.colorFor(node) : null;
      });

    // Mismo criterio de animación que los nodos: los links que sobreviven
    // (unen dos nodos que ya existían) interpolan su curva vieja->nueva;
    // los que entran/salen (al expandir/colapsar una carpeta) solo se
    // desvanecen, ya que no hay una curva anterior de la cuál partir.
    const linkKeyFn = (l: { source: HierarchyNode<TreeNode>; target: HierarchyNode<TreeNode> }) =>
      `${this.graphNode(l.source).id}=>${this.graphNode(l.target).id}`;
    const linkJoin = linkLayer.selectAll<SVGPathElement, (typeof links)[number]>("path").data(links, linkKeyFn as never);

    linkJoin.exit().transition(LAYOUT_TRANSITION_NAME).duration(isFirstRender ? 0 : LAYOUT_TRANSITION_MS).style("opacity", 0).remove();

    const linkEnter = linkJoin.enter().append("path").style("opacity", 0).attr("d", (link) => pathFor(link));

    linkEnter
      .merge(linkJoin as never)
      .transition(LAYOUT_TRANSITION_NAME)
      .duration(isFirstRender ? 0 : LAYOUT_TRANSITION_MS)
      .style("opacity", 1)
      .attr("d", (link) => pathFor(link));

    if (this.showReferences && refEdges.length > 0) {
      const refLayer = this.viewport
        .insert("g", ".ariadne-nodes")
        .attr("class", "ariadne-ref-links")
        .attr("fill", "none")
        .attr("stroke", this.palette.accent)
        .attr("stroke-width", 1.3)
        .attr("stroke-dasharray", "2 6")
        .attr("stroke-linecap", "round")
        .attr("opacity", 0.55);

      refLayer
        .selectAll("path")
        .data(refEdges)
        .join("path")
        .attr("d", (edge) => this.refEdgePath(edge, positionById));
    }

    // `linkLayer` y los grupos de nodo ahora persisten entre renders (para
    // poder animarlos), así que a diferencia de antes hay que resetear
    // explícitamente lo que dejó un focus anterior — si no, se quedaría
    // atenuado/marcado para siempre en cuanto se usa el focus una vez.
    linkLayer.attr("opacity", 1);
    nodeGroups.classed("ariadne-dimmed", false).classed("ariadne-focused", false);

    // Focus de nodo: resalta sus referencias directas (entrantes y
    // salientes) con flechas dirigidas, atenuando el resto del diagrama
    // (la opacidad en sí ya se animó arriba vía `isDimmed`/`relatedIds`;
    // acá solo se marcan las clases para el glow y otros estilos por CSS).
    if (this.focusedId && relatedIds) {
      nodeGroups
        .classed("ariadne-dimmed", (d) => !relatedIds.has(this.graphNode(d).id))
        .classed("ariadne-focused", (d) => this.graphNode(d).id === this.focusedId);
      linkLayer.attr("opacity", 0.15);
      this.viewport.select(".ariadne-ref-links").attr("opacity", 0.15);

      const focusLayer = this.viewport
        .append("g")
        .attr("class", "ariadne-focus-links")
        .attr("fill", "none")
        .attr("stroke", this.palette.accent)
        .attr("stroke-width", 2.5)
        .attr("stroke-linecap", "round")
        .attr("marker-end", "url(#arrow-focus)");

      const related = refEdges.filter((e) => e.source === this.focusedId || e.target === this.focusedId);
      const threads = focusLayer
        .selectAll<SVGPathElement, RefEdge>("path")
        .data(related)
        .join("path")
        .attr("d", (edge) => this.refEdgePath(edge, positionById));
      // El hilo: cada referencia se dibuja de punta a punta desde el nodo
      // de origen. Solo cuando el foco es nuevo (no en cada repintado
      // mientras sigue enfocado) y nunca con movimiento reducido. La flecha
      // se esconde hasta que el trazo llega, si no aparecería flotando.
      const focusIsNew = this.focusedId !== this.lastDrawnFocus;
      this.lastDrawnFocus = this.focusedId;
      if (focusIsNew && !prefersReducedMotion()) {
        threads.each(function () {
          const path = this as SVGPathElement;
          const length = path.getTotalLength();
          if (!length) return;
          path.style.strokeDasharray = `${length}`;
          path.style.strokeDashoffset = `${length}`;
          path.setAttribute("marker-end", "none");
          path.getBoundingClientRect(); // fija el estado inicial antes de la transición
          path.style.transition = `stroke-dashoffset ${THREAD_DRAW_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
          path.style.strokeDashoffset = "0";
          setTimeout(() => {
            path.style.strokeDasharray = "";
            path.setAttribute("marker-end", "url(#arrow-focus)");
          }, THREAD_DRAW_MS);
        });
      }
    } else {
      this.lastDrawnFocus = null;
    }

    this.lastPositionById = new Map(positioned.map((p) => [this.graphNode(p.hnode).id, p.center]));

    if (opts.refit) {
      this.fitToViewport(positioned);
    }
  }

  /** Árbol lineal: un vector de "profundidad" y uno de "hermanos" fijos
   * para todo el árbol (las 8 direcciones del compás). */
  private layoutLinear(
    rootHierarchy: HierarchyNode<TreeNode>,
    geomById: Map<string, BoxGeom>,
    vectors: { depth: Vec2; sibling: Vec2 }
  ): { positioned: PositionedNode[]; links: Array<{ source: HierarchyNode<TreeNode>; target: HierarchyNode<TreeNode> }>; pathFor: (link: any) => string } {
    const { depth: depthVec, sibling: sibVec } = vectors;
    const allNodes = rootHierarchy.descendants(); // pre-order: mantiene hermanos/parientes agrupados

    const byDepth = new Map<number, HierarchyNode<TreeNode>[]>();
    let maxDepth = 0;
    for (const n of allNodes) {
      if (!byDepth.has(n.depth)) byDepth.set(n.depth, []);
      byDepth.get(n.depth)!.push(n);
      if (n.depth > maxDepth) maxDepth = n.depth;
    }

    // Ancho disponible para el "salto de línea" de hermanos: en vez de un
    // porcentaje fijo del viewport, se busca por bisección el valor que
    // deja la profundidad total y el ancho total lo más parecidos posible
    // (ajustados a la proporción del viewport) — un árbol con muchos
    // niveles y pocos hermanos por nivel terminaba MUY alto y angosto (o
    // muy ancho y bajo) sin importar qué tan bien se acomodaran los huecos
    // internos entre sub-filas. Ver conversación 2026-09-09 (captura de un
    // top-bottom saliendo como una columna larga y delgada).
    const svgNode = this.svg.node();
    const viewportWidth = svgNode?.clientWidth || 800;
    const viewportHeight = svgNode?.clientHeight || 600;
    // Para direcciones diagonales el ancho de pantalla resultante es
    // cuadrado sin importar la proporción profundidad:ancho elegida (ambos
    // ejes pesan igual en X y en Y), así que ahí el objetivo es 1:1; para
    // las 4 cardinales si se busca que coincida con la proporción real del
    // viewport.
    const isDiagonal = Math.abs(Math.abs(depthVec.x) - Math.abs(depthVec.y)) < 1e-6;
    const targetDepthToBreadthRatio = isDiagonal
      ? 1
      : Math.abs(depthVec.x) > Math.abs(depthVec.y)
        ? viewportWidth / viewportHeight
        : viewportHeight / viewportWidth;

    let minBreadth = MIN_BOX_HEIGHT;
    let maxBreadth = MIN_BOX_HEIGHT;
    for (const group of byDepth.values()) {
      let levelTotal = 0;
      for (const n of group) {
        const geom = geomById.get(this.graphNode(n).id)!;
        const bExtent = (geom.width / 2) * Math.abs(sibVec.x) + (geom.height / 2) * Math.abs(sibVec.y);
        const size = bExtent * 2 + SIBLING_FLOW_GAP;
        minBreadth = Math.max(minBreadth, size);
        levelTotal += size;
      }
      maxBreadth = Math.max(maxBreadth, levelTotal);
    }

    let bestBreadth = maxBreadth;
    if (maxBreadth > minBreadth) {
      let lo = minBreadth;
      let hi = maxBreadth;
      for (let i = 0; i < 18; i++) {
        const mid = (lo + hi) / 2;
        const { depthExtent, breadthExtent } = this.computeFlow(byDepth, allNodes, maxDepth, geomById, depthVec, sibVec, mid);
        if (depthExtent > breadthExtent * targetDepthToBreadthRatio) {
          lo = mid; // hace falta más ancho para achicar la profundidad
        } else {
          hi = mid;
        }
      }
      bestBreadth = (lo + hi) / 2;
    }

    const { flowById, rowDepthPos } = this.computeFlow(byDepth, allNodes, maxDepth, geomById, depthVec, sibVec, bestBreadth);

    const positioned: PositionedNode[] = allNodes.map((hnode) => {
      const geom = geomById.get(this.graphNode(hnode).id)!;
      const flow = flowById.get(this.graphNode(hnode).id)!;
      const depthPos = rowDepthPos.get(`${hnode.depth}:${flow.row}`)!;
      const siblingPos = flow.breadthCenter;
      const center: Vec2 = {
        x: depthPos * depthVec.x + siblingPos * sibVec.x,
        y: depthPos * depthVec.y + siblingPos * sibVec.y,
      };
      return { hnode, center, geom };
    });

    const positionById = new Map<string, PositionedNode>();
    for (const p of positioned) positionById.set(this.graphNode(p.hnode).id, p);

    const pathFor = (link: { source: HierarchyNode<TreeNode>; target: HierarchyNode<TreeNode> }): string => {
      const source = positionById.get(this.graphNode(link.source).id)!;
      const target = positionById.get(this.graphNode(link.target).id)!;
      const exitDist = boxExitDistance(source.geom, depthVec);
      const entryDist = boxExitDistance(target.geom, depthVec);
      const exit: Vec2 = { x: source.center.x + depthVec.x * exitDist, y: source.center.y + depthVec.y * exitDist };
      const entry: Vec2 = { x: target.center.x - depthVec.x * entryDist, y: target.center.y - depthVec.y * entryDist };
      const dist = Math.hypot(entry.x - exit.x, entry.y - exit.y) / 2;
      const c1: Vec2 = { x: exit.x + depthVec.x * dist, y: exit.y + depthVec.y * dist };
      const c2: Vec2 = { x: entry.x - depthVec.x * dist, y: entry.y - depthVec.y * dist };
      return `M${exit.x},${exit.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${entry.x},${entry.y}`;
    };

    return { positioned, links: rootHierarchy.links(), pathFor };
  }

  /** Corre el flow-wrap (hermanos por nivel, salto de sub-fila) y la
   * acumulación de posiciones de profundidad completos para un
   * `availableBreadth` dado — separado de `layoutLinear` para poder
   * llamarlo repetidas veces durante la búsqueda binaria del ancho que
   * deja el diagrama más "cuadrado", sin duplicar la lógica. */
  private computeFlow(
    byDepth: Map<number, HierarchyNode<TreeNode>[]>,
    allNodes: HierarchyNode<TreeNode>[],
    maxDepth: number,
    geomById: Map<string, BoxGeom>,
    depthVec: Vec2,
    sibVec: Vec2,
    availableBreadth: number
  ): { flowById: Map<string, FlowPos>; rowDepthPos: Map<string, number>; depthExtent: number; breadthExtent: number } {
    const flowById = new Map<string, FlowPos>();
    const rowsUsedAtDepth = new Map<number, number>();
    let breadthExtent = 0;
    for (const [depth, group] of byDepth) {
      let row = 0;
      let cursor = 0;
      for (const n of group) {
        const geom = geomById.get(this.graphNode(n).id)!;
        const halfW = geom.width / 2;
        const halfH = geom.height / 2;
        const bExtent = halfW * Math.abs(sibVec.x) + halfH * Math.abs(sibVec.y);
        const size = bExtent * 2 + SIBLING_FLOW_GAP;
        if (cursor > 0 && cursor + size > availableBreadth) {
          row += 1;
          cursor = 0;
        }
        const center = cursor + bExtent;
        flowById.set(this.graphNode(n).id, { row, breadthCenter: center });
        breadthExtent = Math.max(breadthExtent, center + bExtent);
        cursor += size;
      }
      rowsUsedAtDepth.set(depth, row + 1);
    }

    // Grosor de cada sub-fila (una por depth+row), a partir SOLO de los
    // nodos que realmente caen en ella — no un máximo global. Un único nodo
    // enorme en cualquier parte del árbol inflaba antes el espacio entre
    // TODOS los niveles/sub-filas del diagrama, incluso los que solo tenían
    // nodos chiquitos, generando huecos enormes.
    const rowHalfExtent = new Map<string, number>();
    for (const n of allNodes) {
      const id = this.graphNode(n).id;
      const geom = geomById.get(id)!;
      const flow = flowById.get(id)!;
      const halfExtent = (geom.width / 2) * Math.abs(depthVec.x) + (geom.height / 2) * Math.abs(depthVec.y);
      const key = `${n.depth}:${flow.row}`;
      rowHalfExtent.set(key, Math.max(rowHalfExtent.get(key) ?? MIN_BOX_HEIGHT / 2, halfExtent));
    }

    // Posición (eje de profundidad) de cada sub-fila: se acumulan una tras
    // otra dentro del mismo nivel (separadas por SUB_LANE_GAP, cada una tan
    // gruesa como su nodo más grande) y el siguiente nivel empieza después
    // de la última sub-fila del anterior, separado por LEVEL_GAP.
    const rowDepthPos = new Map<string, number>();
    let levelStart = 0;
    for (let d = 0; d <= maxDepth; d++) {
      const rows = rowsUsedAtDepth.get(d) ?? 1;
      let cursor = levelStart;
      for (let r = 0; r < rows; r++) {
        const halfExtent = rowHalfExtent.get(`${d}:${r}`) ?? MIN_BOX_HEIGHT / 2;
        const rowCenter = cursor + halfExtent;
        rowDepthPos.set(`${d}:${r}`, rowCenter);
        cursor = rowCenter + halfExtent + SUB_LANE_GAP;
      }
      levelStart = cursor - SUB_LANE_GAP + LEVEL_GAP;
    }

    return { flowById, rowDepthPos, depthExtent: levelStart, breadthExtent };
  }

  /** Árbol radial: la raíz al centro, un anillo más separado por nivel
   * (radio = profundidad * paso), y los hijos de cada nodo repartidos en
   * círculo alrededor de él — nada va "en una sola dirección", así que un
   * árbol ancho y poco profundo aprovecha el espacio en 2D en vez de
   * estirarse como una línea delgada. */
  private layoutRadial(
    rootHierarchy: HierarchyNode<TreeNode>,
    geomById: Map<string, BoxGeom>
  ): { positioned: PositionedNode[]; links: Array<{ source: HierarchyNode<TreeNode>; target: HierarchyNode<TreeNode> }>; pathFor: (link: any) => string } {
    // Radio de cada anillo a partir SOLO de los nodos que realmente caen en
    // ese nivel (y el anterior) — no de un máximo global, que inflaría la
    // separación de TODOS los anillos por un único nodo enorme en
    // cualquier parte del árbol (mismo problema que en layoutLinear).
    const maxDepth = Math.max(...rootHierarchy.descendants().map((n) => n.depth), 1);
    const circumRadiusByDepth = new Map<number, number>();
    for (const n of rootHierarchy.descendants()) {
      const geom = geomById.get(this.graphNode(n).id)!;
      const r = Math.hypot(geom.width, geom.height) / 2;
      circumRadiusByDepth.set(n.depth, Math.max(circumRadiusByDepth.get(n.depth) ?? MIN_BOX_HEIGHT / 2, r));
    }
    const naturalRingRadius = new Map<number, number>([[0, 0]]);
    for (let d = 1; d <= maxDepth; d++) {
      const prevR = circumRadiusByDepth.get(d - 1) ?? MIN_BOX_HEIGHT / 2;
      const curR = circumRadiusByDepth.get(d) ?? MIN_BOX_HEIGHT / 2;
      naturalRingRadius.set(d, naturalRingRadius.get(d - 1)! + prevR + curR + LEVEL_GAP);
    }

    const svgNode = this.svg.node();
    const viewportWidth = svgNode?.clientWidth || 800;
    const viewportHeight = svgNode?.clientHeight || 600;
    const availableRadius = (Math.min(viewportWidth, viewportHeight) / 2) * 0.9;
    const naturalTotal = naturalRingRadius.get(maxDepth)!;
    // Árbol angosto/poco profundo: estirar todos los anillos por igual para
    // aprovechar el espacio disponible, en vez de dejarlos amontonados en
    // el centro.
    const ringStretch = naturalTotal > 0 ? Math.max(1, availableRadius / naturalTotal) : 1;

    const radialLayout = tree<TreeNode>()
      .size([2 * Math.PI, 1])
      .separation((a, b) => (RADIAL_SEPARATION_SCALE * (a.parent === b.parent ? 1 : 2)) / Math.max(a.depth, 1));
    const laidOut = radialLayout(rootHierarchy);
    const pointNodes = laidOut.descendants();

    const positioned: PositionedNode[] = pointNodes.map((hnode) => {
      const geom = geomById.get(this.graphNode(hnode).id)!;
      const angle = hnode.x - Math.PI / 2;
      const radius = naturalRingRadius.get(hnode.depth)! * ringStretch;
      const center: Vec2 = { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
      return { hnode, center, geom, polar: { angle, radius } };
    });

    const positionById = new Map<string, PositionedNode>();
    for (const p of positioned) positionById.set(this.graphNode(p.hnode).id, p);

    const radialLinkGen = linkRadial<unknown, { x: number; y: number }>()
      .angle((d) => d.x)
      .radius((d) => d.y);

    const pathFor = (link: { source: HierarchyPointNode<TreeNode>; target: HierarchyPointNode<TreeNode> }): string => {
      const source = positionById.get(this.graphNode(link.source).id)!;
      const target = positionById.get(this.graphNode(link.target).id)!;
      const s = { x: source.polar!.angle + Math.PI / 2, y: source.polar!.radius };
      const t = { x: target.polar!.angle + Math.PI / 2, y: target.polar!.radius };
      return radialLinkGen({ source: s, target: t } as never) ?? "";
    };

    return { positioned, links: laidOut.links(), pathFor };
  }

  private graphNode(d: HierarchyNode<TreeNode>): GraphNode {
    return d.data.data;
  }

  private hasChildren(d: HierarchyNode<TreeNode>): boolean {
    return Boolean(d.data.children) || (d.data.children === undefined && Boolean(this.graphNode(d).metadata.child_count));
  }

  /** Qué tan "grande" es un archivo, en [0, 1] — raíz cuadrada del conteo de
   * líneas (con tope), para que el crecimiento visual sea proporcional al
   * ÁREA del archivo y no a su conteo de líneas directamente. Usado tanto
   * para el padding extra de cajas rectangulares como el crecimiento de
   * tamaño de las figuras centradas. */
  private sizeScaleT(node: GraphNode): number {
    if (node.node_type !== "file") return 0;
    const lines = node.metadata.line_count;
    if (!lines || lines <= 0) return 0;
    return Math.sqrt(Math.min(lines, LINE_COUNT_CAP) / LINE_COUNT_CAP);
  }

  /** Padding vertical extra para cajas rectangulares — así la caja "se
   * siente" más grande cuanto más código tiene el archivo, sin dejar de
   * contener el texto. */
  private extraPaddingFor(node: GraphNode): number {
    return this.sizeScaleT(node) * MAX_EXTRA_PADDING_Y;
  }

  private hasIcon(node: GraphNode): boolean {
    return this.config.html.icons.enabled && !!node.metadata.icon_key;
  }

  /** Camino recto entre los bordes de dos cajas (no las de árbol, esas usan
   * `pathFor` con la tangente compartida) — compartido entre la capa de
   * "todas las referencias" y la de focus, que solo cambia el estilo. */
  private refEdgePath(edge: RefEdge, positionById: Map<string, PositionedNode>): string {
    const source = positionById.get(edge.source);
    const target = positionById.get(edge.target);
    if (!source || !target) return "";
    const dir = normalizeVec({ x: target.center.x - source.center.x, y: target.center.y - source.center.y });
    const exitDist = boxExitDistance(source.geom, dir);
    const entryDist = boxExitDistance(target.geom, dir);
    const exit: Vec2 = { x: source.center.x + dir.x * exitDist, y: source.center.y + dir.y * exitDist };
    const entry: Vec2 = { x: target.center.x - dir.x * entryDist, y: target.center.y - dir.y * entryDist };
    return `M${exit.x},${exit.y} L${entry.x},${entry.y}`;
  }

  /** El ícono de un archivo ya identifica su lenguaje, así que el color
   * prioriza `category` (test/config/docs/styles/markup/script) — algo que
   * el ícono no dice — y solo cae al color por `node_type` cuando el
   * archivo no cae en ninguna categoría reconocida. */
  private colorFor(node: GraphNode): string {
    const colors = this.palette.colors as unknown as Record<string, string>;
    const category = node.metadata.category;
    const base = category && colors[category] ? colors[category] : (colors[node.node_type] ?? colors.default);
    return this.applyAgeTint(base, node);
  }

  /** "Colorear por antigüedad": desvanece el color base hacia el fondo
   * (mezcla en OKLab) proporcional a qué tan viejo es el último commit del
   * nodo, relativo al rango de fechas de todo el grafo: más tenue = más
   * viejo. Hacia el fondo y no "más claro" para que funcione igual en tema
   * claro y oscuro. Sin dato de fecha, o con el toggle apagado, devuelve el
   * color tal cual. */
  private applyAgeTint(base: string, node: GraphNode): string {
    if (!this.colorByAge || !this.ageRange || !node.metadata.last_modified) return base;
    const ts = Date.parse(node.metadata.last_modified);
    if (Number.isNaN(ts)) return base;
    const { oldest, newest } = this.ageRange;
    if (oldest === newest) return base;
    const ageT = clamp((newest - ts) / (newest - oldest), 0, 1);
    return mix(base, this.palette.bg, ageT * MAX_AGE_FADE);
  }

  private fitToViewport(positioned: PositionedNode[]): void {
    if (positioned.length === 0) return;
    const svgNode = this.svg.node();
    if (!svgNode) return;

    const width = svgNode.clientWidth || 800;
    const height = svgNode.clientHeight || 600;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of positioned) {
      minX = Math.min(minX, p.center.x - p.geom.width / 2);
      maxX = Math.max(maxX, p.center.x + p.geom.width / 2);
      minY = Math.min(minY, p.center.y - p.geom.height / 2);
      maxY = Math.max(maxY, p.center.y + p.geom.height / 2);
    }

    const contentWidth = maxX - minX + 60;
    const contentHeight = maxY - minY + 60;
    const scale = Math.min(1, 0.9 * Math.min(width / contentWidth, height / contentHeight));
    const tx = width / 2 - ((minX + maxX) / 2) * scale;
    const ty = height / 2 - ((minY + maxY) / 2) * scale;

    this.svg.call(this.zoomBehavior.transform, zoomIdentity.translate(tx, ty).scale(scale));
  }
}

/** Silueta de carpeta (rectángulo con una pestaña arriba a la izquierda),
 * centrada en el origen como el resto de las formas. `tabHeight` viene del
 * mismo cálculo que ya infló el `height` del BoxGeom. */
function folderShapePath(width: number, height: number, tabHeight: number): string {
  const tabWidth = Math.min(width * 0.4, 40 * NODE_SCALE);
  const left = -width / 2;
  const right = width / 2;
  const top = -height / 2;
  const bottom = height / 2;
  const bodyTop = top + tabHeight;
  return [
    `M ${left} ${bodyTop}`,
    `L ${left} ${bottom}`,
    `L ${right} ${bottom}`,
    `L ${right} ${bodyTop}`,
    `L ${left + tabWidth + tabHeight} ${bodyTop}`,
    `L ${left + tabWidth} ${top}`,
    `L ${left} ${top}`,
    "Z",
  ].join(" ");
}

/** Puntos (para un `<polygon>`) de una figura centrada en el origen que
 * ocupa el `width`x`height` dado — hexágono (achatado arriba/abajo, puntas
 * a los lados), rombo, triángulo (apunta arriba), pentágono ("home plate",
 * punta arriba) y octágono (esquinas cortadas, el más parecido a un rect).
 * No son polígonos regulares: están ajustados para dejar espacio razonable
 * al contenido centrado (ícono+texto) que llevan encima, no para precisión
 * geométrica. */
/** Vértices de un polígono regular de `sides` lados, circunradio `radius`,
 * centrado en el origen — `rotationDeg` decide qué vértice queda arriba
 * (-90 = un vértice apunta arriba; 0 = arista horizontal arriba/abajo). */
function regularPolygonVertices(sides: number, radius: number, rotationDeg: number): Array<[number, number]> {
  const rotation = (rotationDeg * Math.PI) / 180;
  const step = (2 * Math.PI) / sides;
  const verts: Array<[number, number]> = [];
  for (let k = 0; k < sides; k++) {
    const angle = rotation + k * step;
    verts.push([radius * Math.cos(angle), radius * Math.sin(angle)]);
  }
  return verts;
}

function regularPolygonPoints(sides: number, radius: number, rotationDeg: number): string {
  return regularPolygonVertices(sides, radius, rotationDeg)
    .map(([x, y]) => `${x},${y}`)
    .join(" ");
}

/** Caja delimitadora real de un polígono regular — no siempre mide
 * 2*radius de alto/ancho (un triángulo apuntando arriba, por ejemplo, mide
 * 1.5*radio de alto), y el layout necesita el tamaño real para el
 * espaciado entre nodos. */
function regularPolygonExtent(sides: number, radius: number, rotationDeg: number): { width: number; height: number } {
  const verts = regularPolygonVertices(sides, radius, rotationDeg);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of verts) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return { width: maxX - minX, height: maxY - minY };
}

/** Fecha RFC3339 -> texto relativo en español ("hace 3 días") para el
 * tooltip de último commit — evita mostrar un ISO crudo poco legible.
 * Exportada porque `main.ts` la reusa para el panel de "ver historial". */
export function formatRelativeDate(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const days = Math.floor((Date.now() - then) / 86_400_000);
  if (days <= 0) return "hoy";
  if (days === 1) return "hace 1 día";
  if (days < 30) return `hace ${days} días`;
  const months = Math.floor(days / 30);
  if (months < 12) return months === 1 ? "hace 1 mes" : `hace ${months} meses`;
  const years = Math.floor(days / 365);
  return years === 1 ? "hace 1 año" : `hace ${years} años`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** Recorta `label` con "…" hasta que quepa en `maxWidth`, midiendo con
 * getBBox() en el propio elemento. Devuelve true si tuvo que truncar. */
function truncateToWidth(textEl: SVGTextElement, label: string, maxWidth: number): boolean {
  textEl.textContent = label;
  if (textEl.getBBox().width <= maxWidth || label.length <= 1) return false;

  let lo = 0;
  let hi = label.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    textEl.textContent = label.slice(0, mid) + "…";
    if (textEl.getBBox().width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  textEl.textContent = label.slice(0, lo) + "…";
  return true;
}

/** Vector unitario en la dirección de `v`; si `v` es (0,0) (dos nodos con el
 * mismo centro, caso degenerado raro) cae a apuntar a la derecha. */
function normalizeVec(v: Vec2): Vec2 {
  const len = Math.hypot(v.x, v.y);
  if (len === 0) return { x: 1, y: 0 };
  return { x: v.x / len, y: v.y / len };
}

/** Distancia desde el centro de una caja axis-aligned hasta el punto donde
 * un rayo en dirección `dir` (unitaria) cruza su borde — exacta para
 * direcciones cardinales y diagonales de 45°. */
function boxExitDistance(geom: BoxGeom, dir: Vec2): number {
  const halfW = geom.width / 2;
  const halfH = geom.height / 2;
  const candidates: number[] = [];
  if (dir.x !== 0) candidates.push(halfW / Math.abs(dir.x));
  if (dir.y !== 0) candidates.push(halfH / Math.abs(dir.y));
  return Math.min(...candidates);
}
