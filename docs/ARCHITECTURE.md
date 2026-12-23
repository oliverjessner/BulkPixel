# BulkPixel architecture

BulkPixel uses one Rust conversion pipeline for its Tauri desktop app, command line and watched folders. Each entry point selects a collision policy and passes local image paths to the pipeline.

## Frontend and backend

[Tauri](../src-tauri/tauri.conf.json) loads the static files in `src/`. [`main.js`](../src/main.js) manages the queue and calls Rust through `window.__TAURI__.core.invoke`. A desktop export from PNG to WebP follows four steps.

1. The frontend calls `probe_images_command` for newly added paths. It uses the returned previews and image details to populate the queue.
2. On export, [`buildConversionCommand`](../src/convert-presets.js) packages the paths, WebP settings and destination into a [`ConversionRequest`](../src-tauri/src/models.rs).
3. The [`bulk_convert_images` handler](../src-tauri/src/lib.rs) runs `convert_images` on a blocking worker. The [image pipeline](../src-tauri/src/image_pipeline.rs) validates the request, creates the output directory, then decodes, resizes, encodes and writes each image.
4. The handler records statistics and returns a summary and individual results. The frontend groups them by input path. A failed image gets its own error and the batch continues. A statistics write failure is logged separately and leaves exported files in place.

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
