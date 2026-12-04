#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .cache
file=SmolLM2-135M-Instruct-Q4_K_M.gguf
target=".cache/$file"
checksum=2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d
if ! echo "$checksum  $target" | sha256sum --check --status; then
  curl --fail --location --retry 3 --silent --show-error "https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/09816acd5d99df7be770d85ea30822623dab342c/$file?download=true" --output "$target.partial"
  echo "$checksum  $target.partial" | sha256sum --check
  mv "$target.partial" "$target"
fi
echo "$checksum  $target" | sha256sum --check
