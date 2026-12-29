use std::{path::Path, process::Command};

use image::{Rgba, RgbaImage};

fn pixel(id: u8) -> Rgba<u8> {
    Rgba([id, 15 * id, 255 - id, 30 * id])
}

// Isolate the CLI's actual presets.sqlite3 and statistics from the user's data.
fn run_cli(home: &Path, command: &str, expected_exit: i32) -> String {
    let output = Command::new(env!("CARGO_BIN_EXE_bulkpixel"))
        .current_dir(home)
        .env("HOME", home)
        .env("XDG_DATA_HOME", home)
        .args(command.split_whitespace())
        .output()
        .unwrap();
    assert_eq!(
        output.status.code(),
        Some(expected_exit),
        "{command}: {}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

#[test]
fn cli_exports_asymmetric_pixels_and_keeps_preset_overrides_local() {
    let home = tempfile::tempdir().unwrap();
    let run = |command: &str| run_cli(home.path(), command, 0);
    let check = |file: &str, dimensions, ids: [u8; 6]| {
        let image = image::open(home.path().join(file)).unwrap().into_rgba8();
        assert_eq!(image.dimensions(), dimensions, "{file}");
        assert_eq!(
            image.pixels().copied().collect::<Vec<_>>(),
            ids.map(pixel),
            "{file}"
        );
    };
    let source = RgbaImage::from_fn(3, 2, |x, y| pixel((1 + x + y * 3) as u8));
    source.save(home.path().join("input.png")).unwrap();

    run("convert --input input.png --format png --output-dir direct --flip-horizontal --rotate 90");
    check("direct/input.png", (2, 3), [6, 3, 5, 2, 4, 1]);

    run("presets create --name Diagonal --format png --output-dir out --prefix diag_ --rotate 90 --flip-horizontal");
    run("presets duplicate --name Diagonal --new-name Copy --prefix copy_");
    let list = run("presets list");
    assert_eq!(
        list.matches("Transform: --rotate 90 --flip-horizontal")
            .count(),
        2
    );

    run("convert --preset Copy --input input.png --rotate 90");
    check("out/copy_input.png", (2, 3), [4, 1, 5, 2, 6, 3]);
    assert_eq!(run("presets list"), list);

    run("presets update --name Copy --flip-vertical --prefix flip_");
    run("presets update --name Diagonal --quality 80");
    run("convert --preset Diagonal Copy --input input.png");
    check("out/diag_input.png", (2, 3), [1, 4, 2, 5, 3, 6]);
    check("out/flip_input.png", (3, 2), [4, 5, 6, 1, 2, 3]);

    run("presets update --name Copy --reset-transform --prefix clear_");
    assert!(run("presets list").contains("Transform: Original"));
    run("convert --preset Copy --input input.png");
    check("out/clear_input.png", (3, 2), [1, 2, 3, 4, 5, 6]);
    check("input.png", (3, 2), [1, 2, 3, 4, 5, 6]);
    let stats = run("stats");
    assert!(stats.contains("PNG: 5"));
    assert!(stats.contains("CLI Uses: 4"));
}

#[test]
fn cli_crop_uses_transformed_coordinates_and_reports_partial_success() {
    let home = tempfile::tempdir().unwrap();
    let pixel = |id: u8| Rgba([id, id * 3, 255 - id, id * 7]);
    let source = RgbaImage::from_fn(7, 5, |x, y| pixel((x + 7 * y) as u8));
    source.save(home.path().join("input.png")).unwrap();
    RgbaImage::new(1, 1)
        .save(home.path().join("tiny.png"))
        .unwrap();
    let run = |command: &str| run_cli(home.path(), command, 0);
    let load = |name: &str| image::open(home.path().join(name)).unwrap().into_rgba8();
    let check = |file: &str, dimensions, ids: &[u8]| {
        let output = load(file);
        assert_eq!(output.dimensions(), dimensions, "{file}");
        assert!(
            output.pixels().copied().eq(ids.iter().copied().map(pixel)),
            "{file}"
        );
    };

    run(
        "convert --input input.png --format png --output-dir direct \
         --crop-size 3x2 --crop-anchor bottom-right --rotate 90",
    );
    check("direct/input.png", (3, 2), &[19, 12, 5, 20, 13, 6]);
    run(
        "convert --input input.png --format png --output-dir scaled \
         --width 3 --rotate 90 --crop-ratio 1:1",
    );
    assert_eq!(load("scaled/input.png").dimensions(), (3, 3));
    let report = run_cli(
        home.path(),
        "convert --input tiny.png input.png --format png --output-dir mixed \
         --crop-size 3x3 --crop-position 0.25,0.75",
        1,
    );
    assert!(report.contains("Images: 1/2 converted"));
    assert!(report.contains("Failures: 1"));
    assert!(report.contains("tiny.png: Crop width exceeds"));
    assert!(!home.path().join("mixed/tiny.png").exists());
    check(
        "mixed/input.png",
        (3, 3),
        &[15, 16, 17, 22, 23, 24, 29, 30, 31],
    );

    run(
        "presets create --name Banner --format png --output-dir out --prefix wide_ \
         --crop-ratio 3:1 --crop-anchor bottom-center",
    );
    run("presets duplicate --name Banner --new-name Copy --prefix copy_");
    let list = run("presets list");
    assert_eq!(
        list.matches("Crop: --crop-ratio 3:1 --crop-anchor bottom-center")
            .count(),
        2
    );

    run("convert --preset Copy --input input.png --crop-size 2x2");
    check("out/copy_input.png", (2, 2), &[17, 18, 24, 25]);
    source.save(home.path().join("full.png")).unwrap();
    run("convert --preset Copy --input full.png --reset-crop");
    assert_eq!(load("out/copy_full.png"), source);
    assert_eq!(run("presets list"), list);

    run("presets update --name Banner --quality 80");
    run("presets update --name Copy --crop-edges 1,2,2,3 --prefix edge_");
    run("convert --preset Banner Copy --input input.png");
    check("out/wide_input.png", (7, 2), &(21..35).collect::<Vec<_>>());
    check("out/edge_input.png", (2, 2), &[10, 11, 17, 18]);

    run("presets update --name Copy --reset-crop --prefix clear_");
    assert!(run("presets list").contains("Crop: Original"));
    run("convert --preset Copy --input input.png");
    assert_eq!(load("out/clear_input.png"), source);
    assert_eq!(load("input.png"), source);
    let stats = run("stats");
    assert!(stats.contains("PNG: 8"));
    assert!(stats.contains("CLI Uses: 7"));
}
