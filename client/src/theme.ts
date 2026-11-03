import type { ColorsConfig, RenderConfig } from "./types.js";

/** Los tres colores de los que sale todo lo demás: fondo, texto y acento
 * (el "hilo"). `line` es opcional porque normalmente se deriva de los
 * otros dos. */
export interface BaseTheme {
  bg: string;
  text: string;
  accent: string;
  line?: string;
}

/** Paleta ya resuelta: todo en `#rrggbb`, lista para pintar. */
export interface Palette {
  isDark: boolean;
  bg: string;
  text: string;
  textDim: string;
  line: string;
  accent: string;
  /** Superficie de los paneles (el fondo apenas levantado hacia el texto). */
  surface: string;
  colors: ColorsConfig;
}

export type ColorKey = keyof ColorsConfig;

/** Presets sin anfitrión. El oscuro es el Catppuccin Mocha que Ariadne ya
 * usaba (y que comparte con su sitio de documentación); el claro es su
 * contraparte Latte, para que los dos se sientan de la misma familia en
 * vez de "Catppuccin de noche, iOS de día" como antes. */
export const PRESETS: Record<"dark" | "light", BaseTheme> = {
  dark: { bg: "#1e1e2e", text: "#cdd6f4", accent: "#89b4fa" },
  light: { bg: "#eff1f5", text: "#4c4f69", accent: "#1e66f5" },
};

// ─── Conversión de color ────────────────────────────────────────────────

type Rgb = [number, number, number]; // 0..1, sRGB con gamma

let probeCtx: CanvasRenderingContext2D | null = null;

/** Normaliza cualquier color CSS (hex, rgb(), hsl(), oklch(), nombres,
 * color-mix()...) a `#rrggbb` + alfa, pintándolo en un canvas de 1×1 y
 * leyendo el pixel. Es la única forma robusta de aceptar lo que devuelva
 * `getComputedStyle` de un anfitrión cualquiera sin escribir un parser
 * por cada sintaxis. `null` si el navegador no lo entiende. */
export function normalizeColor(input: string | null | undefined): { hex: string; alpha: number } | null {
  if (!input) return null;
  const value = input.trim();
  if (!value || value === "transparent" || value === "none") return null;
  const hexMatch = /^#([0-9a-f]{6})$/i.exec(value);
  if (hexMatch) return { hex: `#${hexMatch[1].toLowerCase()}`, alpha: 1 };
  if (!probeCtx) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    probeCtx = canvas.getContext("2d", { willReadFrequently: true });
    if (!probeCtx) return null;
  }
  const ctx = probeCtx;
  // Centinela: si el color no se entiende, fillStyle se queda en el valor
  // anterior; se detecta comparando contra dos centinelas distintos.
  ctx.fillStyle = "#010203";
  ctx.fillStyle = value;
  const a = ctx.fillStyle;
  ctx.fillStyle = "#030201";
  ctx.fillStyle = value;
  if (a !== ctx.fillStyle) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data;
  if (alpha === 0) return null;
  // getImageData devuelve el color premultiplicado "deshecho": con alfa
  // bajo el canal pierde precisión, pero para elegir un tema basta.
  return { hex: rgbToHex([r / 255, g / 255, b / 255]), alpha: alpha / 255 };
}

function hexToRgb(hex: string): Rgb {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}

function rgbToHex(rgb: Rgb): string {
  return (
    "#" +
    rgb
      .map((c) =>
        Math.round(Math.min(1, Math.max(0, c)) * 255)
          .toString(16)
          .padStart(2, "0")
      )
      .join("")
  );
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** Luminancia relativa WCAG 2.x. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(toLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

interface Oklch {
  l: number;
  c: number;
  h: number; // grados
}

function hexToOklch(hex: string): Oklch {
  const [r, g, b] = hexToRgb(hex).map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363332485 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const h = (Math.atan2(B, A) * 180) / Math.PI;
  return { l: L, c: Math.hypot(A, B), h: (h + 360) % 360 };
}

function oklchToLinear({ l: L, c, h }: Oklch): Rgb {
  const rad = (h * Math.PI) / 180;
  const A = c * Math.cos(rad);
  const B = c * Math.sin(rad);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** OKLCH → hex, bajando el croma hasta caer dentro de sRGB (en vez de
 * recortar canales, que cambia el matiz). */
function oklchToHex(color: Oklch): string {
  let c = color.c;
  for (let i = 0; i < 40; i++) {
    const lin = oklchToLinear({ ...color, c });
    if (lin.every((v) => v >= -0.0005 && v <= 1.0005)) return rgbToHex(lin.map(toGamma) as Rgb);
    c = Math.max(0, c - 0.006);
  }
  return rgbToHex(oklchToLinear({ ...color, c: 0 }).map(toGamma) as Rgb);
}

/** Mezcla lineal en OKLab (perceptualmente pareja, sin el "lodo" gris que
 * deja mezclar en sRGB). `t` = peso de `b`. */
export function mix(a: string, b: string, t: number): string {
  const ca = hexToOklch(a);
  const cb = hexToOklch(b);
  const toLab = (o: Oklch) => [o.l, o.c * Math.cos((o.h * Math.PI) / 180), o.c * Math.sin((o.h * Math.PI) / 180)];
  const [l1, a1, b1] = toLab(ca);
  const [l2, a2, b2] = toLab(cb);
  const L = l1 + (l2 - l1) * t;
  const A = a1 + (a2 - a1) * t;
  const B = b1 + (b2 - b1) * t;
  return oklchToHex({ l: L, c: Math.hypot(A, B), h: (Math.atan2(B, A) * 180) / Math.PI });
}

/** Mueve la luminosidad OKLCH (sin tocar el matiz, para no romper la
 * armonía) hasta que `fg` alcance `min` de contraste contra `bg`. */
function ensureContrast(fg: string, bg: string, min: number): string {
  if (contrastRatio(fg, bg) >= min) return fg;
  const color = hexToOklch(fg);
  const towardLight = luminance(bg) < 0.18;
  for (let i = 0; i < 60; i++) {
    color.l = Math.min(0.97, Math.max(0.12, color.l + (towardLight ? 0.012 : -0.012)));
    const candidate = oklchToHex(color);
    if (contrastRatio(candidate, bg) >= min) return candidate;
  }
  return oklchToHex(color);
}

/** Evita los extremos puros (#000/#fff), regla dura del diseño. */
function avoidPure(hex: string): string {
  if (hex === "#000000") return "#0b0b0f";
  if (hex === "#ffffff") return "#fbfbfd";
  return hex;
}

// ─── Derivación de la paleta ────────────────────────────────────────────

/** Desfase de matiz (grados, sobre el del acento) de cada categoría. Ocho
 * posiciones a 45°: el acento ocupa la 0 (código fuente, lo más numeroso,
 * hereda la marca del anfitrión) y el resto se reparte en la rueda para que
 * ninguna categoría quede pegada a otra. Carpetas, config e imports son
 * casi neutros a propósito: son estructura, no contenido, y si compiten en
 * color con los archivos el árbol se vuelve ruido. */
const HUE_OFFSETS: Partial<Record<ColorKey, number>> = {
  script: 45,
  docs: 90,
  library: 135,
  class: 180,
  test: 225,
  styles: 270,
  markup: 315,
};

export function derivePalette(base: BaseTheme, pinned: Partial<ColorsConfig> = {}): Palette {
  const bg = avoidPure(base.bg);
  const isDark = luminance(bg) < 0.18;
  // Texto: el del anfitrión si se lee (≥ 4.5:1), si no el del preset.
  const fallbackText = isDark ? PRESETS.dark.text : PRESETS.light.text;
  const text = avoidPure(contrastRatio(base.text, bg) >= 4.5 ? base.text : fallbackText);
  const accent = ensureContrast(base.accent, bg, 3);
  const line = base.line ?? mix(text, bg, 0.72);
  const surface = mix(bg, text, isDark ? 0.06 : 0.035);
  // El texto atenuado vive sobre todo en los paneles (superficie), que en
  // tema claro es un poco más oscura que el fondo: se asegura contra los dos.
  const textDim = ensureContrast(ensureContrast(mix(text, bg, 0.32), surface, 4.6), bg, 4.6);

  const accentLch = hexToOklch(accent);
  // Un acento casi gris (anfitrión monocromo) no da un matiz útil: se toma
  // un azul como punto de partida para que las categorías sigan siendo
  // distinguibles entre sí.
  const h0 = accentLch.c < 0.03 ? 255 : accentLch.h;
  const nodeL = isDark ? 0.8 : 0.56;
  const nodeC = isDark ? 0.1 : 0.13;
  const hue = (offset: number, dl = 0, dc = 0) =>
    ensureContrast(oklchToHex({ l: nodeL + dl, c: Math.max(0, nodeC + dc), h: (h0 + offset) % 360 }), bg, 3);
  const neutral = (dl: number, c: number, offset = 0) =>
    ensureContrast(oklchToHex({ l: nodeL + dl, c, h: (h0 + offset) % 360 }), bg, 3);

  const derived: ColorsConfig = {
    default: accent,
    file: accent,
    directory: neutral(isDark ? 0.02 : -0.02, 0.035, 50),
    import: neutral(isDark ? -0.06 : 0.04, 0.02),
    config: neutral(isDark ? -0.04 : 0.02, 0.012),
    script: hue(HUE_OFFSETS.script!),
    docs: hue(HUE_OFFSETS.docs!),
    library: hue(HUE_OFFSETS.library!),
    class: hue(HUE_OFFSETS.class!),
    method: hue(HUE_OFFSETS.class!, isDark ? 0.06 : -0.06, -0.03),
    attribute: hue(HUE_OFFSETS.class!, isDark ? 0.1 : -0.1, -0.05),
    object: hue(HUE_OFFSETS.class! + 20, isDark ? -0.05 : 0.05),
    test: hue(HUE_OFFSETS.test!),
    styles: hue(HUE_OFFSETS.styles!),
    markup: hue(HUE_OFFSETS.markup!),
  };
  const colors = { ...derived };
  for (const [key, value] of Object.entries(pinned) as Array<[ColorKey, string]>) {
    const norm = normalizeColor(value);
    if (norm) colors[key] = norm.hex;
  }

  return { isDark, bg, text, textDim, line, accent, surface, colors };
}

/** Escribe la paleta como variables CSS en `:root`: los paneles, la
 * leyenda y el SVG (vía `var()`) se repintan sin tocar el DOM. */
export function applyCssVars(p: Palette): void {
  const root = document.documentElement.style;
  root.setProperty("--ariadne-bg", p.bg);
  root.setProperty("--ariadne-text", p.text);
  root.setProperty("--ariadne-text-dim", p.textDim);
  root.setProperty("--ariadne-line", p.line);
  root.setProperty("--ariadne-accent", p.accent);
  root.setProperty("--ariadne-surface", p.surface);
  for (const [key, value] of Object.entries(p.colors)) root.setProperty(`--ariadne-c-${key}`, value);
  document.documentElement.style.colorScheme = p.isDark ? "dark" : "light";
}

// ─── Resolución: anfitrión > preferencia del sistema ────────────────────

/** Variables que un anfitrión puede definir (en el `<iframe>` o en
 * cualquier ancestro) para dictar los colores sin ambigüedad. */
const HOST_VARS = { bg: "--ariadne-bg", text: "--ariadne-text", accent: "--ariadne-accent", line: "--ariadne-line" } as const;

/** Nombres comunes de variable de acento en temas y frameworks, probados
 * en orden si el anfitrión no define `--ariadne-accent`. */
const ACCENT_GUESSES = ["--accent", "--color-accent", "--accent-color", "--primary", "--color-primary", "--brand", "--link", "--link-color"];

/** Igual para el texto. Se prueban antes que el `color` heredado porque
 * una variable no se anima: si el anfitrión hace transición de `color` al
 * cambiar de tema, el `color` heredado da un gris intermedio durante la
 * transición (y en una página cargada, con WebGL por ejemplo, la
 * transición puede tardar bastante más que su duración nominal), mientras
 * que la variable ya tiene el valor final. */
const TEXT_GUESSES = ["--text", "--color-text", "--text-color", "--fg", "--foreground", "--color-fg"];

/** Lee el tema del documento que contiene a este iframe. Solo funciona
 * con el mismo origen (GitHub Pages, un servidor local): desde `file://`
 * o desde otro dominio el navegador bloquea `frameElement` y se devuelve
 * `null`, y queda el camino de `postMessage` (ver `watchTheme`). */
export function readHostTheme(): BaseTheme | null {
  let frame: Element | null = null;
  try {
    if (window.parent === window) return null;
    frame = window.frameElement;
  } catch {
    return null;
  }
  if (!frame) return null;
  const hostWin = frame.ownerDocument.defaultView;
  if (!hostWin) return null;

  const frameStyle = hostWin.getComputedStyle(frame);
  const cssVar = (name: string) => frameStyle.getPropertyValue(name).trim();

  // Fondo: la variable explícita, o el primer ancestro con fondo opaco
  // (un panel de vidrio translúcido no cuenta: se sigue subiendo).
  let bg = normalizeColor(cssVar(HOST_VARS.bg))?.hex ?? null;
  for (let el: Element | null = frame; !bg && el; el = el.parentElement) {
    const c = normalizeColor(hostWin.getComputedStyle(el).backgroundColor);
    if (c && c.alpha >= 0.9) bg = c.hex;
  }
  if (!bg) {
    // Sin fondo en ningún ancestro el lienzo del navegador es blanco o
    // negro según el esquema que declare el anfitrión.
    const scheme = hostWin.getComputedStyle(frame.ownerDocument.documentElement).colorScheme;
    bg = scheme.includes("dark") && !scheme.includes("light") ? "#121212" : "#fbfbfd";
  }

  let text = normalizeColor(cssVar(HOST_VARS.text))?.hex;
  for (const name of TEXT_GUESSES) {
    if (text) break;
    const guess = normalizeColor(cssVar(name));
    // Una variable con ese nombre que no contrasta con el fondo no es el
    // color del texto (o es de otro componente): se ignora.
    if (guess && contrastRatio(guess.hex, bg) >= 4.5) text = guess.hex;
  }
  text ??= normalizeColor(frameStyle.color)?.hex;
  let accent = normalizeColor(cssVar(HOST_VARS.accent))?.hex;
  for (const name of ACCENT_GUESSES) {
    if (accent) break;
    accent = normalizeColor(cssVar(name))?.hex;
  }
  if (!accent) {
    const link = frame.ownerDocument.querySelector("a[href]");
    if (link) accent = normalizeColor(hostWin.getComputedStyle(link).color)?.hex;
  }
  const line = normalizeColor(cssVar(HOST_VARS.line))?.hex;
  const fallback = luminance(bg) < 0.18 ? PRESETS.dark : PRESETS.light;
  return { bg, text: text ?? fallback.text, accent: accent ?? fallback.accent, ...(line ? { line } : {}) };
}

function systemPreset(): BaseTheme {
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? PRESETS.light : PRESETS.dark;
}

/** Resuelve la paleta según `theme` (auto/dark/light) y los campos que el
 * usuario fijó a mano en conf.ariadne (`pinned`, que siempre ganan). */
export function resolvePalette(config: RenderConfig, hostOverride: BaseTheme | null): Palette {
  const pinned = config.pinned ?? { colors: {} };
  const mode = config.html.theme;
  let base: BaseTheme;
  if (mode === "dark" || mode === "light") base = { ...PRESETS[mode] };
  else base = { ...(hostOverride ?? readHostTheme() ?? systemPreset()) };
  if (pinned.background) base.bg = pinned.background;
  if (pinned.text_color) base.text = pinned.text_color;
  if (pinned.link_color) base.line = pinned.link_color;
  if (pinned.colors.default) base.accent = pinned.colors.default;
  return derivePalette(base, pinned.colors);
}

/** En modo auto, vuelve a resolver cuando cambia algo que pueda cambiar el
 * tema: la preferencia del sistema, un cambio de clase/atributo/estilo en
 * el `<html>` o `<body>` del anfitrión (su botón de tema claro/oscuro), o
 * un `postMessage({ type: "ariadne:theme", bg, text, accent, line })` del
 * padre, que es la vía para anfitriones de otro origen. */
export function watchTheme(config: RenderConfig, onChange: (p: Palette) => void): void {
  if (config.html.theme === "dark" || config.html.theme === "light") return;
  let hostOverride: BaseTheme | null = null;
  let lastKey = "";
  let timers: Array<ReturnType<typeof setTimeout>> = [];
  const apply = () => {
    const palette = resolvePalette(config, hostOverride);
    const key = JSON.stringify(palette);
    if (key === lastKey) return;
    lastKey = key;
    onChange(palette);
  };
  // Dos lecturas: una casi inmediata y otra cuando ya terminaron las
  // transiciones de color del anfitrión. Muchos sitios animan `color` y
  // `background` al cambiar de tema (Sulfur, 0.25 s): leer solo al
  // principio captura un gris intermedio, que puede no pasar el contraste
  // y hacer caer el texto al preset.
  const refresh = () => {
    timers.forEach(clearTimeout);
    timers = [setTimeout(apply, 60), setTimeout(apply, 700)];
  };
  lastKey = JSON.stringify(resolvePalette(config, null));

  window.matchMedia?.("(prefers-color-scheme: light)").addEventListener("change", refresh);

  try {
    const hostDoc = window.frameElement?.ownerDocument;
    if (hostDoc) {
      const observer = new MutationObserver(refresh);
      const opts = { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-mode", "data-color-scheme"] };
      observer.observe(hostDoc.documentElement, opts);
      if (hostDoc.body) observer.observe(hostDoc.body, opts);
      hostDoc.defaultView?.matchMedia("(prefers-color-scheme: light)").addEventListener("change", refresh);
      // Cuando termina una transición de color del anfitrión: la lectura
      // de los 700 ms puede llegar antes si la página va cargada.
      hostDoc.addEventListener("transitionend", (event: TransitionEvent) => {
        if (/color|background/.test(event.propertyName)) refresh();
      });
    }
  } catch {
    // otro origen: solo queda postMessage
  }

  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    const data = event.data as Record<string, unknown> | null;
    if (!data || data.type !== "ariadne:theme") return;
    const pick = (k: string) => (typeof data[k] === "string" ? normalizeColor(data[k] as string)?.hex : undefined);
    const bg = pick("bg");
    if (!bg) return;
    const fallback = luminance(bg) < 0.18 ? PRESETS.dark : PRESETS.light;
    const line = pick("line");
    hostOverride = { bg, text: pick("text") ?? fallback.text, accent: pick("accent") ?? fallback.accent, ...(line ? { line } : {}) };
    refresh();
  });
}
