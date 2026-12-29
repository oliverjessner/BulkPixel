<p align="center">
  <img src="src/assets/icons/logo.png" width="112" height="112" alt="BulkPixel logo">
</p>

# BulkPixel 🖼️

[![Dependabot Updates](https://github.com/oliverjessner/BulkPixel/actions/workflows/dependabot/dependabot-updates/badge.svg)](https://github.com/oliverjessner/BulkPixel/actions/workflows/dependabot/dependabot-updates) [![CI](https://github.com/oliverjessner/BulkPixel/actions/workflows/quality.yml/badge.svg)](https://github.com/oliverjessner/BulkPixel/actions/workflows/quality.yml)

BulkPixel is a batch image converter for macOS.<br>
It converts and resizes whole batches so you can skip editing each image by hand.<br>
All image conversion runs locally on your Mac.

![BulkPixel with five images queued and the Conversion and Transform controls open](src/assets/mockups/bulkpixel.webp)

Drag images from Finder, choose **Open With → BulkPixel** or import images from a website. Choose an export format, size and output folder, then convert the batch in one step. Save settings as a preset to prepare the next batch the same way.

## What it does

- Import JPEG, PNG, WebP, AVIF, SVG, HEIC/HEIF, TIFF, GIF, JPEG XL, JPEG 2000 and ICO images.
- Export batches to JPEG, PNG, WebP or AVIF.
- Rotate and flip the batch with an immediate thumbnail preview.
- Resize by width or height while keeping aspect ratios, and control JPEG, WebP and AVIF quality.
- Add filename prefixes or postfixes and choose where exports are saved.
- Download images from public image and website URLs, or send images from your browser.
- Inspect dimensions, color information and embedded metadata.
- Create, edit, duplicate and reuse presets, and apply them automatically with Watched Folders.
- Review conversion totals, processing time and file size savings.

See the [supported import and export formats](docs/FORMATS.md) for the compatibility matrix and format-specific behavior.

## Install

Available for macOS on Apple Silicon (M1 or newer).

### Homebrew

```sh
brew tap oliverjessner/tap
brew install --cask bulkpixel
```

### Download

Download the DMG from the [latest GitHub release](https://github.com/oliverjessner/BulkPixel/releases/latest), open it and drag **BulkPixel.app** to **Applications**.

If macOS cannot verify the developer on first launch, follow [Apple's instructions for opening the app](https://support.apple.com/en-us/102445) through **System Settings > Privacy & Security > Open Anyway**.

## CLI

Homebrew also installs the `bulkpixel` command. Use it to convert batches and manage presets and Watched Folders. The CLI and desktop app share presets, Watched Folder rules and statistics.

```sh
bulkpixel convert \
  --input ./photo.jpg ./screenshot.png \
  --output-dir ./exports \
  --format webp --rotate 90 --flip-horizontal --width 1200 --quality 85
```

This example rotates each image clockwise, flips it horizontally and then resizes it to 1200 pixels wide. Pass multiple preset names to `--preset` to export several versions of each image in one run. Give each preset a unique prefix or postfix.

See the [CLI documentation](docs/CLI.md) for all commands and options.

## Import from websites and your browser

Choose **Add from URL** or press ⌘V outside a text field to paste image or website URLs. Track download progress, cancel the import or retry failed downloads.

The bundled extension adds **Send to BulkPixel** to image context menus in Chrome, Chromium, Brave and Edge. Follow the [browser setup guide](docs/BROWSER.md) to connect it.

![BulkPixel with 20 images imported from the oliverjessner.at homepage](src/assets/mockups/screenshot_download_whole_page.webp)

## Inspect images before exporting

Open **Image Info** for a loaded image to check its dimensions, format, color information and available embedded metadata. Browse the images in your queue without leaving the conversion view.

Search EXIF, IPTC and XMP metadata and switch between readable labels and raw field names. The **Privacy** section flags GPS coordinates, device serial numbers, camera models and other personal details it finds.

![BulkPixel Image Info panel showing dimensions, color details and metadata beside the image queue](src/assets/mockups/image_inspector.webp)

## Set up an export

Open **Conversion**, **Transform** and **Filename** independently under **Export Settings**. Each closed section summarizes its active settings. BulkPixel remembers which sections were open when you quit. The preset picker and output folder stay visible as you scroll.

Use **Transform** to turn the batch left or right by 90°, rotate it 180° or flip it horizontally or vertically. Each action works on the current preview, including for images you add later. **Reset** in this section clears only the transformation. **Image Info** shows the original dimensions alongside the transformed dimensions.

Choose **Original** size or set a width or height for the transformed image. Adjust quality or use lossless PNG, then add an optional filename prefix or postfix. For existing outputs the desktop app adds numbered suffixes and the CLI requires `--overwrite` to replace a file. Source images stay protected.

## Reuse conversion presets

Open **Presets** in the Convert view to search saved presets and select one or more with the checkboxes.

- **Custom** means no preset is selected. **Reset selection** restores your previous manual settings. **Default** resets the conversion settings to their initial values.
- With **one preset**, you can adjust the settings for this batch without changing the saved preset. A successful export restores the preset values. If an export fails, your edits stay available for a retry.
- With **multiple presets**, the queue shows the originals. **Export Preview** shows each preset’s saved format, size, quality, transformation, filename marker and output folder. The output area lists the destinations. Remove a preset with **×** or uncheck it in the list. Returning to one preset restores any temporary edits you made to it.

Each preset starts from the original image. For example, 10 images and 3 presets produce 30 files. Give every selected preset a unique, non-empty prefix or postfix. BulkPixel checks for conflicting output names before it starts and shows each result beside its source image.

![BulkPixel preset editor and saved presets for website, social and archive exports](src/assets/mockups/presets.webp)

## Automate with Watched Folders

Choose a folder, input formats and one or more presets to convert matching files as they arrive while BulkPixel is running. Each rule lets you enable or disable automatic conversion and choose whether existing output files can be overwritten.

Chain up to eight rules by saving one rule’s output in another Watched Folder. BulkPixel stops the chain before a rule repeats.

![BulkPixel Watched Folders with input format filters, preset selection and overwrite controls](src/assets/mockups/watched_folders_directory.webp)

## Navigation, language and appearance

The sidebar opens expanded. Use **Collapse sidebar** to give your images more space. Hover over an icon or focus it with the keyboard to see its label. BulkPixel remembers the sidebar state on this Mac.

Open **Settings** (⌘,) to switch between English and German or choose **System**, **Light** or **Dark**. BulkPixel remembers both choices locally. You can change them without reloading your images. English and the system appearance are the defaults.

## Review conversion savings

Compare each image’s dimensions and file size before and after conversion. BulkPixel shows the percentage change in file size for each output and the whole batch. For Custom or a single preset, click **Show in Finder** to open the output folder.

Click the BulkPixel logo at the top of the sidebar to see conversion totals, storage savings, processing time and activity dates. The same statistics are available in Terminal with `bulkpixel stats`.

![BulkPixel statistics showing conversion totals, usage, storage savings, processing time and timeline](src/assets/mockups/statistics.webp)

## Who it is for

- Bloggers and journalists preparing images for articles.
- Designers exporting previews and web assets.
- App developers preparing image assets and screenshots.
- Content creators processing batches of thumbnails and photos.

## Local UI development

The [architecture guide](docs/ARCHITECTURE.md) shows how the desktop app and CLI share the Rust conversion pipeline, presets and statistics.

Use the versions in `.node-version` and `rust-toolchain.toml`. Run `npm ci` to install dependencies and copy `oli-designsystem` 1.1.0, its fonts, icons, licenses and i18next into the ignored `src/vendor/` directory. Both Tauri development and builds repeat this step through `prepare:app`. Use `npm run sync:design-system` to refresh local assets or `npm run update:designsystem` to reinstall the exact pin. See `node_modules/oli-designsystem/docs/COMPONENTS.md` and `docs/JS-API.md` in the same package for the public sidebar API.

Run `npm run check` for static checks, unit tests, Rust tests and UI tests in both Chrome and WebKit. Install both browsers with `npm run test:ui:install`. If you already have Chrome, set `CHROME_PATH` and run `npx playwright install webkit`. On Linux, add `--with-deps` to install WebKit’s system libraries. On macOS, `npm run build:check` compiles the desktop binary without creating an installer. Native builds require Homebrew `dav1d` and `pkgconf`.

The [quality workflow](.github/workflows/quality.yml) runs the same Playwright suites on Ubuntu using the runner's sandboxed Chrome and the WebKit build pinned by Playwright. Both engines must pass. Rust tests and the desktop build run on macOS.

If `npm run test:ui` fails, download `browser-evidence-<attempt>` from the GitHub Actions run within seven days. It contains `diagnostics.txt` and an engine-prefixed PNG for each failed test with an available fixture page. Set `BROWSER_EVIDENCE_DIR` to capture failure screenshots locally.

Use `npm run format:check:js` to check the desktop frontend and browser extension, or `npm run format:js` to format them. Both commands exclude generated files in `src/vendor/`.

After `npm ci`, run `npm run check:docs` to check local links and images in tracked Markdown files offline. Stage new files with `git add` and match the exact capitalization in Git. The check skips external URLs and heading anchors.

For changes limited to `README.md`, `AGENTS.md` or Markdown files directly under `docs/`, CI checks all local documentation links and runs Prettier on the changed files. The Quality Gate requires both checks to pass. Changes to `docs/changelog.md` (release notes) or `docs/CLI.md` (CLI help), mixed changes, manual runs and unknown change sets trigger the full suite.

Run `npm run screenshots` to refresh the README images with the sidebar collapsed. Use `npm run screenshots -- --sidebar` to capture both sidebar states in light and dark mode under `scripts/screenshots/sidebar/` using the local fixtures.

## Changelog

See the [changelog](docs/changelog.md) for release notes and changes.

The [release guide](docs/RELEASE.md) covers versioning, DMG builds, GitHub releases and Homebrew updates.

## License

MIT
