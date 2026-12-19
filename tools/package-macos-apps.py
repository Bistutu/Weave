#!/usr/bin/env python3

import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import signal
import struct
import subprocess
import tempfile

from package_notices import go_notice_files, render_notices
from mac_test_apps import WEAVE_CORE, WEAVE_LAUNCHER


MINIMUM_MACOS = "14.0"
MAC_ARCHITECTURES = {"arm64": "arm64", "amd64": "x86_64"}


def run(*command, **options):
    return subprocess.run(command, check=True, **options)


def output(*command, **options):
    return run(*command, capture_output=True, text=True, **options).stdout.strip()


def build_core(root, work, go):
    run("npm", "run", "build", cwd=root)
    binaries = []
    for goarch in MAC_ARCHITECTURES:
        binary = work / ("parallel-" + goarch)
        # Go includes the compiler command in its cgo cache key.
        env = dict(os.environ, GOOS="darwin", GOARCH=goarch, CGO_ENABLED="1",
                   CC="clang -mmacosx-version-min=" + MINIMUM_MACOS,
                   CGO_CFLAGS="-Os", CGO_LDFLAGS="-O2",
                   GOAMD64="v1", GOARM64="v8.0", MACOSX_DEPLOYMENT_TARGET=MINIMUM_MACOS)
        run(go, "build", "-p", "1", "-trimpath", "-tags", "sqlite_fts5", "-ldflags", "-s -w", "-o", binary, ".", cwd=root, env=env)
        binaries.append(binary)
    server = work / "parallel"
    run("xcrun", "lipo", "-create", *binaries, "-output", server)
    return server, binaries


def verify_deployment(binary, architectures):
    actual = output("xcrun", "lipo", "-archs", binary).split()
    if set(actual) != set(architectures):
        raise SystemExit(f"{binary.name}: expected {', '.join(architectures)}, got {', '.join(actual)}")
    for arch in architectures:
        info = output("xcrun", "vtool", "-arch", arch, "-show-build", binary)
        target = re.search(r"^\s*minos\s+(\d+(?:\.\d+)+)\s*$", info, re.MULTILINE)
        if not target or target.group(1) != MINIMUM_MACOS:
            found = target.group(1) if target else "unknown"
            raise SystemExit(f"{binary.name} ({arch}): expected macOS {MINIMUM_MACOS}, got {found}")
        print(f"{binary.name} ({arch}) targets macOS {MINIMUM_MACOS}", flush=True)


def write_notices(root, destination, go, binaries):
    files = {"Vue.js": root / "node_modules" / "vue" / "LICENSE"}
    files.update(go_notice_files(go, root, binaries))
    destination.write_text(render_notices(files), encoding="utf-8")


def make_icon(source, work):
    images = bytearray()
    # Each ICNS element contains a PNG preceded by its type and big-endian length.
    for size, kind in ((16, b"icp4"), (32, b"icp5"), (128, b"ic07"),
                       (256, b"ic08"), (512, b"ic09"), (1024, b"ic10")):
        pixels = str(size)
        png = run("rsvg-convert", "-w", pixels, "-h", pixels, source, capture_output=True).stdout
        images.extend(struct.pack(">4sI", kind, 8 + len(png)))
        images.extend(png)
    icon = work / "Weave.icns"
    icon.write_bytes(struct.pack(">4sI", b"icns", 8 + len(images)) + images)
    return icon


def make_bundle(output, display_name, identifier, server, launcher, icon, version, build_number, demo, *, preview=False):
    bundle = output / (display_name + ".app")
    contents = bundle / "Contents"
    (contents / "MacOS").mkdir(parents=True)
    (contents / "Resources").mkdir()
    binaries = contents / "MacOS"
    shutil.copy2(server, binaries / WEAVE_CORE)
    shutil.copy2(launcher, binaries / WEAVE_LAUNCHER)
    # Previously copied Agent configurations still address this executable path.
    (binaries / "parallel").symlink_to(WEAVE_CORE)
    shutil.copy2(icon, contents / "Resources" / icon.name)
    with (contents / "Info.plist").open("wb") as file:
        plistlib.dump({
            "CFBundlePackageType": "APPL",
            "CFBundleIdentifier": identifier,
            "CFBundleName": display_name,
            "CFBundleDisplayName": display_name,
            "CFBundleExecutable": WEAVE_LAUNCHER,
            "CFBundleIconFile": icon.name,
            "CFBundleVersion": build_number,
            "CFBundleShortVersionString": version,
            "LSMinimumSystemVersion": MINIMUM_MACOS,
            "NSHighResolutionCapable": True,
            "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
            "CFBundleURLTypes": [{
                "CFBundleURLName": identifier,
                "CFBundleURLSchemes": ["weave"],
                "CFBundleTypeRole": "Viewer",
            }],
            "ParallelDemo": demo,
            "WeavePreview": preview,
        }, file)
    run("codesign", "--force", "--sign", "-", "--timestamp=none", bundle)
    run("codesign", "--verify", "--deep", "--strict", "--all-architectures", bundle)
    return bundle


def main():
    parser = argparse.ArgumentParser(description="Create a Weave macOS App archive.")
    parser.add_argument("release_directory", type=Path)
    parser.add_argument("--build", action="store_true", help="Build both Mac architectures from source")
    parser.add_argument("--preview", action="store_true", help="Archive a separately installed Weave Preview")
    args = parser.parse_args()
    release = args.release_directory.resolve()
    root = Path(__file__).resolve().parents[1]
    metadata = json.loads((root / "package.json").read_text())
    version = metadata["version"]
    build_number = metadata["macosBuildVersion"]
    go = os.environ.get("PARALLEL_CORE_GO", "go")
    archive = release.with_name(release.name + "-app.zip")
    release.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="parallel-macos-build-") as directory:
        work = Path(directory)
        if args.build:
            server, binaries = build_core(root, work, go)
        else:
            server = release / "parallel"
        architectures = list(MAC_ARCHITECTURES.values()) if args.build else output("xcrun", "lipo", "-archs", server).split()
        if not architectures or not all(arch in MAC_ARCHITECTURES.values() for arch in architectures):
            raise SystemExit("The server must have arm64 or x86_64 Mac executables")
        verify_deployment(server, architectures)
        if args.build:
            run("codesign", "--force", "--sign", "-", "--timestamp=none", server)
        version_flags = ("-preview", "-version") if args.preview else ("-version",)
        if output(server, *version_flags) != "Weave " + version:
            raise SystemExit(f"The server does not match the app version {version}")

        launcher = work / WEAVE_LAUNCHER
        arch_flags = [flag for arch in architectures for flag in ("-arch", arch)]
        run("xcrun", "clang", *arch_flags, "-mmacosx-version-min=" + MINIMUM_MACOS,
            "-fobjc-arc", "-framework", "Cocoa", "-framework", "WebKit", "-Os", "-Wall", "-Wextra",
            "-Werror=unguarded-availability", "-Wno-unused-parameter", "-o", launcher, root / "tools" / "macos-launcher.m")
        verify_deployment(launcher, architectures)
        run("codesign", "--force", "--sign", "-", "--timestamp=none", launcher)

        icon = make_icon(root / "web" / "public" / "brand.svg", work)
        bundle_dir = work / (release.name + "-app")
        bundle_dir.mkdir()
        apps = (("Weave Preview", "local.parallel.desktop.preview", False),) if args.preview else (
            ("Weave", "local.parallel.desktop", False),
            ("Weave Demo", "local.parallel.desktop.demo", True),
        )
        for display_name, identifier, demo in apps:
            make_bundle(bundle_dir, display_name, identifier, server, launcher, icon, version, build_number, demo,
                        preview=args.preview)
        notices = "THIRD_PARTY_NOTICES.txt"
        guide = "快速开始.txt"
        if args.build:
            write_notices(root, bundle_dir / notices, go, binaries)
        else:
            shutil.copy2(release / notices, bundle_dir / notices)
        product = "Weave Preview" if args.preview else "Weave"
        opening = ("解压后双击「Weave Preview.app」。\n" if args.preview else
                   "将「Weave.app」拖到「应用程序」，双击打开。\n")
        directory = "Weave Preview" if args.preview else "Parallel"
        (bundle_dir / guide).write_text(
            f"{product} {version} · macOS {MINIMUM_MACOS} 及以上\n\n" + opening +
            "新工作区会打开可编辑的范例「周末去看海」。\n" +
            "按 ⌘, 打开设置。选中卡片后按 D 标记完成，按 ? 查看导图快捷键。\n" +
            f"任务与图片保存在 ~/Library/Application Support/{directory}/。\n", encoding="utf-8")
        with tempfile.TemporaryDirectory(prefix=".parallel-archive-", dir=release.parent) as target:
            staged_archive = Path(target) / archive.name
            run("ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", bundle_dir, staged_archive)
            run("unzip", "-tq", staged_archive)
            release.mkdir(exist_ok=True)
            for filename in (notices, guide):
                shutil.copy2(bundle_dir / filename, release / filename)
            if args.build:
                shutil.copy2(server, release / server.name)
            staged_archive.replace(archive)
    print(archive)


def stop_packaging(signum, _):
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop_packaging)
    main()
