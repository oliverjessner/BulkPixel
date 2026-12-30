use crate::compare::CompareState;
use image::{Rgb, RgbImage};
use serde_json::{json, Value};
use std::time::Instant;

/// Local measurement only. Time the entire native preview up to the binary IPC
/// response, excluding generation of the deterministic 4K PNG and UI rendering.
#[test]
#[ignore = "manual 4K release measurement, see docs/BUILD.md"]
fn measure_compare_4k() {
    let dir = tempfile::tempdir().unwrap();
    let first = dir.path().join("first.png");
    let second = dir.path().join("second.png");
    let pixels = RgbImage::from_fn(3840, 2160, |x, y| {
        Rgb([(x / 8 + y / 12) as u8, (x ^ y) as u8, (x * y / 253) as u8])
    });
    pixels.save(&first).unwrap();
    image::imageops::flip_horizontal(&pixels)
        .save(&second)
        .unwrap();
    drop(pixels);

    let state = CompareState::default();
    let mut reference = Value::Null;
    let mut measure = |path: &std::path::Path, quality: u8, expected: usize| {
        let request = serde_json::from_value(json!({
            "path":path, "format":"jpeg", "quality":quality,
            "resize":{}, "knownReferenceId":reference
        }))
        .unwrap();
        let start = Instant::now();
        let reply = state.preview(request).unwrap();
        let elapsed = start.elapsed();
        let size = u32::from_le_bytes(reply[..4].try_into().unwrap()) as usize;
        let header: Value = serde_json::from_slice(&reply[4..4 + size]).unwrap();
        assert_eq!(header["width"], 3840);
        assert_eq!(header["height"], 2160);
        assert!(header["ssim"].is_number());
        assert_eq!(header["hasReference"], header["referenceId"] != reference);
        reference = header["referenceId"].clone();
        assert_eq!(state.preparations(), expected);
        println!(
            "{} Q{quality} {elapsed:.2?} prepares={expected} bytes={} SSIM={}",
            path.file_name().unwrap().to_string_lossy(),
            header["outputBytes"],
            header["ssim"]
        );
    };
    for quality in [90, 85, 80, 75, 70, 65] {
        measure(&first, quality, 1);
    }
    for (index, path) in [&second, &first, &second, &first].into_iter().enumerate() {
        measure(path, 65, index + 2);
    }
    state.clear();
}
