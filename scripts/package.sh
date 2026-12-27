#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
grep -Fqx "version = \"$version\"" gui/plugin.toml
name=opencode-media-player-$version
dest=${1:-dist}
mkdir -p "$dest"
git archive --prefix="$name/" --format=zip -o "$dest/$name.zip" HEAD \
  gui package.json README.md CHANGELOG.md CONTRIBUTING.md ARCHITECTURE.md assets
cd "$dest"
shasum -a 256 "$name.zip" > SHA256SUMS
shasum -a 256 -c SHA256SUMS
unzip -tq "$name.zip"
