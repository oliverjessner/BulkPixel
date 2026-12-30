# Building BulkPixel with Compare

Use an Apple Silicon Mac running macOS 15 or later with Xcode Command Line Tools, Homebrew, [Node.js](../.node-version) and [Rust](../rust-toolchain.toml). The pinned [ssim-blood crate](https://github.com/oliverjessner/ssim-blood/tree/ad2e52d18c6029187012efc9ae883d59532ec155/rust) requires the same host and target. Use `aarch64-apple-darwin` for both. Intel, Rosetta and cross-compilation are unsupported for this build.

## Set up Blood

After `npm ci`, start the desktop app with `npm run dev`. The native npm commands resolve Blood before starting Tauri or Cargo. They use an explicit `BLOOD` first, then Blood 0.0.28 on `PATH`, then the verified copy in `.blood-cache/0.0.28-macos-arm64/`. If an old temporary path is still set, run `unset BLOOD` to return to automatic selection.

On a cache miss the [installer](../scripts/install-blood.sh) downloads [Blood 0.0.28](https://github.com/anomalyco/blood/releases/tag/v0.0.28) and verifies the archive against the [upstream SHA-256](https://github.com/oliverjessner/ssim-blood/blob/ad2e52d18c6029187012efc9ae883d59532ec155/.github/workflows/ci.yml) before extraction. It keeps the matching `std-store` beside `blood` and prints the executable path. The ignored cache survives new terminals and `npm ci`. The macOS CI job uses the same installer. Browser-only commands skip this step.

For direct `cargo` commands, prepare the environment in the shell that will run Cargo.

```sh
rustup toolchain install --no-self-update
brew install dav1d pkgconf
BLOOD="$(sh scripts/install-blood.sh)" && export BLOOD
"$BLOOD" --version
```

For an existing verified toolchain, set `BLOOD` to the absolute path of the executable or leave it unset and put its directory on `PATH`. Check with `"${BLOOD:-blood}" --version`. Keep the whole release directory together. The crate checks for version 0.0.28 and compiles the SSIM kernel offline into a static library. The built app can compare local files offline without the compiler or its standard library.

## Check a clean checkout

```sh
npm ci
cargo fetch --locked --manifest-path src-tauri/Cargo.toml --target aarch64-apple-darwin
cargo check --locked --manifest-path src-tauri/Cargo.toml
npm run test:ui:install
npm run check
npm run build:check
```

The first dependency fetch needs network access. Cargo uses the Git revision recorded in [Cargo.lock](../src-tauri/Cargo.lock). For a focused offline check after fetching, run `cargo build --offline --locked --manifest-path src-tauri/Cargo.toml -p ssim-blood`. Linux browser checks use the frontend fixtures and need no native compiler. See the [upstream build notes](https://github.com/oliverjessner/ssim-blood/blob/ad2e52d18c6029187012efc9ae883d59532ec155/bench/README.md) for the kernel's platform requirements.

## Test Compare in a native webview

From a graphical macOS session, build the [smoke test](../src-tauri/examples/compare_webview.rs) and run it without a compiler on the executable search path.

```sh
cargo build --locked --manifest-path src-tauri/Cargo.toml --example compare_webview
env -u BLOOD PATH=/usr/bin:/bin:/usr/sbin:/sbin src-tauri/target/debug/examples/compare_webview
```

The test opens a hidden Wry window with a temporary home and a separate app identifier. It sends a generated image through the real Compare commands and reads both binary responses with the app's preview decoder. It checks the reference pixels, JPEG quality changes, SSIM, reference reuse, unchanged inputs and SQLite statistics. It runs without starting watched folders.

## Measure the native preview

Build the [manual release test](../src-tauri/src/compare_native.rs) and time the test executable directly to exclude Cargo and the compiler from the memory measurement.

```sh
binary=$(cargo test --locked --release --manifest-path src-tauri/Cargo.toml --lib --no-run \
  --message-format=json | jq -r 'select(.target.name=="bulkpixel_lib" and .executable) | .executable')
/usr/bin/time -l "$binary" --ignored --exact compare_native::measure_compare_4k --nocapture
```

The test generates a deterministic 3840 × 2160 RGB PNG and its mirror. Each timer covers the native request through binary response assembly, including JPEG encoding, decoding and SSIM. Display, IPC delivery and fixture generation are outside these timings. Maximum RSS covers the whole test process, including fixture generation. The assertions cover preparation counts and dimensions without timing thresholds.

One local release run on an Apple M2 Pro with 32 GiB of RAM, macOS 27.2.1, Rust 1.94.0 and Blood 0.0.28 produced these measurements.

| Operation                                  | Native time                               | Cumulative SSIM preparations |
| ------------------------------------------ | ----------------------------------------- | ---------------------------- |
| First preview at JPEG Q90                  | 247.21 ms                                 | 1                            |
| Q85, Q80, Q75, Q70, Q65 on the same image  | 131.69, 124.98, 116.28, 112.59, 110.17 ms | 1                            |
| Four switches between the two files at Q65 | 206.19, 204.51, 205.14, 205.24 ms         | 5                            |

Maximum resident set size was 229,703,680 bytes (219.1 MiB) for the standalone test process. This excludes the webview and its canvases. Different content and codecs can change both time and memory use. The browser test separately sends 80 quality inputs in one burst and changes files while a request is pending to verify that only the latest waiting job runs.
