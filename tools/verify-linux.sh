#!/bin/sh
# Run inside an X11 session, for example: xvfb-run -a ./tools/verify-linux.sh ./bundle ./evidence
set -eu
bundle=$(cd "$1" && pwd)
report=$(mkdir -p "$2" && cd "$2" && pwd)
fixture=$(mktemp -d)
pid=
cleanup() {
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || :
    wait "$pid" 2>/dev/null || :
  fi
  rm -rf "$fixture"
}
trap cleanup EXIT

export XDG_CONFIG_HOME="$fixture/config" XDG_DATA_HOME="$fixture/data" XDG_CACHE_HOME="$fixture/cache"
mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"
port=$(python3 - <<'PY'
from socket import socket
with socket() as server:
    server.bind(('127.0.0.1', 0))
    print(server.getsockname()[1])
PY
)
origin="http://127.0.0.1:$port"
"$bundle/Weave" -demo -port "$port" -db "$fixture/验证 数据.db" > "$report/linux-launcher.log" 2>&1 &
pid=$!

for attempt in $(seq 1 140); do
  if curl --noproxy '*' -fsS "$origin/api/health" > "$report/linux-health.json" 2>/dev/null; then break; fi
  kill -0 "$pid" 2>/dev/null || break
  sleep .1
done
python3 - "$report/linux-health.json" "$fixture/验证 数据.db" <<'PY'
import json, pathlib, sqlite3, sys
with open(sys.argv[1]) as source:
    assert json.load(source)['ok'], 'The local service did not start'
with sqlite3.connect(pathlib.Path(sys.argv[2]).as_uri() + '?mode=ro', uri=True) as database:
    assert database.execute('SELECT count(*) FROM tasks').fetchone() == (12,), 'Expected the twelve demo tasks'
PY

wait_for_window() {
  for attempt in $(seq 1 140); do
    window=$(xdotool search --onlyvisible --all --pid "$pid" --name "$1" 2>/dev/null | tail -1)
    if [ -n "$window" ]; then printf '%s\n' "$window"; return 0; fi
    sleep .1
  done
  printf 'Timed out waiting for window %s\n' "$1" >&2
  return 1
}

workspace=$(wait_for_window '^Weave$')
xdotool windowfocus --sync "$workspace"
# Let the WebKitGTK view paint before capturing the first frame.
sleep 1
import -window "$workspace" "$report/linux-outline.png"
xdotool key --clearmodifiers ctrl+comma
settings=$(wait_for_window '^设置$')
if [ "$settings" = "$workspace" ]; then
  printf 'Expected an independent settings window.\n' >&2
  exit 1
fi
sleep .6
import -window "$settings" "$report/linux-settings.png"

python3 - "$report/linux-results.json" <<'PY'
import json, platform, sys
with open(sys.argv[1], 'w') as output:
    json.dump({'platform': platform.platform(), 'nativeWindow': True, 'nativeSettings': True, 'demoTasks': 12}, output)
PY
cat "$report/linux-results.json"
