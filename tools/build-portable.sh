#!/bin/sh
set -eu
export GOMAXPROCS="${GOMAXPROCS:-2}"

if [ "$#" -lt 3 ] || [ "$#" -gt 5 ]; then
  printf 'Usage: %s (windows|linux) (amd64|arm64) output-directory [--qa|--warm-sqlite|--core-only|--launcher-only] [--skip-frontend-build]\n' "$0" >&2
  exit 2
fi

platform=$1
architecture=$2
output_arg=$3
shift 3
mode=
skip_frontend=${PARALLEL_PREBUILT_WEB_DIST:-0}
for extra in "$@"; do
  case "$extra" in
    --skip-frontend-build) skip_frontend=1 ;;
    --qa|--warm-sqlite|--core-only|--launcher-only)
      if [ -n "$mode" ]; then
        printf 'Multiple build modes specified: %s and %s\n' "$mode" "$extra" >&2
        exit 2
      fi
      mode=$extra
      ;;
    *)
      printf 'Unsupported argument: %s\n' "$extra" >&2
      exit 2
      ;;
  esac
done

core_go=${PARALLEL_CORE_GO:-go}
desktop_go=${PARALLEL_DESKTOP_GO:-go}
tags=production
core_tags=sqlite_fts5
core_ldflags='-s -w'
core_cgo_cflags=${CGO_CFLAGS:--Os}
core_cgo_ldflags=${CGO_LDFLAGS:--O2}
sqlite_libdir=
ldflags="$core_ldflags"
extension=
zig_target=
linux_sysroot=${PARALLEL_LINUX_SYSROOT:-}

case "$architecture" in
  amd64) zig_arch=x86_64 ;;
  arm64) zig_arch=aarch64 ;;
  *) printf 'Unsupported architecture: %s\n' "$architecture" >&2; exit 2 ;;
esac

case "$platform:$mode" in
  windows:|windows:--qa|windows:--warm-sqlite|windows:--core-only|windows:--launcher-only)
    extension=.exe
    ldflags="$ldflags -H windowsgui"
    if [ "$mode" = --qa ]; then tags="$tags,desktopqa"; fi
    ;;
  linux:|linux:--warm-sqlite|linux:--core-only|linux:--launcher-only)
    if [ -z "$linux_sysroot" ] && { [ "$(uname -s)" != Linux ] || [ "$("$core_go" env GOHOSTARCH)" != "$architecture" ]; }; then
      printf 'Set PARALLEL_LINUX_SYSROOT to a Debian 12 sysroot for %s, or build natively on Linux.\n' "$architecture" >&2
      exit 2
    fi
    tags="$tags,gtk3"
    core_tags=libsqlite3,sqlite_fts5
    core_ldflags="$core_ldflags -extldflags=-Wl,--strip-all"
    ldflags="$core_ldflags"
    ;;
  *) printf 'Unsupported platform or build mode: %s %s\n' "$platform" "$mode" >&2; exit 2 ;;
esac

output=$(mkdir -p "$output_arg" && cd "$output_arg" && pwd)
root=$(cd "$(dirname "$0")/.." && pwd)
staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT

cd "$root"
desktop="$root/desktop"
if [ "$platform" = windows ]; then
  zig_target="$zig_arch-windows-gnu"
elif [ -n "$linux_sysroot" ]; then
  linux_sysroot=$(cd "$linux_sysroot" && pwd -P)
  export PKG_CONFIG_SYSROOT_DIR="$linux_sysroot"
  export PKG_CONFIG_LIBDIR="$linux_sysroot/usr/lib/$zig_arch-linux-gnu/pkgconfig:$linux_sysroot/usr/share/pkgconfig"
  export PKG_CONFIG_ALLOW_SYSTEM_CFLAGS=1 PKG_CONFIG_ALLOW_SYSTEM_LIBS=1
  unset PKG_CONFIG_PATH
  if [ "$mode" != --core-only ] && [ "$mode" != --warm-sqlite ]; then
    "${PKG_CONFIG:-pkg-config}" --print-errors --exists gtk+-3.0 webkit2gtk-4.1 libsoup-3.0 x11
  fi
  zig_target="$zig_arch-linux-gnu.2.36"
fi

if [ -n "$zig_target" ]; then
  # Go includes the compiler command in its cgo cache key.
  CC="zig cc -target $zig_target"
  if [ "$platform" = linux ]; then
    target_libdir="$linux_sysroot/usr/lib/$zig_arch-linux-gnu"
    case "$linux_sysroot" in
      *\"*\'*|*\'*\"*)
        # Go's CC parser cannot quote an argument containing both quote characters.
        export PARALLEL_ZIG_TARGET="$zig_target"
        cat > "$staging/zig-cc" <<'SH'
#!/bin/sh
if [ -n "${PARALLEL_SQLITE_LIBDIR:-}" ]; then
  set -- -L "$PARALLEL_SQLITE_LIBDIR" "$@"
fi
exec zig cc -target "$PARALLEL_ZIG_TARGET" -idirafter "$PKG_CONFIG_SYSROOT_DIR/usr/include" "$@"
SH
        chmod +x "$staging/zig-cc"
        CC="$staging/zig-cc"
        sqlite_libdir="$target_libdir"
        ;;
      *\"*)
        CC="$CC -idirafter '$linux_sysroot/usr/include'"
        core_cgo_ldflags="$core_cgo_ldflags -L '$target_libdir'"
        ;;
      *)
        CC="$CC -idirafter \"$linux_sysroot/usr/include\""
        core_cgo_ldflags="$core_cgo_ldflags -L \"$target_libdir\""
        ;;
    esac
  fi
  export CC
fi

build_core() {
  if [ -n "$core_tags" ]; then set -- -tags "$core_tags" "$@"; fi
  GOOS="$platform" GOARCH="$architecture" CGO_ENABLED=1 CGO_CFLAGS="$core_cgo_cflags" CGO_LDFLAGS="$core_cgo_ldflags" \
    PARALLEL_SQLITE_LIBDIR="$sqlite_libdir" "$core_go" build -p 1 -trimpath "$@"
}

verify_prebuilt_web_dist() {
  python3 -B - "$root/web/dist" <<'PY'
from pathlib import Path
import sys

dist = Path(sys.argv[1])
index = dist / "index.html"
if not index.is_file() or index.stat().st_size == 0:
    raise SystemExit("Prebuilt web/dist/index.html is missing or empty; build frontend or download web-dist artifact first.")
js_files = [p for p in dist.rglob("*.js") if p.is_file() and p.stat().st_size > 0]
if not js_files:
    raise SystemExit("Prebuilt web/dist contains no non-empty JavaScript assets.")
PY
}

if [ "$mode" != --launcher-only ]; then
  if [ "$platform" = linux ]; then
    "${PKG_CONFIG:-pkg-config}" --atleast-version=3.40.1 sqlite3 || {
      printf 'Install SQLite 3.40.1 or newer development files for the Linux target.\n' >&2
      exit 1
    }
  fi
  if [ "$mode" = --warm-sqlite ]; then
    build_core github.com/mattn/go-sqlite3
    exit 0
  fi
  if [ -n "${PARALLEL_VERIFIED_CORE:-}" ]; then
    python3 -B "$root/tools/verified_frontend.py" "$PARALLEL_VERIFIED_CORE"
  elif [ "$skip_frontend" = "1" ] || [ "$skip_frontend" = "true" ]; then
    verify_prebuilt_web_dist
  else
    npm run build
  fi
  build_core -ldflags "$core_ldflags" -o "$staging/parallel-core$extension" .
  if [ -z "${PARALLEL_VERIFIED_CORE:-}" ] && { [ "$skip_frontend" = "1" ] || [ "$skip_frontend" = "true" ]; }; then
    python3 -B "$root/tools/verified_frontend.py" "$staging/parallel-core$extension"
  fi
  if [ "$mode" = --core-only ]; then
    install -m 755 "$staging/parallel-core$extension" "$output/"
    exit 0
  fi
fi

export GOOS="$platform" GOARCH="$architecture" CGO_ENABLED=1
if [ "$platform" = windows ]; then
  export CGO_ENABLED=0
  version=$(python3 -B -c 'import json; m = json.load(open("package.json", encoding="utf-8")); print("%s.%s" % (m["version"], m["macosBuildVersion"]))')
  desktop="$staging/desktop"
  cp -R "$root/desktop" "$desktop"
  (
    cd "$desktop"
    GOOS=$("$desktop_go" env GOHOSTOS) GOARCH=$("$desktop_go" env GOHOSTARCH) \
      "$desktop_go" build -p 1 -trimpath -o "$staging/parallel-winres" ./cmd/parallel-winres
    "$staging/parallel-winres" generate "$architecture" "$version" cmd/parallel/brand.png \
      "cmd/parallel/brand_windows_$architecture.syso"
  )
fi
cd "$desktop"
"$desktop_go" build -p 1 -tags "$tags" -trimpath -ldflags "$ldflags" -o "$staging/Weave$extension" ./cmd/parallel
if [ "$platform" = windows ]; then
  "$staging/parallel-winres" verify "$version" "$staging/Weave$extension"
fi
if [ "$mode" != --launcher-only ]; then
  install -m 755 "$staging/parallel-core$extension" "$output/"
fi
install -m 755 "$staging/Weave$extension" "$output/"
