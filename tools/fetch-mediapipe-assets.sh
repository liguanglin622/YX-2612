#!/usr/bin/env bash
# Re-download the local MediaPipe hand model and copy the matching WASM files.
# Run after `pnpm install`.
set -euo pipefail

mkdir -p public/mediapipe/wasm public/models

cp node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js public/mediapipe/wasm/
cp node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm public/mediapipe/wasm/

curl -L --fail \
  -o public/models/hand_landmarker.task \
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"

echo "MediaPipe assets ready."
