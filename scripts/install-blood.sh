#!/bin/sh
# Print only the verified executable path on stdout for use as Cargo's BLOOD.
set -eu

if [ "$(uname -s)-$(uname -m)" != Darwin-arm64 ] ||
    [ "$(rustc -vV | sed -n 's/^host: //p')" != aarch64-apple-darwin ]; then
    echo "BulkPixel requires a native Apple Silicon Mac and an aarch64-apple-darwin Rust toolchain." >&2
    exit 1
fi

# Pinned by ssim-blood at ad2e52d18c6029187012efc9ae883d59532ec155 in .github/workflows/ci.yml.
sha256=67037f4b13d6e8eacfd9f320dac2a02f9f6fe393263bed06d02ba281db2d9ee1
root="$(CDPATH='' cd "$(dirname "$0")/.." && pwd -P)"
cache="$root/.blood-cache"
toolchain="$cache/0.0.28-macos-arm64"
if [ -x "$toolchain/blood" ] && [ -s "$toolchain/std-store/sysroot.k2" ]; then
    printf '%s/blood\n' "$toolchain"
    exit 0
fi

# Publish only a complete installation, even if dev and a check start together.
if [ "${1:-}" != --locked ]; then
    mkdir -p "$cache"
    exec /usr/bin/lockf -k "$cache/install.lock" sh "$0" --locked
fi
if [ -e "$toolchain" ]; then
    echo "Incomplete Blood installation. Move $toolchain aside and retry." >&2
    exit 1
fi
stage="$(mktemp -d "$cache/install.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
cd "$stage"
echo "Installing Blood 0.0.28 and std-store for BulkPixel…" >&2
curl --fail --silent --show-error --location --proto '=https' --retry 3 \
    https://github.com/anomalyco/blood/releases/download/v0.0.28/blood-0.0.28-macos-arm64.tar.gz \
    -o blood.tgz
echo "$sha256  blood.tgz" | shasum -a 256 -c - >&2
tar -xzf blood.tgz
rm blood.tgz
test -s std-store/sysroot.k2
BLOOD_OFFLINE=1 ./blood --version >&2
cd "$cache"
mv "$stage" "$toolchain"
trap - EXIT
printf '%s/blood\n' "$toolchain"
