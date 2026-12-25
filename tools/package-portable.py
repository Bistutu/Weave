#!/usr/bin/env python3

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import struct
import subprocess
import tarfile
import tempfile
import zipfile

from package_notices import go_notice_files, render_notices
from verified_frontend import load_assets


ROOT = Path(__file__).resolve().parents[1]
MACHINES = {
    "windows": {"amd64": 0x8664, "arm64": 0xAA64},
    "linux": {"amd64": 62, "arm64": 183},
}
LINUX_PACKAGE = "parallel-workspace"
LINUX_APP_ID = "local.parallel.desktop"
WEBVIEW2 = "https://developer.microsoft.com/microsoft-edge/webview2/"


def matches_pe(binary, machine, launcher):
    dos_header = binary.read(64)
    if len(dos_header) != 64 or dos_header[:2] != b"MZ":
        return False
    binary.seek(struct.unpack_from("<I", dos_header, 60)[0])
    pe_header = binary.read(24)
    if len(pe_header) != 24 or pe_header[:4] != b"PE\0\0":
        return False
    actual, _, _, _, _, size, flags = struct.unpack_from("<HHIIIHH", pe_header, 4)
    optional = binary.read(size)
    # A PE executable must have IMAGE_FILE_EXECUTABLE_IMAGE set and IMAGE_FILE_DLL clear.
    if actual != machine or flags & 0x2002 != 0x0002 or len(optional) < 136:
        return False
    magic = struct.unpack_from("<H", optional)[0]
    subsystem = struct.unpack_from("<H", optional, 68)[0]
    if magic != 0x20B or subsystem != (2 if launcher else 3):
        return False
    # The GUI launcher carries the Explorer icon and version in the resource directory.
    return not launcher or all(struct.unpack_from("<II", optional, 128))


def matches_elf(binary, machine):
    header = binary.read(64)
    if len(header) != 64 or header[:7] != b"\x7fELF\x02\x01\x01":
        return False
    kind, actual = struct.unpack_from("<HH", header, 16)
    return kind in (2, 3) and actual == machine


def check_executable(path, platform, architecture, launcher):
    machine = MACHINES[platform][architecture]
    with path.open("rb") as binary:
        valid = (matches_pe(binary, machine, launcher) if platform == "windows"
                 else matches_elf(binary, machine))
    if not valid:
        raise ValueError(f"{path.name} does not match the {platform}/{architecture} release executable")


def verify_windows_launcher(path, version):
    go = os.environ.get("PARALLEL_DESKTOP_GO", "go")
    desktop = ROOT / "desktop"
    host_os, host_arch = subprocess.check_output([go, "env", "GOHOSTOS", "GOHOSTARCH"], cwd=desktop, text=True).split()
    env = {**os.environ, "GOOS": host_os, "GOARCH": host_arch, "CGO_ENABLED": "0"}
    subprocess.run([go, "run", "-p", "1", "-trimpath", "./cmd/parallel-winres", "verify", version, path],
                   cwd=desktop, env=env, check=True)


def digest(path):
    sha256 = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            sha256.update(chunk)
    return sha256.hexdigest()


def read_notices(core, launcher, platform):
    files = {"Vue.js": ROOT / "node_modules/vue/LICENSE"}
    bundled_notices = {"github.com/wailsapp/wails/v3": {
        "WebView2 loader": "internal/webview2/webviewloader/LICENSE",
        "Go Common File Dialog": "internal/go-common-file-dialog/LICENSE",
    }} if platform == "windows" else {}
    files.update(go_notice_files(os.environ.get("PARALLEL_CORE_GO", "go"), ROOT, (core,)))
    files.update(go_notice_files(os.environ.get("PARALLEL_DESKTOP_GO", "go"), ROOT / "desktop", (launcher,), bundled_notices))
    return render_notices(files)


def zip_windows(path, folder, version, architecture, launcher, core, notices):
    display_arch = {"amd64": "x64", "arm64": "ARM64"}[architecture]
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for binary in (launcher, core):
            archive.write(binary, f"{folder}/{binary.name}")
        archive.writestr(f"{folder}/打开 Weave.txt",
                         f"Weave {version} · Windows {display_arch} 便携版 / Portable\r\n\r\n"
                         "【中文快速开始】\r\n"
                         "1. 解压整个文件夹，双击 Weave.exe（请保持 Weave.exe 与 parallel-core.exe 在同一目录）。\r\n"
                         f"2. 如果系统缺少 WebView2 Runtime，请从 Microsoft 安装：{WEBVIEW2}\r\n"
                         "3. 按 Ctrl + , 打开设置；可在「设置 → 数据」中保存或导入 .parallel 备份。\r\n"
                         "4. 工作区数据位于 %APPDATA%\\Parallel\\；如需接入 AI Agent，可在终端运行 parallel-core.exe mcp install。\r\n\r\n"
                         "[English Quick Start]\r\n"
                         "1. Extract the entire folder and double-click Weave.exe (keep Weave.exe and parallel-core.exe together).\r\n"
                         f"2. If prompted for WebView2 Runtime, install it from Microsoft: {WEBVIEW2}\r\n"
                         "3. Press Ctrl + , for Settings, and use Settings -> Data to export or import .parallel backups.\r\n"
                         "4. Workspace data is stored under %APPDATA%\\Parallel\\; run `parallel-core.exe mcp install` to connect MCP clients.\r\n")
        archive.writestr(f"{folder}/THIRD_PARTY_NOTICES.txt", notices)
        archive.writestr(f"{folder}/SHA256SUMS",
                         "".join(f"{digest(path)}  {path.name}\n" for path in (launcher, core)))
    with zipfile.ZipFile(path) as archive:
        bad_file = archive.testzip()
        if bad_file:
            raise ValueError(f"Corrupt ZIP entry: {bad_file}")


def stage_linux(folder, version, architecture, launcher, core, notices):
    files = folder / "usr/lib" / LINUX_PACKAGE
    files.mkdir(parents=True)
    for binary in (launcher, core):
        path = files / binary.name
        shutil.copyfile(binary, path)
        path.chmod(0o755)
    cli_link = folder / "usr/bin/weave"
    cli_link.parent.mkdir(parents=True, exist_ok=True)
    cli_link.symlink_to(f"/usr/lib/{LINUX_PACKAGE}/parallel-core")
    entry = folder / "usr/share/applications" / (LINUX_APP_ID + ".desktop")
    entry.parent.mkdir(parents=True)
    shutil.copyfile(ROOT / "desktop/linux" / entry.name, entry)
    icon = folder / "usr/share/icons/hicolor/scalable/apps" / (LINUX_APP_ID + ".svg")
    icon.parent.mkdir(parents=True)
    shutil.copyfile(ROOT / "web/public/brand.svg", icon)
    copyright_file = folder / "usr/share/doc" / LINUX_PACKAGE / "copyright"
    copyright_file.parent.mkdir(parents=True)
    copyright_file.write_text(notices, encoding="utf-8")
    control = folder / "DEBIAN/control"
    control.parent.mkdir()
    control.write_text(f"Package: {LINUX_PACKAGE}\n"
                       "Provides: weave\n"
                       f"Version: {version}\n"
                       f"Architecture: {architecture}\n"
                       "Maintainer: Weave\n"
                       "Section: office\n"
                       "Priority: optional\n"
                       "Depends: libgtk-3-0t64 | libgtk-3-0, libwebkit2gtk-4.1-0, libx11-6, libsqlite3-0 (>= 3.40.1)\n"
                       "Description: Weave desktop task workspace\n"
                       " Organize projects and tasks in maps and boards.\n", encoding="utf-8")


def deb_linux(path, tree):
    if shutil.which("dpkg-deb"):
        subprocess.run(["dpkg-deb", "--root-owner-group", "--threads-max=1", "-Zgzip", "-z9",
                        "--build", tree, path], check=True)
        return

    def root_owner(member):
        member.uid = member.gid = 0
        member.uname = member.gname = "root"
        return member

    with tempfile.TemporaryDirectory(prefix="deb-members-", dir=path.parent) as directory:
        members = Path(directory)
        (members / "debian-binary").write_bytes(b"2.0\n")
        for name, source, target in (
            ("control.tar.gz", tree / "DEBIAN" / "control", "./control"),
            ("data.tar.gz", tree / "usr", "./usr"),
        ):
            with tarfile.open(members / name, "w:gz", format=tarfile.USTAR_FORMAT, compresslevel=9) as archive:
                archive.add(source, target, filter=root_owner)
        subprocess.run(["ar", "-qc", path.resolve(), "debian-binary", "control.tar.gz", "data.tar.gz"],
                       cwd=members, check=True)


def main():
    parser = argparse.ArgumentParser(description="Build a Weave desktop distribution.")
    parser.add_argument("platform", choices=MACHINES)
    parser.add_argument("architecture", choices=("amd64", "arm64"))
    parser.add_argument("output", type=Path)
    parser.add_argument("--binaries", type=Path, help="Package an already built service and launcher from this directory")
    parser.add_argument("--skip-frontend-build", action="store_true",
                        help="Reuse prebuilt web/dist instead of running npm run build")
    args = parser.parse_args()
    platform, architecture = args.platform, args.architecture
    metadata = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    version, build = metadata["version"], metadata["macosBuildVersion"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        parser.error("Use a numeric major.minor.patch app version")
    if not re.fullmatch(r"[1-9][0-9]*", build):
        parser.error("Use a positive build number in package.json")
    release = f"{version}-{build}"
    windows = platform == "windows"
    # Keep canonical Windows ZIP naming synchronized across release.yml, stage-site-release.py,
    # site/dist/site.js, tests/presentation.spec.ts, and tests/portable-packaging.test.py.
    folder = f"weave-{release}-windows-{architecture}-preview"
    filename = folder + ".zip" if windows else f"weave_{release}_{architecture}.deb"
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".parallel-portable-", dir=output) as temp:
        staging = Path(temp)
        binaries = staging / "binaries"
        extension = ".exe" if windows else ""
        launcher = binaries / ("Weave" + extension)
        core = binaries / ("parallel-core" + extension)
        if args.binaries:
            binaries.mkdir()
            for binary in (launcher, core):
                shutil.copyfile(args.binaries / binary.name, binary)
        else:
            cmd = [ROOT / "tools/build-portable.sh", platform, architecture, binaries]
            if args.skip_frontend_build:
                cmd.append("--skip-frontend-build")
            subprocess.run(cmd, check=True)
        check_executable(launcher, platform, architecture, launcher=True)
        check_executable(core, platform, architecture, launcher=False)
        if args.binaries:
            load_assets(core, root=ROOT)
            if windows:
                verify_windows_launcher(launcher, f"{version}.{build}")
        notices = read_notices(core, launcher, platform)
        package = staging / filename
        if windows:
            zip_windows(package, folder, release, architecture, launcher, core, notices)
        else:
            tree = staging / "package"
            stage_linux(tree, release, architecture, launcher, core, notices)
            deb_linux(package, tree)
        checksum = staging / (filename + ".sha256")
        checksum.write_text(f"{digest(package)}  {filename}\n", encoding="utf-8")
        package.replace(output / package.name)
        checksum.replace(output / checksum.name)
    print(output / filename)


def stop_packaging(signum, _):
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop_packaging)
    main()
