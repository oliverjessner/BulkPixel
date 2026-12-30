# BulkPixel architecture

BulkPixel uses one Rust conversion pipeline for its Tauri desktop app, command line and watched folders. Each entry point selects a collision policy and passes local image paths to the pipeline.

## Frontend and backend

[Tauri](../src-tauri/tauri.conf.json) loads the static files in `src/`. [`main.js`](../src/main.js) manages the queue and calls Rust through `window.__TAURI__.core.invoke`. A desktop export from PNG to WebP follows four steps.

1. The frontend calls `probe_images_command` for newly added paths. It uses the returned previews and image details to populate the queue.
2. On export, [`buildConversionCommand`](../src/convert-presets.js) packages the paths, WebP settings and destination into a [`ConversionRequest`](../src-tauri/src/models.rs).
3. The [`bulk_convert_images` handler](../src-tauri/src/lib.rs) runs `convert_images` on a blocking worker. The [image pipeline](../src-tauri/src/image_pipeline.rs) validates the request, creates the output directory, then decodes, resizes, encodes and writes each image.
4. The handler records statistics and returns a summary and individual results. The frontend groups them by input path. A failed image gets its own error and the batch continues. A statistics write failure is logged separately and leaves exported files in place.

## Compare

[Compare](../src/compare.js) uses the Convert queue and the last selected image. The [settings adapter](../src/convert-presets.js) extracts the same format, quality, transform, crop and resize options for both views. The local Compare draft starts from the effective Convert draft for custom settings or one preset. Multiple selections use saved definitions, with no path to apply changes. Applying a valid result changes only the format and applicable quality. No preset is saved.

The [native command](../src-tauri/src/compare.rs) runs on a blocking worker. Both paths call `prepare_export` and `PreparedExport::encode_image`. The uncompressed reference includes JPEG's white matte. PNG retains its source bit depth through encoding. After is decoded from the encoded bytes in memory. Compare has no destination, file writer, watcher or statistics callback.

The cache holds one encoder input and one prepared [ssim-blood](https://github.com/oliverjessner/ssim-blood/tree/ad2e52d18c6029187012efc9ae883d59532ec155/rust) reference. Its key covers the path, file identity, size and timestamps, geometry and format. It also tracks local images referenced by SVG files, including missing paths. Applying rechecks the reference and the source files, refreshing a stale preview for review. Quality changes reuse this reference. SSIM receives contiguous RGBA8 at export resolution. Since the library ignores alpha, both metric inputs are composited on white while display pixels keep transparency where supported. Metric errors leave the visual preview available.

The [request queue](../src/compare-preview.js) debounces quality input for 150 ms, flushes on release and keeps one running and one replaceable waiting request. Only the newest job can publish pixels, measurements or errors. Leaving invalidates pending work, releases the renderer and serializes native cleanup before re-entry.

The binary response begins with a little-endian 32-bit header length followed by UTF-8 JSON, optional Before RGBA8 and After RGBA8. The client acknowledges the reference ID it actually received, so skipped responses cannot cause a missing reference. Each plane is limited to 128 MiB before resizing or rasterizing. The [viewer](../src/compare-viewer.js) paints only viewport-sized canvases using a bounded staging tile. Changing the divider, zoom or pan stays local.

The [view controls](../src/compare-controls.js) manage zoom, panel visibility and the SSIM tooltip without requesting a new encode. Each pending request clears the previous measurements. **Preview result** reports the active file’s byte counts and score. The action bar summarizes the whole queue and its current draft. **Apply Settings** returns to Convert after the reference check succeeds.

![Compare with a single JPEG, a centered divider and a warning that the export would increase file size](images/compare-dark.webp)

## Desktop lifecycle

With no arguments, [`main.rs`](../src-tauri/src/main.rs) starts Tauri. Setup installs the menus and starts non-recursive watches for enabled folders. The [watcher](../src-tauri/src/magic_directories.rs) waits for files to settle before applying presets. The desktop process must be running for these rules to fire. Restart the app after editing rules in the CLI so the watcher picks up changes to the set of monitored folders.

On macOS, `RunEvent::Opened` delivers files and [browser imports](BROWSER.md). Rust queues early file paths until the webview calls `get_opened_files`. Browser links have a separate queue drained by `take_browser_imports`. On exit, the app cleans up the temporary URL import session.

## Data and migrations

The desktop and CLI share `~/Library/Application Support/com.oli.bulkpixel/presets.sqlite3` on macOS. [`presets.rs`](../src-tauri/src/presets.rs) resolves the directory through Tauri on desktop and through `dirs::data_dir()` plus the app identifier in the CLI.

Both connection paths run `initialize_schema` on open. It enables foreign keys and inspects existing table definitions and columns. For example, it rebuilds legacy presets in a transaction, copying rows that satisfy the current constraints. It adds missing watched-folder settings with overwrite disabled by default.

The single statistics row counts successful outputs by format. SQLite generates `amount` from those counters. Byte totals exclude failed outputs.

## CLI and MCP

When launched with arguments, the binary checks for a Chromium native messaging origin. It sends browser requests to the [native host](../src-tauri/src/browser_host.rs) and other commands to the [Rust CLI](../src-tauri/src/cli.rs). The [CLI](CLI.md) can convert images, manage presets and watched-folder rules, and report statistics without starting the webview.

The [MCP server](../scripts/mcp.mjs) exposes two argument-free tools over stdio. `bulkpixel_version` reads the package version. `bulkpixel_stats` runs the native `stats` command through [`native-cli.mjs`](../scripts/native-cli.mjs), preferring the debug build over the installed app. Although marked `readOnlyHint`, this query can create or migrate the database through the shared connection path.

## Design decisions

- **Independent exports.** A single preset can use temporary UI edits. For multiple presets, `bulk_convert_presets` loads saved definitions by ID, checks for conflicting targets before writing and starts each export from the original images. This avoids re-encoding an earlier output.
- **Collision handling.** If `photo.webp` already exists, the desktop app tries `photo_1.webp`. The CLI reports a collision unless a direct conversion explicitly enables `--overwrite`. Watched folders use their own saved overwrite setting.
- **Website imports.** The [website extractor](../src-tauri/src/url_import/website.rs) launches the bundled Node helper to discover image URLs in HTML. Rust handles downloads and [image conversion](FORMATS.md).
