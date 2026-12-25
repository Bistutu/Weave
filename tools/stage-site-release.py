#!/usr/bin/env python3

import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import plistlib
import re
import shutil
from string import Template
import struct
import subprocess
import tarfile
import tempfile
import zipfile

from mac_test_apps import ARCHIVE_APP_IDS, WEAVE_LAUNCHER, bundled_core_name
from verified_frontend import check_assets, load_assets


ROOT = Path(__file__).resolve().parents[1]
START = "<!-- release-downloads:start -->"
END = "<!-- release-downloads:end -->"
MACH_ARCHES = {0x0100000C: "arm64", 0x01000007: "x86_64"}
MAC_ARCH_LABELS = {"arm64": "Apple Silicon", "x86_64": "Intel", "universal": "Apple Silicon 和 Intel"}
PE_ARCHES = {"amd64": 0x8664, "arm64": 0xAA64}
ELF_ARCHES = {"amd64": 62, "arm64": 183}
ARCH_LABELS = {"amd64": "x64", "arm64": "ARM64"}
PLATFORM_LABELS = {"windows": "Windows", "linux": "Linux"}
PORTABLE_TARGETS = tuple(f"{platform}/{arch}" for arch in ARCH_LABELS for platform in PLATFORM_LABELS)


def sha256(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for data in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(data)
    return result.hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_version(core, metadata, path):
    require(metadata in core, f"{path.name} 的服务程序与当前 package.json 版本不符")


def universal(binary):
    mark, count = struct.unpack(">II", binary[:8])
    if count != 2 or mark not in (0xCAFEBABE, 0xCAFEBABF):
        return False
    entry = 20 if mark == 0xCAFEBABE else 32
    return {struct.unpack_from(">I", binary, 8 + offset * entry)[0] for offset in range(count)} == MACH_ARCHES.keys()


def mac_architecture(header):
    if universal(header):
        return "universal"
    magic, architecture = struct.unpack_from("<II", header)
    if magic == 0xFEEDFACF:
        return MACH_ARCHES.get(architecture)


def check_mac_frontend(core, assets, metadata, path, identity):
    wide = core[:4] == b"\xca\xfe\xba\xbf"
    header_size, fields = (32, ">IIQQ") if wide else (20, ">IIII")
    for index in range(2):
        architecture, _, offset, size = struct.unpack_from(fields, core, 8 + index * header_size)
        platform = MACH_ARCHES[architecture]
        label = f"{path.name} · {identity} · {platform}"
        require(size > 0 and offset >= 8 + 2 * header_size and offset + size <= len(core),
                f"{label} 的可执行文件分段无效")
        binary = core[offset:offset + size]
        require(metadata in binary, f"{label} 的版本元数据与当前 package.json 不符")
        check_assets(binary, assets, label)


def check_mac(path, version, build, metadata, assets=None):
    expected = {"local.parallel.desktop", "local.parallel.desktop.demo"}
    found = {}
    with zipfile.ZipFile(path) as archive:
        for name in archive.namelist():
            if name.startswith("__MACOSX/") or not name.endswith("/Contents/Info.plist"):
                continue
            info = plistlib.loads(archive.read(name))
            identity = info.get("CFBundleIdentifier")
            if identity not in expected:
                continue
            require(identity not in found, f"{path.name} 有重复 App")
            require(info["CFBundleShortVersionString"] == version and info["CFBundleVersion"] == build,
                    f"{path.name} 内的 macOS App 版本或构建编号不符")
            folder = str(PurePosixPath(name).parent / "MacOS")
            executable = info["CFBundleExecutable"]
            with archive.open(folder + "/" + executable) as launcher:
                require(universal(launcher.read(72)), f"{path.name} 的启动器缺少 Apple Silicon 或 Intel 架构")
            core = archive.read(folder + "/" + bundled_core_name(executable))
            require(universal(core[:72]), f"{path.name} 的服务程序缺少 Apple Silicon 或 Intel 架构")
            check_version(core, metadata, path)
            if assets is not None:
                check_mac_frontend(core, assets, metadata, path, identity)
            found[identity] = info["LSMinimumSystemVersion"]
    require(set(found) == expected and len(set(found.values())) == 1, f"{path.name} 的两个 App 部署信息不一致")
    minimum = next(iter(found.values()))
    require(re.fullmatch(r"[0-9]+(?:\.[0-9]+)+", minimum), "macOS 最低版本无效")
    return minimum


def check_mac_preview(path, version, build, metadata, assets=None):
    with zipfile.ZipFile(path) as archive:
        apps = [PurePosixPath(name) for name in archive.namelist()
                if not name.startswith("__MACOSX/") and name.endswith(".app/Contents/Info.plist")]
        require(len(apps) == 1 and apps[0].parents[1].name == "Weave Preview.app",
                f"{path.name} 应只包含 Weave Preview.app")
        info = plistlib.loads(archive.read(apps[0].as_posix()))
        executable = info.get("CFBundleExecutable")
        require(info.get("WeavePreview") is True and info.get("ParallelDemo") is False and
                info.get("CFBundleIdentifier") == ARCHIVE_APP_IDS["Weave Preview.app"] and
                info.get("CFBundleDisplayName") == "Weave Preview" and executable in (WEAVE_LAUNCHER, "parallel-launcher"),
                f"{path.name} 的独立预览版应用标识不符")
        require(info["CFBundleShortVersionString"] == version and info["CFBundleVersion"] == build,
                f"{path.name} 内的 macOS App 版本或构建编号不符")
        minimum = info["LSMinimumSystemVersion"]
        require(re.fullmatch(r"[0-9]+(?:\.[0-9]+)+", minimum), "macOS 最低版本无效")
        folder = apps[0].parent / "MacOS"
        with archive.open((folder / executable).as_posix()) as launcher:
            architecture = mac_architecture(launcher.read(72))
        core = archive.read((folder / bundled_core_name(executable)).as_posix())
        require(architecture and mac_architecture(core[:72]) == architecture,
                f"{path.name} 的启动器与服务程序需要相同的 macOS 架构")
        if architecture == "universal":
            check_mac_frontend(core, assets or {}, metadata, path, "Weave Preview")
        else:
            check_version(core, metadata, path)
            if assets is not None:
                check_assets(core, assets, path.name)
    return minimum, architecture


def check_windows(path, arch, metadata, assets=None):
    with zipfile.ZipFile(path) as archive:
        for name in ("Weave.exe", "parallel-core.exe"):
            members = [entry for entry in archive.namelist() if entry.endswith("/" + name)]
            require(len(members) == 1, f"{path.name} 缺少唯一的 {name}")
            binary = archive.read(members[0])
            require(binary[:2] == b"MZ", f"{path.name} 中的 {name} 不是 PE 文件")
            offset = struct.unpack_from("<I", binary, 60)[0]
            signature, machine = struct.unpack_from("<4sH", binary, offset)
            require(signature == b"PE\x00\x00" and machine == PE_ARCHES[arch],
                    f"{path.name} 中的 {name} 架构不符")
            if name == "parallel-core.exe":
                check_version(binary, metadata, path)
                if assets is not None:
                    check_assets(binary, assets, path.name)


def deb_member(path, member):
    return subprocess.check_output(["ar", "-p", path, member])


def check_linux(path, arch, version, metadata, assets=None):
    with tarfile.open(fileobj=io.BytesIO(deb_member(path, "control.tar.gz")), mode="r:gz") as control:
        fields = set(control.extractfile("./control").read().decode().splitlines())
        require({"Package: parallel-workspace", f"Version: {version}", f"Architecture: {arch}"} <= fields,
                f"{path.name} 的 Debian 版本或架构不符")
    with tarfile.open(fileobj=io.BytesIO(deb_member(path, "data.tar.gz")), mode="r:gz") as contents:
        for name in ("Weave", "parallel-core"):
            binary = contents.extractfile(f"./usr/lib/parallel-workspace/{name}").read()
            require(binary[:7] == b"\x7fELF\x02\x01\x01" and struct.unpack_from("<H", binary, 18)[0] == ELF_ARCHES[arch],
                    f"{path.name} 中的 {name} 架构不符")
            if name == "parallel-core":
                check_version(binary, metadata, path)
                if assets is not None:
                    check_assets(binary, assets, path.name)
        cli_entry = next(
            (member for member in contents.getmembers() if member.name.removeprefix("./") == "usr/bin/weave"),
            None,
        )
        require(cli_entry is not None and cli_entry.issym() and cli_entry.linkname == "/usr/lib/parallel-workspace/parallel-core",
                f"{path.name} 缺少指向 /usr/lib/parallel-workspace/parallel-core 的 /usr/bin/weave 符号链接")


def checksum_receipt(path, digest):
    checksum = path.with_name(path.name + ".sha256")
    require(checksum.read_text().split() == [digest, path.name], f"{path.name} 与打包时的校验和不符")


def render_portable_downloads(base, files):
    sections = []
    for platform, label in PLATFORM_LABELS.items():
        packages = [(ARCH_LABELS[arch], name) for system, arch, _, name, _ in files if system == platform]
        if not packages:
            continue
        links = "\n".join(
            f'                <a class="secondary" href="{base}/{name}" '
            f'aria-label="下载 {label} {arch} 预览版" download>{arch}</a>'
            for arch, name in packages
        )
        fields = {"links": links}
        if platform == "linux":
            fields["commands"] = "\n".join(
                f"              <p>{arch} <code>sudo apt install ./{name}</code></p>"
                for arch, name in packages
            )
        template = ROOT / "site" / f"{platform}-downloads.html"
        sections.append(Template(template.read_text()).substitute(**fields).rstrip())
    return "\n".join(sections)


def assemble(site, mac, portable, verified_core=None, *, portable_targets=None, preview=False):
    require(not preview or portable is None, "请单独生成 Mac 独立预览下载")
    if portable_targets is not None:
        require(portable is not None, "--portable-target 需要 --portable")
        require(portable_targets and all(target in PORTABLE_TARGETS for target in portable_targets),
                "请指定有效的适配目标")
    targets = PORTABLE_TARGETS if portable_targets is None else portable_targets
    metadata = (ROOT / "package.json").read_bytes()
    settings = json.loads(metadata)
    version, build = settings["version"], settings["macosBuildVersion"]
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version) and re.fullmatch(r"[1-9][0-9]*", build),
            "package.json 缺少有效的版本或构建编号")
    release = f"{version}-{build}"
    assets = load_assets(verified_core) if verified_core is not None else None
    mac_digest = sha256(mac)
    if preview:
        minimum_mac, mac_arch = check_mac_preview(mac, version, build, metadata, assets)
        release += f"-preview-{mac_digest[:12]}"
    else:
        minimum_mac = check_mac(mac, version, build, metadata, assets)
        expected_mac = {f"{prefix}-{version}-macos-universal-app.zip" for prefix in ("weave", "parallel")}
        require(mac.name in expected_mac, "Mac 安装包文件名与当前版本不符")
        mac_arch = "universal"
    base = f"downloads/{release}"
    mac_name = f"weave-{release}-macos-{mac_arch}-app.zip"
    files = [("macos", mac_arch, mac, mac_name, mac_digest)]
    if portable is not None:
        for target in PORTABLE_TARGETS:
            if target not in targets:
                continue
            system, arch = target.split("/")
            if system == "windows":
                path = portable / f"weave-{release}-windows-{arch}-preview.zip"
                check_windows(path, arch, metadata, assets)
            else:
                path = portable / f"weave_{release}_{arch}.deb"
                check_linux(path, arch, release, metadata, assets)
            digest = sha256(path)
            checksum_receipt(path, digest)
            files.append((system, arch, path, path.name, digest))

    manifest = {
        "version": version, "build": build, "minimumMacOS": minimum_mac,
        "downloads": [{
            "platform": system, "architecture": arch, "name": name,
            "bytes": path.stat().st_size, "sha256": digest,
        } for system, arch, path, name, digest in files],
    }
    release_label = f"{version} · 构建 {build}"
    mac_requirements = f"macOS {minimum_mac.removesuffix('.0')}+"
    if preview:
        manifest["preview"] = True
        release_label = "预览版 · " + release_label
        mac_requirements += f" · {MAC_ARCH_LABELS[mac_arch]}"
        mac_action = "下载 Mac 预览版"
        mac_guide = "解压后打开 Weave Preview.app。预览版使用独立的任务和图片目录。"
    else:
        mac_action = "下载 Mac 版"
        mac_guide = "适用于 Apple Silicon 和 Intel Mac。解压后把主应用拖到「应用程序」并双击打开。Weave Demo.app 提供示例项目。"
    section = Template((ROOT / "site" / "release-downloads.html").read_text()).substitute(
        base=base, release=release, release_label=release_label, mac_requirements=mac_requirements,
        mac=mac_name, mac_action=mac_action, mac_guide=mac_guide, portable=render_portable_downloads(base, files),
    ).rstrip()
    index = site / "index.html"
    original = index.read_text()
    require(original.count(START) == original.count(END) == 1, "下载区域标记需要各出现一次")
    before, _, body = original.partition(START)
    _, marker, after = body.partition(END)
    require(marker == END, "请依次标出下载区域的起点和结束")
    updated = before + START + "\n" + section + "\n        " + END + after
    sums = "".join(f"{digest}  {name}\n" for _, _, _, name, digest in files)
    destination = site / base
    if destination.exists():
        require(json.loads((destination / "release.json").read_text()) == manifest and
                (destination / "SHA256SUMS.txt").read_text() == sums and all(
                    sha256(destination / name) == digest for _, _, _, name, digest in files
                ), f"{base} 已存在且内容不同，请使用新构建编号")
    else:
        destination.parent.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".release-", dir=destination.parent) as temporary:
            staged = Path(temporary) / release
            staged.mkdir()
            for _, _, path, name, digest in files:
                shutil.copyfile(path, staged / name)
                require(sha256(staged / name) == digest, f"{path.name} 在复制时发生变化")
            (staged / "SHA256SUMS.txt").write_text(sums)
            (staged / "release.json").write_text(json.dumps(manifest, indent=2) + "\n")
            staged.rename(destination)
    if updated != original:
        with tempfile.TemporaryDirectory(prefix=".release-page-", dir=site) as temporary:
            page = Path(temporary) / "index.html"
            page.write_text(updated)
            page.chmod(index.stat().st_mode & 0o777)
            os.replace(page, index)
    return manifest


def main():
    parser = argparse.ArgumentParser(description="根据实际安装包生成 Weave 官网的下载区")
    parser.add_argument("--mac", required=True, type=Path, help="macOS App ZIP")
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--portable", type=Path, help="Windows 和 Linux 预览包及校验和目录")
    target.add_argument("--mac-only", action="store_true", help="生成 macOS 下载预览")
    target.add_argument("--preview", action="store_true", help="生成独立的 Weave Preview 下载")
    parser.add_argument("--portable-target", action="append", choices=PORTABLE_TARGETS,
                        help="指定预览下载的目标，可重复指定。默认生成所有适配目标")
    parser.add_argument("--site", type=Path, default=ROOT / "site" / "dist", help="静态站点目录")
    parser.add_argument("--verified-core", type=Path, help="与下载包比对前端内容的 Mac 验收二进制")
    args = parser.parse_args()
    try:
        manifest = assemble(
            args.site, args.mac, args.portable, args.verified_core, portable_targets=args.portable_target, preview=args.preview,
        )
    except (OSError, ValueError, KeyError, AttributeError, struct.error, subprocess.CalledProcessError,
            zipfile.BadZipFile, tarfile.TarError) as error:
        parser.exit(1, str(error) + "\n")
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
