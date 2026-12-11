#!/usr/bin/env bash
# Rebuild public/models/litchi.glb from the original photogrammetry GLB.
# Usage: ./tools/optimize-model.sh "/path/to/荔枝.glb" [output.glb]
set -euo pipefail

SRC="${1:?usage: $0 /path/to/荔枝.glb [public/models/litchi.glb]}"
DEST="${2:-public/models/litchi.glb}"

pnpm dlx @gltf-transform/cli optimize "$SRC" "$DEST" \
  --compress meshopt \
  --texture-compress webp \
  --texture-size 2048 \
  --simplify-ratio 0.22 \
  --simplify-error 0.001 \
  --palette false

echo "Wrote $DEST"
