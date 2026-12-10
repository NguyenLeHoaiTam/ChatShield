#!/bin/sh
# Tải trọng số chính thức (đúng commit đã ghim) rồi chuyển sang GGUF Q8_0. Chạy trong image infra/guard.
set -eu

OUT="/models/${OUT_NAME}"
if [ -f "$OUT" ] && [ "${FORCE:-0}" != "1" ]; then
  echo "Đã có $OUT, bỏ qua (FORCE=1 để làm lại)"
  exit 0
fi

echo "Tải ${MODEL_REPO}@${MODEL_REVISION}"
python3 - <<'PY'
import os
from huggingface_hub import snapshot_download
snapshot_download(
    repo_id=os.environ["MODEL_REPO"],
    revision=os.environ["MODEL_REVISION"],
    local_dir="/models/hf",
    allow_patterns=["*.json", "*.safetensors", "merges.txt", "LICENSE"],
)
PY

echo "Chuyển sang GGUF Q8_0"
python3 /opt/llama.cpp/convert_hf_to_gguf.py /models/hf --outtype q8_0 --outfile "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
# Trọng số gốc (~1,5 GB) không cần nữa
rm -rf /models/hf
ls -lh "$OUT"
