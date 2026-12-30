# Unreleased

## 4.1.0

- Open Compare to inspect the actual JPEG, WebP, AVIF or PNG preview against the uncompressed image after cropping and resizing. Drag the divider or zoom both images side by side to check fine details.
- Try the same quality across several images, compare file sizes and SSIM scores, then apply the settings to the batch. Previews leave files and statistics untouched.

# 4.0.1

- Updated the photo stack icon in the desktop app and browser extension.
- Expand Conversion, Transform, Crop and Filename independently. Export Settings remembers open sections and keeps the preset picker and output folder visible.
- Rotate and flip images before resizing. Preview the result in the queue, compare dimensions in Image Info and save transformations in presets for manual batches and Watched Folders. Existing presets keep their original orientation.
- Use `--rotate`, `--flip-horizontal`, `--flip-vertical` and `--reset-transform` in the CLI, including one-time overrides for a single preset. Copy a preset with `presets duplicate`.
- Protect batch inputs when overwriting existing output files.
- Crop batches by aspect ratio, exact pixel size or edge margins after rotating and before resizing. Choose an anchor or adjust the frame visually. Preview the crop in the queue and check dimensions in Image Info.
- Save independent crops in presets and use them in Watched Folders. Existing presets keep the full image. Mixed batches flag incompatible images and let you export the rest.
- Set crops in the CLI with `--crop-ratio`, `--crop-size`, `--crop-edges`, `--crop-anchor` and `--crop-position`. Use `--reset-crop` to clear a preset’s crop or skip it for a single run.

# 4.0.0

- Last update of the year 2026! Trying to achieve some parity across PineFetch, NO-BULLSHIT-RSS, BulkPixel, and Pitchary.

# 3.4.1

- Select multiple presets in Convert with search, checkboxes and reset. Review the saved settings for each output and keep temporary edits when switching back to a single preset.
- Check for conflicting filenames before a multi-preset batch and show progress, results and errors for each output. Count successful exports by format in shared statistics.
- Replace the top navigation and More menu with the collapsible sidebar from `oli-designsystem` 1.1.0. The sidebar remembers its state and shows English or German labels on hover and keyboard focus.
- Adapt the workspace to the available width and keep the watched folder status, statistics shortcut and Dock navigation accessible in both layouts.

# 3.4.0

- i18next languages german and english
- Use the shared oj-designsystem Settings view and keep saved language and appearance choices.

# 3.3.0

- Use a compact, borderless oj-designsystem app header with the app name, centered watcher status, accessible active navigation and responsive overflow in narrow windows.
- Add light and dark themes with the shared Appearance toggle, system preference and saved selection across restarts.
- Use the library-owned About modal with shared layout and controls, runtime app metadata and native browser links from both the app menu and Settings.

# 3.2.1

- Add previewable build-artifact cleanup after successful publishing, with shared locking and protection for source files and unverified releases.
- Remove the unused npm Git dependency and its vulnerable MIME dependency (Dependabot alert #7).

# 3.2.0

- icons for menu buttons
- Browser image context menu “Send to BulkPixel” for Chrome, Chromium, Brave, and Edge, with native app handoff, queued imports, setup/retry feedback, and matching CLI image-only URL imports

# 3.1.6

- Import website images with Fetchary in the app and CLI; direct image extensions bypass extraction

# 3.1.5

- macOS Dock menu shortcuts for Convert, Presets, and Watched Folders
- ico support
- context menu from dock
- Import original images from URLs in the app and CLI, with clipboard detection, batch progress, cancellation, retries, configurable size limits, and public-network destination checks

# 3.1.4

- new logo

# 3.1.3

- some minor fixes to ui
- overwriting setting for watched folders

# 3.1.2

- moving to https://github.com/oliverjessner/oj-designsystem

# 3.1.1

- JPEG 2000 (`.jp2`) input support in the desktop app, CLI, Finder, and Watched Folders

# 3.0.1

- Allow Watched Folder rules to cascade outputs into other watched folders, with native-event deduplication, per-chain cycle detection, and an eight-rule depth limit.

# 3.0.0

- Resolve Dependabot security alerts by updating affected Rust and Tauri dependencies.
- Add JPEG and JPG support to Watched Folders, including migration of existing watcher configurations.
- Add native HEIC and HEIF import across the desktop app, CLI, Finder integration, and Watched Folders, with orientation handling, sRGB color management, and highlight-preserving SDR output for HDR source images.
- Preserve 16-bit channel depth when exporting PNG files, including resized images, instead of always reducing them to 8-bit RGBA.
- Document import, export, and Watched Folder compatibility in a central supported-formats matrix.
- the command --help shows the version
- screenshots are automated
- click on the image opens a modal window for infos like exif
- Rename the automatic-folder feature to Watched Folders and add required names to every rule.
- Track successful Watched Folder conversions in shared statistics.
- UX overhaul

# 2.1.1

- the statistics from the cli bulkpixel stats is now availabe via clicking the top left BulkPixel text
- track successful CLI conversion runs in the shared statistics
- "Show in Finder" button next to the output path
- Bump serde_with from 3.18.0 to 3.21.0

# 2.1.0

- Watched Folders for automatic preset-based conversion
- show Watched Folder activity in the app header
- migrate early Watched Folder database schemas without losing preset links
- SVG import support
- itworksbut fix

# 2.0.3

- bundle macOS AVIF decoder dependency in the app
- keep CLI, app and Cargo versions in sync before publishing

# 2.0.0

- vertical scroll for pictures
- clicking on the reference badge resets the height and width settings
- status now shows the sum of the savings
- presets, define your own preset and use it
- CLI, full docu in README.md
- update outdated deps

# 1.0.4

- open with feature
