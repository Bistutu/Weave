#!/bin/sh
set -eu
if [ "$(uname -s)" != Darwin ]; then
  printf '请在本机 Mac 上运行 Weave 验收。\n' >&2
  exit 2
fi
exec python3 -B "$(dirname "$0")/verify.py" "$@"
