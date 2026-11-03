use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(default)]
pub struct AriadneConfig {
    pub project: ProjectConfig,
    pub output: OutputConfig,
    pub filters: FilterConfig,
    pub ignore: IgnoreConfig,
    pub languages: LanguagesConfig,
    pub docs: DocsConfig,
}

impl Default for AriadneConfig {
    fn default() -> Self {
        Self {
            project: ProjectConfig::default(),
            output: OutputConfig::default(),
            filters: FilterConfig::default(),
            ignore: IgnoreConfig::default(),
            languages: LanguagesConfig::default(),
            docs: DocsConfig::default(),
        }
    }
}

impl AriadneConfig {
    /// Carga `conf.ariadne`. Si `path` viene dado (ej. `--config`), es un error
    /// si no existe. Si no viene, se busca `conf.ariadne` en el cwd y, de no
    /// existir, se usan los defaults del programa sin fallar.
    pub fn load(path: Option<&Path>) -> Result<Self> {
        let resolved = match path {
            Some(p) => Some(p.to_path_buf()),
            None => {
                let default_path = PathBuf::from("conf.ariadne");
                default_path.exists().then_some(default_path)
            }
        };

        match resolved {
            Some(p) => {
                let text = std::fs::read_to_string(&p)
                    .with_context(|| format!("no se pudo leer el archivo de configuración: {}", p.display()))?;
                toml::from_str(&text)
                    .with_context(|| format!("conf.ariadne inválido en: {}", p.display()))
            }
            None => Ok(Self::default()),
        }
    }
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(default)]
pub struct ProjectConfig {
    pub name: String,
    pub path: String,
    pub description: String,
}

impl Default for ProjectConfig {
    fn default() -> Self {
        Self {
            name: String::new(),
            path: ".".to_string(),
            description: String::new(),
        }
    }
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(default)]
pub struct OutputConfig {
    pub formats: Vec<String>,
    pub dir: String,
    pub html: HtmlConfig,
    pub pandoc: PandocConfig,
}

impl Default for OutputConfig {
    fn default() -> Self {
        Self {
            formats: vec!["html".to_string()],
            dir: "./docs".to_string(),
            html: HtmlConfig::default(),
            pandoc: PandocConfig::default(),
        }
    }
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(default)]
pub struct HtmlConfig {
    pub theme: String,
    pub background: String,
    pub link_color: String,
    pub text_color: String,
    pub colors: ColorsConfig,
    pub icons: IconsConfig,
}

impl Default for HtmlConfig {
    /// `theme = "auto"`: el cliente toma los colores del documento que lo
    /// embebe (o la preferencia claro/oscuro del sistema si va suelto). Los
    /// colores de abajo son el preset oscuro y sirven de referencia para
    /// saber qué campos personalizó el usuario (ver `pinned`).
    fn default() -> Self {
        Self {
            theme: "auto".to_string(),
            background: "#1e1e2e".to_string(),
            link_color: "#585b70".to_string(),
            text_color: "#cdd6f4".to_string(),
            colors: ColorsConfig::default(),
            icons: IconsConfig::default(),
        }
    }
}

impl HtmlConfig {
    /// Preset claro, elegido explícitamente vía `--theme light` en la CLI.
    /// `conf.ariadne` sigue siendo la vía directa para personalizar campos
    /// individuales sin pasar por un preset.
    pub fn light_preset() -> Self {
        Self {
            theme: "light".to_string(),
            background: "#f5f5f7".to_string(),
            link_color: "#c7c7cc".to_string(),
            text_color: "#1c1c1e".to_string(),
            colors: ColorsConfig {
                default: "#007aff".to_string(),
                directory: "#ff9500".to_string(),
                file: "#007aff".to_string(),
                class: "#34c759".to_string(),
                object: "#30b0c7".to_string(),
                attribute: "#ff2d92".to_string(),
                method: "#5ac8fa".to_string(),
                library: "#2f9e44".to_string(),
                import: "#8e8e93".to_string(),
                test: "#ff3b30".to_string(),
                config: "#a2845e".to_string(),
                docs: "#5856d6".to_string(),
                styles: "#00c7be".to_string(),
                markup: "#af52de".to_string(),
                script: "#ffcc00".to_string(),
            },
            icons: IconsConfig::default(),
        }
    }

    /// Si `theme` pide un preset conocido (ej. "light" en conf.ariadne),
    /// aplica sus colores solo en los campos que sigan en el valor default
    /// oscuro — así no pisa personalizaciones explícitas que el usuario haya
    /// puesto junto a `theme` en el mismo archivo. Sin esto, escribir
    /// `theme = "light"` sin tocar el resto de campos no cambiaba nada,
    /// porque `#[serde(default)]` ya los había llenado con los valores
    /// oscuros antes de que este método corriera.
    /// Campos que el usuario personalizó: los que no coinciden con ninguno
    /// de los dos presets. Solo esos viajan al cliente como fijos; el resto
    /// se deriva en vivo del tema resuelto, así un conf.ariadne viejo que
    /// copió los valores por defecto no congela la paleta.
    pub fn pinned(&self) -> PinnedColors {
        let dark = Self::default();
        let light = Self::light_preset();
        let custom = |value: &str, a: &str, b: &str| -> Option<String> {
            let v = value.trim().to_ascii_lowercase();
            (v != a.to_ascii_lowercase() && v != b.to_ascii_lowercase()).then(|| value.trim().to_string())
        };
        let as_map = |c: &ColorsConfig| -> BTreeMap<String, String> {
            match serde_json::to_value(c) {
                Ok(serde_json::Value::Object(m)) => m
                    .into_iter()
                    .filter_map(|(k, v)| v.as_str().map(|s| (k, s.to_string())))
                    .collect(),
                _ => BTreeMap::new(),
            }
        };
        let (mine, dark_c, light_c) = (as_map(&self.colors), as_map(&dark.colors), as_map(&light.colors));
        let colors = mine
            .into_iter()
            .filter_map(|(k, v)| {
                let a = dark_c.get(&k).map(String::as_str).unwrap_or("");
                let b = light_c.get(&k).map(String::as_str).unwrap_or("");
                custom(&v, a, b).map(|v| (k, v))
            })
            .collect();
        PinnedColors {
            background: custom(&self.background, &dark.background, &light.background),
            text_color: custom(&self.text_color, &dark.text_color, &light.text_color),
            link_color: custom(&self.link_color, &dark.link_color, &light.link_color),
            colors,
        }
    }

    pub fn apply_theme_preset(&mut self) {
        let dark = Self::default();
        let preset = match self.theme.as_str() {
            "light" => Self::light_preset(),
            _ => return,
        };
        if self.background == dark.background {
            self.background = preset.background;
        }
        if self.link_color == dark.link_color {
            self.link_color = preset.link_color;
        }
        if self.text_color == dark.text_color {
            self.text_color = preset.text_color;
        }
        if self.colors.default == dark.colors.default {
            self.colors = preset.colors;
        }
    }
}

/// Ver `HtmlConfig::pinned`. Espejo de `PinnedColors` en
/// `client/src/types.ts`.
#[derive(Debug, Serialize, Clone, Default)]
pub struct PinnedColors {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_color: Option<String>,
    pub colors: BTreeMap<String, String>,
}

/// Colores por `NodeType` (default/directory/file/...) y por `category` de
/// archivo (test/config/docs/styles/markup/script). `category` existe
/// porque el ícono de cada archivo ya identifica el lenguaje — el color
/// debería aportar algo que el ícono no dice (¿es un test? ¿config?),
/// en vez de repetir la misma información.
#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(default)]
pub struct ColorsConfig {
    pub default: String,
    pub directory: String,
    pub file: String,
    pub class: String,
    pub object: String,
    pub attribute: String,
    pub method: String,
    pub library: String,
    pub import: String,
    // Por categoría de archivo (ver NodeMetadata::category):
    pub test: String,
    pub config: String,
    pub docs: String,
    pub styles: String,
    pub markup: String,
    pub script: String,
}

impl Default for ColorsConfig {
    fn default() -> Self {
        Self {
            default: "#89b4fa".to_string(),
            directory: "#f9e2af".to_string(),
            file: "#89b4fa".to_string(),
            class: "#a6e3a1".to_string(),
            object: "#94e2d5".to_string(),
            attribute: "#f5c2e7".to_string(),
            method: "#89dceb".to_string(),
            library: "#40c057".to_string(),
            import: "#f5e0dc".to_string(),
            test: "#f38ba8".to_string(),
            config: "#a6adc8".to_string(),
            docs: "#cba6f7".to_string(),
            styles: "#f2cdcd".to_string(),
            markup: "#eba0ac".to_string(),
            script: "#fab387".to_string(),
        }
    }
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(default)]
pub struct IconsConfig {
    pub enabled: bool,
    pub set: String,
}

impl Default for IconsConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            set: "devicon".to_string(),
        }
    }
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(default)]
pub struct PandocConfig {
    pub binary: String,
    pub pdf_engine: String,
}

impl Default for PandocConfig {
    fn default() -> Self {
        Self {
            binary: "pandoc".to_string(),
            pdf_engine: "pdflatex".to_string(),
        }
    }
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
#[serde(default)]
pub struct FilterConfig {
    pub max_depth: Option<u32>,
    pub hide_generated: bool,
    pub hide_extensions: Vec<String>,
    pub hide_paths: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
#[serde(default)]
pub struct IgnoreConfig {
    pub extra: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(default)]
pub struct LanguagesConfig {
    pub detect: String,
}

impl Default for LanguagesConfig {
    fn default() -> Self {
        Self {
            detect: "auto".to_string(),
        }
    }
}

/// Mapeo explícito de páginas de documentación a nodos del grafo — ver
/// `render::docs::build_doc_pages`. A propósito NO hay auto-descubrimiento
/// por convención de carpetas/nombres: el usuario decide qué nodo se
/// conecta a qué URL, uno por uno. Ariadne no renderiza ni embebe nada de
/// esa documentación — el nodo se marca con una estrella y el panel de
/// selección ofrece un link directo a `url`.
#[derive(Debug, Deserialize, Serialize, Clone, Default)]
#[serde(default)]
pub struct DocsConfig {
    pub pages: Vec<DocPageConfig>,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
#[serde(default)]
pub struct DocPageConfig {
    /// Debe matchear el `id` (ruta relativa) de un nodo del grafo.
    pub node: String,
    /// URL o ruta a la que "Ir a documentación" redirige — relativa (a la
    /// carpeta de salida del HTML) o absoluta, lo que tenga sentido para
    /// dónde vive esa documentación.
    pub url: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_are_not_pinned() {
        for cfg in [HtmlConfig::default(), HtmlConfig::light_preset()] {
            let pinned = cfg.pinned();
            assert!(pinned.background.is_none() && pinned.text_color.is_none() && pinned.link_color.is_none());
            assert!(pinned.colors.is_empty());
        }
    }

    #[test]
    fn custom_fields_are_pinned() {
        let mut cfg = HtmlConfig::default();
        cfg.background = "#080808".to_string();
        cfg.colors.test = "#FFD4AA".to_string();
        cfg.colors.file = "#89B4FA".to_string(); // mismo que el preset, distinto en mayúsculas
        let pinned = cfg.pinned();
        assert_eq!(pinned.background.as_deref(), Some("#080808"));
        assert_eq!(pinned.colors.get("test").map(String::as_str), Some("#FFD4AA"));
        assert!(!pinned.colors.contains_key("file"));
    }
}
