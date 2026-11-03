pub struct TemplateInput<'a> {
    pub title: &'a str,
    pub favicon_data_uri: &'a str,
    pub icon_defs: &'a str,
    pub graph_json: &'a str,
    pub config_json: &'a str,
    pub client_js: &'a str,
}

/// La página no lleva ningún color fijo: todo sale de las variables
/// `--ariadne-*` que el cliente resuelve al cargar (`client/src/theme.ts`:
/// colores del anfitrión si está embebido, preferencia del sistema si no, y
/// encima lo que el usuario haya fijado en conf.ariadne). Los valores de
/// `:root` de abajo son solo el respaldo si el script no llega a correr: el
/// preset oscuro, que es el mismo que usa el sitio de documentación.
pub fn render(input: TemplateInput) -> String {
    let title = escape_html(input.title);
    let favicon_data_uri = input.favicon_data_uri;
    let icon_defs = input.icon_defs;
    let graph_json = script_safe_json(input.graph_json);
    let config_json = script_safe_json(input.config_json);
    let client_js = input.client_js;

    // El ícono es una única flecha (apunta a la derecha) rotada por botón:
    // así las 8 orientaciones comparten un solo símbolo SVG y se ven
    // idénticas en cualquier navegador, sin depender de qué glifos de flecha
    // Unicode traiga instalada la fuente del sistema.
    let dir_btn_topleft = dir_button("from-topleft", 45, "Diagonal desde arriba a la izquierda", false);
    let dir_btn_topbottom = dir_button("top-bottom", 90, "De arriba hacia abajo", false);
    let dir_btn_topright = dir_button("from-topright", 135, "Diagonal desde arriba a la derecha", false);
    let dir_btn_leftright = dir_button("left-right", 0, "De izquierda a derecha", true);
    let dir_btn_rightleft = dir_button("right-left", 180, "De derecha a izquierda", false);
    let dir_btn_bottomleft = dir_button("from-bottomleft", 315, "Diagonal desde abajo a la izquierda", false);
    let dir_btn_bottomtop = dir_button("bottom-top", 270, "De abajo hacia arriba", false);
    let dir_btn_bottomright = dir_button("from-bottomright", 225, "Diagonal desde abajo a la derecha", false);
    let dir_btn_radial = radial_button();
    let legend = legend_html();

    format!(
        r##"<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{title}</title>
<link rel="icon" type="image/svg+xml" href='data:image/svg+xml,{favicon_data_uri}' />
<style>
  /* Concepto: el árbol es el laberinto y el acento es el hilo. Todo lo
  estructural (fondo, líneas, paneles) se queda callado; el acento se
  guarda para lo que importa: el nodo enfocado, sus referencias, el
  control activo. */
  :root {{
    --ariadne-bg: #1e1e2e;
    --ariadne-text: #cdd6f4;
    --ariadne-text-dim: #a6adc8;
    --ariadne-line: #45475a;
    --ariadne-accent: #89b4fa;
    --ariadne-surface: #26263a;
    --ariadne-font: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    --ariadne-mono: ui-monospace, "SF Mono", Consolas, "Liberation Mono", monospace;
    --ariadne-radius: 14px;
    --ariadne-ease: cubic-bezier(0.22, 1, 0.36, 1);
    color-scheme: dark;
  }}
  html, body {{
    margin: 0;
    height: 100%;
    background: var(--ariadne-bg);
    color: var(--ariadne-text);
    font-family: var(--ariadne-font);
    -webkit-font-smoothing: antialiased;
  }}
  #ariadne-app {{
    position: relative;
    width: 100%;
    height: 100vh;
    height: 100dvh;
    overflow: hidden;
  }}
  #ariadne-svg {{
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
  }}

  /* ── Paneles: cámaras de vidrio sobre el laberinto ── */
  .ariadne-panel {{
    position: absolute;
    top: 12px;
    z-index: 10;
    box-sizing: border-box;
    width: min(264px, calc(100% - 66px));
    max-height: calc(100% - 24px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 14px 16px 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    font-size: 13px;
    line-height: 1.4;
    background: color-mix(in srgb, var(--ariadne-surface) 90%, transparent);
    -webkit-backdrop-filter: blur(12px) saturate(1.15);
    backdrop-filter: blur(12px) saturate(1.15);
    border: 1px solid color-mix(in srgb, var(--ariadne-line) 80%, transparent);
    border-radius: var(--ariadne-radius);
    box-shadow:
      inset 0 1px 0 color-mix(in srgb, var(--ariadne-text) 7%, transparent),
      0 18px 40px -18px color-mix(in srgb, var(--ariadne-bg) 30%, rgb(0 0 0 / 0.55));
    scrollbar-width: thin;
    scrollbar-color: var(--ariadne-line) transparent;
    transition: opacity 0.2s var(--ariadne-ease), transform 0.2s var(--ariadne-ease), visibility 0.2s;
  }}
  #ariadne-controls {{ left: 54px; }}
  #ariadne-selection-panel {{ right: 54px; }}
  #ariadne-controls.ariadne-collapsed,
  #ariadne-selection-panel.ariadne-collapsed {{
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
  }}
  #ariadne-controls.ariadne-collapsed {{ transform: translateX(-8px); }}
  #ariadne-selection-panel.ariadne-collapsed {{ transform: translateX(8px); }}

  .ariadne-toggle {{
    position: absolute;
    top: 12px;
    z-index: 11;
    width: 34px;
    height: 34px;
    padding: 0;
    display: grid;
    place-items: center;
    color: var(--ariadne-text-dim);
    background: color-mix(in srgb, var(--ariadne-surface) 90%, transparent);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    border: 1px solid color-mix(in srgb, var(--ariadne-line) 80%, transparent);
    border-radius: 10px;
    cursor: pointer;
    transition: color 0.15s ease, border-color 0.15s ease;
  }}
  .ariadne-toggle:hover {{ color: var(--ariadne-text); border-color: var(--ariadne-accent); }}
  .ariadne-toggle svg {{ width: 16px; height: 16px; transition: transform 0.2s var(--ariadne-ease); }}
  #ariadne-controls-toggle {{ left: 12px; }}
  #ariadne-selection-toggle {{ right: 12px; }}
  /* La flecha apunta hacia donde se mueve el panel al pulsar. */
  #ariadne-controls-toggle[aria-expanded="false"] svg {{ transform: rotate(180deg); }}
  #ariadne-selection-toggle[aria-expanded="true"] svg {{ transform: rotate(180deg); }}

  /* Con ancho de sobra los paneles dejan de flotar sobre el grafo y viven
  en los márgenes: #ariadne-app gana padding y el SVG se achica de verdad.
  Las pestañas sobran porque nada tapa nada. */
  @media (min-width: 1300px) {{
    #ariadne-app {{
      padding-left: 292px;
      padding-right: 292px;
      box-sizing: border-box;
    }}
    .ariadne-toggle {{ display: none; }}
    #ariadne-controls {{ left: 16px; }}
    #ariadne-selection-panel {{ right: 16px; }}
    #ariadne-controls.ariadne-collapsed,
    #ariadne-selection-panel.ariadne-collapsed {{
      opacity: 1;
      visibility: visible;
      transform: none;
      pointer-events: auto;
    }}
  }}

  /* ── Contenido de los paneles ── */
  .ariadne-head {{
    display: flex;
    align-items: center;
    gap: 10px;
  }}
  .ariadne-mark {{ width: 22px; height: 22px; flex: none; }}
  .ariadne-title {{
    font-size: 15px;
    font-weight: 650;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
  }}
  .ariadne-section {{
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: 12px;
    border-top: 1px solid color-mix(in srgb, var(--ariadne-line) 70%, transparent);
  }}
  .ariadne-section-title {{
    font-size: 12px;
    font-weight: 600;
    color: var(--ariadne-text-dim);
  }}
  details.ariadne-section > summary {{
    list-style: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-radius: 6px;
  }}
  details.ariadne-section > summary::-webkit-details-marker {{ display: none; }}
  details.ariadne-section > summary::after {{
    content: "";
    width: 7px;
    height: 7px;
    margin-right: 3px;
    border-right: 1.5px solid currentColor;
    border-bottom: 1.5px solid currentColor;
    transform: rotate(-45deg);
    transition: transform 0.2s var(--ariadne-ease);
  }}
  details[open].ariadne-section > summary::after {{ transform: rotate(45deg); }}
  .ariadne-row {{
    display: flex;
    align-items: center;
    gap: 10px;
  }}
  .ariadne-btn {{
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 30px;
    box-sizing: border-box;
    background: transparent;
    color: var(--ariadne-text);
    border: 1px solid var(--ariadne-line);
    border-radius: 8px;
    padding: 4px 10px;
    font: inherit;
    text-decoration: none;
    cursor: pointer;
    transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }}
  .ariadne-btn:hover {{
    border-color: var(--ariadne-accent);
    background: color-mix(in srgb, var(--ariadne-accent) 10%, transparent);
  }}
  .ariadne-btn:active {{ transform: translateY(1px); }}
  .ariadne-btn.active {{
    background: var(--ariadne-accent);
    border-color: var(--ariadne-accent);
    color: var(--ariadne-bg);
  }}
  .ariadne-compass {{
    display: grid;
    grid-template-columns: repeat(3, 30px);
    grid-auto-rows: 30px;
    gap: 4px;
  }}
  .ariadne-compass .ariadne-btn {{
    width: 30px;
    padding: 0;
    color: var(--ariadne-text-dim);
  }}
  .ariadne-compass .ariadne-btn.active {{ color: var(--ariadne-bg); }}
  .ariadne-dir-icon {{
    width: 15px;
    height: 15px;
    flex: none;
  }}
  .ariadne-field {{
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 26px;
    cursor: pointer;
  }}
  .ariadne-field-stack {{
    display: flex;
    flex-direction: column;
    gap: 4px;
  }}
  .ariadne-field-stack > span {{ color: var(--ariadne-text-dim); font-size: 12px; }}
  .ariadne-hint {{ color: var(--ariadne-text-dim); font-size: 12px; }}
  .ariadne-panel input[type="checkbox"] {{
    width: 16px;
    height: 16px;
    margin: 0;
    flex: none;
    accent-color: var(--ariadne-accent);
    cursor: pointer;
  }}
  .ariadne-panel input[type="number"],
  .ariadne-panel input[type="text"] {{
    box-sizing: border-box;
    width: 100%;
    min-height: 30px;
    background: color-mix(in srgb, var(--ariadne-bg) 55%, transparent);
    color: var(--ariadne-text);
    border: 1px solid var(--ariadne-line);
    border-radius: 8px;
    padding: 4px 9px;
    font: 12px var(--ariadne-mono);
  }}
  .ariadne-panel input::placeholder {{ color: var(--ariadne-text-dim); opacity: 0.7; }}
  .ariadne-depth {{ display: flex; align-items: center; gap: 8px; }}
  .ariadne-depth input {{ width: 72px !important; }}

  /* Anillo de foco: el acento, nunca el outline por defecto. */
  .ariadne-btn:focus-visible,
  .ariadne-toggle:focus-visible,
  .ariadne-panel input:focus-visible,
  details.ariadne-section > summary:focus-visible {{
    outline: 2px solid var(--ariadne-accent);
    outline-offset: 2px;
  }}

  /* ── Leyenda: las mismas cámaras teñidas que dibuja el diagrama ── */
  .ariadne-legend {{
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px 12px;
  }}
  .ariadne-legend-subtitle {{
    grid-column: 1 / -1;
    font-size: 12px;
    color: var(--ariadne-text-dim);
    margin-top: 2px;
  }}
  .ariadne-legend-row {{
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    min-width: 0;
  }}
  .ariadne-legend-shape {{
    --c: var(--ariadne-text-dim);
    width: 16px;
    height: 16px;
    flex: none;
    overflow: visible;
  }}
  .ariadne-legend-shape :is(path, polygon, circle, rect) {{
    fill: color-mix(in srgb, var(--c) 22%, var(--ariadne-bg));
    stroke: var(--c);
    stroke-width: 1.4;
    stroke-linejoin: round;
  }}
  .ariadne-legend-shape line {{ stroke: var(--c); stroke-width: 1.1; }}

  /* ── El diagrama ── */
  .ariadne-node {{ outline: none; }}
  .ariadne-node-box {{
    stroke-width: 3px;
    transition: stroke-width 0.15s ease;
  }}
  .ariadne-node:hover .ariadne-node-box {{ stroke-width: 5px; }}
  .ariadne-node:focus-visible .ariadne-node-box,
  .ariadne-node.ariadne-focused .ariadne-node-box {{
    stroke: var(--ariadne-accent);
    stroke-width: 6px;
  }}
  .ariadne-node.ariadne-focused .ariadne-node-box {{
    filter: drop-shadow(0 0 10px color-mix(in srgb, var(--ariadne-accent) 45%, transparent));
  }}
  .ariadne-node-label {{
    pointer-events: none;
    user-select: none;
  }}
  .ariadne-links path, .ariadne-ref-links path {{
    transition: opacity 0.15s ease;
  }}
  .ariadne-node-doc-star {{
    color: var(--ariadne-accent);
    pointer-events: none;
  }}
  #arrow-focus path {{ fill: var(--ariadne-accent); }}
  [hidden] {{
    display: none !important;
  }}

  /* ── Panel de selección ── */
  .ariadne-selection-label {{
    font-size: 14px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }}
  .ariadne-selection-label.ariadne-empty {{
    font-weight: 400;
    color: var(--ariadne-text-dim);
  }}
  .ariadne-actions {{ display: flex; flex-wrap: wrap; gap: 8px; }}
  .ariadne-history-list {{
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-height: 260px;
    overflow-y: auto;
  }}
  .ariadne-history-row {{
    display: flex;
    flex-direction: column;
    gap: 2px;
    border-left: 2px solid var(--ariadne-accent);
    padding-left: 9px;
  }}
  .ariadne-history-meta {{
    font: 12px var(--ariadne-mono);
    color: var(--ariadne-text-dim);
  }}
  .ariadne-history-subject {{
    font-size: 13px;
  }}

  @media (prefers-reduced-motion: reduce) {{
    *, *::before, *::after {{
      transition-duration: 0.01ms !important;
      animation-duration: 0.01ms !important;
    }}
  }}
</style>
</head>
<body>
<div id="ariadne-app">
  <svg id="ariadne-svg" role="img" aria-label="Diagrama de la estructura de {title}">
    <defs>
{icon_defs}
    </defs>
  </svg>
  <svg width="0" height="0" style="position:absolute" aria-hidden="true">
    <symbol id="icon-dir-arrow" viewBox="0 0 24 24">
      <path d="M3 12h15m0 0l-5-5m5 5l-5 5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    </symbol>
    <symbol id="icon-radial" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="2.6" fill="currentColor"/>
      <circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="1.6"/>
      <circle cx="12" cy="12" r="11" fill="none" stroke="currentColor" stroke-width="1.3" opacity="0.55"/>
    </symbol>
    <symbol id="icon-fit-screen" viewBox="0 0 24 24">
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    </symbol>
    <symbol id="icon-chevron" viewBox="0 0 24 24">
      <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    </symbol>
    <symbol id="icon-folder-test" viewBox="0 0 24 24">
      <path d="M5 13l4 4L19 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    </symbol>
    <symbol id="icon-folder-config" viewBox="0 0 24 24">
      <path d="M4 7h6M16 7h4M4 12h1M7 12h13M4 17h6M16 17h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      <circle cx="11" cy="7" r="2.3" fill="currentColor"/>
      <circle cx="4.3" cy="12" r="2.3" fill="currentColor"/>
      <circle cx="11" cy="17" r="2.3" fill="currentColor"/>
    </symbol>
    <symbol id="icon-folder-src" viewBox="0 0 24 24">
      <path d="M9 8l-5 4 5 4M15 8l5 4-5 4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    </symbol>
    <symbol id="icon-folder-docs" viewBox="0 0 24 24">
      <path d="M7 3h7l4 4v14H7z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
      <path d="M14 3v4h4M9 12h6M9 16h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
    </symbol>
    <symbol id="icon-doc-star" viewBox="0 0 24 24">
      <path d="M12 2.5l2.7 6.1 6.6.6-5 4.4 1.5 6.5-5.8-3.5-5.8 3.5 1.5-6.5-5-4.4 6.6-.6z" fill="currentColor" stroke="var(--ariadne-bg)" stroke-width="1.2" stroke-linejoin="round"/>
    </symbol>
    <marker id="arrow-focus" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M0,0 L10,5 L0,10 z"/>
    </marker>
  </svg>

  <button id="ariadne-controls-toggle" class="ariadne-toggle" type="button" aria-controls="ariadne-controls" aria-expanded="true" aria-label="Mostrar u ocultar los controles" title="Controles">
    <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-chevron"/></svg>
  </button>
  <div id="ariadne-controls" class="ariadne-panel">
    <div class="ariadne-head">
      <svg class="ariadne-mark" viewBox="0 0 100 100" aria-hidden="true">
        <path d="M15,15 L85,15 L85,85 L15,85 L15,25 L75,25 L75,75 L25,75 L25,35 L65,35 L65,65 L35,65 L35,45 L55,45 L55,55 L45,55" fill="none" stroke="var(--ariadne-line)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M15,25 L75,25 L75,75 L25,75 L25,35 L65,35 L65,65 L35,65 L35,45 L55,45 L55,55 L45,55" fill="none" stroke="var(--ariadne-accent)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span class="ariadne-title">{title}</span>
    </div>

    <div class="ariadne-section">
      <span class="ariadne-section-title">Orientación</span>
      <div class="ariadne-row">
        <div class="ariadne-compass" role="group" aria-label="Orientación del árbol">
          {dir_btn_topleft}
          {dir_btn_topbottom}
          {dir_btn_topright}
          {dir_btn_leftright}
          {dir_btn_radial}
          {dir_btn_rightleft}
          {dir_btn_bottomleft}
          {dir_btn_bottomtop}
          {dir_btn_bottomright}
        </div>
        <button id="ariadne-fit-btn" class="ariadne-btn" type="button" title="Ajustar todo el diagrama a la pantalla">
          <svg class="ariadne-dir-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-fit-screen"/></svg>
          Ajustar
        </button>
      </div>
    </div>

    <div class="ariadne-section">
      <span class="ariadne-section-title">Filtros</span>
      <label class="ariadne-field"><input type="checkbox" id="ariadne-filter-hide-generated" /> Ocultar generados</label>
      <label class="ariadne-field"><input type="checkbox" id="ariadne-filter-hide-members" /> Ocultar clases, métodos y atributos</label>
      <label class="ariadne-field"><input type="checkbox" id="ariadne-filter-show-refs" /> Mostrar referencias entre archivos</label>
      <label class="ariadne-field"><input type="checkbox" id="ariadne-filter-color-by-age" /> Atenuar por antigüedad</label>
      <div class="ariadne-field-stack">
        <span>Profundidad máxima</span>
        <div class="ariadne-depth"><input type="number" id="ariadne-filter-max-depth" min="0" aria-label="Profundidad máxima" /> <span class="ariadne-hint">de <strong id="ariadne-depth-indicator">–</strong> niveles</span></div>
      </div>
      <label class="ariadne-field-stack"><span>Ocultar extensiones</span><input type="text" id="ariadne-filter-hide-ext" placeholder=".lock, .min.js" /></label>
      <label class="ariadne-field-stack"><span>Mostrar solo extensiones</span><input type="text" id="ariadne-filter-only-ext" placeholder=".ts, .rs" /></label>
    </div>

{legend}
  </div>

  <button id="ariadne-selection-toggle" class="ariadne-toggle" type="button" aria-controls="ariadne-selection-panel" aria-expanded="true" aria-label="Mostrar u ocultar el nodo seleccionado" title="Nodo seleccionado">
    <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-chevron"/></svg>
  </button>
  <div id="ariadne-selection-panel" class="ariadne-panel" aria-live="polite">
    <span class="ariadne-section-title">Nodo seleccionado</span>
    <div id="ariadne-selection-label" class="ariadne-selection-label ariadne-empty">Haz clic en un archivo para seguir su hilo: sus referencias se marcan en el diagrama.</div>
    <div class="ariadne-actions">
      <a id="ariadne-goto-docs-btn" class="ariadne-btn" href="#" target="_blank" rel="noopener" hidden>Ir a documentación</a>
      <button id="ariadne-history-btn" class="ariadne-btn" type="button" hidden>Ver historial</button>
    </div>
    <div id="ariadne-history-list" class="ariadne-history-list" hidden></div>
  </div>
</div>
<script type="application/json" id="ariadne-graph-data">{graph_json}</script>
<script type="application/json" id="ariadne-render-config">{config_json}</script>
<script>{client_js}</script>
</body>
</html>
"##
    )
}

fn dir_button(direction: &str, angle: u16, title: &str, active: bool) -> String {
    let active_class = if active { " active" } else { "" };
    let pressed = if active { "true" } else { "false" };
    format!(
        r##"<button type="button" data-direction="{direction}" title="{title}" aria-label="{title}" aria-pressed="{pressed}" class="ariadne-btn{active_class}"><svg class="ariadne-dir-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-dir-arrow" transform="rotate({angle} 12 12)"/></svg></button>"##
    )
}

fn radial_button() -> String {
    r##"<button type="button" data-direction="radial" title="Radial: la raíz al centro, un anillo por nivel" aria-label="Radial: la raíz al centro, un anillo por nivel" aria-pressed="false" class="ariadne-btn"><svg class="ariadne-dir-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-radial"/></svg></button>"##.to_string()
}

/// Una fila de la leyenda: la figura (SVG de 16×16) pintada como en el
/// diagrama, relleno teñido + contorno, con el color que diga `color_var`
/// (una variable `--ariadne-c-*` que el cliente llena con la paleta
/// resuelta) o el texto atenuado si la forma no implica color.
fn legend_row(shape: &str, color_var: Option<&str>, label: &str) -> String {
    let style = color_var
        .map(|v| format!(r#" style="--c: var(--ariadne-c-{v})""#))
        .unwrap_or_default();
    format!(
        r#"<div class="ariadne-legend-row"><svg class="ariadne-legend-shape" viewBox="0 0 16 16" aria-hidden="true"{style}>{shape}</svg>{label}</div>"#
    )
}

/// Leyenda de formas (qué tipo/formato de nodo es cada silueta) y colores
/// (qué categoría de archivo representa cada uno): son dos ejes
/// independientes (ver `client/src/render.ts`: `shapeFor`/`colorFor`), así
/// que van en dos grupos. Los colores no se escriben aquí: cada muestra lee
/// su variable CSS, que el cliente define con la paleta ya resuelta (la del
/// anfitrión, la derivada del acento o la fijada en conf.ariadne).
fn legend_html() -> String {
    const FOLDER: &str = r#"<path d="M1.5 3.2h4.6l1.6 1.9h6.8v8.7H1.5z"/>"#;
    const BOOK: &str = r#"<rect x="2" y="2.2" width="12" height="11.6" rx="1.6"/><line x1="4.6" y1="3.4" x2="4.6" y2="12.6"/><line x1="5.9" y1="3.4" x2="5.9" y2="12.6"/>"#;
    const CIRCLE: &str = r#"<circle cx="8" cy="8" r="6.3"/>"#;
    const DIAMOND: &str = r#"<polygon points="8,1.4 14.6,8 8,14.6 1.4,8"/>"#;
    const TRIANGLE: &str = r#"<polygon points="8,2 14.2,12.8 1.8,12.8"/>"#;
    const PENTAGON: &str = r#"<polygon points="8,1.3 14.5,6 12,13.6 4,13.6 1.5,6"/>"#;
    const OCTAGON: &str = r#"<polygon points="14.3,10.6 10.6,14.3 5.4,14.3 1.7,10.6 1.7,5.4 5.4,1.7 10.6,1.7 14.3,5.4"/>"#;
    const HEXAGON: &str = r#"<polygon points="14.8,8 11.4,13.9 4.6,13.9 1.2,8 4.6,2.1 11.4,2.1"/>"#;
    const SWATCH: &str = r#"<rect x="2" y="2" width="12" height="12" rx="3.5"/>"#;

    let shapes = [
        (FOLDER, Some("directory"), "Carpeta"),
        (BOOK, Some("library"), "Librería"),
        (CIRCLE, None, "Archivo"),
        (DIAMOND, None, "Datos"),
        (TRIANGLE, None, "Imagen"),
        (PENTAGON, None, "Texto plano"),
        (OCTAGON, None, "Markup"),
        (HEXAGON, Some("class"), "Clase"),
    ];
    let colors = [
        ("file", "Código"),
        ("script", "Script"),
        ("test", "Test"),
        ("config", "Config"),
        ("docs", "Docs"),
        ("styles", "Estilos"),
        ("markup", "Markup"),
        ("library", "Librería"),
        ("class", "Clase"),
        ("method", "Método"),
        ("attribute", "Atributo"),
        ("directory", "Carpeta"),
    ];
    let shape_rows: String = shapes
        .iter()
        .map(|(shape, var, label)| legend_row(shape, *var, label))
        .collect::<Vec<_>>()
        .join("\n          ");
    let color_rows: String = colors
        .iter()
        .map(|(var, label)| legend_row(SWATCH, Some(var), label))
        .collect::<Vec<_>>()
        .join("\n          ");
    format!(
        r##"    <details class="ariadne-section" open>
      <summary class="ariadne-section-title">Leyenda</summary>
      <div class="ariadne-legend">
        <span class="ariadne-legend-subtitle">Forma</span>
          {shape_rows}
        <span class="ariadne-legend-subtitle">Color</span>
          {color_rows}
      </div>
    </details>"##
    )
}

fn escape_html(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// Evita que un `</script` embebido dentro del JSON (ej. en un path de
/// archivo) cierre prematuramente el bloque `<script>` que lo contiene.
fn script_safe_json(json: &str) -> String {
    json.replace("</", "<\\/")
}
