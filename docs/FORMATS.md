# Supported Formats

BulkPixel uses the same conversion pipeline in the desktop app and CLI. The table below also shows which formats can trigger Watched Folder rules.

| Format      | File extensions  | Import | Export       | Watched Folders |
| ----------- | ---------------- | ------ | ------------ | --------------- |
| JPEG        | `.jpg`, `.jpeg`  | Yes    | Yes (`.jpg`) | Yes             |
| PNG         | `.png`           | Yes    | Yes          | Yes             |
| WebP        | `.webp`          | Yes    | Yes          | Yes             |
| AVIF        | `.avif`          | Yes    | Yes          | Yes             |
| SVG         | `.svg`           | Yes    | No           | Yes             |
| HEIC / HEIF | `.heic`, `.heif` | Yes    | No           | Yes             |
| TIFF        | `.tif`, `.tiff`  | Yes    | No           | Yes             |
| GIF         | `.gif`           | Yes    | No           | Yes             |
| JPEG XL     | `.jxl`           | Yes    | No           | Yes             |
| JPEG 2000   | `.jp2`           | Yes    | No           | Yes             |
| ICO         | `.ico`           | Yes    | No           | Yes             |

## Processing order

The desktop app, CLI and Watched Folders use the same Rust conversion pipeline. BulkPixel starts with the orientation supplied by the decoder, applies the selected rotations and flips, crops the transformed image and then resizes the result before encoding. A quarter turn swaps the axes, so trimming the top removes pixels from the top of the rotated image. An export width or height uses the cropped aspect ratio.

**Ratio** keeps the largest matching area. BulkPixel rounds fractional dimensions and offsets to the nearest pixel, rounding halves up and keeping at least one pixel per dimension. For a centered crop with an odd number of excess pixels, the extra pixel comes off the left or top. A custom position uses the same fraction of each image’s available movement, measured from the left and top.

**Size** and **Edges** use fixed pixel values. A requested rectangle must fit the transformed image, and trimming must leave at least one pixel in each direction. If a crop fails for one image or preset, the other compatible outputs can still be exported. See [CLI crop examples](CLI.md#crop-images) for positioning and mixed batches.

Check the calculated second dimension when resizing a narrow crop. WebP allows up to 16,383 pixels per side, JPEG and AVIF up to 65,535. With cropping enabled, BulkPixel checks the output pixel buffer against a 512 MiB limit before resizing or rendering. The desktop preview estimates at least four bytes per pixel. Higher bit depths can require more memory at export.

## Format Notes

- JPEG, WebP, and AVIF exports use the selected quality setting.
- PNG exports use lossless compression. If the decoded source contains 16-bit channels, PNG preserves that channel depth through rotation, flipping, cropping and resizing. Cropping also preserves transparency.
- SVG previews use a small raster. For export, BulkPixel calculates the crop in the transformed canvas coordinates and renders the selected area directly at the final resolution. This keeps vector detail without allocating a raster for the entire source canvas.
- HEIC and HEIF use the native macOS decoder. BulkPixel applies image orientation, converts embedded color profiles such as Display P3 to sRGB, and produces SDR output. For HDR files, it uses the author-provided SDR-compatible base image so highlight detail is preserved instead of clipping the expanded gain map into an 8-bit export.
- TIFF imports the first page of a multipage file. Decoded 16-bit channels are preserved when exporting to PNG.
- GIF and JPEG XL import the first frame of an animated file and export a still image. Transparency is preserved in PNG, WebP, and AVIF exports; JPEG composites it onto white.
- JPEG XL supports both raw codestreams and container files, including 16-bit channels and alpha. Decoding uses [jxl-oxide](https://github.com/tirr-c/jxl-oxide), without requiring an installed native JPEG XL library.
- JPEG 2000 (`.jp2`) uses the shared native macOS decoder, applies image orientation, and produces 8-bit sRGB output. JPEG 2000 source EXIF, ICC, XMP, and IPTC metadata are not currently inspected.
- ICO imports PNG- or BMP-backed icons. For files containing multiple images, it selects the highest color depth, then the largest dimensions at that depth, and exports one still image. Transparency is preserved in PNG, WebP, and AVIF; JPEG composites it onto white. The inspector shows the selected image's decoded color information; source EXIF, ICC, XMP, and IPTC metadata are not currently inspected.
- Watched Folders treat `.jpg` and `.jpeg` as JPEG, `.heic` and `.heif` as HEIC, and `.tif` and `.tiff` as TIFF. Extensions are case-insensitive.
