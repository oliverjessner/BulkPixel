//! A single in-memory export preview. No output path, statistics or watched-folder hooks.
use std::{
    borrow::Cow,
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};

use image::{DynamicImage, GenericImageView, RgbaImage};
use serde::{Deserialize, Serialize};
use ssim_blood::{Image, Prepared};
use tauri::{async_runtime::spawn_blocking, ipc::Response, State};

use crate::{
    image_pipeline::{
        over_white, prepare_export, validate_export, validate_input_extension, AppError,
        PreparedExport, RenderTarget,
    },
    models::ExportSettings,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompareRequest {
    path: PathBuf,
    #[serde(flatten)]
    settings: ExportSettings,
    quality: u8,
    known_reference_id: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    width: u32,
    height: u32,
    input_bytes: u64,
    output_bytes: usize,
    ssim: Option<f64>,
    ssim_error: Option<&'static str>,
    reference_id: u64,
    has_reference: bool,
}

#[derive(PartialEq)]
struct Source {
    size: u64,
    modified: SystemTime,
    // Also detect file replacement and edits with a preserved modification time.
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

impl Source {
    fn read(path: &Path) -> Result<Self, AppError> {
        let metadata = fs::metadata(path)?;
        if !metadata.is_file() {
            return Err(AppError::Validation("Choose a regular image file.".into()));
        }
        Ok(Self {
            size: metadata.len(),
            modified: metadata.modified()?,
            #[cfg(unix)]
            identity: {
                use std::os::unix::fs::MetadataExt;
                (
                    metadata.dev(),
                    metadata.ino(),
                    metadata.ctime(),
                    metadata.ctime_nsec(),
                )
            },
        })
    }
}

#[derive(PartialEq)]
struct Key {
    path: PathBuf,
    source: Source,
    settings: ExportSettings,
}

type SvgResources = HashMap<PathBuf, Option<Source>>;

fn resources_unchanged(resources: &SvgResources) -> bool {
    resources
        .iter()
        .all(|(path, original)| Source::read(path).ok() == *original)
}

struct Frame {
    key: Key,
    resources: SvgResources,
    export: PreparedExport,
    reference: Result<Prepared, ssim_blood::Error>,
}

#[derive(Default)]
struct Cache {
    frame: Option<Frame>,
    id: u64,
    #[cfg(test)]
    preparations: usize,
}

impl Cache {
    fn render(&mut self, request: CompareRequest) -> Result<Vec<u8>, AppError> {
        // Return a frame to the cache only after a successful preview. A missing
        // or broken source must not leave the previous image pinned in memory.
        let cached = self.frame.take();
        validate_export(&request.settings, request.quality)?;
        validate_input_extension(&request.path)?;
        let key = Key {
            source: Source::read(&request.path)?,
            path: request.path,
            settings: request.settings,
        };
        let (export, reference, resources) = match cached
            .filter(|frame| frame.key == key && resources_unchanged(&frame.resources))
        {
            Some(frame) => (frame.export, Some(frame.reference), frame.resources),
            None => {
                // usvg's resolver callback is shared. Only collect metadata while
                // parsing, then retain a plain snapshot alongside the pixels.
                let resources = Mutex::new(SvgResources::new());
                let export = prepare_export(
                    &key.path,
                    &key.settings,
                    RenderTarget::Compare,
                    Some(&|path| {
                        resources
                            .lock()
                            .unwrap()
                            .entry(path)
                            .or_insert_with_key(|path| Source::read(path).ok());
                    }),
                )?;
                self.id += 1;
                (export, None, resources.into_inner().unwrap())
            }
        };
        let bytes = export.encode_image(request.quality)?;
        let output_bytes = bytes.len();
        let after = image::load_from_memory(&bytes)?.into_rgba8();
        drop(bytes);
        let original = export.image();
        let (width, height) = original.dimensions();
        if after.dimensions() != (width, height) {
            return Err(AppError::Validation(
                "The export dimensions changed during encoding.".into(),
            ));
        }
        if Source::read(&key.path)? != key.source || !resources_unchanged(&resources) {
            return Err(AppError::Validation(
                "The source changed during preview. Try again.".into(),
            ));
        }

        let (mut reference, before) = match reference {
            // A discarded IPC response may mean the client has a different frame.
            Some(reference) => (
                reference,
                (request.known_reference_id != Some(self.id)).then(|| rgba8(original)),
            ),
            None => {
                let pixels = rgba8(original);
                #[cfg(test)]
                {
                    self.preparations += 1;
                }
                (with_white_matte(&pixels, ssim_blood::prepare), Some(pixels))
            }
        };
        let result = match &mut reference {
            Ok(reference) => with_white_matte(&after, |image| reference.compare(image)),
            Err(error) => Err(*error),
        };
        let header = Header {
            width,
            height,
            input_bytes: key.source.size,
            output_bytes,
            ssim: result.ok(),
            ssim_error: result.err().map(|error| match error {
                ssim_blood::Error::Dimensions => "dimensions",
                _ => "unavailable",
            }),
            reference_id: self.id,
            has_reference: before.is_some(),
        };
        let response = pack(header, before.as_deref(), &after)?;
        self.frame = Some(Frame {
            key,
            resources,
            export,
            reference,
        });
        Ok(response)
    }
}

fn rgba8(image: &DynamicImage) -> Cow<'_, RgbaImage> {
    match image.as_rgba8() {
        Some(pixels) => Cow::Borrowed(pixels),
        None => Cow::Owned(image.to_rgba8()),
    }
}

// Blood ignores alpha. Composite only the metric inputs and avoid allocating
// another plane for opaque images. The display and encoder retain transparency.
fn with_white_matte<T>(pixels: &RgbaImage, evaluate: impl FnOnce(Image<'_>) -> T) -> T {
    let mut rgba = Cow::Borrowed(pixels);
    if pixels.pixels().any(|pixel| pixel[3] != 255) {
        for pixel in rgba.to_mut().pixels_mut() {
            if pixel[3] != 255 {
                let [r, g, b] = over_white(pixel.0);
                pixel.0 = [r, g, b, 255];
            }
        }
    }
    evaluate(Image {
        data: rgba.as_raw(),
        width: pixels.width(),
        height: pixels.height(),
    })
}

/// A little-endian u32 JSON length, UTF-8 header, optional Before, then After.
/// Each plane is tightly packed RGBA8 at the actual export resolution.
fn pack(
    header: Header,
    before: Option<&RgbaImage>,
    after: &RgbaImage,
) -> Result<Vec<u8>, AppError> {
    let json =
        serde_json::to_vec(&header).map_err(|error| AppError::Validation(error.to_string()))?;
    let mut response = Vec::new();
    response
        .try_reserve_exact(4 + json.len() + before.map_or(0, |p| p.len()) + after.len())
        .map_err(|_| AppError::Validation("Not enough memory to display this preview.".into()))?;
    response.extend_from_slice(&(json.len() as u32).to_le_bytes());
    response.extend_from_slice(&json);
    if let Some(before) = before {
        response.extend_from_slice(before.as_raw());
    }
    response.extend_from_slice(after.as_raw());
    Ok(response)
}

#[derive(Clone, Default)]
pub(crate) struct CompareState(Arc<Mutex<Cache>>);

impl CompareState {
    // Applying a draft must still refer to the file the user actually saw.
    // Check metadata only, without encoding the image a second time.
    fn is_current(&self, reference_id: u64) -> bool {
        self.0.lock().is_ok_and(|cache| {
            cache.id == reference_id
                && cache.frame.as_ref().is_some_and(|frame| {
                    Source::read(&frame.key.path).is_ok_and(|source| source == frame.key.source)
                        && resources_unchanged(&frame.resources)
                })
        })
    }

    pub(crate) fn preview(&self, request: CompareRequest) -> Result<Vec<u8>, String> {
        self.0
            .lock()
            .map_err(|_| "Preview state unavailable.")?
            .render(request)
            .map_err(|error| error.to_string())
    }

    pub(crate) fn clear(&self) {
        if let Ok(mut cache) = self.0.lock() {
            cache.frame = None;
        }
    }

    #[cfg(test)]
    pub(crate) fn preparations(&self) -> usize {
        self.0.lock().unwrap().preparations
    }
}

#[tauri::command]
pub(crate) async fn compare_preview(
    state: State<'_, CompareState>,
    request: CompareRequest,
) -> Result<Response, String> {
    let state = state.inner().clone();
    spawn_blocking(move || state.preview(request).map(Response::new))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn compare_preview_current(
    state: State<'_, CompareState>,
    reference_id: u64,
) -> Result<bool, String> {
    let state = state.inner().clone();
    spawn_blocking(move || state.is_current(reference_id))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn clear_compare_preview(state: State<'_, CompareState>) -> Result<(), String> {
    let state = state.inner().clone();
    spawn_blocking(move || state.clear())
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
#[path = "compare/tests.rs"]
mod tests;
