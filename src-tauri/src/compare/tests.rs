use super::*;
use crate::{image_pipeline::convert_images, models::ConversionRequest};
use image::{imageops, Rgba};
use serde_json::{json, Value};

fn fixture(path: &Path) -> RgbaImage {
    let source = RgbaImage::from_fn(64, 48, |x, y| {
        let alpha = if x < 12 {
            0
        } else if x < 40 {
            128
        } else {
            255
        };
        Rgba([(31 * x + 7 * y) as u8, (x * y) as u8, (19 * y) as u8, alpha])
    });
    source.save(path).unwrap();
    source
}

fn preview(state: &CompareState, request: &Value) -> (Value, Vec<u8>, Vec<u8>) {
    let response = state
        .preview(serde_json::from_value(request.clone()).unwrap())
        .unwrap();
    let size = u32::from_le_bytes(response[..4].try_into().unwrap()) as usize;
    let header: Value = serde_json::from_slice(&response[4..4 + size]).unwrap();
    let bytes =
        (header["width"].as_u64().unwrap() * header["height"].as_u64().unwrap() * 4) as usize;
    let split = if header["hasReference"] == true {
        bytes
    } else {
        0
    };
    let (before, after) = response[4 + size..].split_at(split);
    assert_eq!(after.len(), bytes);
    (header, before.to_vec(), after.to_vec())
}

fn export(request: &Value, directory: &Path) -> (u64, RgbaImage) {
    let mut conversion = request.clone();
    conversion["images"] = json!([{"path": request["path"]}]);
    conversion["filenameComponent"] = json!("");
    conversion["filenameMode"] = json!("prefix");
    conversion["outputDir"] = json!(directory);
    let response =
        convert_images(serde_json::from_value::<ConversionRequest>(conversion).unwrap()).unwrap();
    let result = &response.results[0];
    assert!(result.success, "{}", result.message);
    let output = Path::new(result.output_path.as_ref().unwrap());
    let bytes = output.metadata().unwrap().len();
    let pixels = image::open(output).unwrap().into_rgba8();
    assert_eq!(result.converted_size, Some(bytes));
    assert_eq!(result.converted_width, Some(pixels.width()));
    assert_eq!(result.converted_height, Some(pixels.height()));
    (bytes, pixels)
}

#[test]
fn preview_matches_real_exports_and_never_writes_output() {
    for format in ["jpeg", "webp", "png", "avif"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("input.png");
        let source = fixture(&path);
        let input = fs::read(&path).unwrap();
        let request = json!({
            "path":path, "format":format, "quality":47, "transform":"rotate90",
            "crop":{"mode":"edges", "left":4,"right":4,"top":2,"bottom":2},
            "resize":{"width":28,"height":null}
        });
        let (header, before, after) = preview(&CompareState::default(), &request);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        assert_eq!(fs::read(&path).unwrap(), input);
        assert_eq!(header["inputBytes"], input.len());
        assert_eq!(header["width"], 28);
        assert_eq!(header["height"], 42);

        let rotated = imageops::rotate90(&source);
        let crop = imageops::crop_imm(&rotated, 4, 2, 40, 60).to_image();
        let expected = imageops::resize(&crop, 28, 42, imageops::FilterType::Lanczos3);
        if format == "jpeg" {
            assert_eq!(before[..4], [255; 4]);
            for (rgba, pixel) in before.chunks_exact(4).zip(expected.pixels()) {
                assert_eq!(&rgba[..3], &over_white(pixel.0));
                assert_eq!(rgba[3], 255);
            }
        } else {
            assert_eq!(&before, expected.as_raw());
            assert!(after.chunks_exact(4).any(|p| p[3] < 255), "{format}");
        }
        let (bytes, pixels) = export(&request, &dir.path().join("out"));
        assert_eq!(pixels.dimensions(), (28, 42));
        assert_eq!(header["outputBytes"], bytes);
        assert_eq!(&after, pixels.as_raw(), "{format}");
        assert!(header["ssimError"].is_null());
        let score = header["ssim"].as_f64().unwrap();
        if format == "png" {
            assert!((score - 1.).abs() < 1e-10);
        } else {
            assert!(score < 1., "{format}: {score}");
        }
    }
}

#[test]
fn svg_rasterizes_at_export_geometry_and_rejects_oversized_previews() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("source.svg");
    fs::write(&path, r#"<svg xmlns="http://www.w3.org/2000/svg" width="20000" height="10000"><circle cx="8500" cy="5000" r="3300" fill="red"/></svg>"#).unwrap();
    let mut request = json!({"path": path, "format":"png","resize":{}, "quality":100});
    let state = CompareState::default();
    let invalid = serde_json::from_value(request.clone()).unwrap();
    assert!(state.preview(invalid).unwrap_err().contains("too large"));
    assert_eq!(state.preparations(), 0);
    request["transform"] = json!("rotate270");
    request["crop"] = json!({"mode":"ratio","width":1,"height":1});
    request["resize"] = json!({"height":41});
    let (header, before, after) = preview(&state, &request);
    let (bytes, pixels) = export(&request, &dir.path().join("out"));
    assert_eq!(pixels.dimensions(), (41, 41));
    assert_eq!(header["outputBytes"], bytes);
    assert_eq!(before, after);
    assert_eq!(&after, pixels.as_raw());
}

#[test]
fn svg_reuses_unchanged_links_and_refreshes_when_an_image_appears_changes_or_disappears() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("source.svg");
    let linked = dir.path().join("linked.png");
    fs::write(
        &path,
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">
        <image href="linked.png" width="32" height="32"/>
    </svg>"#,
    )
    .unwrap();
    let state = CompareState::default();
    let mut request = json!({"path":path,"format":"webp","quality":80,"resize":{}});
    let (missing, empty, _) = preview(&state, &request);
    assert_eq!(&empty[0..4], &[0; 4]);
    request["knownReferenceId"] = missing["referenceId"].clone();

    for color in [[255, 0, 0, 255], [0, 0, 255, 255]] {
        let replacement = dir.path().join("replacement.png");
        RgbaImage::from_pixel(32, 32, Rgba(color))
            .save(&replacement)
            .unwrap();
        fs::rename(replacement, &linked).unwrap();
        let (header, pixels, after) = preview(&state, &request);
        assert_ne!(header["referenceId"], request["knownReferenceId"]);
        assert_eq!(&pixels[0..4], &color);
        let (_, exported) = export(&request, &dir.path().join("out"));
        assert_eq!(&after, exported.as_raw());

        request["knownReferenceId"] = header["referenceId"].clone();
        request["quality"] = json!(request["quality"].as_u64().unwrap() + 1);
        let (cached, omitted, _) = preview(&state, &request);
        assert!(omitted.is_empty());
        assert_eq!(cached["referenceId"], header["referenceId"]);
    }
    fs::remove_file(linked).unwrap();
    let (gone, pixels, _) = preview(&state, &request);
    assert_ne!(gone["referenceId"], request["knownReferenceId"]);
    assert_eq!(pixels, empty);
    assert_eq!(state.preparations(), 4);
}

#[test]
fn quality_reuses_the_reference_and_pixel_changes_replace_it() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.png");
    let other = dir.path().join("b.png");
    fixture(&path);
    fs::copy(&path, &other).unwrap();
    let state = CompareState::default();
    let mut request = json!({"path": path, "format":"webp", "resize":{}, "quality":1});
    let (first, original, low) = preview(&state, &request);
    let first_id = first["referenceId"].as_u64().unwrap();
    assert!(state.is_current(first_id));
    request["knownReferenceId"] = first["referenceId"].clone();
    request["quality"] = json!(100);
    let (high, omitted, changed) = preview(&state, &request);
    assert!(omitted.is_empty());
    assert_eq!(high["referenceId"], first["referenceId"]);
    assert_ne!(low, changed);
    assert_ne!(first["ssim"], high["ssim"]);
    // The client may have discarded an earlier reply. Resend before without re-preparing.
    request["knownReferenceId"] = Value::Null;
    let (_, resent, _) = preview(&state, &request);
    assert_eq!(original, resent);
    assert_eq!(state.preparations(), 1);

    request["knownReferenceId"] = first["referenceId"].clone();
    for (field, value) in [
        ("format", json!("jpeg")),
        ("transform", json!("flipHorizontal")),
        ("crop", json!({"mode":"size","width":48,"height":40})),
        ("resize", json!({"height":22})),
        ("path", json!(other)),
    ] {
        request[field] = value;
        let old_count = state.preparations();
        let (header, pixels, _) = preview(&state, &request);
        assert!(!pixels.is_empty());
        assert_ne!(header["referenceId"], request["knownReferenceId"]);
        assert_eq!(state.preparations(), old_count + 1);
        request["knownReferenceId"] = header["referenceId"].clone();
    }
    RgbaImage::from_pixel(64, 48, Rgba([0, 0, 0, 255]))
        .save(&other)
        .unwrap();
    assert!(!state.is_current(first_id));
    assert!(!state.is_current(request["knownReferenceId"].as_u64().unwrap()));
    let (header, pixels, _) = preview(&state, &request);
    assert_eq!(&pixels[..4], &[0, 0, 0, 255]);
    assert_eq!(state.preparations(), 7);
    state.clear();
    assert!(state.0.lock().unwrap().frame.is_none());
    request["knownReferenceId"] = header["referenceId"].clone();
    let (fresh, _, _) = preview(&state, &request);
    assert_ne!(fresh["referenceId"], header["referenceId"]);
    assert_eq!(state.preparations(), 8);
    fs::remove_file(&other).unwrap();
    assert!(state
        .preview(serde_json::from_value(request).unwrap())
        .is_err());
    assert!(state.0.lock().unwrap().frame.is_none());
}

#[test]
fn ssim_ignores_hidden_colors_and_composites_partial_alpha_on_white() {
    let original = RgbaImage::from_pixel(11, 11, Rgba([0, 128, 255, 128]));
    let opaque = RgbaImage::from_pixel(11, 11, Rgba([127, 191, 255, 255]));
    let mut reference = with_white_matte(&original, ssim_blood::prepare).unwrap();
    let score = with_white_matte(&opaque, |image| reference.compare(image)).unwrap();
    assert!((score - 1.).abs() < 1e-10);
    assert_eq!(original.get_pixel(0, 0).0, [0, 128, 255, 128]);

    let transparent = RgbaImage::from_pixel(11, 11, Rgba([11, 22, 33, 0]));
    let white = RgbaImage::from_pixel(11, 11, Rgba([255; 4]));
    let mut reference = with_white_matte(&transparent, ssim_blood::prepare).unwrap();
    let score = with_white_matte(&white, |image| reference.compare(image)).unwrap();
    assert!((score - 1.).abs() < 1e-10);
}

#[test]
fn ssim_bounds_and_isolated_compare_errors_preserve_visual_results() {
    let dir = tempfile::tempdir().unwrap();
    let state = CompareState::default();
    for (w, h, supported) in [
        (10, 12, false),
        (11, 11, true),
        (11, 16_384, true),
        (16_385, 11, false),
    ] {
        let path = dir.path().join(format!("{w}x{h}.png"));
        RgbaImage::from_pixel(w, h, Rgba([80, 90, 100, 255]))
            .save(&path)
            .unwrap();
        let request = json!({"path":path,"format":"png","quality":100,"resize":{}});
        let (header, before, after) = preview(&state, &request);
        assert_eq!(before, after);
        assert_eq!(after.len(), (w * h * 4) as usize);
        if supported {
            assert!(header["ssimError"].is_null());
            assert!((header["ssim"].as_f64().unwrap() - 1.).abs() < 1e-10);
        } else {
            assert!(header["ssim"].is_null());
            assert_eq!(header["ssimError"], "dimensions");
        }
    }
    // Force a real library Mismatch error by replacing the cached workspace.
    let path = dir.path().join("input.png");
    fixture(&path);
    let request = json!({"path":path,"format":"jpeg","quality":99,"resize":{}});
    let (_, original, expected) = preview(&state, &request);
    let different_shape = with_white_matte(&RgbaImage::new(12, 12), ssim_blood::prepare).unwrap();
    state.0.lock().unwrap().frame.as_mut().unwrap().reference = Ok(different_shape);
    let (header, before, after) = preview(&state, &request);
    assert!(header["ssim"].is_null());
    assert_eq!(header["ssimError"], "unavailable");
    assert_eq!(before, original);
    assert_eq!(after, expected);
}

#[test]
fn invalid_options_and_decode_failures_return_no_result() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("broken.png");
    fs::write(&path, b"broken").unwrap();
    let state = CompareState::default();
    for (quality, resize, reason) in [
        (0, json!({}), "Quality"),
        (101, json!({}), "Quality"),
        (
            80,
            json!({"height":12,"width":12}),
            "either width or height",
        ),
        (80, json!({}), "Image processing"),
    ] {
        let request = json!({"path":path,"format":"webp","quality":quality,"resize":resize});
        assert!(state
            .preview(serde_json::from_value(request).unwrap())
            .unwrap_err()
            .contains(reason));
    }
    assert_eq!(state.preparations(), 0);
}

#[test]
fn png_uses_native_bit_depth_and_only_the_first_frame_or_page() {
    let dir = tempfile::tempdir().unwrap();
    let state = CompareState::default();
    for file in [
        "rgba16.jxl",
        "multipage16.tiff",
        "animated.jxl",
        "animated.gif",
    ] {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(file);
        let request = json!({"path":path, "format":"png", "quality":100, "resize":{}});
        let (header, before, after) = preview(&state, &request);
        let (bytes, pixels) = export(&request, &dir.path().join("out"));
        assert_eq!(header["outputBytes"], bytes, "{file}");
        assert_eq!(pixels.dimensions(), (8, 4));
        assert_eq!(&after, pixels.as_raw(), "{file}");
        assert_eq!(before, after);
    }
}
