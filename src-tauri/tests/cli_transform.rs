use std::process::Command;

use image::{Rgba, RgbaImage};

fn pixel(id: u8) -> Rgba<u8> {
    Rgba([id, 15 * id, 255 - id, 30 * id])
}

#[test]
fn cli_exports_asymmetric_pixels_and_keeps_preset_overrides_local() {
    // Isolate the CLI's actual presets.sqlite3 and statistics from the user's data.
    let home = tempfile::tempdir().unwrap();
    let run = |command: &str| {
        let output = Command::new(env!("CARGO_BIN_EXE_bulkpixel"))
            .current_dir(home.path())
            .env("HOME", home.path())
            .env("XDG_DATA_HOME", home.path())
            .args(command.split_whitespace())
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{command}: {}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap()
    };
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
