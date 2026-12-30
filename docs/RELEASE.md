# BulkPixel release guide

Run these commands from the repository root on an Apple Silicon Mac. The release script packages the desktop app and CLI in one DMG, publishes it on GitHub and updates the Homebrew tap.

## Version and changelog

Set the stable version `X.Y.Z` in [package.json](../package.json). Start the [changelog](changelog.md) with an exact `# X.Y.Z` heading and nonempty release notes. The publisher copies that section up to the next top-level heading. A missing match can publish the entire changelog.

```sh
npm run sync:version
npm run check:versions
git diff
```

[Version sync](../scripts/sync-versions.mjs) updates both npm lockfile version fields, the Tauri configuration and the BulkPixel entries in `Cargo.toml` and `Cargo.lock`. The native CLI reports the Cargo version. Review and commit these changes with the release notes.

## Checks and dry run

Use the pinned [Node.js](../.node-version) and [Rust](../rust-toolchain.toml) versions, Xcode Command Line Tools and Homebrew packages `dav1d` and `pkgconf`. The native npm commands [resolve and cache Blood 0.0.28 and its matching standard library](BUILD.md) before launching Cargo. Install the test browsers below or set `CHROME_PATH` to an existing executable and install WebKit.

```sh
npm ci
npm run publish:dry-run
npm run test:publish
```

Then run the full checks on macOS.

```sh
npm run test:ui:install
npm run check
npm run build:check
```

`check` runs static checks, Node and Rust tests and Chrome UI tests. For a focused rerun, `npm run test:publish` covers cleanup, version consistency and the command contract. `build:check` compiles and links the app without an installer. The [local preview](../scripts/release-tools.mjs) validates versions and release notes, then prints the repository, tag, DMG name and cask. The preview tolerates a leading `# Unreleased` section. Move the versioned entry to the top before using the Homebrew recovery commands. It does not build, contact GitHub, update the tap or clean files.

## Build and DMG

Before publishing, copy any previous bundles you need outside `src-tauri/target/release`. The [publisher](../scripts/publish.sh) synchronizes versions again, cleans the release profile and removes the previous bundle directory.

Tauri builds `src-tauri/target/release/bundle/macos/BulkPixel.app` unsigned. The [library bundler](../scripts/bundle-macos-dylibs.mjs) copies Homebrew libraries including dav1d into `Contents/Frameworks` and rewrites their paths before ad hoc signing and signature verification. The final image at `src-tauri/target/release/bundle/dmg/BulkPixel_X.Y.Z_aarch64_adhoc.dmg` contains the app and a `bulkpixel` symlink to its executable.

## GitHub release and Homebrew

Use an authenticated `gh` with release access to `oliverjessner/BulkPixel` and Git push access to `oliverjessner/homebrew-tap`. Check that the tap is clean and on `main` at `../homebrew-tap` or set `HOMEBREW_TAP_DIR` to its absolute path.

Verify that the clean checkout being built matches the intended commit on GitHub's default branch and that any existing `vX.Y.Z` tag points there. The publisher builds local files and calls `gh release create` without an explicit target. It does not push the app checkout or run the test suite.

Run this command only for a live release.

```sh
npm run publish
```

After uploading the DMG to `oliverjessner/BulkPixel`, the script checks the tap, pulls with `--ff-only`, writes `Casks/bulkpixel.rb` with the local DMG's SHA-256, runs `brew style` when available and commits and pushes changes.

## Recovery and cleanup

- **Build or upload failure.** Inspect the retained output and GitHub release before retrying. Resolve an incomplete upload separately. The recovery commands require a published stable release with the expected asset.
- **Tap failure after upload.** Keep the matching version first in the changelog. Inspect any tap changes. With the tap clean and on `main`, run `npm run publish:resume` or its equivalent `npm run publish:brew`. Both commands download the published DMG, compare its SHA-256 with GitHub's digest, require `brew style` and can push a verified pending cask commit. Neither rebuilds the app or runs cleanup.
- **Cleanup failure.** The [publish wrapper](../scripts/publish.mjs) runs [cleanup](CLEANUP.md) only after both publishing steps succeed. Stop builds and tests, preview with `npm run cleanup:dry-run`, then run `npm run cleanup`. Cleanup preserves app bundles and current DMGs. Older release DMGs require a matching GitHub digest for deletion.
