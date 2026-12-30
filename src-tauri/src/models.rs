use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::crop::Crop;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Jpeg,
    Png,
    Webp,
    Avif,
}

impl ExportFormat {
    pub fn from_value(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "jpeg" | "jpg" => Some(Self::Jpeg),
            "png" => Some(Self::Png),
            "webp" => Some(Self::Webp),
            "avif" => Some(Self::Avif),
            _ => None,
        }
    }

    pub fn extension(&self) -> &'static str {
        match self {
            Self::Jpeg => "jpg",
            Self::Png => "png",
            Self::Webp => "webp",
            Self::Avif => "avif",
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            Self::Jpeg => "JPEG",
            Self::Png => "PNG",
            Self::Webp => "WEBP",
            Self::Avif => "AVIF",
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CollisionMode {
    #[default]
    Rename,
    Error,
    Overwrite,
}

/// One of the eight distinct results of successive quarter turns and flips.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Transform {
    #[default]
    Identity,
    Rotate90,
    Rotate180,
    Rotate270,
    FlipHorizontal,
    FlipVertical,
    Transpose,
    Transverse,
}

impl Transform {
    // Each orientation is a clockwise rotation, optionally followed by a horizontal flip.
    const ROTATIONS: [Self; 4] = [
        Self::Identity,
        Self::Rotate90,
        Self::Rotate180,
        Self::Rotate270,
    ];
    const REFLECTIONS: [Self; 4] = [
        Self::FlipHorizontal,
        Self::Transpose,
        Self::FlipVertical,
        Self::Transverse,
    ];

    fn parts(self) -> (usize, bool) {
        match self {
            Self::Identity => (0, false),
            Self::Rotate90 => (1, false),
            Self::Rotate180 => (2, false),
            Self::Rotate270 => (3, false),
            Self::FlipHorizontal => (0, true),
            Self::Transpose => (1, true),
            Self::FlipVertical => (2, true),
            Self::Transverse => (3, true),
        }
    }

    pub fn then(self, operation: Self) -> Self {
        let (turns, mirrored) = self.parts();
        let (more, flip) = operation.parts();
        // Moving a turn past a previous reflection reverses its direction.
        let total = (turns + if mirrored { 4 - more } else { more }) % 4;
        if mirrored ^ flip {
            Self::REFLECTIONS[total]
        } else {
            Self::ROTATIONS[total]
        }
    }

    pub fn swaps_axes(self) -> bool {
        self.parts().0 % 2 == 1
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Identity => "identity",
            Self::Rotate90 => "rotate90",
            Self::Rotate180 => "rotate180",
            Self::Rotate270 => "rotate270",
            Self::FlipHorizontal => "flipHorizontal",
            Self::FlipVertical => "flipVertical",
            Self::Transpose => "transpose",
            Self::Transverse => "transverse",
        }
    }

    pub fn from_value(value: &str) -> Option<Self> {
        Self::ROTATIONS
            .into_iter()
            .chain(Self::REFLECTIONS)
            .find(|transform| transform.as_str() == value)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct ResizeOptions {
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionImageInput {
    pub path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionRequest {
    pub images: Vec<ConversionImageInput>,
    pub format: ExportFormat,
    pub resize: ResizeOptions,
    #[serde(default)]
    pub transform: Transform,
    #[serde(default)]
    pub crop: Crop,
    pub quality: u8,
    pub filename_component: String,
    pub filename_mode: String,
    pub output_dir: String,
    #[serde(default)]
    pub collision_mode: CollisionMode,
}

/// Settings that determine the pixels presented to the encoder. Quality only
/// affects the encoding step and can change without rebuilding these pixels.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub(crate) struct ExportSettings {
    pub format: ExportFormat,
    pub resize: ResizeOptions,
    #[serde(default)]
    pub transform: Transform,
    #[serde(default)]
    pub crop: Crop,
}

impl From<&ConversionRequest> for ExportSettings {
    fn from(request: &ConversionRequest) -> Self {
        Self {
            format: request.format.clone(),
            resize: request.resize,
            transform: request.transform,
            crop: request.crop,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedImage {
    pub path: String,
    pub name: String,
    pub file_type: String,
    pub width: u32,
    pub height: u32,
    pub file_size: u64,
    pub preview_data_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RejectedImage {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeImagesResponse {
    pub loaded: Vec<LoadedImage>,
    pub rejected: Vec<RejectedImage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageMetadataResponse {
    pub general: GeneralImageMetadata,
    pub color: ColorImageMetadata,
    pub exif: MetadataGroup,
    pub iptc: MetadataGroup,
    pub xmp: MetadataGroup,
    pub privacy: PrivacyMetadata,
    pub content_credentials: ContentCredentialsMetadata,
    pub raw: Vec<MetadataEntry>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralImageMetadata {
    pub format: String,
    pub mime_type: String,
    pub bit_depth: Option<u8>,
    pub channels: Option<u8>,
    pub animated: Option<bool>,
    pub frame_count: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorImageMetadata {
    pub color_model: Option<String>,
    pub icc_profile_checked: bool,
    pub icc_profile_embedded: bool,
    pub icc_profile_name: Option<String>,
    pub alpha: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataGroup {
    pub status: MetadataGroupStatus,
    pub entries: Vec<MetadataEntry>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MetadataGroupStatus {
    Present,
    None,
    Unreadable,
    NotChecked,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataEntry {
    pub key: String,
    pub label: String,
    pub value: String,
    pub group: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyMetadata {
    pub gps: bool,
    pub serial_number: bool,
    pub device_model: bool,
    pub creator: bool,
    pub software: bool,
    pub timestamps: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentCredentialsMetadata {
    pub status: ContentCredentialsStatus,
    pub summary: String,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ContentCredentialsStatus {
    NotChecked,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionItemResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preset_name: Option<String>,
    pub input_path: String,
    pub original_name: String,
    pub success: bool,
    pub output_name: Option<String>,
    pub output_path: Option<String>,
    pub original_size: Option<u64>,
    pub converted_size: Option<u64>,
    pub delta_bytes: Option<i64>,
    pub percent_change: Option<f64>,
    pub converted_width: Option<u32>,
    pub converted_height: Option<u32>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionSummary {
    pub success_count: usize,
    pub failure_count: usize,
    pub total_original_size: u64,
    pub total_converted_size: u64,
    pub total_delta_bytes: i64,
    pub total_percent_change: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionResponse {
    pub results: Vec<ConversionItemResult>,
    pub summary: ConversionSummary,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavePresetRequest {
    pub id: Option<i64>,
    pub name: String,
    pub format: String,
    pub resize_mode: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    #[serde(default)]
    pub transform: Transform,
    #[serde(default)]
    pub crop: Crop,
    pub quality: u8,
    pub filename_component: String,
    pub filename_mode: String,
    pub output_directory: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionPreset {
    pub id: i64,
    pub name: String,
    pub format: String,
    pub resize_mode: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub transform: Transform,
    pub crop: Crop,
    pub quality: u8,
    pub filename_component: String,
    pub filename_mode: String,
    pub output_directory: String,
    pub created_at: String,
    pub updated_at: String,
}

impl ConversionRequest {
    pub fn from_preset(
        preset: &ConversionPreset,
        images: Vec<ConversionImageInput>,
        collision_mode: CollisionMode,
    ) -> Result<Self, String> {
        let format = ExportFormat::from_value(&preset.format)
            .ok_or_else(|| format!("Unsupported preset format: {}", preset.format))?;
        let resize = match preset.resize_mode.as_str() {
            "width" => ResizeOptions {
                width: preset.width,
                height: None,
            },
            "height" => ResizeOptions {
                width: None,
                height: preset.height,
            },
            "none" => ResizeOptions {
                width: None,
                height: None,
            },
            mode => return Err(format!("Unsupported preset resize mode: {mode}")),
        };
        Ok(ConversionRequest {
            images,
            format,
            resize,
            transform: preset.transform,
            crop: preset.crop,
            quality: preset.quality,
            filename_component: preset.filename_component.clone(),
            filename_mode: preset.filename_mode.clone(),
            output_dir: preset.output_directory.clone(),
            collision_mode,
        })
    }
}

pub(crate) fn sanitize_component(value: &str) -> String {
    let trimmed = value.trim();
    let mut sanitized = String::with_capacity(trimmed.len());

    for character in trimmed.chars() {
        if character.is_ascii_control()
            || matches!(
                character,
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
            )
        {
            sanitized.push('_');
        } else {
            sanitized.push(character);
        }
    }

    sanitized.trim_matches(['.', ' ']).to_string()
}

pub fn validate_multiple_preset_markers(presets: &[ConversionPreset]) -> Result<(), String> {
    let mut markers = HashSet::new();

    for preset in presets {
        let component = sanitize_component(&preset.filename_component);
        if component.is_empty() {
            return Err(format!(
                "Preset collision risk: '{}' has no prefix or postfix.",
                preset.name
            ));
        }

        let marker = format!("{}:{component}", preset.filename_mode);
        if !markers.insert(marker) {
            return Err(
                "Preset collision risk: multiple presets use the same prefix/postfix.".into(),
            );
        }
    }

    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MagicDirectory {
    pub id: i64,
    pub name: String,
    pub path: String,
    pub formats: Vec<String>,
    pub preset_ids: Vec<i64>,
    pub enabled: bool,
    #[serde(default)]
    pub overwrite: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveMagicDirectoryRequest {
    pub id: Option<i64>,
    pub name: String,
    pub path: String,
    pub formats: Vec<String>,
    pub preset_ids: Vec<i64>,
    pub enabled: bool,
    #[serde(default)]
    pub overwrite: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MagicDirectoryEvent {
    pub kind: String,
    pub message: String,
    pub path: Option<String>,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionStatistics {
    pub amount: i64,
    pub cli_uses: i64,
    pub ui_uses: i64,
    pub watched_folder_conversions: i64,
    pub webp: i64,
    pub avif: i64,
    pub jpeg: i64,
    pub png: i64,
    pub input_bytes: i64,
    pub output_bytes: i64,
    pub processing_time_ms: i64,
    pub saved_bytes: i64,
    pub created_at: String,
    pub last_conversion_at: String,
}
