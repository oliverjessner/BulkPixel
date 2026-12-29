mod crop_options;

use std::{collections::HashSet, env, path::Path, time::Instant};

use crop_options::{crop_label, CropOptions};

use crate::{
    crop::Crop,
    image_pipeline::{convert_images, format_label_from_extension, preset_requests},
    magic_directories::{
        delete_magic_directory_for_cli, list_magic_directories_for_cli,
        save_magic_directory_for_cli,
    },
    models::{
        validate_multiple_preset_markers, CollisionMode, ConversionImageInput, ConversionPreset,
        ConversionRequest, ConversionResponse, ConversionStatistics, ExportFormat, MagicDirectory,
        ResizeOptions, SaveMagicDirectoryRequest, SavePresetRequest, Transform,
    },
    presets::{
        delete_preset_by_name_for_cli, find_preset_by_name_for_cli, list_presets_for_cli,
        load_statistics_for_cli, record_cli_usage_for_cli, record_conversion_statistics_for_cli,
        save_preset_for_cli,
    },
    url_import::{import_urls, Cancellation, DownloadSettings, DownloadStore, ImportStatus},
};

const HELP_TEXT: &str = concat!(
    "BulkPixel CLI ",
    env!("CARGO_PKG_VERSION"),
    "

Usage:
  bulkpixel convert --input <file...> --output-dir <dir> [options]
  bulkpixel convert --url <http(s)-url...> --output-dir <dir> [--url-max-mb <1-200>] [options]
  bulkpixel convert --preset <name...> --input <file...> [transform and crop options for one preset] [--silent]
  bulkpixel presets list
  bulkpixel presets create --name <name> --output-dir <dir> --format <format> [options]
  bulkpixel presets update --name <name> [options]
  bulkpixel presets duplicate --name <name> --new-name <copy> [options]
  bulkpixel presets delete --name <name>
  bulkpixel watched-folders list
  bulkpixel watched-folders create --name <name> --path <dir> --formats <format...> --presets <name...>
  bulkpixel watched-folders update --id <id> [options]
  bulkpixel watched-folders delete --id <id>
  bulkpixel stats
  bulkpixel browser install --extension-id <id> [--browser chrome|chromium|brave|edge]
  bulkpixel browser uninstall [--browser chrome|chromium|brave|edge]
  bulkpixel --help
  bulkpixel --version

Input formats:
  jpeg (jpg), png, webp, avif, svg, heic (heif), tiff (tif), gif, jxl (JPEG XL), jp2 (JPEG 2000), ico
  Animated GIF/JPEG XL: first frame only. Multipage TIFF: first page only.
  ICO: highest color depth, then largest size; one image per file.

Export formats:
  jpeg, png, webp, avif

Transform options for convert and presets create, update and duplicate:
  --rotate <90|180|270>  Rotate clockwise in degrees
  --flip-horizontal      Swap left and right
  --flip-vertical        Swap top and bottom
  --reset-transform      Restore the original orientation
  Operations run left to right before cropping and resizing. Supplied options replace the saved
  transform. With convert --preset this override is temporary and requires one preset.

Crop options for convert and presets create, update and duplicate:
  --crop-ratio W:H       Keep the largest matching area (e.g. 16:9)
  --crop-size WxH        Extract an exact pixel area (e.g. 1200x630)
  --crop-edges T,R,B,L   Remove pixels from top, right, bottom and left
  --reset-crop           Keep the entire transformed image
  Choose one mode. Omitting it preserves the saved crop. With convert --preset
  the override is temporary and requires one preset.
  Ratio and size accept one position option:
  --crop-anchor <name>   top-left, top-center, top-right, center-left, center (default),
                         center-right, bottom-left, bottom-center or bottom-right
  --crop-position X,Y    Fractions of the available movement from 0 to 1 (e.g. 0.25,0.75)

Watched formats:
  jpeg (jpg), png, webp, avif, svg, heic (heif), tiff (tif), gif, jxl, jp2, ico

Watched-folder overwrite options:
  --overwrite     Replace existing output files (default: off)
  --no-overwrite  Keep existing files and choose unique filenames

URL import:
  --url <url...>       Import images or all website images (can mix with --input)
  --url-max-mb <size>  Maximum download size per image, default 50 MB (1-200)
  --url-images-only    Reject website responses (used by Send to BulkPixel)
  Public HTTP/HTTPS only; 30-second timeout, at most 5 redirects. Ctrl+C cancels downloads.
"
);

#[derive(Debug, Default)]
struct ConvertOptions {
    inputs: Vec<String>,
    urls: Vec<String>,
    url_max_mb: Option<u64>,
    url_images_only: bool,
    preset_names: Vec<String>,
    output_dir: Option<String>,
    width: Option<String>,
    height: Option<String>,
    format: Option<String>,
    quality: Option<String>,
    transform: Option<Transform>,
    crop: Option<Crop>,
    prefix: Option<String>,
    postfix: Option<String>,
    overwrite: bool,
    silent: bool,
}

#[derive(Debug, Default)]
struct PresetOptions {
    name: Option<String>,
    new_name: Option<String>,
    output_dir: Option<String>,
    width: Option<String>,
    height: Option<String>,
    format: Option<String>,
    quality: Option<String>,
    transform: Option<Transform>,
    crop: Option<Crop>,
    prefix: Option<String>,
    postfix: Option<String>,
}

#[derive(Debug, Default)]
struct MagicDirectoryOptions {
    id: Option<String>,
    name: Option<String>,
    path: Option<String>,
    formats: Vec<String>,
    preset_names: Vec<String>,
    enabled: Option<bool>,
    overwrite: Option<bool>,
}

#[derive(Debug)]
struct ConversionReport {
    label: Option<String>,
    input_format: String,
    output_format: String,
    output_folder: String,
    response: ConversionResponse,
}

pub fn run_from_env() -> i32 {
    let args = env::args().skip(1).collect::<Vec<_>>();

    match execute(args) {
        Ok(exit_code) => exit_code,
        Err(error) => {
            eprintln!("Error: {error}");
            1
        }
    }
}

fn execute(args: Vec<String>) -> Result<i32, String> {
    if args.is_empty() || args[0] == "--help" || args[0] == "-h" {
        println!("{HELP_TEXT}");
        return Ok(0);
    }

    if args[0] == "--version" || args[0] == "-V" {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return Ok(0);
    }

    match args[0].as_str() {
        "convert" => handle_convert(&args[1..]),
        "presets" => handle_presets(&args[1..]),
        "watched-folders" | "magic-directories" => handle_magic_directories(&args[1..]),
        "stats" => handle_stats(&args[1..]),
        "browser" => crate::browser_host::handle_cli(&args[1..]),
        command => Err(format!("Unknown command: {command}")),
    }
}

fn handle_magic_directories(args: &[String]) -> Result<i32, String> {
    let Some(command) = args.first() else {
        return Err("Missing watched-folders command.".into());
    };
    if command == "--help" || command == "-h" {
        println!("{HELP_TEXT}");
        return Ok(0);
    }

    match command.as_str() {
        "list" => {
            let directories =
                list_magic_directories_for_cli().map_err(|error| error.to_string())?;
            print_magic_directories(&directories);
            Ok(0)
        }
        "create" => {
            let options = parse_magic_directory_options(&args[1..])?;
            let request = build_create_magic_directory_request(options)?;
            let directory =
                save_magic_directory_for_cli(request).map_err(|error| error.to_string())?;
            println!("Watched folder created: {}", directory.name);
            Ok(0)
        }
        "update" => {
            let options = parse_magic_directory_options(&args[1..])?;
            let request = build_update_magic_directory_request(options)?;
            let directory =
                save_magic_directory_for_cli(request).map_err(|error| error.to_string())?;
            println!("Watched folder updated: {}", directory.name);
            Ok(0)
        }
        "delete" => {
            let options = parse_magic_directory_options(&args[1..])?;
            let id = parse_magic_directory_id(options.id.as_deref())?;
            delete_magic_directory_for_cli(id).map_err(|error| error.to_string())?;
            println!("Watched folder deleted: {id}");
            Ok(0)
        }
        other => Err(format!("Unknown watched-folders command: {other}")),
    }
}

fn handle_convert(args: &[String]) -> Result<i32, String> {
    if args.iter().any(|arg| arg == "--help" || arg == "-h") {
        println!("{HELP_TEXT}");
        return Ok(0);
    }

    let mut options = parse_convert_options(args)?;
    let mut local = Vec::new();
    for input in options.inputs.drain(..) {
        if input.to_ascii_lowercase().starts_with("http://")
            || input.to_ascii_lowercase().starts_with("https://")
        {
            options.urls.push(input);
        } else {
            local.push(input);
        }
    }
    options.inputs = local;
    let mut downloaded = None;
    let mut import_failures = false;
    if !options.urls.is_empty() {
        // Validate conversion options before making any network requests.
        if options.preset_names.is_empty() {
            parse_optional_format(options.format.as_deref())?;
            parse_optional_quality(options.quality.as_deref())?;
            parse_resize(options.width.as_deref(), options.height.as_deref())?;
            parse_filename_options(options.prefix.as_deref(), options.postfix.as_deref())?;
            if options
                .output_dir
                .as_ref()
                .is_none_or(|directory| directory.trim().is_empty())
            {
                return Err("--output-dir is required.".into());
            }
        } else {
            let presets = load_requested_presets(&options.preset_names)?;
            if presets.len() > 1 {
                validate_multiple_preset_markers(&presets)?;
            }
        }
        let settings = DownloadSettings {
            max_megabytes: options.url_max_mb.unwrap_or(50),
            images_only: options.url_images_only,
        }
        .validate()?;
        let store = DownloadStore::cli_store()?;
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .map_err(|_| "The image downloader could not start.")?;
        let cancel = Cancellation::default();
        let urls = std::mem::take(&mut options.urls);
        let response = runtime.block_on(async {
            let batch = import_urls(&store, urls, settings, &cancel, |item| {
                if !options.silent
                    && matches!(item.status, ImportStatus::Failed | ImportStatus::Canceled)
                {
                    eprintln!("URL image {}: {}", item.index + 1, item.message);
                }
            });
            tokio::pin!(batch);
            tokio::select! {
                result = &mut batch => result,
                _ = tokio::signal::ctrl_c() => { cancel.cancel(); batch.await }
            }
        })?;
        for item in response.items {
            if let Some(image) = item.image {
                options.inputs.push(image.path);
            } else if matches!(item.status, ImportStatus::Failed | ImportStatus::Canceled) {
                import_failures = true;
            }
        }
        downloaded = Some(store);
        if options.inputs.is_empty() {
            return Ok(1);
        }
    }
    let result = if options.preset_names.is_empty() {
        run_direct_conversion(options)
    } else {
        run_preset_conversion(options)
    };
    drop(downloaded);
    result.map(|code| if import_failures { 1 } else { code })
}

fn run_direct_conversion(options: ConvertOptions) -> Result<i32, String> {
    let request = build_direct_conversion_request(&options)?;
    let input_format = input_format_label(&options.inputs);
    let format = request.format.clone();
    let output_format = format.label().to_string();
    let output_dir = request.output_dir.clone();

    let started_at = Instant::now();
    let response = convert_images(request).map_err(|error| error.to_string())?;
    record_statistics(&format, &response, started_at, options.silent);
    record_cli_usage(&response, options.silent);
    let has_failures = response.summary.failure_count > 0;
    let report = ConversionReport {
        label: None,
        input_format,
        output_format,
        output_folder: output_dir,
        response,
    };

    if !options.silent {
        print_single_conversion_report(&report);
    }

    Ok(if has_failures { 1 } else { 0 })
}

fn build_direct_conversion_request(options: &ConvertOptions) -> Result<ConversionRequest, String> {
    let inputs = require_inputs(&options.inputs)?;
    let output_dir = options
        .output_dir
        .clone()
        .ok_or_else(|| "--output-dir is required.".to_string())?;
    let format = parse_optional_format(options.format.as_deref())?.unwrap_or(ExportFormat::Webp);
    let quality = parse_optional_quality(options.quality.as_deref())?.unwrap_or(100);
    let resize = parse_resize(options.width.as_deref(), options.height.as_deref())?;
    let (filename_mode, filename_component) =
        parse_filename_options(options.prefix.as_deref(), options.postfix.as_deref())?;
    let collision_mode = if options.overwrite {
        CollisionMode::Overwrite
    } else {
        CollisionMode::Error
    };

    Ok(ConversionRequest {
        images: conversion_inputs(inputs),
        format,
        resize,
        quality,
        transform: options.transform.unwrap_or_default(),
        crop: options.crop.unwrap_or_default(),
        filename_component,
        filename_mode,
        output_dir,
        collision_mode,
    })
}

fn run_preset_conversion(options: ConvertOptions) -> Result<i32, String> {
    let inputs = require_inputs(&options.inputs)?;
    let mut presets = load_requested_presets(&options.preset_names)?;
    if let [preset] = presets.as_mut_slice() {
        preset.transform = options.transform.unwrap_or(preset.transform);
        preset.crop = options.crop.unwrap_or(preset.crop);
    }

    let input_format = input_format_label(&inputs);
    let requests = preset_requests(&conversion_inputs(inputs), &presets, CollisionMode::Error)?;
    let mut reports = Vec::with_capacity(presets.len());
    let mut cli_usage_recorded = false;

    for (preset, request) in presets.into_iter().zip(requests) {
        let format = request.format.clone();
        let output_format = format.label().to_string();
        let started_at = Instant::now();
        let response = convert_images(request).map_err(|error| error.to_string())?;
        record_statistics(&format, &response, started_at, options.silent);
        if !cli_usage_recorded && response.summary.success_count > 0 {
            record_cli_usage(&response, options.silent);
            cli_usage_recorded = true;
        }

        reports.push(ConversionReport {
            label: Some(preset.name),
            input_format: input_format.clone(),
            output_format,
            output_folder: preset.output_directory,
            response,
        });
    }

    let has_failures = reports
        .iter()
        .any(|report| report.response.summary.failure_count > 0);

    if !options.silent {
        if reports.len() == 1 {
            print_single_conversion_report(&reports[0]);
        } else {
            print_multi_preset_report(&reports);
        }
    }

    Ok(if has_failures { 1 } else { 0 })
}

fn handle_presets(args: &[String]) -> Result<i32, String> {
    let Some(command) = args.first() else {
        return Err("Missing presets command.".into());
    };

    if args.iter().any(|arg| arg == "--help" || arg == "-h") {
        println!("{HELP_TEXT}");
        return Ok(0);
    }

    match command.as_str() {
        "list" => {
            if let Some(flag) = args.get(1) {
                return Err(format!("Unknown presets list flag: {flag}"));
            }
            let presets = list_presets_for_cli().map_err(|error| error.to_string())?;
            print_presets(&presets);
            Ok(0)
        }
        "create" => {
            let options = parse_preset_options(command, &args[1..])?;
            let request = build_create_preset_request(options)?;
            let preset = save_preset_for_cli(request).map_err(|error| error.to_string())?;
            println!("Preset created: {}", preset.name);
            Ok(0)
        }
        "update" | "duplicate" => {
            let mut options = parse_preset_options(command, &args[1..])?;
            let new_name = options.new_name.take();
            let mut request = update_preset_request(options)?;
            let action = if command == "duplicate" {
                request.id = None;
                request.name = new_name.ok_or("--new-name is required for presets duplicate.")?;
                "duplicated"
            } else {
                "updated"
            };
            let preset = save_preset_for_cli(request).map_err(|error| error.to_string())?;
            println!("Preset {action}: {}", preset.name);
            Ok(0)
        }
        "delete" => {
            let options = parse_preset_options(command, &args[1..])?;
            let name = options
                .name
                .ok_or_else(|| "--name is required.".to_string())?;
            delete_preset_by_name_for_cli(&name).map_err(|error| error.to_string())?;
            println!("Preset deleted: {name}");
            Ok(0)
        }
        other => Err(format!("Unknown presets command: {other}")),
    }
}

fn handle_stats(args: &[String]) -> Result<i32, String> {
    if args.iter().any(|arg| arg == "--help" || arg == "-h") {
        println!("{HELP_TEXT}");
        return Ok(0);
    }

    let statistics = load_statistics_for_cli().map_err(|error| error.to_string())?;
    print_statistics(&statistics);
    Ok(0)
}

// None means no override. An explicit reset (or operations that cancel out)
// must replace a saved transform with identity.
fn take_transform(
    args: &[String],
    index: usize,
    current: &mut Option<Transform>,
) -> Result<Option<usize>, String> {
    let (operation, next) = match args[index].as_str() {
        "--rotate" => {
            let (value, next) = take_one_value(args, index)?;
            let rotation = match value.as_str() {
                "90" => Transform::Rotate90,
                "180" => Transform::Rotate180,
                "270" => Transform::Rotate270,
                _ => {
                    return Err(format!(
                        "Invalid --rotate value '{value}'. Use 90, 180 or 270 clockwise degrees."
                    ))
                }
            };
            (rotation, next)
        }
        "--flip-horizontal" => (Transform::FlipHorizontal, index + 1),
        "--flip-vertical" => (Transform::FlipVertical, index + 1),
        "--reset-transform" => {
            *current = Some(Transform::Identity);
            return Ok(Some(index + 1));
        }
        _ => return Ok(None),
    };
    *current = Some(current.unwrap_or_default().then(operation));
    Ok(Some(next))
}

fn parse_convert_options(args: &[String]) -> Result<ConvertOptions, String> {
    let mut options = ConvertOptions {
        format: Some("webp".into()),
        quality: Some("100".into()),
        ..Default::default()
    };
    let mut crop = CropOptions::default();
    let mut index = 0_usize;

    while index < args.len() {
        if let Some(next) = crop.take(args, index)? {
            index = next;
            continue;
        }
        if let Some(next) = take_transform(args, index, &mut options.transform)? {
            index = next;
            continue;
        }
        match args[index].as_str() {
            "--url" => {
                let (values, next_index) = take_values(args, index)?;
                options.urls.extend(values);
                index = next_index;
            }
            "--url-max-mb" => {
                let (value, next_index) = take_one_value(args, index)?;
                let max_megabytes = value
                    .parse()
                    .map_err(|_| "--url-max-mb must be a whole number between 1 and 200.")?;
                options.url_max_mb = Some(
                    DownloadSettings {
                        max_megabytes,
                        ..Default::default()
                    }
                    .validate()?
                    .max_megabytes,
                );
                index = next_index;
            }
            "--url-images-only" => {
                options.url_images_only = true;
                index += 1;
            }
            "--input" => {
                let (values, next_index) = take_values(args, index)?;
                options.inputs = values;
                index = next_index;
            }
            "--preset" => {
                let (values, next_index) = take_values(args, index)?;
                options.preset_names.extend(values);
                index = next_index;
            }
            "--output-dir" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.output_dir = Some(value);
                index = next_index;
            }
            "--width" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.width = Some(value);
                index = next_index;
            }
            "--height" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.height = Some(value);
                index = next_index;
            }
            "--format" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.format = Some(value);
                index = next_index;
            }
            "--quality" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.quality = Some(value);
                index = next_index;
            }
            "--prefix" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.prefix = Some(value);
                index = next_index;
            }
            "--postfix" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.postfix = Some(value);
                index = next_index;
            }
            "--overwrite" => {
                options.overwrite = true;
                index += 1;
            }
            "--silent" => {
                options.silent = true;
                index += 1;
            }
            flag => return Err(format!("Unknown convert flag: {flag}")),
        }
    }

    options.crop = crop.finish()?;
    if options.preset_names.len() > 1 && (options.transform.is_some() || options.crop.is_some()) {
        return Err("Transform and crop overrides require a single preset. Multiple presets use their own saved settings.".into());
    }
    Ok(options)
}

fn parse_preset_options(command: &str, args: &[String]) -> Result<PresetOptions, String> {
    let mut options = PresetOptions::default();
    let mut crop = CropOptions::default();
    let mut index = 0_usize;

    while index < args.len() {
        if command != "delete" {
            if let Some(next) = crop.take(args, index)? {
                index = next;
                continue;
            }
            if let Some(next) = take_transform(args, index, &mut options.transform)? {
                index = next;
                continue;
            }
        }
        match args[index].as_str() {
            "--new-name" if command == "duplicate" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.new_name = Some(value);
                index = next_index;
            }
            "--name" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.name = Some(value);
                index = next_index;
            }
            "--output-dir" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.output_dir = Some(value);
                index = next_index;
            }
            "--width" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.width = Some(value);
                index = next_index;
            }
            "--height" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.height = Some(value);
                index = next_index;
            }
            "--format" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.format = Some(value);
                index = next_index;
            }
            "--quality" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.quality = Some(value);
                index = next_index;
            }
            "--prefix" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.prefix = Some(value);
                index = next_index;
            }
            "--postfix" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.postfix = Some(value);
                index = next_index;
            }
            flag => return Err(format!("Unknown presets flag: {flag}")),
        }
    }

    options.crop = crop.finish()?;
    Ok(options)
}

fn parse_magic_directory_options(args: &[String]) -> Result<MagicDirectoryOptions, String> {
    let mut options = MagicDirectoryOptions::default();
    let mut index = 0_usize;

    while index < args.len() {
        match args[index].as_str() {
            "--id" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.id = Some(value);
                index = next_index;
            }
            "--name" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.name = Some(value);
                index = next_index;
            }
            "--path" => {
                let (value, next_index) = take_one_value(args, index)?;
                options.path = Some(value);
                index = next_index;
            }
            "--formats" => {
                let (values, next_index) = take_values(args, index)?;
                options.formats = values;
                index = next_index;
            }
            "--presets" => {
                let (values, next_index) = take_values(args, index)?;
                options.preset_names = values;
                index = next_index;
            }
            "--enabled" => {
                if options.enabled == Some(false) {
                    return Err("Use either --enabled or --disabled, not both.".into());
                }
                options.enabled = Some(true);
                index += 1;
            }
            "--disabled" => {
                if options.enabled == Some(true) {
                    return Err("Use either --enabled or --disabled, not both.".into());
                }
                options.enabled = Some(false);
                index += 1;
            }
            "--overwrite" => {
                if options.overwrite == Some(false) {
                    return Err("Use either --overwrite or --no-overwrite, not both.".into());
                }
                options.overwrite = Some(true);
                index += 1;
            }
            "--no-overwrite" => {
                if options.overwrite == Some(true) {
                    return Err("Use either --overwrite or --no-overwrite, not both.".into());
                }
                options.overwrite = Some(false);
                index += 1;
            }
            flag => return Err(format!("Unknown watched-folders flag: {flag}")),
        }
    }

    Ok(options)
}

fn build_create_magic_directory_request(
    options: MagicDirectoryOptions,
) -> Result<SaveMagicDirectoryRequest, String> {
    let name = options
        .name
        .ok_or_else(|| "--name is required.".to_string())?;
    let path = options
        .path
        .ok_or_else(|| "--path is required.".to_string())?;
    if options.formats.is_empty() {
        return Err("--formats is required.".into());
    }
    let presets = load_requested_presets(&options.preset_names)?;
    if presets.len() > 1 {
        validate_multiple_preset_markers(&presets)?;
    }

    Ok(SaveMagicDirectoryRequest {
        id: None,
        name,
        path,
        formats: options.formats,
        preset_ids: presets.into_iter().map(|preset| preset.id).collect(),
        enabled: options.enabled.unwrap_or(true),
        overwrite: options.overwrite.unwrap_or(false),
    })
}

fn build_update_magic_directory_request(
    options: MagicDirectoryOptions,
) -> Result<SaveMagicDirectoryRequest, String> {
    let id = parse_magic_directory_id(options.id.as_deref())?;
    let existing = list_magic_directories_for_cli()
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|directory| directory.id == id)
        .ok_or_else(|| "Watched folder not found.".to_string())?;

    build_update_magic_directory_request_from_existing(options, existing)
}

fn build_update_magic_directory_request_from_existing(
    options: MagicDirectoryOptions,
    existing: MagicDirectory,
) -> Result<SaveMagicDirectoryRequest, String> {
    let preset_ids = if options.preset_names.is_empty() {
        existing.preset_ids
    } else {
        let presets = load_requested_presets(&options.preset_names)?;
        if presets.len() > 1 {
            validate_multiple_preset_markers(&presets)?;
        }
        presets.into_iter().map(|preset| preset.id).collect()
    };

    Ok(SaveMagicDirectoryRequest {
        id: Some(existing.id),
        name: options.name.unwrap_or(existing.name),
        path: options.path.unwrap_or(existing.path),
        formats: if options.formats.is_empty() {
            existing.formats
        } else {
            options.formats
        },
        preset_ids,
        enabled: options.enabled.unwrap_or(existing.enabled),
        overwrite: options.overwrite.unwrap_or(existing.overwrite),
    })
}

fn parse_magic_directory_id(value: Option<&str>) -> Result<i64, String> {
    value
        .ok_or_else(|| "--id is required.".to_string())?
        .parse::<i64>()
        .ok()
        .filter(|id| *id > 0)
        .ok_or_else(|| "--id must be a positive number.".to_string())
}

fn take_values(args: &[String], flag_index: usize) -> Result<(Vec<String>, usize), String> {
    let flag = &args[flag_index];
    let mut index = flag_index + 1;
    let mut values = Vec::new();

    while index < args.len() && !args[index].starts_with("--") {
        values.push(args[index].clone());
        index += 1;
    }

    if values.is_empty() {
        return Err(format!("{flag} expects at least one value."));
    }

    Ok((values, index))
}

fn take_one_value(args: &[String], flag_index: usize) -> Result<(String, usize), String> {
    let flag = &args[flag_index];
    let (values, next_index) = take_values(args, flag_index)?;

    if values.len() != 1 {
        return Err(format!("{flag} expects exactly one value."));
    }

    Ok((values[0].clone(), next_index))
}

fn build_create_preset_request(options: PresetOptions) -> Result<SavePresetRequest, String> {
    let name = options
        .name
        .ok_or_else(|| "--name is required.".to_string())?;
    let output_directory = options
        .output_dir
        .ok_or_else(|| "--output-dir is required.".to_string())?;
    let format = options
        .format
        .as_deref()
        .ok_or_else(|| "--format is required.".to_string())
        .and_then(parse_format)?;
    let quality = parse_optional_quality(options.quality.as_deref())?.unwrap_or(100);
    let (resize_mode, width, height) =
        preset_resize_options(options.width.as_deref(), options.height.as_deref())?;
    let (filename_mode, filename_component) =
        parse_filename_options(options.prefix.as_deref(), options.postfix.as_deref())?;

    Ok(SavePresetRequest {
        id: None,
        name,
        format: format_to_preset_value(&format),
        resize_mode,
        width,
        height,
        quality,
        transform: options.transform.unwrap_or_default(),
        crop: options.crop.unwrap_or_default(),
        filename_component,
        filename_mode,
        output_directory,
    })
}

fn update_preset_request(options: PresetOptions) -> Result<SavePresetRequest, String> {
    let name = options
        .name
        .clone()
        .ok_or_else(|| "--name is required.".to_string())?;
    let existing = find_preset_by_name_for_cli(&name).map_err(|error| error.to_string())?;
    let mut request = SavePresetRequest {
        id: Some(existing.id),
        name: existing.name,
        format: existing.format,
        resize_mode: existing.resize_mode,
        width: existing.width,
        height: existing.height,
        quality: existing.quality,
        transform: options.transform.unwrap_or(existing.transform),
        crop: options.crop.unwrap_or(existing.crop),
        filename_component: existing.filename_component,
        filename_mode: existing.filename_mode,
        output_directory: existing.output_directory,
    };

    if let Some(format) = options.format.as_deref() {
        request.format = format_to_preset_value(&parse_format(format)?);
    }

    if options.width.is_some() || options.height.is_some() {
        let (resize_mode, width, height) =
            preset_resize_options(options.width.as_deref(), options.height.as_deref())?;
        request.resize_mode = resize_mode;
        request.width = width;
        request.height = height;
    }

    if let Some(quality) = parse_optional_quality(options.quality.as_deref())? {
        request.quality = quality;
    }

    if let Some(output_directory) = options.output_dir {
        request.output_directory = output_directory;
    }

    if options.prefix.is_some() || options.postfix.is_some() {
        let (filename_mode, filename_component) =
            parse_filename_options(options.prefix.as_deref(), options.postfix.as_deref())?;
        request.filename_mode = filename_mode;
        request.filename_component = filename_component;
    }

    Ok(request)
}

fn require_inputs(inputs: &[String]) -> Result<Vec<String>, String> {
    if inputs.is_empty() {
        return Err("--input is required.".into());
    }

    Ok(inputs.to_vec())
}

fn conversion_inputs(inputs: Vec<String>) -> Vec<ConversionImageInput> {
    inputs
        .into_iter()
        .map(|path| ConversionImageInput { path })
        .collect()
}

fn parse_optional_format(value: Option<&str>) -> Result<Option<ExportFormat>, String> {
    value.map(parse_format).transpose()
}

fn parse_format(value: &str) -> Result<ExportFormat, String> {
    match value.trim().to_ascii_lowercase().as_str() {
        "jpeg" | "jpg" => Ok(ExportFormat::Jpeg),
        "png" => Ok(ExportFormat::Png),
        "webp" => Ok(ExportFormat::Webp),
        "avif" => Ok(ExportFormat::Avif),
        _ => Err(format!("Unsupported format: {value}")),
    }
}

fn format_to_preset_value(format: &ExportFormat) -> String {
    match format {
        ExportFormat::Jpeg => "jpeg",
        ExportFormat::Png => "png",
        ExportFormat::Webp => "webp",
        ExportFormat::Avif => "avif",
    }
    .into()
}

fn parse_optional_quality(value: Option<&str>) -> Result<Option<u8>, String> {
    value.map(parse_quality).transpose()
}

fn parse_quality(value: &str) -> Result<u8, String> {
    let quality = value
        .parse::<u8>()
        .map_err(|_| "Quality must be a number between 1 and 100.".to_string())?;

    if !(1..=100).contains(&quality) {
        return Err("Quality must be between 1 and 100.".into());
    }

    Ok(quality)
}

fn parse_resize(width: Option<&str>, height: Option<&str>) -> Result<ResizeOptions, String> {
    if width.is_some() && height.is_some() {
        return Err("Use either --width or --height, not both.".into());
    }

    Ok(ResizeOptions {
        width: width.map(parse_dimension).transpose()?,
        height: height.map(parse_dimension).transpose()?,
    })
}

fn preset_resize_options(
    width: Option<&str>,
    height: Option<&str>,
) -> Result<(String, Option<u32>, Option<u32>), String> {
    let resize = parse_resize(width, height)?;

    match (resize.width, resize.height) {
        (Some(width), None) => Ok(("width".into(), Some(width), None)),
        (None, Some(height)) => Ok(("height".into(), None, Some(height))),
        _ => Ok(("none".into(), None, None)),
    }
}

fn parse_dimension(value: &str) -> Result<u32, String> {
    let dimension = value
        .parse::<u32>()
        .map_err(|_| "Width and height must be numbers between 1 and 9999.".to_string())?;

    if !(1..=9999).contains(&dimension) {
        return Err("Width and height must be between 1 and 9999.".into());
    }

    Ok(dimension)
}

fn parse_filename_options(
    prefix: Option<&str>,
    postfix: Option<&str>,
) -> Result<(String, String), String> {
    let prefix = prefix.map(str::trim).filter(|value| !value.is_empty());
    let postfix = postfix.map(str::trim).filter(|value| !value.is_empty());

    match (prefix, postfix) {
        (Some(_), Some(_)) => Err("Use either --prefix or --postfix, not both.".into()),
        (Some(prefix), None) => Ok(("prefix".into(), prefix.into())),
        (None, Some(postfix)) => Ok(("postfix".into(), postfix.into())),
        (None, None) => Ok(("prefix".into(), String::new())),
    }
}

fn load_requested_presets(names: &[String]) -> Result<Vec<ConversionPreset>, String> {
    if names.is_empty() {
        return Err("--preset expects at least one preset name.".into());
    }

    names
        .iter()
        .map(|name| find_preset_by_name_for_cli(name).map_err(|error| error.to_string()))
        .collect()
}

fn record_statistics(
    format: &ExportFormat,
    response: &ConversionResponse,
    started_at: Instant,
    silent: bool,
) {
    if let Err(error) = record_conversion_statistics_for_cli(
        format,
        &response.summary,
        started_at.elapsed().as_millis(),
    ) {
        if !silent {
            eprintln!("Warning: failed to update statistics: {error}");
        }
    }
}

fn record_cli_usage(response: &ConversionResponse, silent: bool) {
    if response.summary.success_count == 0 {
        return;
    }

    if let Err(error) = record_cli_usage_for_cli() {
        if !silent {
            eprintln!("Warning: failed to update CLI usage statistics: {error}");
        }
    }
}

fn input_format_label(inputs: &[String]) -> String {
    let mut labels = HashSet::new();

    for input in inputs {
        labels.insert(format_label_from_path(input));
    }

    if labels.len() == 1 {
        labels.into_iter().next().unwrap_or_else(|| "IMAGE".into())
    } else {
        "MIXED".into()
    }
}

fn format_label_from_path(path: &str) -> String {
    format_label_from_extension(Path::new(path)).to_ascii_uppercase()
}

fn print_single_conversion_report(report: &ConversionReport) {
    println!("BulkPixel Conversion Complete");
    println!("-----------------------------");

    if let Some(label) = &report.label {
        println!("Preset: {label}");
    }

    println!(
        "Images: {}/{} converted",
        report.response.summary.success_count,
        report.response.results.len()
    );
    println!(
        "Format: {} {} {}",
        report.input_format,
        format_arrow(),
        report.output_format
    );
    println!(
        "Input: {}",
        format_bytes(report.response.summary.total_original_size)
    );
    println!(
        "Output: {}",
        format_bytes(report.response.summary.total_converted_size)
    );
    println!("Saved: {}", format_bytes(saved_bytes(&report.response)));
    println!("Output Folder: {}", report.output_folder);
    print_failure_messages(&report.response);
}

fn print_multi_preset_report(reports: &[ConversionReport]) {
    println!("BulkPixel Conversion Complete");
    println!("-----------------------------");
    println!(
        "Presets: {}",
        reports
            .iter()
            .filter_map(|report| report.label.as_deref())
            .collect::<Vec<_>>()
            .join(", ")
    );

    for report in reports {
        println!();
        if let Some(label) = &report.label {
            println!("{label}");
        }
        println!(
            "Images: {}/{} converted",
            report.response.summary.success_count,
            report.response.results.len()
        );
        println!(
            "Format: {} {} {}",
            report.input_format,
            format_arrow(),
            report.output_format
        );
        println!("Saved: {}", format_bytes(saved_bytes(&report.response)));
        print_failure_messages(&report.response);
    }

    let success_count = reports
        .iter()
        .map(|report| report.response.summary.success_count)
        .sum::<usize>();
    let total_count = reports
        .iter()
        .map(|report| report.response.results.len())
        .sum::<usize>();
    let input_bytes = reports
        .iter()
        .map(|report| report.response.summary.total_original_size)
        .sum::<u64>();
    let output_bytes = reports
        .iter()
        .map(|report| report.response.summary.total_converted_size)
        .sum::<u64>();
    let saved = input_bytes.saturating_sub(output_bytes);

    println!();
    println!("Total");
    println!("Images: {success_count}/{total_count} converted");
    println!("Input: {}", format_bytes(input_bytes));
    println!("Output: {}", format_bytes(output_bytes));
    println!("Saved: {}", format_bytes(saved));
}

fn transform_label(transform: Transform) -> &'static str {
    match transform {
        Transform::Identity => "Original",
        Transform::Rotate90 => "--rotate 90",
        Transform::Rotate180 => "--rotate 180",
        Transform::Rotate270 => "--rotate 270",
        Transform::FlipHorizontal => "--flip-horizontal",
        Transform::FlipVertical => "--flip-vertical",
        Transform::Transpose => "--rotate 90 --flip-horizontal",
        Transform::Transverse => "--rotate 90 --flip-vertical",
    }
}

fn print_presets(presets: &[ConversionPreset]) {
    println!("BulkPixel Presets ({})", presets.len());
    println!("-----------------");

    for (index, preset) in presets.iter().enumerate() {
        if index > 0 {
            println!();
        }

        println!("Name: {}", preset.name);
        println!("Export Format: {}", preset.format.to_ascii_uppercase());
        println!(
            "Width: {}",
            preset_dimension_label(preset.width, preset.resize_mode == "none")
        );
        println!(
            "Height: {}",
            preset_dimension_label(preset.height, preset.resize_mode == "none")
        );
        if preset.format == "png" {
            println!("Quality: Lossless");
        } else {
            println!("Quality: {}%", preset.quality);
        }
        println!("Transform: {}", transform_label(preset.transform));
        println!("Crop: {}", crop_label(preset.crop));

        if !preset.filename_component.trim().is_empty() {
            if preset.filename_mode == "postfix" {
                println!("Postfix: {}", preset.filename_component);
            } else {
                println!("Prefix: {}", preset.filename_component);
            }
        }

        println!("Output Folder: {}", preset.output_directory);
    }
}

fn print_magic_directories(directories: &[MagicDirectory]) {
    println!("BulkPixel Watched Folders ({})", directories.len());
    println!("-----------------------------");

    for (index, directory) in directories.iter().enumerate() {
        if index > 0 {
            println!();
        }
        println!("ID: {}", directory.id);
        println!("Name: {}", directory.name);
        println!("Path: {}", directory.path);
        println!(
            "Status: {}",
            if directory.enabled {
                "Enabled"
            } else {
                "Disabled"
            }
        );
        println!(
            "Formats: {}",
            directory.formats.join(", ").to_ascii_uppercase()
        );
        println!("Overwrite: {}", directory.overwrite);
        println!(
            "Preset IDs: {}",
            directory
                .preset_ids
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(", ")
        );
    }
}

fn preset_dimension_label(value: Option<u32>, is_original: bool) -> String {
    match (value, is_original) {
        (Some(value), _) => value.to_string(),
        (None, true) => "Original".into(),
        (None, false) => "Auto".into(),
    }
}

fn print_statistics(statistics: &ConversionStatistics) {
    let title = format!("BulkPixel {} Statistics", env!("CARGO_PKG_VERSION"));
    println!("{title}");
    println!("{}", "-".repeat(title.len()));
    println!("Conversions");
    println!("Total: {}", statistics.amount);
    println!("WEBP: {}", statistics.webp);
    println!("PNG: {}", statistics.png);
    println!("AVIF: {}", statistics.avif);
    println!("JPEG: {}", statistics.jpeg);
    println!();
    println!("Usage");
    println!("CLI Uses: {}", statistics.cli_uses);
    println!("UI Uses: {}", statistics.ui_uses);
    println!(
        "Watched Folder Conversions: {}",
        statistics.watched_folder_conversions
    );
    println!();
    println!("Storage");
    println!("Input: {}", format_bytes_i64(statistics.input_bytes));
    println!("Output: {}", format_bytes_i64(statistics.output_bytes));
    println!("Saved: {}", format_bytes_i64(statistics.saved_bytes));
    println!();
    println!("Performance");
    println!(
        "Processing Time: {}",
        format_duration(statistics.processing_time_ms)
    );
    println!();
    println!("Timeline");
    println!("First Conversion: {}", format_date(&statistics.created_at));
    println!(
        "Last Conversion: {}",
        format_date(&statistics.last_conversion_at)
    );
}

fn print_failure_messages(response: &ConversionResponse) {
    let failures = response
        .results
        .iter()
        .filter(|result| !result.success)
        .collect::<Vec<_>>();

    if failures.is_empty() {
        return;
    }

    println!("Failures: {}", failures.len());
    for failure in failures {
        println!("- {}: {}", failure.original_name, failure.message);
    }
}

fn saved_bytes(response: &ConversionResponse) -> u64 {
    response
        .summary
        .total_original_size
        .saturating_sub(response.summary.total_converted_size)
}

fn format_bytes_i64(bytes: i64) -> String {
    format_bytes(u64::try_from(bytes).unwrap_or_default())
}

fn format_bytes(bytes: u64) -> String {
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

fn format_duration(milliseconds: i64) -> String {
    let seconds = (milliseconds / 1000).max(0);
    let minutes = seconds / 60;
    let remaining_seconds = seconds % 60;

    if minutes > 0 {
        format!("{minutes}min {remaining_seconds}sec")
    } else {
        format!("{remaining_seconds}sec")
    }
}

fn format_date(value: &str) -> String {
    if value.len() >= 10 {
        let year = &value[0..4];
        let month = &value[5..7];
        let day = &value[8..10];
        format!("{day}.{month}.{year}")
    } else {
        value.into()
    }
}

fn format_arrow() -> &'static str {
    "\u{2192}"
}

#[cfg(test)]
mod tests {
    use super::{
        build_direct_conversion_request, build_update_magic_directory_request_from_existing,
        convert_images, crop_label, parse_convert_options, parse_magic_directory_options,
        parse_preset_options, transform_label, Crop, MagicDirectory, Transform, HELP_TEXT,
    };
    use std::{
        fs,
        time::{SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn help_includes_the_package_version() {
        assert!(HELP_TEXT.starts_with(&format!("BulkPixel CLI {}", env!("CARGO_PKG_VERSION"))));
    }

    #[test]
    fn crop_flags_round_trip_across_conversion_and_preset_commands() {
        assert_eq!(parse_convert_options(&[]).unwrap().crop, None);
        assert_eq!(parse_preset_options("update", &[]).unwrap().crop, None);
        let reset = ["--reset-crop".to_owned()];
        assert_eq!(
            parse_convert_options(&reset).unwrap().crop,
            Some(Crop::Original)
        );
        assert_eq!(
            parse_preset_options("update", &reset).unwrap().crop,
            Some(Crop::Original)
        );
        for anchor in [
            "top-left",
            "top-center",
            "top-right",
            "center-left",
            "center",
            "center-right",
            "bottom-left",
            "bottom-center",
            "bottom-right",
        ] {
            let args = ["--crop-anchor", anchor, "--crop-ratio", "1200:630"].map(String::from);
            let crop = parse_convert_options(&args).unwrap().crop.unwrap();
            assert_eq!(
                crop_label(crop),
                format!("--crop-ratio 1200:630 --crop-anchor {anchor}")
            );
            assert!(HELP_TEXT.contains(anchor));
        }
        for flags in [
            "--crop-ratio 16:9 --crop-anchor center",
            "--crop-size 1200x630 --crop-position 0.25,0.75",
            "--crop-edges 120,0,40,0",
        ] {
            let args = flags
                .split_whitespace()
                .map(String::from)
                .collect::<Vec<_>>();
            let crop = parse_convert_options(&args).unwrap().crop.unwrap();
            assert_eq!(crop_label(crop), flags);
            for command in ["create", "update", "duplicate"] {
                assert_eq!(
                    parse_preset_options(command, &args).unwrap().crop,
                    Some(crop)
                );
            }
        }
        let args = ["--crop-size", "12x15"].map(String::from);
        let crop = parse_convert_options(&args).unwrap().crop.unwrap();
        assert_eq!(crop_label(crop), "--crop-size 12x15 --crop-anchor center");
    }

    #[test]
    fn invalid_or_ambiguous_crop_flags_fail_during_option_parsing() {
        for flags in [
            "--crop-ratio",
            "--crop-ratio 0:1",
            "--crop-ratio 2:1:3",
            "--crop-ratio 2.5:1",
            "--crop-size -1x3",
            "--crop-size 2x0",
            "--crop-size 1x4294967296",
            "--crop-edges 0,1,2",
            "--crop-edges 1,2,3,4,5",
            "--crop-edges 0,-1,0,1",
            "--crop-edges 0,4294967294,0,1",
            "--crop-edges 4294967295,0,1,0",
            "--crop-anchor top",
            "--crop-position 0,0",
            "--crop-size 2x2 --crop-anchor right",
            "--crop-position 1,2 --crop-size 3x3",
            "--crop-ratio 1:1 --crop-position NaN,0",
            "--crop-size 2x2 --crop-position -0.5,0",
            "--crop-size 2x2 --crop-position 0.5",
            "--crop-edges 0,0,0,0 --crop-anchor center",
            "--reset-crop --crop-position 0,0",
            "--crop-ratio 4:3 --crop-size 4x3",
            "--crop-ratio 3:2 --reset-crop",
            "--crop-ratio 4:3 --crop-anchor center --crop-position 0.5,0.5",
            "--crop-size 4x3 --crop-size 4x3",
        ] {
            let args = flags
                .split_whitespace()
                .map(String::from)
                .collect::<Vec<_>>();
            assert!(parse_convert_options(&args).is_err(), "{flags}");
            assert!(parse_preset_options("update", &args).is_err(), "{flags}");
        }
        for flags in [
            "--preset Blog Shop --reset-crop",
            "--crop-size 4x4 --preset Blog --preset Shop",
        ] {
            let args = flags
                .split_whitespace()
                .map(String::from)
                .collect::<Vec<_>>();
            assert!(parse_convert_options(&args)
                .unwrap_err()
                .contains("single preset"));
        }
    }

    #[test]
    fn transform_options_round_trip_from_the_preset_list_and_apply_in_order() {
        for transform in [
            Transform::Rotate90,
            Transform::Rotate180,
            Transform::Rotate270,
            Transform::FlipHorizontal,
            Transform::FlipVertical,
            Transform::Transpose,
            Transform::Transverse,
        ] {
            let args = transform_label(transform)
                .split_whitespace()
                .map(String::from)
                .collect::<Vec<_>>();
            assert_eq!(
                parse_convert_options(&args).unwrap().transform,
                Some(transform)
            );
            assert_eq!(
                parse_preset_options("create", &args).unwrap().transform,
                Some(transform)
            );
        }

        assert_eq!(parse_preset_options("update", &[]).unwrap().transform, None);
        for (flags, expected) in [
            ("--flip-horizontal --rotate 90", Transform::Transverse),
            ("--rotate 90 --rotate 270", Transform::Identity),
            ("--flip-vertical --flip-vertical", Transform::Identity),
            (
                "--rotate 90 --reset-transform --flip-horizontal",
                Transform::FlipHorizontal,
            ),
            ("--reset-transform", Transform::Identity),
        ] {
            let args = flags
                .split_whitespace()
                .map(String::from)
                .collect::<Vec<_>>();
            assert_eq!(
                parse_preset_options("update", &args).unwrap().transform,
                Some(expected)
            );
            assert_eq!(
                parse_convert_options(&args).unwrap().transform,
                Some(expected)
            );
        }
    }

    #[test]
    fn invalid_rotations_and_shared_overrides_fail_before_import() {
        for value in [
            "",
            "0",
            "45",
            "-90",
            "360",
            "90.0",
            "left",
            "--flip-vertical",
        ] {
            let args = ["--rotate".into(), value.into()];
            assert!(parse_convert_options(&args)
                .unwrap_err()
                .contains("--rotate"));
            assert!(parse_preset_options("update", &args)
                .unwrap_err()
                .contains("--rotate"));
        }
        let args = ["--preset", "Blog", "Header", "--flip-vertical"].map(String::from);
        assert!(parse_convert_options(&args)
            .unwrap_err()
            .contains("single preset"));
    }

    #[test]
    fn help_documents_watched_folder_names() {
        assert!(HELP_TEXT.contains("bulkpixel watched-folders list"));
        assert!(HELP_TEXT.contains("watched-folders create --name <name>"));
        assert!(!HELP_TEXT.contains("Magic Directories"));
    }

    #[test]
    fn watched_folder_overwrite_flags_are_optional_and_explicit() {
        for (args, expected) in [
            (vec![], None),
            (vec!["--overwrite"], Some(true)),
            (vec!["--no-overwrite"], Some(false)),
        ] {
            let args = args.into_iter().map(String::from).collect::<Vec<_>>();
            let options = parse_magic_directory_options(&args).unwrap();
            assert_eq!(options.overwrite, expected);
        }
    }

    #[test]
    fn watched_folder_overwrite_flags_reject_conflicts_in_either_order() {
        for flags in [
            ["--overwrite", "--no-overwrite"],
            ["--no-overwrite", "--overwrite"],
        ] {
            let args = flags.into_iter().map(String::from).collect::<Vec<_>>();
            let error = parse_magic_directory_options(&args).unwrap_err();
            assert_eq!(error, "Use either --overwrite or --no-overwrite, not both.");
        }
    }

    #[test]
    fn watched_folder_updates_preserve_or_explicitly_change_overwrite() {
        for (existing_overwrite, flags, expected) in [
            (false, vec![], false),
            (true, vec![], true),
            (false, vec!["--overwrite"], true),
            (true, vec!["--no-overwrite"], false),
        ] {
            let existing = MagicDirectory {
                id: 42,
                name: "Incoming Images".into(),
                path: "/tmp/incoming".into(),
                formats: vec!["png".into()],
                preset_ids: vec![7],
                enabled: true,
                overwrite: existing_overwrite,
                created_at: String::new(),
                updated_at: String::new(),
            };
            let args = flags.into_iter().map(String::from).collect::<Vec<_>>();
            let options = parse_magic_directory_options(&args).unwrap();
            let request =
                build_update_magic_directory_request_from_existing(options, existing).unwrap();
            assert_eq!(request.overwrite, expected);
            assert_eq!(request.id, Some(42));
            assert_eq!(request.preset_ids, vec![7]);
        }
    }

    #[test]
    fn url_import_flags_support_batches_size_limits_and_local_inputs() {
        let args = [
            "--input",
            "local.png",
            "--url",
            "https://example.com/a?id=42",
            "https://example.com/123",
            "--url-max-mb",
            "25",
            "--url-images-only",
            "--output-dir",
            "/tmp/output",
        ]
        .into_iter()
        .map(String::from)
        .collect::<Vec<_>>();
        let options = parse_convert_options(&args).unwrap();
        assert_eq!(options.inputs, ["local.png"]);
        assert_eq!(
            options.urls,
            ["https://example.com/a?id=42", "https://example.com/123"]
        );
        assert_eq!(options.url_max_mb, Some(25));
        assert!(options.url_images_only);
        assert!(HELP_TEXT.contains("--url <url...>"));
        for size in ["0", "201", "1.5", "invalid"] {
            assert!(parse_convert_options(&["--url-max-mb".into(), size.into()]).is_err());
        }
    }

    #[test]
    fn converts_ico_through_cli_options_with_resize_and_prefix() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory =
            std::env::temp_dir().join(format!("bulkpixel-cli-ico-{}-{nonce}", std::process::id()));
        let input =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/multi-size.ico");
        let args = vec![
            "--input".into(),
            input.to_string_lossy().to_string(),
            "--output-dir".into(),
            directory.to_string_lossy().to_string(),
            "--format".into(),
            "png".into(),
            "--width".into(),
            "32".into(),
            "--prefix".into(),
            "icon_".into(),
        ];
        let options = parse_convert_options(&args).unwrap();
        assert_eq!(super::input_format_label(&options.inputs), "ICO");
        let response = convert_images(build_direct_conversion_request(&options).unwrap()).unwrap();
        assert_eq!(response.summary.success_count, 1);
        assert_eq!(response.summary.failure_count, 0);
        let output = image::open(directory.join("icon_multi-size.png"))
            .unwrap()
            .to_rgba8();
        assert_eq!(output.dimensions(), (32, 32));
        assert_eq!(output.get_pixel(0, 0).0, [40, 80, 120, 128]);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn cli_conversion_requires_overwrite_opt_in_to_replace_an_existing_output() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "bulkpixel-cli-overwrite-{}-{nonce}",
            std::process::id()
        ));
        let output_directory = directory.join("output");
        fs::create_dir_all(&output_directory).unwrap();
        let input = directory.join("1.png");
        let output = output_directory.join("1.png");
        let source = image::RgbImage::from_pixel(3, 2, image::Rgb([220, 30, 10]));
        source.save(&input).unwrap();
        image::RgbImage::from_pixel(1, 1, image::Rgb([10, 30, 220]))
            .save(&output)
            .unwrap();
        let original_output = fs::read(&output).unwrap();
        let mut args = vec![
            "--input".into(),
            input.to_string_lossy().to_string(),
            "--output-dir".into(),
            output_directory.to_string_lossy().to_string(),
            "--format".into(),
            "png".into(),
        ];

        let options = parse_convert_options(&args).unwrap();
        let response = convert_images(build_direct_conversion_request(&options).unwrap()).unwrap();
        assert_eq!(response.summary.success_count, 0);
        assert_eq!(response.summary.failure_count, 1);
        assert!(response.results[0]
            .message
            .contains("Output file already exists"));
        assert_eq!(fs::read(&output).unwrap(), original_output);
        assert!(!output_directory.join("1_1.png").exists());

        args.push("--overwrite".into());
        let options = parse_convert_options(&args).unwrap();
        let response = convert_images(build_direct_conversion_request(&options).unwrap()).unwrap();
        assert_eq!(response.summary.success_count, 1);
        assert_eq!(response.summary.failure_count, 0);
        assert_eq!(response.results[0].output_name.as_deref(), Some("1.png"));
        assert_eq!(image::open(&output).unwrap().to_rgb8(), source);
        assert_eq!(fs::read_dir(&output_directory).unwrap().count(), 1);
        fs::remove_dir_all(directory).unwrap();
    }
}
