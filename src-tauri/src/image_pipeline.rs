use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{BufReader, Write},
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Instant,
};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use image::{
    codecs::{jpeg::JpegEncoder, png::PngEncoder},
    metadata::Orientation,
    ColorType, DynamicImage, GenericImageView, ImageBuffer, ImageDecoder, ImageEncoder, Rgb,
    RgbImage, RgbaImage,
};
use jxl_oxide::integration::JxlDecoder;
use resvg::{tiny_skia, usvg};
use thiserror::Error;

use crate::crop::{Crop, CropRect};
use crate::models::{
    sanitize_component, validate_multiple_preset_markers, CollisionMode, ConversionImageInput,
    ConversionItemResult, ConversionPreset, ConversionRequest, ConversionResponse,
    ConversionSummary, ExportFormat, ExportSettings, LoadedImage, ProbeImagesResponse,
    RejectedImage, Transform,
};

pub(crate) const SUPPORTED_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "avif", "svg", "heic", "heif", "tif", "tiff", "gif", "jxl",
    "jp2", "ico",
];
const THUMBNAIL_WIDTH: u32 = 220;
const THUMBNAIL_HEIGHT: u32 = 140;
const MAX_RESIZE_DIMENSION: u32 = 9999;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("{0}")]
    Validation(String),
    #[error("File system error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Image processing error: {0}")]
    Image(#[from] image::ImageError),
    #[error("SVG processing error: {0}")]
    Svg(String),
}

pub fn default_output_directory() -> String {
    dirs::download_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
        .to_string_lossy()
        .to_string()
}

pub fn probe_images(paths: Vec<String>) -> Result<ProbeImagesResponse, AppError> {
    let mut loaded = Vec::new();
    let mut rejected = Vec::new();

    for raw_path in paths {
        let path = PathBuf::from(&raw_path);

        match load_single_image(&path) {
            Ok(image) => loaded.push(image),
            Err(error) => rejected.push(RejectedImage {
                path: raw_path,
                reason: error.to_string(),
            }),
        }
    }

    Ok(ProbeImagesResponse { loaded, rejected })
}

pub fn convert_images(request: ConversionRequest) -> Result<ConversionResponse, AppError> {
    validate_request(&request)?;
    fs::create_dir_all(&request.output_dir)?;
    Ok(convert_validated(&request, None, &mut || {}))
}

// Validate the whole plan before creating any folders or files. Each request
// starts with the same originals, even when output formats or sizes differ.
pub fn preset_requests(
    images: &[ConversionImageInput],
    presets: &[ConversionPreset],
    collision_mode: CollisionMode,
) -> Result<Vec<ConversionRequest>, String> {
    if presets.is_empty() {
        return Err("Preset not found.".into());
    }
    if presets.len() > 1 {
        validate_multiple_preset_markers(presets)?;
    }
    let mut targets = HashMap::new();
    let mut requests = Vec::with_capacity(presets.len());
    for (index, preset) in presets.iter().enumerate() {
        let request =
            ConversionRequest::from_preset(preset, images.to_vec(), collision_mode.clone())?;
        validate_request(&request).map_err(|error| error.to_string())?;
        if presets.len() > 1 {
            let folder = Path::new(&request.output_dir);
            let folder = folder.canonicalize().unwrap_or_else(|_| folder.to_owned());
            for image in images {
                let base = output_base_name(
                    &request.filename_component,
                    &request.filename_mode,
                    Path::new(&image.path),
                );
                let target = folder.join(format!("{base}.{}", request.format.extension()));
                // Within one preset, keep the desktop's normal numeric suffixes.
                if let Some(previous) =
                    targets.insert(target.to_string_lossy().to_lowercase(), index)
                {
                    if previous != index || matches!(collision_mode, CollisionMode::Error) {
                        return Err(format!(
                            "Output file would be written more than once: {}",
                            target.display()
                        ));
                    }
                }
            }
        }
        requests.push(request);
    }
    Ok(requests)
}

pub fn convert_presets(
    images: &[ConversionImageInput],
    presets: &[ConversionPreset],
    mut progress: impl FnMut(usize),
    mut record: impl FnMut(&ExportFormat, &ConversionSummary, u128),
) -> Result<ConversionResponse, String> {
    let requests = preset_requests(images, presets, CollisionMode::Rename)?;
    let mut results = Vec::with_capacity(images.len() * presets.len());
    let mut completed = 0;
    for (request, preset) in requests.iter().zip(presets) {
        let start = Instant::now();
        // An unavailable folder fails this preset's outputs only.
        let folder_error = fs::create_dir_all(&request.output_dir)
            .err()
            .map(AppError::Io);
        let response = convert_validated(request, folder_error, &mut || {
            completed += 1;
            progress(completed);
        });
        record(
            &request.format,
            &response.summary,
            start.elapsed().as_millis(),
        );
        results.extend(response.results.into_iter().map(|mut result| {
            result.preset_name = Some(preset.name.clone());
            result
        }));
    }
    Ok(summarize(results))
}

fn convert_validated(
    request: &ConversionRequest,
    folder_error: Option<AppError>,
    progress: &mut impl FnMut(),
) -> ConversionResponse {
    let mut reserved_names = HashSet::new();
    // Protect the whole batch, including sources that have not yet been decoded.
    let protected = matches!(request.collision_mode, CollisionMode::Overwrite).then(|| {
        request
            .images
            .iter()
            .filter_map(|input| {
                let path = Path::new(&input.path);
                file_id(path, fs::metadata(path).ok()?).ok()
            })
            .collect()
    });
    let mut results = Vec::with_capacity(request.images.len());
    for input in &request.images {
        let input_path = Path::new(&input.path);
        let result = match &folder_error {
            Some(error) => Err(error.to_string()),
            None => convert_single_image(
                input_path,
                Path::new(&request.output_dir),
                request,
                &mut reserved_names,
                protected.as_ref(),
            )
            .map_err(|error| error.to_string()),
        };
        results.push(result.unwrap_or_else(|message| {
            ConversionItemResult {
                preset_name: None,
                input_path: input.path.clone(),
                original_name: input_path
                    .file_name()
                    .map(|name| name.to_string_lossy().to_string())
                    .unwrap_or_else(|| input.path.clone()),
                success: false,
                output_name: None,
                output_path: None,
                original_size: None,
                converted_size: None,
                delta_bytes: None,
                percent_change: None,
                converted_width: None,
                converted_height: None,
                message,
            }
        }));
        progress();
    }
    summarize(results)
}

fn summarize(results: Vec<ConversionItemResult>) -> ConversionResponse {
    let mut total_original_size = 0_u64;
    let mut total_converted_size = 0_u64;
    let mut success_count = 0;
    for result in results.iter().filter(|result| result.success) {
        success_count += 1;
        total_original_size += result.original_size.unwrap_or_default();
        total_converted_size += result.converted_size.unwrap_or_default();
    }
    let total_delta_bytes = total_original_size as i64 - total_converted_size as i64;
    let total_percent_change = if total_original_size == 0 {
        0.0
    } else {
        (total_delta_bytes as f64 / total_original_size as f64) * 100.0
    };
    ConversionResponse {
        summary: ConversionSummary {
            success_count,
            failure_count: results.len() - success_count,
            total_original_size,
            total_converted_size,
            total_delta_bytes,
            total_percent_change,
        },
        results,
    }
}

fn validate_request(request: &ConversionRequest) -> Result<(), AppError> {
    if request.images.is_empty() {
        return Err(AppError::Validation(
            "Add at least one image before converting.".into(),
        ));
    }

    if request.output_dir.trim().is_empty() {
        return Err(AppError::Validation(
            "Choose an output folder before converting.".into(),
        ));
    }

    validate_export(&ExportSettings::from(request), request.quality)
}

pub(crate) fn validate_export(request: &ExportSettings, quality: u8) -> Result<(), AppError> {
    match (request.resize.width, request.resize.height) {
        (Some(width), _) if !is_valid_resize_dimension(width) => {
            return Err(AppError::Validation(
                "Width must be between 1 and 9999.".into(),
            ));
        }
        (_, Some(height)) if !is_valid_resize_dimension(height) => {
            return Err(AppError::Validation(
                "Height must be between 1 and 9999.".into(),
            ));
        }
        (Some(_), Some(_)) => {
            return Err(AppError::Validation(
                "Enter either width or height, not both.".into(),
            ));
        }
        _ => {}
    }

    if !(1..=100).contains(&quality) {
        return Err(AppError::Validation(
            "Quality must be between 1 and 100.".into(),
        ));
    }

    request.crop.validate().map_err(AppError::Validation)
}

fn is_valid_resize_dimension(value: u32) -> bool {
    (1..=MAX_RESIZE_DIMENSION).contains(&value)
}

fn preview_image(
    path: &Path,
    max_width: u32,
    max_height: u32,
) -> Result<(u32, u32, String), AppError> {
    let (width, height, preview) = if is_svg(path) {
        let tree = load_svg_tree(path, None)?;
        let (width, height) = svg_dimensions(&tree);
        let (preview_width, preview_height) = fit_dimensions(width, height, max_width, max_height);
        let preview = rasterize_svg(&tree, preview_width, preview_height)?;
        (width, height, preview)
    } else {
        let image = load_raster_image(path, RenderTarget::File)?;
        let (width, height) = image.dimensions();
        let preview = if width > max_width || height > max_height {
            image.thumbnail(max_width, max_height)
        } else {
            image
        };
        (width, height, preview)
    };
    Ok((width, height, build_preview_data_url(preview)?))
}

pub fn crop_preview(path: &Path) -> Result<String, AppError> {
    validate_input_extension(path)?;
    let (_, _, url) = preview_image(path, 1400, 1000)?;
    Ok(url)
}

fn load_single_image(path: &Path) -> Result<LoadedImage, AppError> {
    validate_input_extension(path)?;
    let metadata = fs::metadata(path)?;
    let (width, height, preview_data_url) = preview_image(path, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT)?;

    Ok(LoadedImage {
        path: path.to_string_lossy().to_string(),
        name: path
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string_lossy().to_string()),
        file_type: format_label_from_extension(path),
        width,
        height,
        file_size: metadata.len(),
        preview_data_url,
    })
}

fn convert_single_image(
    input_path: &Path,
    output_dir: &Path,
    request: &ConversionRequest,
    reserved_names: &mut HashSet<PathBuf>,
    protected: Option<&HashSet<FileId>>,
) -> Result<ConversionItemResult, AppError> {
    validate_input_extension(input_path)?;

    let metadata = fs::metadata(input_path)?;
    let original_size = metadata.len();
    let original_name = input_path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| input_path.to_string_lossy().to_string());

    let prepared = prepare_export(
        input_path,
        &ExportSettings::from(request),
        RenderTarget::File,
        None,
    )?;
    let (converted_width, converted_height) = prepared.image().dimensions();
    let bytes = prepared.encode_image(request.quality)?;
    let output_path = next_available_output_path(
        output_dir,
        &request.filename_component,
        &request.filename_mode,
        input_path,
        request.format.extension(),
        &request.collision_mode,
        reserved_names,
    )?;

    write_output(&output_path, &bytes, protected)?;

    let converted_size = bytes.len() as u64;
    let delta_bytes = original_size as i64 - converted_size as i64;
    let percent_change = if original_size == 0 {
        0.0
    } else {
        (delta_bytes as f64 / original_size as f64) * 100.0
    };
    let message = build_result_message(delta_bytes, percent_change);

    Ok(ConversionItemResult {
        preset_name: None,
        input_path: input_path.to_string_lossy().to_string(),
        original_name,
        success: true,
        output_name: output_path
            .file_name()
            .map(|name| name.to_string_lossy().to_string()),
        output_path: Some(output_path.to_string_lossy().to_string()),
        original_size: Some(original_size),
        converted_size: Some(converted_size),
        delta_bytes: Some(delta_bytes),
        percent_change: Some(percent_change),
        converted_width: Some(converted_width),
        converted_height: Some(converted_height),
        message,
    })
}

#[cfg(unix)]
type FileId = (u64, u64);
#[cfg(not(unix))]
type FileId = PathBuf;

fn file_id(_path: &Path, _metadata: fs::Metadata) -> std::io::Result<FileId> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok((_metadata.dev(), _metadata.ino()))
    }
    #[cfg(not(unix))]
    _path.canonicalize()
}

fn write_output(
    path: &Path,
    bytes: &[u8],
    protected: Option<&HashSet<FileId>>,
) -> Result<(), AppError> {
    let mut output = if let Some(inputs) = protected {
        // Check the open file before truncating so symlinks, hard links and
        // differently cased aliases cannot redirect an overwrite to an input.
        let file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        if inputs.contains(&file_id(path, file.metadata()?)?) {
            return Err(AppError::Validation(format!(
                "Cannot overwrite an input image: {}",
                path.display()
            )));
        }
        file.set_len(0)?;
        file
    } else {
        fs::File::create_new(path)?
    };
    output.write_all(bytes)?;
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum RenderTarget {
    File,
    Compare,
}

pub(crate) fn prepare_export(
    input_path: &Path,
    request: &ExportSettings,
    mode: RenderTarget,
    observe_resource: Option<&(dyn Fn(PathBuf) + Sync)>,
) -> Result<PreparedExport, AppError> {
    let resized = if is_svg(input_path) {
        let tree = load_svg_tree(input_path, observe_resource)?;
        render_svg_export(&tree, request, mode)?
    } else {
        let mut image = load_raster_image(input_path, mode)?;
        apply_transform(&mut image, request.transform);
        let (rect, target) = export_geometry(request, image.dimensions(), image.color(), mode)?;
        if (rect.width, rect.height) != image.dimensions() {
            image = image.crop_imm(rect.x, rect.y, rect.width, rect.height);
        }
        if mode == RenderTarget::Compare && image.dimensions() != target {
            // Lanczos creates a floating-point intermediate before the horizontal pass.
            image::Limits::default().reserve_buffer(image.width(), target.1, ColorType::Rgba32F)?;
        }
        resize_image(image, target)
    };
    Ok(PreparedExport::new(resized, request.format.clone()))
}

fn apply_transform(image: &mut DynamicImage, transform: Transform) {
    image.apply_orientation(match transform {
        Transform::Identity => return,
        Transform::Rotate90 => Orientation::Rotate90,
        Transform::Rotate180 => Orientation::Rotate180,
        Transform::Rotate270 => Orientation::Rotate270,
        Transform::FlipHorizontal => Orientation::FlipHorizontal,
        Transform::FlipVertical => Orientation::FlipVertical,
        Transform::Transpose => Orientation::Rotate90FlipH,
        Transform::Transverse => Orientation::Rotate270FlipH,
    });
}

fn export_geometry(
    request: &ExportSettings,
    transformed: (u32, u32),
    color: ColorType,
    mode: RenderTarget,
) -> Result<(CropRect, (u32, u32)), AppError> {
    let rect = request
        .crop
        .rectangle(transformed.0, transformed.1)
        .map_err(AppError::Validation)?;
    let target = resize_dimensions(
        rect.width,
        rect.height,
        request.resize.width,
        request.resize.height,
    );
    // A very narrow crop can exceed the encoder's limit on the computed axis
    // even if the explicitly selected resize dimension is small.
    let longest = target.0.max(target.1);
    match request.format {
        ExportFormat::Webp if longest > 16_383 => {
            return Err(AppError::Validation(
                "WebP dimensions cannot exceed 16383 pixels.".into(),
            ));
        }
        ExportFormat::Jpeg | ExportFormat::Avif if longest > u32::from(u16::MAX) => {
            return Err(AppError::Validation(
                "JPEG and AVIF dimensions cannot exceed 65535 pixels.".into(),
            ));
        }
        _ => {}
    }
    // Each full-size RGBA8 plane crossing IPC must fit in 128 MiB.
    // Check before allocating either a resized image or an SVG pixmap.
    if mode == RenderTarget::Compare && u64::from(target.0) * u64::from(target.1) > 32 * 1024 * 1024
    {
        return Err(AppError::Validation(
            "The preview is too large. Reduce the export dimensions to at most 33,554,432 pixels."
                .into(),
        ));
    }
    if request.crop != Crop::Original || mode == RenderTarget::Compare {
        // A narrow crop followed by a width or height resize can unexpectedly
        // produce billions of pixels. Check the image crate's default budget
        // before allocating the resampled buffer or SVG pixmap.
        let buffer_color = if color.bytes_per_pixel() < 4 {
            ColorType::Rgba8
        } else {
            color
        };
        image::Limits::default()
            .reserve_buffer(target.0, target.1, buffer_color)
            .map_err(|_| {
                AppError::Validation("The requested output is too large to render.".into())
            })?;
    }
    Ok((rect, target))
}

fn resize_image(image: DynamicImage, target: (u32, u32)) -> DynamicImage {
    if target == image.dimensions() {
        image
    } else {
        image.resize_exact(target.0, target.1, image::imageops::FilterType::Lanczos3)
    }
}

fn load_raster_image(path: &Path, mode: RenderTarget) -> Result<DynamicImage, AppError> {
    if is_heic(path) || is_jpeg_2000(path) {
        return load_native_image(path, mode);
    }

    if path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("jxl"))
    {
        let mut decoder = JxlDecoder::new(BufReader::new(fs::File::open(path)?))?;
        if mode == RenderTarget::Compare {
            let mut limits = image::Limits::default();
            limits.reserve(decoder.total_bytes())?;
            decoder.set_limits(limits)?;
        }
        return Ok(DynamicImage::from_decoder(decoder)?);
    }

    Ok(image::open(path)?)
}

#[cfg(target_os = "macos")]
fn load_native_image(path: &Path, mode: RenderTarget) -> Result<DynamicImage, AppError> {
    macos_raster::decode(path, &format_label_from_extension(path), mode)
        .map_err(AppError::Validation)
}

#[cfg(not(target_os = "macos"))]
fn load_native_image(path: &Path, _mode: RenderTarget) -> Result<DynamicImage, AppError> {
    Err(AppError::Validation(format!(
        "{} input is available only on macOS.",
        format_label_from_extension(path)
    )))
}

fn resize_dimensions(
    source_width: u32,
    source_height: u32,
    width: Option<u32>,
    height: Option<u32>,
) -> (u32, u32) {
    match (width, height) {
        (Some(width), None) => {
            let computed_height =
                ((source_height as f64 * width as f64) / source_width as f64).round() as u32;
            (width.max(1), computed_height.max(1))
        }
        (None, Some(height)) => {
            let computed_width =
                ((source_width as f64 * height as f64) / source_height as f64).round() as u32;
            (computed_width.max(1), height.max(1))
        }
        _ => (source_width, source_height),
    }
}

fn fit_dimensions(
    source_width: u32,
    source_height: u32,
    max_width: u32,
    max_height: u32,
) -> (u32, u32) {
    let scale = (max_width as f64 / source_width as f64)
        .min(max_height as f64 / source_height as f64)
        .min(1.0);

    (
        (source_width as f64 * scale).round().max(1.0) as u32,
        (source_height as f64 * scale).round().max(1.0) as u32,
    )
}

fn load_svg_tree(
    path: &Path,
    observe_resource: Option<&(dyn Fn(PathBuf) + Sync)>,
) -> Result<usvg::Tree, AppError> {
    let options = usvg::Options {
        resources_dir: fs::canonicalize(path)
            .ok()
            .and_then(|absolute_path| absolute_path.parent().map(Path::to_path_buf)),
        ..usvg::Options::default()
    };

    let mut resolvers = usvg::Resolvers {
        font: svg_font_resolver(),
        ..usvg::Resolvers::default()
    };
    if let Some(observe) = observe_resource {
        // Follow usvg's path resolution, including failed lookups. A missing
        // image appearing later changes the export just as an edit would.
        let resolve = resolvers.image_href.resolve_string;
        resolvers.image_href.resolve_string = Box::new(move |href, options, resolvers| {
            observe(options.get_abs_path(Path::new(href)));
            resolve(href, options, resolvers)
        });
    }
    let data = fs::read(path)?;
    usvg::Tree::from_data(&data, &options, &resolvers)
        .map_err(|error| AppError::Svg(error.to_string()))
}

fn svg_font_resolver() -> &'static usvg::FontdbResolver {
    static FONT_RESOLVER: OnceLock<usvg::FontdbResolver> = OnceLock::new();
    FONT_RESOLVER.get_or_init(usvg::FontdbResolver::system)
}

fn svg_dimensions(tree: &usvg::Tree) -> (u32, u32) {
    let size = tree.size().to_int_size();
    (size.width(), size.height())
}

fn render_svg_export(
    tree: &usvg::Tree,
    request: &ExportSettings,
    mode: RenderTarget,
) -> Result<DynamicImage, AppError> {
    use tiny_skia::Transform as Matrix;

    let (width, height) = svg_dimensions(tree);
    let (w, h) = (width as f32, height as f32);
    let transformed = if request.transform.swaps_axes() {
        (height, width)
    } else {
        (width, height)
    };
    let (rect, (target_width, target_height)) =
        export_geometry(request, transformed, ColorType::Rgba8, mode)?;

    // Map continuous SVG coordinates to the same pixel boundaries used by
    // probing and crop geometry. The output pixmap clips the transformed
    // vector directly, even when the source canvas is much larger.
    let orientation = match request.transform {
        Transform::Identity => Matrix::identity(),
        Transform::Rotate90 => Matrix::from_row(0., 1., -1., 0., h, 0.),
        Transform::Rotate180 => Matrix::from_row(-1., 0., 0., -1., w, h),
        Transform::Rotate270 => Matrix::from_row(0., -1., 1., 0., 0., w),
        Transform::FlipHorizontal => Matrix::from_row(-1., 0., 0., 1., w, 0.),
        Transform::FlipVertical => Matrix::from_row(1., 0., 0., -1., 0., h),
        Transform::Transpose => Matrix::from_row(0., 1., 1., 0., 0., 0.),
        Transform::Transverse => Matrix::from_row(0., -1., -1., 0., h, w),
    };
    let transform = orientation
        .pre_scale(w / tree.size().width(), h / tree.size().height())
        .post_translate(-(rect.x as f32), -(rect.y as f32))
        .post_scale(
            target_width as f32 / rect.width as f32,
            target_height as f32 / rect.height as f32,
        );
    render_svg(tree, target_width, target_height, transform)
}

fn rasterize_svg(tree: &usvg::Tree, width: u32, height: u32) -> Result<DynamicImage, AppError> {
    let transform = tiny_skia::Transform::from_scale(
        width as f32 / tree.size().width(),
        height as f32 / tree.size().height(),
    );
    render_svg(tree, width, height, transform)
}

fn render_svg(
    tree: &usvg::Tree,
    width: u32,
    height: u32,
    transform: tiny_skia::Transform,
) -> Result<DynamicImage, AppError> {
    let mut pixmap = tiny_skia::Pixmap::new(width, height)
        .ok_or_else(|| AppError::Svg("The SVG dimensions are too large to render.".into()))?;
    resvg::render(tree, transform, &mut pixmap.as_mut());

    let image = RgbaImage::from_raw(width, height, pixmap.take_demultiplied())
        .ok_or_else(|| AppError::Svg("The rendered SVG has invalid pixel data.".into()))?;
    Ok(DynamicImage::ImageRgba8(image))
}

/// Keep the native bit depth for PNG and perform each lossy encoder's pixel
/// conversion once, including JPEG's white matte. Only these pixels feed Compare.
pub(crate) struct PreparedExport {
    image: DynamicImage,
    format: ExportFormat,
}

impl PreparedExport {
    fn new(image: DynamicImage, format: ExportFormat) -> Self {
        let image = match format {
            ExportFormat::Jpeg => DynamicImage::ImageRgb8(flatten_to_rgb8(image)),
            ExportFormat::Png => image,
            ExportFormat::Webp | ExportFormat::Avif => DynamicImage::ImageRgba8(image.into_rgba8()),
        };
        Self { image, format }
    }

    pub(crate) fn image(&self) -> &DynamicImage {
        &self.image
    }

    pub(crate) fn encode_image(&self, quality: u8) -> Result<Vec<u8>, AppError> {
        let mut buffer = Vec::new();
        let image = &self.image;
        let (width, height) = image.dimensions();
        match self.format {
            ExportFormat::Jpeg => {
                let mut encoder = JpegEncoder::new_with_quality(&mut buffer, quality);
                encoder.encode(image.as_bytes(), width, height, ColorType::Rgb8.into())?;
            }
            ExportFormat::Png => {
                let encoder = PngEncoder::new(&mut buffer);
                image.write_with_encoder(encoder)?;
            }
            ExportFormat::Webp => {
                let encoder = webp::Encoder::from_rgba(image.as_bytes(), width, height);
                let webp_data = encoder
                    .encode_simple(false, quality as f32)
                    .map_err(|e| AppError::Validation(format!("WebP encoding failed: {e:?}")))?;
                buffer.extend_from_slice(webp_data.as_ref());
            }
            ExportFormat::Avif => {
                let encoder = image::codecs::avif::AvifEncoder::new_with_speed_quality(
                    &mut buffer,
                    6,
                    quality.clamp(1, 100),
                );
                encoder.write_image(image.as_bytes(), width, height, ColorType::Rgba8.into())?;
            }
        }
        Ok(buffer)
    }
}

fn build_preview_data_url(image: DynamicImage) -> Result<String, AppError> {
    let rgba = image.into_rgba8();
    let mut bytes = Vec::new();
    let encoder = PngEncoder::new(&mut bytes);
    encoder.write_image(
        rgba.as_raw(),
        rgba.width(),
        rgba.height(),
        ColorType::Rgba8.into(),
    )?;

    Ok(format!("data:image/png;base64,{}", BASE64.encode(bytes)))
}

fn flatten_to_rgb8(image: DynamicImage) -> RgbImage {
    let rgba = image.into_rgba8();
    let (width, height) = rgba.dimensions();
    ImageBuffer::from_fn(width, height, |x, y| {
        Rgb(over_white(rgba.get_pixel(x, y).0))
    })
}

pub(crate) fn over_white([r, g, b, a]: [u8; 4]) -> [u8; 3] {
    let alpha = a as f32 / 255.0;
    [r, g, b].map(|channel| blend_channel(channel, alpha))
}

fn blend_channel(channel: u8, alpha: f32) -> u8 {
    ((channel as f32 * alpha) + (255.0 * (1.0 - alpha))).round() as u8
}

pub(crate) fn validate_input_extension(path: &Path) -> Result<(), AppError> {
    let extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| AppError::Validation("Unsupported file type.".into()))?;

    if SUPPORTED_EXTENSIONS.contains(&extension.as_str()) {
        Ok(())
    } else {
        Err(AppError::Validation(format!(
            "{} is not a supported image type.",
            path.file_name()
                .map(|name| name.to_string_lossy())
                .unwrap_or_else(|| path.to_string_lossy())
        )))
    }
}

fn is_svg(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("svg"))
}

fn is_heic(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("heic") || ext.eq_ignore_ascii_case("heif"))
}

fn is_jpeg_2000(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("jp2"))
}

pub(crate) fn format_label_from_extension(path: &Path) -> String {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("jpg") | Some("jpeg") => "JPEG".into(),
        Some("png") => "PNG".into(),
        Some("webp") => "WEBP".into(),
        Some("avif") => "AVIF".into(),
        Some("svg") => "SVG".into(),
        Some("heic") | Some("heif") => "HEIC".into(),
        Some("tif") | Some("tiff") => "TIFF".into(),
        Some("gif") => "GIF".into(),
        Some("jxl") => "JPEG XL".into(),
        Some("jp2") => "JPEG 2000".into(),
        Some("ico") => "ICO".into(),
        _ => "Image".into(),
    }
}

#[cfg(target_os = "macos")]
mod macos_raster {
    use super::RenderTarget;
    use std::{path::Path, ptr::NonNull};

    use image::{DynamicImage, RgbaImage};
    use objc2::{rc::autoreleasepool, runtime::AnyObject};
    use objc2_core_graphics::{kCGColorSpaceSRGB, CGColorSpace};
    use objc2_core_image::{kCIContextOutputPremultiplied, kCIFormatRGBA8, CIContext, CIImage};
    use objc2_foundation::{NSDictionary, NSNumber, NSString, NSURL};

    pub(super) fn decode(
        path: &Path,
        format: &str,
        mode: RenderTarget,
    ) -> Result<DynamicImage, String> {
        autoreleasepool(|_| unsafe { decode_inner(path, format, mode) })
    }

    unsafe fn decode_inner(
        path: &Path,
        format: &str,
        mode: RenderTarget,
    ) -> Result<DynamicImage, String> {
        let path = NSString::from_str(&path.to_string_lossy());
        let url = NSURL::fileURLWithPath(&path);
        // Load the author-provided SDR-compatible representation. Expanding an
        // HDR gain map and globally compressing it back to SDR can clip local
        // highlight detail that is already preserved in this base image.
        let image = CIImage::imageWithContentsOfURL(&url)
            .ok_or_else(|| format!("Unable to decode the {format} image with macOS Core Image."))?;

        // Read the CGImage/TIFF orientation property and transform it exactly once
        // so probing, previews, and exports share the same logical dimensions.
        let orientation_key = NSString::from_str("Orientation");
        let orientation = image
            .properties()
            .objectForKey(&orientation_key)
            .and_then(|value| value.downcast_ref::<NSNumber>().map(NSNumber::as_u32))
            .unwrap_or(1);
        let image = if (2..=8).contains(&orientation) {
            image.imageByApplyingOrientation(orientation as i32)
        } else {
            image
        };

        let extent = image.extent();
        let width = dimension(extent.size.width, "width", format)?;
        let height = dimension(extent.size.height, "height", format)?;
        let row_bytes = (width as usize)
            .checked_mul(4)
            .ok_or_else(|| format!("The {format} image is too wide to decode."))?;
        let buffer_len = row_bytes
            .checked_mul(height as usize)
            .ok_or_else(|| format!("The {format} image is too large to decode."))?;
        if mode == RenderTarget::Compare {
            image::Limits::default()
                .reserve_usize(buffer_len)
                .map_err(|error| error.to_string())?;
        }
        let mut pixels = vec![0_u8; buffer_len];

        let false_value = NSNumber::new_bool(false);
        let false_object: &AnyObject = &false_value;
        let context_options =
            NSDictionary::from_slices(&[kCIContextOutputPremultiplied], &[false_object]);
        let context = CIContext::contextWithOptions(Some(&context_options));
        let color_space = CGColorSpace::with_name(Some(kCGColorSpaceSRGB))
            .ok_or_else(|| "Unable to create the sRGB output color space.".to_string())?;
        context.render_toBitmap_rowBytes_bounds_format_colorSpace(
            &image,
            NonNull::new(pixels.as_mut_ptr().cast()).expect("non-empty native pixel buffer"),
            isize::try_from(row_bytes)
                .map_err(|_| format!("The {format} row size is too large to decode."))?,
            extent,
            kCIFormatRGBA8,
            Some(&color_space),
        );

        let pixels = RgbaImage::from_raw(width, height, pixels)
            .ok_or_else(|| format!("Core Image returned an invalid {format} pixel buffer."))?;
        Ok(DynamicImage::ImageRgba8(pixels))
    }

    fn dimension(value: f64, label: &str, format: &str) -> Result<u32, String> {
        if !value.is_finite() || value < 1.0 || value > u32::MAX as f64 {
            return Err(format!("The {format} image has an invalid {label}."));
        }
        Ok(value.round() as u32)
    }
}

fn output_base_name(component: &str, mode: &str, source: &Path) -> String {
    let stem = source
        .file_stem()
        .map(|value| sanitize_component(&value.to_string_lossy()))
        .unwrap_or_default();
    let stem = if stem.is_empty() { "image" } else { &stem };
    let component = sanitize_component(component);
    if mode == "postfix" {
        format!("{stem}{component}")
    } else {
        format!("{component}{stem}")
    }
}

fn next_available_output_path(
    output_dir: &Path,
    filename_component: &str,
    filename_mode: &str,
    source_path: &Path,
    target_extension: &str,
    collision_mode: &CollisionMode,
    reserved_names: &mut HashSet<PathBuf>,
) -> Result<PathBuf, AppError> {
    let base_name = output_base_name(filename_component, filename_mode, source_path);
    let output_path = output_dir.join(format!("{base_name}.{target_extension}"));

    match collision_mode {
        CollisionMode::Error => reserve_exact_output_path(output_path, reserved_names, false),
        CollisionMode::Overwrite => reserve_exact_output_path(output_path, reserved_names, true),
        CollisionMode::Rename => {
            let mut counter = 0_usize;

            loop {
                let file_name = if counter == 0 {
                    format!("{base_name}.{target_extension}")
                } else {
                    format!("{base_name}_{counter}.{target_extension}")
                };

                let candidate = output_dir.join(file_name);
                if !candidate.exists() && !reserved_names.contains(&candidate) {
                    reserved_names.insert(candidate.clone());
                    return Ok(candidate);
                }

                counter += 1;
            }
        }
    }
}

fn reserve_exact_output_path(
    output_path: PathBuf,
    reserved_names: &mut HashSet<PathBuf>,
    allow_existing: bool,
) -> Result<PathBuf, AppError> {
    if reserved_names.contains(&output_path) {
        return Err(AppError::Validation(format!(
            "Output file would be written more than once: {}",
            output_path.to_string_lossy()
        )));
    }

    if !allow_existing && output_path.exists() {
        return Err(AppError::Validation(format!(
            "Output file already exists: {}",
            output_path.to_string_lossy()
        )));
    }

    reserved_names.insert(output_path.clone());
    Ok(output_path)
}

fn build_result_message(delta_bytes: i64, percent_change: f64) -> String {
    if delta_bytes >= 0 {
        format!(
            "{} saved ({:.1}%)",
            human_size(delta_bytes as u64),
            percent_change.abs()
        )
    } else {
        format!(
            "{} larger ({:.1}%)",
            human_size(delta_bytes.unsigned_abs()),
            percent_change.abs()
        )
    }
}

fn human_size(bytes: u64) -> String {
    const UNITS: [&str; 4] = ["B", "KB", "MB", "GB"];
    let mut value = bytes as f64;
    let mut unit_index = 0_usize;

    while value >= 1024.0 && unit_index < UNITS.len() - 1 {
        value /= 1024.0;
        unit_index += 1;
    }

    if unit_index == 0 {
        format!("{} {}", bytes, UNITS[unit_index])
    } else {
        format!("{value:.1} {}", UNITS[unit_index])
    }
}

#[cfg(test)]
mod tests {
    use super::{
        next_available_output_path, rasterize_svg, resize_dimensions, resize_image,
        sanitize_component, PreparedExport, RenderTarget,
    };
    use crate::crop::{Anchor, Crop, Position};
    use crate::models::{
        CollisionMode, ConversionImageInput, ConversionRequest, ExportFormat, ResizeOptions,
        Transform,
    };
    use image::{ColorType, DynamicImage, GenericImageView, ImageBuffer, Rgba};
    use resvg::usvg;
    use std::{collections::HashSet, fs, path::Path};

    #[cfg(target_os = "macos")]
    use std::process::Command;

    fn transformed_png(
        source: &Path,
        transform: Transform,
        width: Option<u32>,
        height: Option<u32>,
    ) -> DynamicImage {
        cropped_png(source, transform, Crop::Original, width, height)
    }

    fn cropped_png(
        source: &Path,
        transform: Transform,
        crop: Crop,
        width: Option<u32>,
        height: Option<u32>,
    ) -> DynamicImage {
        let response = super::convert_images(ConversionRequest {
            images: vec![ConversionImageInput {
                path: source.to_string_lossy().into_owned(),
            }],
            format: ExportFormat::Png,
            resize: ResizeOptions { width, height },
            transform,
            crop,
            quality: 100,
            filename_component: format!(
                "{}_{}",
                transform.as_str(),
                if crop == Crop::Original { "" } else { "crop_" }
            ),
            filename_mode: "prefix".into(),
            output_dir: source
                .parent()
                .unwrap()
                .join("output")
                .to_string_lossy()
                .into_owned(),
            collision_mode: CollisionMode::Error,
        })
        .expect("valid transform request");
        let result = &response.results[0];
        assert!(result.success, "{result:?}");
        let output = image::open(result.output_path.as_ref().unwrap()).expect("read output");
        assert_eq!(
            (result.converted_width, result.converted_height),
            (Some(output.width()), Some(output.height()))
        );
        output
    }

    #[test]
    fn overwrite_protects_every_original_and_allows_distinct_output_files() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("photo.png");
        let second = dir.path().join("new_photo.png");
        let output = dir.path().join("new_new_photo.png");
        image::RgbaImage::from_pixel(3, 2, Rgba([10, 20, 30, 255]))
            .save(&first)
            .unwrap();
        image::RgbaImage::from_pixel(4, 3, Rgba([40, 50, 60, 255]))
            .save(&second)
            .unwrap();
        fs::write(&output, vec![1; 1024]).unwrap();
        let originals = [fs::read(&first).unwrap(), fs::read(&second).unwrap()];
        let mut request: ConversionRequest = serde_json::from_value(serde_json::json!({
            "images": [{"path": first}, {"path": second}],
            "format": "png", "resize": {}, "quality": 100, "filenameComponent": "",
            "filenameMode": "prefix", "outputDir": dir.path(), "collisionMode": "overwrite"
        }))
        .unwrap();
        assert_eq!(request.transform, Transform::Identity);
        assert_eq!(request.crop, Crop::Original);
        request.transform = Transform::Rotate90;
        let same = super::convert_images(request.clone()).unwrap();
        assert_eq!(same.summary.failure_count, 2);
        assert!(same
            .results
            .iter()
            .all(|result| result.message.contains("Cannot overwrite an input image")));

        request.filename_component = "new_".into();
        let mixed = super::convert_images(request.clone()).unwrap();
        assert_eq!(mixed.summary.failure_count, 1);
        assert!(mixed.results[0]
            .message
            .contains("Cannot overwrite an input image"));
        assert!(mixed.results[1].success);
        assert_eq!(image::open(&output).unwrap().dimensions(), (3, 4));
        assert!(output.metadata().unwrap().len() < 1024);

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&second, dir.path().join("alias_photo.png")).unwrap();
            fs::hard_link(&first, dir.path().join("alias_new_photo.png")).unwrap();
            request.filename_component = "alias_".into();
            let aliases = super::convert_images(request).unwrap();
            assert_eq!(aliases.summary.failure_count, 2);
        }
        assert_eq!(
            [fs::read(first).unwrap(), fs::read(second).unwrap()],
            originals
        );
    }

    #[test]
    fn exports_every_orientation_with_exact_16_bit_color_and_alpha() {
        use Transform::*;
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.png");
        let pixels = ImageBuffer::from_fn(3, 2, |x, y| {
            let i = (3 * y + x) as u16;
            Rgba([i, 12_345 + i, 65_535 - i, i * 10_000])
        });
        pixels.save(&source).unwrap();
        let svg = dir.path().join("vector.svg");
        let cells = (0..6)
            .map(|i| {
                format!(
                    r#"<rect x="{}" y="{}" width="1" height="1" fill="rgb({},0,0)"/>"#,
                    i % 3,
                    i / 3,
                    i * 40
                )
            })
            .collect::<String>();
        fs::write(
            &svg,
            format!(
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2">{cells}</svg>"#
            ),
        )
        .unwrap();
        // The source is 0 1 2 / 3 4 5. Each row below is the output in scanline order.
        for (transform, size, indices) in [
            (Identity, (3, 2), [0, 1, 2, 3, 4, 5]),
            (Rotate90, (2, 3), [3, 0, 4, 1, 5, 2]),
            (Rotate180, (3, 2), [5, 4, 3, 2, 1, 0]),
            (Rotate270, (2, 3), [2, 5, 1, 4, 0, 3]),
            (FlipHorizontal, (3, 2), [2, 1, 0, 5, 4, 3]),
            (FlipVertical, (3, 2), [3, 4, 5, 0, 1, 2]),
            (Transpose, (2, 3), [0, 3, 1, 4, 2, 5]),
            (Transverse, (2, 3), [5, 2, 4, 1, 3, 0]),
        ] {
            let output = transformed_png(&source, transform, None, None);
            assert_eq!(output.dimensions(), size, "{transform:?}");
            let rgba = output.as_rgba16().expect("retain 16-bit channels");
            for (pixel, index) in rgba.pixels().zip(indices) {
                assert_eq!(
                    pixel,
                    pixels.get_pixel(index % 3, index / 3),
                    "{transform:?}"
                );
            }
            let crop = Crop::Edges {
                left: 1,
                top: 1,
                right: 0,
                bottom: 0,
            };
            let raster = cropped_png(&source, transform, crop, None, None);
            let vector = cropped_png(&svg, transform, crop, None, None);
            assert_eq!(raster.dimensions(), (size.0 - 1, size.1 - 1));
            assert_eq!(vector.dimensions(), raster.dimensions());
            for (x, y, pixel) in raster
                .as_rgba16()
                .expect("retain 16-bit crop")
                .enumerate_pixels()
            {
                let expected = rgba.get_pixel(x + 1, y + 1);
                assert_eq!(pixel, expected, "{transform:?}");
                assert_eq!(
                    vector.get_pixel(x, y).0,
                    [expected[0] as u8 * 40, 0, 0, 255],
                    "{transform:?}"
                );
            }
        }
        assert_eq!(image::open(source).unwrap().into_rgba16(), pixels);
    }

    #[test]
    fn normalizing_operations_matches_applying_them_in_order() {
        use Transform::*;
        let source = DynamicImage::ImageLuma8(
            image::GrayImage::from_raw(3, 2, vec![1, 2, 3, 4, 5, 6]).unwrap(),
        );
        let transforms = [
            Identity,
            Rotate90,
            Rotate180,
            Rotate270,
            FlipHorizontal,
            FlipVertical,
            Transpose,
            Transverse,
        ];
        for first in transforms {
            assert_eq!(Transform::from_value(first.as_str()), Some(first));
            assert_eq!(serde_json::to_value(first).unwrap(), first.as_str());
            for second in transforms {
                let mut sequential = source.clone();
                super::apply_transform(&mut sequential, first);
                super::apply_transform(&mut sequential, second);
                let mut normalized = source.clone();
                super::apply_transform(&mut normalized, first.then(second));
                assert_eq!(normalized, sequential, "{first:?} then {second:?}");
            }
        }
        assert_eq!(
            Rotate90.then(Rotate90).then(Rotate90).then(Rotate90),
            Identity
        );
        assert_eq!(Rotate270.then(Rotate90), Identity);
        assert_eq!(FlipHorizontal.then(FlipHorizontal), Identity);
        assert_eq!(Rotate90.then(FlipHorizontal), Transpose);
        assert_eq!(FlipHorizontal.then(Rotate90), Transverse);
    }

    #[test]
    fn resizes_after_transform_for_raster_and_vector_sources() {
        let dir = tempfile::tempdir().unwrap();
        let png = dir.path().join("raster.png");
        let svg = dir.path().join("vector.svg");
        image::RgbaImage::from_fn(40, 20, |x, _| {
            if x < 20 {
                Rgba([255, 0, 0, 255])
            } else {
                Rgba([0, 0, 0, 0])
            }
        })
        .save(&png)
        .unwrap();
        fs::write(
            &svg,
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="40000" height="20000">
            <rect width="20000" height="20000" fill="red"/>
        </svg>"#,
        )
        .unwrap();
        for source in [png, svg] {
            let right = transformed_png(&source, Transform::Rotate90, Some(12), None);
            assert_eq!(right.dimensions(), (12, 24));
            assert_eq!(right.get_pixel(6, 2).0, [255, 0, 0, 255]);
            assert_eq!(right.get_pixel(6, 21).0, [0, 0, 0, 0]);
            let diagonal = transformed_png(&source, Transform::Transverse, None, Some(80));
            assert_eq!(diagonal.dimensions(), (40, 80));
            assert_eq!(diagonal.get_pixel(20, 1).0, [0, 0, 0, 0]);
            assert_eq!(diagonal.get_pixel(20, 78).0, [255, 0, 0, 255]);
            // Rotating moves the red left half to the top. Cropping a square
            // there and resizing must yield only red for raster and SVG alike.
            let square = Crop::Ratio {
                width: 1,
                height: 1,
                position: Position::Anchor(Anchor::TopCenter),
            };
            let top = cropped_png(&source, Transform::Rotate90, square, Some(12), None);
            assert_eq!(top.dimensions(), (12, 12));
            assert!(top.pixels().all(|(_, _, px)| px.0 == [255, 0, 0, 255]));
        }
    }

    #[test]
    fn crop_preview_limits_both_axes_and_keeps_source_orientation() {
        use base64::Engine;
        let dir = tempfile::tempdir().unwrap();
        let svg = dir.path().join("wide.svg");
        fs::write(
            &svg,
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="100000" height="50000">
            <rect width="50000" height="50000" fill="red"/>
        </svg>"#,
        )
        .unwrap();
        let png = dir.path().join("portrait.png");
        image::RgbaImage::from_pixel(600, 1200, Rgba([40, 100, 160, 128]))
            .save(&png)
            .unwrap();
        let decode = |path| {
            let url = super::crop_preview(path).unwrap();
            let bytes = super::BASE64
                .decode(url.strip_prefix("data:image/png;base64,").unwrap())
                .unwrap();
            image::load_from_memory(&bytes).unwrap()
        };
        let wide = decode(&svg);
        assert_eq!(wide.dimensions(), (1400, 700));
        assert_eq!(wide.get_pixel(1, 1).0, [255, 0, 0, 255]);
        assert_eq!(wide.get_pixel(1399, 1).0, [0, 0, 0, 0]);
        let portrait = decode(&png);
        assert_eq!(portrait.dimensions(), (500, 1000));
        assert_eq!(portrait.get_pixel(250, 500).0, [40, 100, 160, 128]);
    }

    #[test]
    fn crop_validation_distinguishes_invalid_requests_from_incompatible_images() {
        let dir = tempfile::tempdir().unwrap();
        let small = dir.path().join("small.png");
        let large = dir.path().join("large.png");
        image::RgbaImage::new(1, 1).save(&small).unwrap();
        let pixels = image::RgbaImage::from_fn(11, 7, |x, y| Rgba([x as u8, y as u8, 0, 128]));
        pixels.save(&large).unwrap();
        let output = dir.path().join("output");
        let mut request: ConversionRequest = serde_json::from_value(serde_json::json!({
            "images":[{"path":small},{"path":large}], "format":"png", "resize":{},
            "crop":{"mode":"size","width":0,"height":3}, "quality":100,
            "filenameComponent":"", "filenameMode":"prefix", "outputDir":output
        }))
        .unwrap();
        assert!(super::convert_images(request.clone()).is_err());
        assert!(!output.exists());
        let mut oversized = request.clone();
        oversized.crop = Crop::Size {
            width: 1,
            height: 4000,
            position: Position::default(),
        };
        oversized.resize.width = Some(1000);
        assert!(super::export_geometry(
            &super::ExportSettings::from(&oversized),
            (4000, 4000),
            ColorType::Rgba8,
            RenderTarget::File
        )
        .is_err());
        // With WebP a 1 by 4000 crop at width 5 would need 20000 rows.
        // The small input is still encodable and the batch must continue.
        let mut webp = request.clone();
        webp.format = ExportFormat::Webp;
        let tall = dir.path().join("tall.png");
        image::RgbaImage::new(4, 4000).save(&tall).unwrap();
        webp.images[0].path = tall.to_string_lossy().into_owned();
        webp.crop = Crop::Ratio {
            width: 1,
            height: 4000,
            position: Position::default(),
        };
        webp.resize.width = Some(5);
        let response = super::convert_images(webp).unwrap();
        assert_eq!(response.summary.success_count, 1);
        assert_eq!(
            response.results[0].message,
            "WebP dimensions cannot exceed 16383 pixels."
        );
        assert_eq!(
            image::image_dimensions(output.join("large.webp")).unwrap(),
            (5, 35)
        );
        assert!(!output.join("tall.webp").exists());
        request.crop = Crop::Size {
            width: 3,
            height: 3,
            position: Position::Custom { x: 0.25, y: 0.75 },
        };
        let response = super::convert_images(request).unwrap();
        assert_eq!(response.summary.success_count, 1);
        assert_eq!(response.summary.failure_count, 1);
        assert_eq!(
            response.results[0].message,
            "Crop width exceeds the image width."
        );
        assert!(!output.join("small.png").exists());
        let result = image::open(output.join("large.png")).unwrap().into_rgba8();
        assert_eq!(result.dimensions(), (3, 3));
        for (x, y, pixel) in result.enumerate_pixels() {
            assert_eq!(pixel, pixels.get_pixel(x + 2, y + 3));
        }
    }

    fn assert_provided_fixture_converts(name: &str, label: &str, dimensions: (u32, u32)) {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../tests/test_images")
            .join(name);
        let input = path.to_string_lossy().to_string();
        let probe = super::probe_images(vec![input.clone()]).expect("probe provided fixture");
        assert!(probe.rejected.is_empty(), "{name}: {:?}", probe.rejected);
        assert_eq!(probe.loaded.len(), 1);
        assert_eq!(probe.loaded[0].file_type, label);
        assert_eq!(
            (probe.loaded[0].width, probe.loaded[0].height),
            dimensions,
            "{name}"
        );
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "bulkpixel-provided-{name}-{}-{nonce}",
            std::process::id()
        ));
        let response = super::convert_images(ConversionRequest {
            images: vec![ConversionImageInput { path: input }],
            format: ExportFormat::Png,
            resize: ResizeOptions {
                width: Some(128),
                height: None,
            },
            transform: Transform::Identity,
            crop: Crop::Original,
            quality: 100,
            filename_component: String::new(),
            filename_mode: "prefix".into(),
            output_dir: directory.to_string_lossy().to_string(),
            collision_mode: CollisionMode::Error,
        })
        .expect("convert provided fixture");
        assert_eq!(
            response.summary.success_count, 1,
            "{name}: {:?}",
            response.results
        );
        assert_eq!(response.summary.failure_count, 0);
        let output = image::open(directory.join("test.png")).expect("read fixture output");
        assert_eq!(
            output.dimensions(),
            super::resize_dimensions(dimensions.0, dimensions.1, Some(128), None)
        );
        // A failed native render can return a correctly sized but empty pixel buffer.
        let pixels = output.to_rgba8();
        assert!(pixels.pixels().any(|pixel| pixel[3] != 0));
        let first = pixels.get_pixel(0, 0);
        assert!(
            pixels.pixels().any(|pixel| pixel != first),
            "{name}: blank output"
        );
        fs::remove_dir_all(directory).expect("remove fixture output");
    }

    #[test]
    fn converts_provided_gif_and_tiff_fixtures() {
        assert_provided_fixture_converts("test.gif", "GIF", (314, 400));
        assert_provided_fixture_converts("test.tiff", "TIFF", (650, 434));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires native macOS image codec services"]
    fn converts_provided_heic_and_jpeg_2000_fixtures() {
        assert_provided_fixture_converts("test.heic", "HEIC", (3213, 5712));
        assert_provided_fixture_converts("test.jp2", "JPEG 2000", (2717, 3701));
    }

    #[test]
    fn probes_and_converts_tiff_gif_and_jpeg_xl_inputs() {
        let directory =
            std::env::temp_dir().join(format!("bulkpixel-new-inputs-{}", std::process::id()));
        fs::create_dir_all(&directory).expect("create input directory");
        let fixtures: &[(&str, &[u8], &str, ColorType)] = &[
            (
                "multipage.TIFF",
                include_bytes!("../tests/fixtures/multipage16.tiff"),
                "TIFF",
                ColorType::Rgba16,
            ),
            (
                "alias.tif",
                include_bytes!("../tests/fixtures/multipage16.tiff"),
                "TIFF",
                ColorType::Rgba16,
            ),
            (
                "animation.GIF",
                include_bytes!("../tests/fixtures/animated.gif"),
                "GIF",
                ColorType::Rgba8,
            ),
            (
                "codestream.JXL",
                include_bytes!("../tests/fixtures/rgb8-codestream.jxl"),
                "JPEG XL",
                ColorType::Rgb8,
            ),
            (
                "container.jxl",
                include_bytes!("../tests/fixtures/rgb8-container.jxl"),
                "JPEG XL",
                ColorType::Rgb8,
            ),
            (
                "rgba16.jxl",
                include_bytes!("../tests/fixtures/rgba16.jxl"),
                "JPEG XL",
                ColorType::Rgba16,
            ),
            (
                "animated.jxl",
                include_bytes!("../tests/fixtures/animated.jxl"),
                "JPEG XL",
                ColorType::Rgba8,
            ),
        ];
        let mut inputs = Vec::new();
        for (name, bytes, _, color) in fixtures {
            let path = directory.join(name);
            fs::write(&path, bytes).expect("write input fixture");
            let decoded =
                super::load_raster_image(&path, RenderTarget::File).expect("decode fixture");
            assert_eq!(decoded.dimensions(), (8, 4), "{name}");
            assert_eq!(decoded.color(), *color, "{name}");
            match *color {
                ColorType::Rgba16 => assert_eq!(
                    decoded.to_rgba16().get_pixel(0, 0).0,
                    [12345, 23456, 34567, 45678],
                    "{name}"
                ),
                ColorType::Rgb8 => {
                    assert_eq!(decoded.to_rgb8().get_pixel(0, 0).0, [48, 96, 144], "{name}")
                }
                ColorType::Rgba8 => {
                    let rgba = decoded.to_rgba8();
                    assert_eq!(
                        rgba.get_pixel(0, 0).0,
                        [240, 16, 32, 255],
                        "first frame of {name}"
                    );
                    assert_eq!(
                        rgba.get_pixel(7, 0)[3],
                        0,
                        "transparent first frame of {name}"
                    );
                }
                _ => unreachable!(),
            }
            inputs.push(path.to_string_lossy().to_string());
        }
        let probe = super::probe_images(inputs.clone()).expect("probe input formats");
        assert!(probe.rejected.is_empty(), "{:?}", probe.rejected);
        assert_eq!(probe.loaded.len(), fixtures.len());
        for (loaded, (_, _, label, _)) in probe.loaded.iter().zip(fixtures) {
            assert_eq!(&loaded.file_type, label);
            assert_eq!((loaded.width, loaded.height), (8, 4));
            assert!(loaded
                .preview_data_url
                .starts_with("data:image/png;base64,"));
        }

        let output_directory = directory.join("exports");
        let response = super::convert_images(ConversionRequest {
            images: inputs
                .into_iter()
                .map(|path| ConversionImageInput { path })
                .collect(),
            format: ExportFormat::Png,
            resize: ResizeOptions {
                width: Some(4),
                height: None,
            },
            transform: Transform::Identity,
            crop: Crop::Original,
            quality: 100,
            filename_component: "output_".into(),
            filename_mode: "prefix".into(),
            output_dir: output_directory.to_string_lossy().to_string(),
            collision_mode: CollisionMode::Error,
        })
        .expect("convert mixed input batch");
        assert_eq!(response.summary.success_count, fixtures.len());
        assert_eq!(response.summary.failure_count, 0, "{:?}", response.results);
        for (result, (_, _, _, color)) in response.results.iter().zip(fixtures) {
            let output = image::open(result.output_path.as_ref().expect("output path"))
                .expect("read exported PNG");
            assert_eq!(output.dimensions(), (4, 2));
            assert_eq!(output.color(), *color);
            if *color == ColorType::Rgba16 {
                assert_eq!(
                    output.to_rgba16().get_pixel(0, 0).0,
                    [12345, 23456, 34567, 45678]
                );
            }
        }
        fs::remove_dir_all(directory).expect("remove input directory");
    }

    #[test]
    fn probes_and_converts_png_and_bitmap_ico_inputs() {
        let directory =
            std::env::temp_dir().join(format!("bulkpixel-ico-inputs-{}", std::process::id()));
        fs::create_dir_all(&directory).expect("create ICO input directory");
        for (name, bytes, size, alpha) in [
            (
                "multi-size.ICO",
                include_bytes!("../tests/fixtures/multi-size.ico").as_slice(),
                256,
                128,
            ),
            (
                "color-depth.ico",
                include_bytes!("../tests/fixtures/color-depth.ico").as_slice(),
                16,
                128,
            ),
            (
                "bitmap.ico",
                include_bytes!("../tests/fixtures/bitmap.ico").as_slice(),
                16,
                255,
            ),
        ] {
            let path = directory.join(name);
            fs::write(&path, bytes).expect("write ICO input");
            let input = path.to_string_lossy().to_string();
            let probe = super::probe_images(vec![input.clone()]).expect("probe ICO");
            assert!(probe.rejected.is_empty(), "{name}: {:?}", probe.rejected);
            assert_eq!(probe.loaded.len(), 1, "one image per ICO");
            assert_eq!(probe.loaded[0].file_type, "ICO");
            assert_eq!(
                (probe.loaded[0].width, probe.loaded[0].height),
                (size, size)
            );
            assert!(probe.loaded[0]
                .preview_data_url
                .starts_with("data:image/png;base64,"));

            for (format, width) in [
                (ExportFormat::Png, None),
                (ExportFormat::Png, Some(8)),
                (ExportFormat::Jpeg, Some(8)),
                (ExportFormat::Webp, Some(8)),
                (ExportFormat::Avif, Some(8)),
            ] {
                let response = super::convert_images(ConversionRequest {
                    images: vec![ConversionImageInput {
                        path: input.clone(),
                    }],
                    format: format.clone(),
                    resize: ResizeOptions {
                        width,
                        height: None,
                    },
                    transform: Transform::Identity,
                    crop: Crop::Original,
                    quality: 100,
                    filename_component: String::new(),
                    filename_mode: "prefix".into(),
                    output_dir: directory
                        .join(format!("{}-{}", format.extension(), width.unwrap_or(0)))
                        .to_string_lossy()
                        .to_string(),
                    collision_mode: CollisionMode::Error,
                })
                .expect("convert ICO");
                assert_eq!(
                    response.summary.success_count, 1,
                    "{name}: {:?}",
                    response.results
                );
                assert_eq!(response.summary.failure_count, 0);
                let output = image::open(response.results[0].output_path.as_ref().unwrap())
                    .expect("read ICO export");
                assert_eq!(
                    output.dimensions(),
                    (width.unwrap_or(size), width.unwrap_or(size))
                );
                if matches!(format, ExportFormat::Png) && width.is_none() {
                    let rgba = output.to_rgba8();
                    assert_eq!(rgba.get_pixel(0, 0).0, [40, 80, 120, alpha]);
                    let right_alpha = if name == "bitmap.ico" { 0 } else { alpha };
                    assert_eq!(rgba.get_pixel(size - 1, 0)[3], right_alpha);
                }
                if !matches!(format, ExportFormat::Jpeg) {
                    assert_eq!(
                        output.to_rgba8().get_pixel(0, 0)[3],
                        alpha,
                        "{name}: {} alpha",
                        format.label()
                    );
                }
            }
        }
        fs::remove_dir_all(directory).expect("remove ICO test directory");
    }

    #[test]
    fn reports_invalid_new_inputs_as_partial_batch_failures() {
        let directory =
            std::env::temp_dir().join(format!("bulkpixel-invalid-inputs-{}", std::process::id()));
        fs::create_dir_all(&directory).expect("create input directory");
        let valid = directory.join("valid.jxl");
        fs::write(
            &valid,
            include_bytes!("../tests/fixtures/rgb8-container.jxl"),
        )
        .expect("write valid input");
        let mut paths = vec![valid.to_string_lossy().to_string()];
        for extension in ["tiff", "gif", "jxl", "jp2", "ico"] {
            let path = directory.join(format!("broken.{extension}"));
            fs::write(&path, b"not an image").expect("write invalid input");
            paths.push(path.to_string_lossy().to_string());
        }
        let probe = super::probe_images(paths.clone()).expect("probe mixed batch");
        assert_eq!(probe.loaded.len(), 1);
        assert_eq!(probe.rejected.len(), 5);
        let response = super::convert_images(ConversionRequest {
            images: paths
                .into_iter()
                .map(|path| ConversionImageInput { path })
                .collect(),
            format: ExportFormat::Png,
            resize: ResizeOptions {
                width: None,
                height: None,
            },
            transform: Transform::Identity,
            crop: Crop::Original,
            quality: 100,
            filename_component: String::new(),
            filename_mode: "prefix".into(),
            output_dir: directory.join("exports").to_string_lossy().to_string(),
            collision_mode: CollisionMode::Error,
        })
        .expect("convert partial batch");
        assert_eq!(response.summary.success_count, 1);
        assert_eq!(response.summary.failure_count, 5);
        assert!(response.results[1..].iter().all(|result| !result.success
            && !result.message.is_empty()
            && result.output_path.is_none()));
        fs::remove_dir_all(directory).expect("remove input directory");
    }

    #[test]
    fn sanitizes_file_components() {
        assert_eq!(sanitize_component(" bulk:/demo* "), "bulk__demo_");
        assert_eq!(sanitize_component(".."), "");
    }

    #[test]
    fn rasterizes_svg_at_the_requested_size() {
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50">
            <rect width="100" height="50" fill="#ff0000" fill-opacity="0.5"/>
        </svg>"##;
        let tree =
            usvg::Tree::from_str(svg, &usvg::Options::default(), &usvg::Resolvers::default())
                .expect("valid SVG");
        let image = rasterize_svg(&tree, 400, 200).expect("rendered SVG");

        assert_eq!(image.dimensions(), (400, 200));
        assert_eq!(image.to_rgba8().get_pixel(200, 100).0, [255, 0, 0, 128]);
    }

    #[test]
    fn probes_and_converts_svg_with_system_fonts_and_relative_images() {
        let directory = tempfile::tempdir().expect("create SVG fixture directory");
        image::RgbaImage::from_pixel(2, 2, Rgba([255, 0, 0, 255]))
            .save(directory.path().join("relative.png"))
            .expect("write relative image");
        let source = directory.path().join("text.svg");
        fs::write(
            &source,
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="240" height="80">
                <image href="relative.png" width="20" height="20"/>
                <text x="40" y="60" font-family="serif" font-size="48">BulkPixel</text>
            </svg>"#,
        )
        .expect("write SVG fixture");
        let input = source.to_string_lossy().to_string();
        let probe = super::probe_images(vec![input.clone()]).expect("probe SVG");
        assert!(probe.rejected.is_empty());
        assert_eq!((probe.loaded[0].width, probe.loaded[0].height), (240, 80));
        let response = super::convert_images(ConversionRequest {
            images: vec![ConversionImageInput { path: input }],
            format: ExportFormat::Png,
            resize: ResizeOptions {
                width: Some(480),
                height: None,
            },
            transform: Transform::Identity,
            crop: Crop::Original,
            quality: 100,
            filename_component: String::new(),
            filename_mode: "prefix".into(),
            output_dir: directory
                .path()
                .join("output")
                .to_string_lossy()
                .to_string(),
            collision_mode: CollisionMode::Error,
        })
        .expect("convert SVG");
        assert_eq!(response.summary.success_count, 1, "{:?}", response.results);
        let image = image::open(response.results[0].output_path.as_ref().unwrap())
            .expect("read SVG export")
            .to_rgba8();
        assert_eq!(image.dimensions(), (480, 160));
        assert_eq!(image.get_pixel(10, 10).0, [255, 0, 0, 255]);
        assert!(
            image
                .enumerate_pixels()
                .any(|(x, _, pixel)| x >= 80 && pixel[3] != 0),
            "SVG text must render with system fonts"
        );
    }

    #[test]
    fn preserves_aspect_ratio_for_svg_resize_dimensions() {
        assert_eq!(resize_dimensions(100, 50, Some(350), None), (350, 175));
        assert_eq!(resize_dimensions(100, 50, None, Some(175)), (350, 175));
    }

    #[test]
    fn preserves_16_bit_channels_for_png_exports() {
        let pixels = ImageBuffer::from_fn(2, 2, |x, y| {
            Rgba([
                (x * 20_000 + y * 5_000) as u16,
                (x * 10_000 + y * 15_000) as u16,
                45_000,
                65_535,
            ])
        });
        let image = DynamicImage::ImageRgba16(pixels.clone());

        let encoded = PreparedExport::new(image.clone(), ExportFormat::Png)
            .encode_image(100)
            .expect("encode 16-bit PNG");
        let decoded = image::load_from_memory_with_format(&encoded, image::ImageFormat::Png)
            .expect("decode 16-bit PNG");
        assert_eq!(decoded.color(), ColorType::Rgba16);
        assert_eq!(decoded.to_rgba16(), pixels);

        let target = resize_dimensions(image.width(), image.height(), Some(4), None);
        let resized = resize_image(image, target);
        assert_eq!(resized.color(), ColorType::Rgba16);
        let resized_encoded = PreparedExport::new(resized, ExportFormat::Png)
            .encode_image(100)
            .expect("encode resized 16-bit PNG");
        let resized_decoded =
            image::load_from_memory_with_format(&resized_encoded, image::ImageFormat::Png)
                .expect("decode resized 16-bit PNG");
        assert_eq!(resized_decoded.color(), ColorType::Rgba16);
        assert_eq!(resized_decoded.dimensions(), (4, 4));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires native macOS HEIC codec services"]
    fn decodes_heic_with_native_srgb_rendering() {
        let directory = std::env::temp_dir().join(format!(
            "bulkpixel-heic-native-decode-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).expect("create HEIC test directory");
        let png_path = directory.join("source.png");
        let heic_path = directory.join("source.heic");
        let source = ImageBuffer::from_fn(64, 32, |_x, y| {
            if y < 16 {
                Rgba([240_u8, 16, 16, 255])
            } else {
                Rgba([16_u8, 16, 240, 255])
            }
        });
        source.save(&png_path).expect("write HEIC test source");
        let output = Command::new("/usr/bin/sips")
            .args(["-s", "format", "heic"])
            .arg(&png_path)
            .arg("--out")
            .arg(&heic_path)
            .output()
            .expect("run macOS HEIC encoder");
        assert!(
            output.status.success(),
            "sips failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );

        let decoded =
            super::load_raster_image(&heic_path, RenderTarget::File).expect("decode native HEIC");
        assert_eq!(decoded.dimensions(), (64, 32));
        assert_eq!(decoded.color(), ColorType::Rgba8);
        let decoded = decoded.to_rgba8();
        let top = decoded.get_pixel(32, 4);
        let bottom = decoded.get_pixel(32, 27);
        assert!(top[0] > 180 && top[2] < 80, "unexpected top pixel: {top:?}");
        assert!(
            bottom[2] > 180 && bottom[0] < 80,
            "unexpected bottom pixel: {bottom:?}"
        );

        let output_directory = directory.join("converted");
        let response = super::convert_images(ConversionRequest {
            images: vec![ConversionImageInput {
                path: heic_path.to_string_lossy().to_string(),
            }],
            format: ExportFormat::Png,
            resize: ResizeOptions {
                width: Some(32),
                height: None,
            },
            transform: Transform::Identity,
            crop: Crop::Original,
            quality: 100,
            filename_component: String::new(),
            filename_mode: "prefix".into(),
            output_dir: output_directory.to_string_lossy().to_string(),
            collision_mode: CollisionMode::Rename,
        })
        .expect("convert native HEIC through shared pipeline");
        assert_eq!(response.summary.success_count, 1);
        assert_eq!(response.summary.failure_count, 0);
        let converted =
            image::open(output_directory.join("source.png")).expect("open converted HEIC output");
        assert_eq!(converted.dimensions(), (32, 16));

        let rotated = transformed_png(&heic_path, Transform::Rotate90, None, None);
        assert_eq!(rotated.dimensions(), (32, 64));
        assert_eq!(rotated.get_pixel(27, 32), *top);
        assert_eq!(rotated.get_pixel(4, 32), *bottom);

        let external_fixture = std::env::var_os("BULKPIXEL_HEIC_FIXTURE");
        let fixture_path = external_fixture
            .as_ref()
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| {
                Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/test_images/test.heic")
            });
        let fixture = super::load_raster_image(&fixture_path, RenderTarget::File)
            .expect("decode HDR HEIC fixture");
        assert!(fixture.width() > 0 && fixture.height() > 0);
        assert_eq!(fixture.color(), ColorType::Rgba8);
        if let (Ok(expected_width), Ok(expected_height)) = (
            std::env::var("BULKPIXEL_HEIC_EXPECTED_WIDTH"),
            std::env::var("BULKPIXEL_HEIC_EXPECTED_HEIGHT"),
        ) {
            assert_eq!(
                fixture.dimensions(),
                (
                    expected_width.parse().expect("numeric expected HEIC width"),
                    expected_height
                        .parse()
                        .expect("numeric expected HEIC height"),
                )
            );
        } else if external_fixture.is_none() {
            assert_eq!(fixture.dimensions(), (3213, 5712));
        }

        let fixture_pixels = fixture.to_rgba8();
        let near_white_pixels = fixture_pixels
            .pixels()
            .filter(|pixel| pixel[0] >= 250 && pixel[1] >= 250 && pixel[2] >= 250)
            .count();
        let total_pixels = fixture_pixels.width() as usize * fixture_pixels.height() as usize;
        assert!(
            near_white_pixels.saturating_mul(500) < total_pixels,
            "HDR-to-SDR decoding clipped too many pixels to white: {near_white_pixels}/{}",
            total_pixels
        );

        let fixture_output_directory = directory.join("fixture-converted");
        let fixture_response = super::convert_images(ConversionRequest {
            images: vec![ConversionImageInput {
                path: fixture_path.to_string_lossy().to_string(),
            }],
            format: ExportFormat::Jpeg,
            resize: ResizeOptions {
                width: Some(64),
                height: None,
            },
            transform: Transform::Identity,
            crop: Crop::Original,
            quality: 90,
            filename_component: String::new(),
            filename_mode: "prefix".into(),
            output_dir: fixture_output_directory.to_string_lossy().to_string(),
            collision_mode: CollisionMode::Rename,
        })
        .expect("convert HDR HEIC fixture");
        assert_eq!(fixture_response.summary.success_count, 1);
        assert_eq!(fixture_response.summary.failure_count, 0);

        fs::remove_dir_all(directory).expect("remove HEIC test directory");
    }

    #[test]
    fn increments_duplicate_names() {
        let mut reserved = HashSet::new();
        let first = next_available_output_path(
            Path::new("/tmp"),
            "bulk_",
            "prefix",
            Path::new("/images/photo.png"),
            "jpg",
            &CollisionMode::Rename,
            &mut reserved,
        )
        .expect("first output path");
        let second = next_available_output_path(
            Path::new("/tmp"),
            "bulk_",
            "prefix",
            Path::new("/images/photo.png"),
            "jpg",
            &CollisionMode::Rename,
            &mut reserved,
        )
        .expect("second output path");

        assert!(first.ends_with("bulk_photo.jpg"));
        assert!(second.ends_with("bulk_photo_1.jpg"));
    }

    #[test]
    fn applies_postfix_mode() {
        let mut reserved = HashSet::new();
        let result = next_available_output_path(
            Path::new("/tmp"),
            "_v1",
            "postfix",
            Path::new("/images/photo.png"),
            "jpg",
            &CollisionMode::Rename,
            &mut reserved,
        )
        .expect("output path");

        assert!(result.ends_with("photo_v1.jpg"));
    }

    #[test]
    fn rejects_duplicate_exact_names_when_requested() {
        let mut reserved = HashSet::new();
        let first = next_available_output_path(
            Path::new("/tmp"),
            "bulk_",
            "prefix",
            Path::new("/images/photo.png"),
            "jpg",
            &CollisionMode::Error,
            &mut reserved,
        );
        let second = next_available_output_path(
            Path::new("/tmp"),
            "bulk_",
            "prefix",
            Path::new("/images/photo.png"),
            "jpg",
            &CollisionMode::Error,
            &mut reserved,
        );

        assert!(first.is_ok());
        assert!(second.is_err());
    }
}
