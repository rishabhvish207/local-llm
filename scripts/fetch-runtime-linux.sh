#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
runtime=resources/llama/linux-x64
mkdir -p .cache "$runtime"

install_runtime() {
  local name=$1 expected=$2 destination=$3 file=".cache/$1"
  mkdir -p "$destination"
  if ! echo "$expected  $file" | sha256sum --check --status; then
    curl --fail --location --retry 3 --silent --show-error "https://github.com/ggml-org/llama.cpp/releases/download/b12900/$name" --output "$file"
  fi
  echo "$expected  $file" | sha256sum --check
  tar -xf "$file" -C "$destination" --strip-components=1
  test -x "$destination/llama-server"
}
install_runtime llama-b12900-bin-ubuntu-x64.tar.gz a2030e4080284c345ff31209ca4db1221ff31c3e9fa418a326f5740682d73ed2 "$runtime"
install_runtime llama-b12900-bin-ubuntu-vulkan-x64.tar.gz e33a84fb9eaf3302a4a9ad2eeaba16d923de477de53e2f3e543c4d28d7c43c62 "$runtime/vulkan"
curl --fail --location --retry 3 --silent --show-error https://raw.githubusercontent.com/ggml-org/llama.cpp/b12900/LICENSE --output "$runtime/llama.cpp-LICENSE.txt"
LD_LIBRARY_PATH="$runtime" "$runtime/llama-server" --version
