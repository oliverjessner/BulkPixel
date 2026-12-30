//! Exercise the real Tauri/Wry binary IPC and Blood kernel on a graphical desktop.
#![allow(dead_code)]

#[path = "../src"]
mod app {
    pub(crate) mod compare;
    pub(crate) mod crop;
    pub(crate) mod image_pipeline;
    pub(crate) mod models;
    pub(crate) mod presets;
}

use app::{compare, crop, image_pipeline, models, presets};
use std::{borrow::Cow, fs, sync::OnceLock, time::Duration};
use tauri::{webview::PageLoadEvent, AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

type Report = OnceLock<Result<[f64; 2], String>>;

#[tauri::command]
fn finish(app: AppHandle, scores: Option<[f64; 2]>, error: Option<String>) {
    let result = scores.ok_or_else(|| error.unwrap_or_else(|| "Missing scores".to_string()));
    let _ = app.state::<Report>().set(result);
    app.exit(0);
}

const SMOKE: &str = r#"
(async () => {
    const { invoke } = window.__TAURI__.core;
    const check = (ok, message) => { if (!ok) throw new Error(message); };
    async function render(quality, reference) {
        const { unpack } = await import('./compare-preview.js');
        const request = { path, format: 'jpeg', resize: {}, quality, knownReferenceId: reference?.id };
        const data = await invoke('compare_preview', { request });
        check(data instanceof ArrayBuffer, 'Expected binary IPC');
        const { header, before, after } = unpack(data, reference);
        const { width, height, inputBytes, outputBytes, ssim, referenceId, hasReference } = header;
        check(width === 128 && height === 96 && inputBytes === bytes && outputBytes > 0, 'Invalid sizes');
        check(Number.isFinite(ssim) && !header.ssimError, 'SSIM unavailable');
        check(referenceId > 0 && hasReference === !reference, 'Unexpected reference transfer');
        check(hasReference || before === reference.image, 'Lost cached reference');
        if (hasReference) {
            const pixels = before.data;
            for (let i = 0; i < pixels.length; i += 4) {
                const x = (i / 4) % width, y = Math.floor(i / 4 / width);
                check(pixels[i] === x && pixels[i+1] === y && pixels[i+2] === ((x*y) & 255)
                    && pixels[i+3] === 255, 'Before pixels changed');
            }
        }
        return { reference: { id: referenceId, image: before }, ssim, after: after.data };
    }
    try {
        const low = await render(25);
        const high = await render(95, low.reference);
        check(low.ssim < high.ssim && high.ssim < 1, 'Expected distinct lossy SSIM values');
        check(low.after.some((value, i) => value !== high.after[i]), 'Identical JPEG pixels');
        const current = () => invoke('compare_preview_current', { referenceId: high.reference.id });
        check(await current(), 'Valid preview marked stale');
        await invoke('clear_compare_preview');
        check(!(await current()), 'Released preview still valid');
        await invoke('finish', { scores: [low.ssim, high.ssim] });
    } catch (error) {
        await invoke('finish', { error: String(error) });
    }
})();
"#;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let home = tempfile::tempdir()?;
    // Set these before Tauri starts any workers. Fail closed before opening SQLite.
    std::env::set_var("HOME", home.path());
    std::env::set_var("XDG_DATA_HOME", home.path());
    let inputs = home.path().join("inputs");
    fs::create_dir(&inputs)?;
    let input = inputs.join("sample.png");
    image::RgbImage::from_fn(128, 96, |x, y| {
        image::Rgb([x as u8, y as u8, (x * y) as u8])
    })
    .save(&input)?;
    let source = fs::read(&input)?;
    let script = format!(
        "const path = {}, bytes = {}; {SMOKE}",
        serde_json::to_string(&input)?,
        source.len()
    );

    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "com.oli.bulkpixel.compare-smoke".into();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .manage(compare::CompareState::default())
        .manage(Report::new())
        .invoke_handler(tauri::generate_handler![
            compare::compare_preview,
            compare::compare_preview_current,
            compare::clear_compare_preview,
            finish
        ])
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .visible(false)
                .incognito(true)
                // Use the app's origin and CSP without starting the regular frontend.
                .on_web_resource_request(|request, response| {
                    if request.uri().path() == "/index.html" || request.uri().path() == "/" {
                        response.headers_mut().remove("content-length");
                        *response.body_mut() =
                            Cow::Borrowed(b"<!doctype html><title>Compare</title>");
                    }
                })
                .on_page_load(move |window, event| {
                    if event.event() == PageLoadEvent::Finished {
                        window.eval(&script).expect("start webview comparison");
                    }
                })
                .build()?;
            Ok(())
        })
        .build(context)?;
    let handle = app.handle().clone();
    assert!(handle.path().app_data_dir()?.starts_with(home.path()));
    let before = serde_json::to_value(presets::load_statistics(&handle)?)?;
    let timeout = handle.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(30));
        timeout.exit(1);
    });
    let code = app.run_return(|_, _| {});
    let [low, high] = handle
        .state::<Report>()
        .get()
        .ok_or("Webview exited without a result or timed out")?
        .clone()?;
    assert_eq!(code, 0);
    assert_eq!(
        before,
        serde_json::to_value(presets::load_statistics(&handle)?)?
    );
    assert_eq!(fs::read_dir(&inputs)?.count(), 1);
    assert_eq!(fs::read(&input)?, source);
    println!("Wry JPEG SSIM Q25 {low:.6}, cached Q95 {high:.6}. Files and statistics unchanged.");
    Ok(())
}
