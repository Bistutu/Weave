import configparser
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import runpy
import shlex
import shutil
import signal
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from verified_frontend import load_assets

PACKAGING = runpy.run_path(str(ROOT / "tools/package-portable.py"))
SITE_RELEASE = runpy.run_path(str(ROOT / "tools/stage-site-release.py"))
VERIFY_MAC = runpy.run_path(str(ROOT / "tools/verify-desktop.py"))
RELEASE = "0.7.9-36"
METADATA = b'{"version":"0.7.9","macosBuildVersion":"36"}'
FRONTEND = {"index.html": b"<html>Verified workspace</html>", "assets/map.js": b"export const version = 'verified';"}


def pe_header(machine, subsystem, with_resources):
    dos = bytearray(64)
    dos[:2] = b"MZ"
    struct.pack_into("<I", dos, 60, 64)
    coff = struct.pack("<4sHHIIIHH", b"PE\0\0", machine, 1, 0, 0, 0, 240, 2)
    optional = bytearray(240)
    struct.pack_into("<H", optional, 0, 0x20B)
    struct.pack_into("<H", optional, 68, subsystem)
    if with_resources:
        struct.pack_into("<II", optional, 128, 4096, 256)
    return dos + coff + optional


def elf_header(machine):
    header = bytearray(64)
    header[:7] = b"\x7fELF\x02\x01\x01"
    struct.pack_into("<HH", header, 16, 3, machine)
    return header


def universal_core(first, second):
    code = bytearray(struct.pack(">II", 0xCAFEBABE, 2))
    offset = 48
    for architecture, contents in ((0x0100000C, first), (0x01000007, second)):
        code.extend(struct.pack(">IIIII", architecture, 0, offset, len(contents), 0))
        offset += len(contents)
    return code + first + second


def write_mac_archive(path, version, build, arm64, intel):
    with zipfile.ZipFile(path, "w") as archive:
        for name, identity in (("Weave", "local.parallel.desktop"), ("Weave Demo", "local.parallel.desktop.demo")):
            bundle = f"{name}.app/Contents"
            archive.writestr(bundle + "/Info.plist", plistlib.dumps({
                "CFBundleIdentifier": identity, "CFBundleShortVersionString": version,
                "CFBundleVersion": build, "CFBundleExecutable": "Weave", "LSMinimumSystemVersion": "14.0",
            }))
            archive.writestr(bundle + "/MacOS/Weave", universal_core(b"launcher arm64", b"launcher x86"))
            archive.writestr(bundle + "/MacOS/WeaveCore", universal_core(arm64, intel))


def thin_mac(architecture, content=b""):
    return struct.pack("<8I", 0xFEEDFACF, architecture, 0, 2, 0, 0, 0, 0) + content


def write_mac_preview(path, version, build, launcher, core, *, legacy=False):
    bundle = "release/Weave Preview.app/Contents"
    executable = "parallel-launcher" if legacy else "Weave"
    server = "parallel" if legacy else "WeaveCore"
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(bundle + "/Info.plist", plistlib.dumps({
            "CFBundleIdentifier": "local.parallel.desktop.preview", "CFBundleDisplayName": "Weave Preview",
            "CFBundleShortVersionString": version, "CFBundleVersion": build, "CFBundleExecutable": executable,
            "LSMinimumSystemVersion": "14.0", "WeavePreview": True, "ParallelDemo": False,
        }))
        archive.writestr(bundle + "/MacOS/" + executable, launcher)
        archive.writestr(bundle + "/MacOS/" + server, core)


class PortablePackaging(unittest.TestCase):
    def test_preview_accepts_one_architecture_and_requires_matching_executables(self):
        verify = VERIFY_MAC["verify_app_architectures"]
        launcher, service = Path("parallel-launcher"), Path("parallel")
        for architectures, expected in (
            ("arm64", ["arm64"]),
            ("x86_64", ["x86_64"]),
            ("x86_64 arm64", ["arm64", "x86_64"]),
        ):
            with self.subTest(architectures=architectures), patch(
                "subprocess.check_output", side_effect=[architectures, architectures],
            ):
                self.assertEqual(verify(launcher, service, preview=True), expected)

        with patch("subprocess.check_output", side_effect=["arm64 x86_64", "x86_64 arm64"]):
            self.assertEqual(verify(launcher, service, preview=False), ["arm64", "x86_64"])

        for left, right, preview, error in (
            ("arm64", "x86_64", True, "same supported"),
            ("arm64 x86_64", "arm64", True, "same supported"),
            ("", "", True, "same supported"),
            ("ppc", "ppc", True, "same supported"),
            ("arm64", "arm64", False, "both Mac architectures"),
        ):
            with self.subTest(left=left, right=right, preview=preview), patch(
                "subprocess.check_output", side_effect=[left, right],
            ), self.assertRaisesRegex(RuntimeError, error):
                verify(launcher, service, preview=preview)

    def test_sqlite_warmup_uses_stable_target_arguments(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            go = root / "record-go"
            go.write_text('#!/bin/sh\nprintf "%s\\n" "$GOOS" "$GOARCH" "$CGO_ENABLED" "$CC" "$CGO_LDFLAGS" "$@"\n')
            go.chmod(0o755)
            sysroot = root / "Debian 12's sysroot"
            sysroot.mkdir()
            for platform, architecture, zig_target in (
                ("windows", "amd64", "x86_64-windows-gnu"),
                ("windows", "arm64", "aarch64-windows-gnu"),
                ("linux", "amd64", "x86_64-linux-gnu.2.36"),
                ("linux", "arm64", "aarch64-linux-gnu.2.36"),
            ):
                with self.subTest(platform=platform, architecture=architecture):
                    commands = []
                    for job in ("first-build", "resumed-build"):
                        scratch = root / job
                        scratch.mkdir(exist_ok=True)
                        result = subprocess.run(
                            [ROOT / "tools/build-portable.sh", platform, architecture, root / "output", "--warm-sqlite"],
                            env={**os.environ, "TMPDIR": str(scratch), "PARALLEL_CORE_GO": str(go),
                                 "PARALLEL_DESKTOP_GO": "/usr/bin/false", "PARALLEL_LINUX_SYSROOT": str(sysroot),
                                 "PKG_CONFIG": "/usr/bin/true", "PARALLEL_VERIFIED_CORE": str(root / "unused"),
                                 "CGO_LDFLAGS": "-O2 -g"},
                            capture_output=True, text=True, check=True, timeout=8,
                        )
                        commands.append(result.stdout.splitlines())
                        self.assertEqual(list(scratch.iterdir()), [])
                    self.assertEqual(commands[0], commands[1])
                    goos, goarch, cgo, cc, linker, *arguments = commands[0]
                    self.assertEqual((goos, goarch, cgo), (platform, architecture, "1"))
                    compiler = ["zig", "cc", "-target", zig_target]
                    link_flags = ["-O2", "-g"]
                    build_flags = ["build", "-p", "1", "-trimpath"]
                    if platform == "linux":
                        compiler.extend(("-idirafter", str(sysroot.resolve() / "usr/include")))
                        link_flags.extend(("-L", str(sysroot.resolve() / "usr/lib" / f"{zig_target.split('-')[0]}-linux-gnu")))
                        build_flags.extend(("-tags", "libsqlite3,sqlite_fts5"))
                    else:
                        build_flags.extend(("-tags", "sqlite_fts5"))
                    self.assertEqual(shlex.split(cc), compiler)
                    self.assertEqual(shlex.split(linker), link_flags)
                    self.assertEqual(arguments, build_flags + ["github.com/mattn/go-sqlite3"])
                    self.assertEqual(list((root / "output").iterdir()), [])

    def test_linux_build_stages_only_write_the_requested_binaries(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "tools").mkdir()
            (root / "desktop").mkdir()
            (root / "sysroot").mkdir()
            builder = root / "tools/build-portable.sh"
            shutil.copyfile(ROOT / "tools/build-portable.sh", builder)
            (root / "tools/verified_frontend.py").write_text('print("frontend checked")\n')
            script = """#!/bin/sh
step=${0##*/}
printf '%s\\n' "$step"
while [ "$#" -gt 1 ]; do
    if [ "$1" = -o ]; then
        printf '%s' "$step" > "$2"
        exit 0
    fi
    shift
done
exit 1
"""
            for step in ("core", "launcher"):
                path = root / step
                path.write_text(script)
                path.chmod(0o755)
            env = {**os.environ, "PARALLEL_CORE_GO": str(root / "core"), "PARALLEL_DESKTOP_GO": str(root / "launcher"),
                   "PARALLEL_LINUX_SYSROOT": str(root / "sysroot"), "PKG_CONFIG": "/usr/bin/true",
                   "PARALLEL_VERIFIED_CORE": str(root / "unused")}
            for mode, expected, commands in (
                ("--core-only", {"parallel-core": "core"}, ["frontend checked", "core"]),
                ("--launcher-only", {"Weave": "launcher"}, ["launcher"]),
                (None, {"parallel-core": "core", "Weave": "launcher"}, ["frontend checked", "core", "launcher"]),
            ):
                with self.subTest(mode=mode):
                    output = root / (mode or "full")
                    args = ["/bin/sh", builder, "linux", "arm64", output]
                    if mode is not None:
                        args.append(mode)
                    result = subprocess.run(args, env=env, capture_output=True, text=True, check=True, timeout=8)
                    self.assertEqual(result.stdout.splitlines(), commands)
                    self.assertEqual({file.name: file.read_text() for file in output.iterdir()}, expected)

    def test_terminating_packager_removes_its_staging_directory(self):
        interrupted = """
import os
from pathlib import Path
import runpy
import signal
import subprocess
import sys

packager, output = sys.argv[1:]
sys.path.insert(0, str(Path(packager).parent))
sys.argv = [packager, "windows", "amd64", output]

def interrupt_build(*args, **kwargs):
    assert next(Path(output).glob(".parallel-portable-*")).is_dir()
    os.kill(os.getpid(), signal.SIGTERM)

subprocess.run = interrupt_build
runpy.run_path(packager, run_name="__main__")
"""
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / "release"
            test = subprocess.run([sys.executable, "-B", "-c", interrupted,
                                   ROOT / "tools/package-portable.py", output],
                                  capture_output=True, text=True, timeout=8)
            self.assertEqual(list(output.iterdir()), [], test.stderr)
            self.assertEqual(test.returncode, 128 + signal.SIGTERM, test.stderr)

    def test_packages_prepared_binaries_only_with_matching_embedded_frontend(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "package.json").write_bytes(METADATA)
            for name, source in (
                ("desktop/linux/local.parallel.desktop.desktop", ROOT / "desktop/linux/local.parallel.desktop.desktop"),
                ("web/public/brand.svg", ROOT / "web/public/brand.svg"),
            ):
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
            for name, contents in FRONTEND.items():
                target = root / "web/dist" / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(contents)
            binaries, output = root / "prepared", root / "releases"
            binaries.mkdir()
            launcher, core = binaries / "Weave", binaries / "parallel-core"
            launcher.write_bytes(elf_header(183))
            core.write_bytes(elf_header(183) + METADATA + FRONTEND["index.html"])
            main = PACKAGING["main"]
            args = ["package-portable.py", "linux", "arm64", str(output), "--binaries", str(binaries)]
            with patch.dict(main.__globals__, ROOT=root, read_notices=lambda *_: "Notices\n"), patch.object(sys, "argv", args):
                with self.assertRaisesRegex(ValueError, r"assets/map\.js"):
                    main()
                self.assertEqual(list(output.iterdir()), [])
                prepared = elf_header(183) + METADATA + b"".join(FRONTEND.values())
                core.write_bytes(prepared)
                main()
            result = output / f"weave_{RELEASE}_arm64.deb"
            SITE_RELEASE["check_linux"](result, "arm64", RELEASE, METADATA, FRONTEND)
            self.assertEqual(core.read_bytes(), prepared)
            digest = hashlib.sha256(result.read_bytes()).hexdigest()
            self.assertEqual(result.with_name(result.name + ".sha256").read_text(), f"{digest}  {result.name}\n")

    def test_windows_zip_keeps_launcher_service_and_checksum_together(self):
        for architecture, machine, label in (("amd64", 0x8664, "x64"), ("arm64", 0xAA64, "ARM64")):
            with self.subTest(architecture=architecture), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                launcher, core = root / "Weave.exe", root / "parallel-core.exe"
                launcher.write_bytes(pe_header(machine, subsystem=2, with_resources=True))
                core.write_bytes(pe_header(machine, subsystem=3, with_resources=False) + METADATA + b"".join(FRONTEND.values()))
                PACKAGING["check_executable"](launcher, "windows", architecture, launcher=True)
                PACKAGING["check_executable"](core, "windows", architecture, launcher=False)
                destination = root / "preview.zip"
                folder = f"weave-{RELEASE}-windows-{architecture}-preview"
                PACKAGING["zip_windows"](destination, folder, RELEASE, architecture, launcher, core, "Notices\n")
                SITE_RELEASE["check_windows"](destination, architecture, METADATA, FRONTEND)
                with self.assertRaisesRegex(ValueError, "assets/map.js"):
                    SITE_RELEASE["check_windows"](destination, architecture, METADATA, {"assets/map.js": b"new script"})
                with zipfile.ZipFile(destination) as archive:
                    self.assertEqual(set(archive.namelist()), {f"{folder}/{filename}" for filename in (
                        "Weave.exe", "parallel-core.exe", "打开 Weave.txt", "THIRD_PARTY_NOTICES.txt", "SHA256SUMS",
                    )})
                    guide = archive.read(f"{folder}/打开 Weave.txt").decode("utf-8")
                    self.assertIn(f"{RELEASE} · Windows {label}", guide)
                    self.assertIn("设置 → 数据", guide)
                    self.assertIn("双击 Weave.exe", guide)
                    self.assertIn("[English Quick Start]", guide)
                    self.assertIn("parallel-core.exe mcp install", guide)
                    self.assertEqual(archive.read(f"{folder}/THIRD_PARTY_NOTICES.txt"), b"Notices\n")
                    for line in archive.read(f"{folder}/SHA256SUMS").decode("ascii").splitlines():
                        digest, filename = line.split("  ")
                        self.assertEqual(digest, hashlib.sha256(archive.read(f"{folder}/{filename}")).hexdigest())

    def test_prebuilt_web_dist_mode_verifies_presence_and_embedded_assets(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "tools").mkdir()
            (root / "desktop").mkdir()
            (root / "sysroot").mkdir()
            (root / "package.json").write_bytes(METADATA)
            builder = root / "tools/build-portable.sh"
            shutil.copyfile(ROOT / "tools/build-portable.sh", builder)
            shutil.copyfile(ROOT / "tools/verified_frontend.py", root / "tools/verified_frontend.py")
            script = """#!/bin/sh
step=${0##*/}
while [ "$#" -gt 1 ]; do
    if [ "$1" = -o ]; then
        cat "$PARALLEL_FAKE_PAYLOAD" > "$2"
        exit 0
    fi
    shift
done
exit 1
"""
            for step in ("core", "launcher"):
                path = root / step
                path.write_text(script)
                path.chmod(0o755)
            payload = root / "payload.bin"
            payload.write_bytes(METADATA + b"".join(FRONTEND.values()))
            env = {**os.environ, "PARALLEL_CORE_GO": str(root / "core"), "PARALLEL_DESKTOP_GO": str(root / "launcher"),
                   "PARALLEL_LINUX_SYSROOT": str(root / "sysroot"), "PKG_CONFIG": "/usr/bin/true",
                   "PARALLEL_FAKE_PAYLOAD": str(payload)}

            # Missing web/dist must fail fast when --skip-frontend-build is requested.
            missing = subprocess.run(
                ["/bin/sh", builder, "linux", "arm64", root / "missing-out", "--core-only", "--skip-frontend-build"],
                env=env, capture_output=True, text=True, timeout=8,
            )
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn("web/dist/index.html", missing.stderr)

            # With matching web/dist and embedded assets, PARALLEL_PREBUILT_WEB_DIST=1 succeeds without npm.
            for name, contents in FRONTEND.items():
                target = root / "web/dist" / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(contents)
            out = root / "ok-out"
            ok = subprocess.run(
                ["/bin/sh", builder, "linux", "arm64", out, "--core-only"],
                env={**env, "PARALLEL_PREBUILT_WEB_DIST": "1"},
                capture_output=True, text=True, check=True, timeout=8,
            )
            self.assertIn("已核对 2 个前端文件", ok.stdout)
            self.assertEqual((out / "parallel-core").read_bytes(), payload.read_bytes())

    def test_rejects_wrong_architecture_missing_resources_and_truncated_files(self):
        cases = [
            (pe_header(0xAA64, 2, True), "windows", "amd64"),
            (pe_header(0x8664, 2, False), "windows", "amd64"),
            (pe_header(0x8664, 3, True), "windows", "amd64"),
            (b"MZ", "windows", "amd64"),
            (elf_header(62), "linux", "arm64"),
            (b"\x7fELF", "linux", "arm64"),
        ]
        with tempfile.TemporaryDirectory() as temp:
            launcher = Path(temp) / "Parallel"
            for binary, platform, architecture in cases:
                with self.subTest(platform=platform, architecture=architecture, header_len=len(binary)):
                    launcher.write_bytes(binary)
                    with self.assertRaisesRegex(ValueError, f"{platform}/{architecture}"):
                        PACKAGING["check_executable"](launcher, platform, architecture, launcher=True)

    def test_linux_tree_links_menu_icon_and_sidecar_service(self):
        for architecture, machine in (("amd64", 62), ("arm64", 183)):
            with self.subTest(architecture=architecture), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                launcher, core = root / "Weave", root / "parallel-core"
                for binary in (launcher, core):
                    binary.write_bytes(elf_header(machine) + (METADATA + b"".join(FRONTEND.values()) if binary == core else b""))
                    PACKAGING["check_executable"](binary, "linux", architecture, launcher=binary == launcher)
                tree = root / "package"
                PACKAGING["stage_linux"](tree, RELEASE, architecture, launcher, core, "Notices\n")
                entry_file, = (tree / "usr/share/applications").glob("*.desktop")
                settings = configparser.ConfigParser(interpolation=None)
                settings.read(entry_file, encoding="utf-8")
                entry = settings["Desktop Entry"]
                self.assertEqual(entry["Type"], "Application")
                self.assertEqual(entry["Name"], "Weave")
                self.assertFalse(entry.getboolean("Terminal"))
                self.assertEqual(entry["Exec"], f'{entry["TryExec"]} %u')
                self.assertEqual(entry["MimeType"], "x-scheme-handler/weave;")
                self.assertEqual(entry_file.stem, entry["Icon"])
                app_host = (ROOT / "desktop/cmd/parallel/main.go").read_text(encoding="utf-8")
                self.assertIn(f'ApplicationID: "{entry_file.stem}"', app_host)
                path = tree / entry["TryExec"].lstrip("/")
                for binary, source in ((path, launcher), (path.with_name("parallel-core"), core)):
                    self.assertEqual(binary.read_bytes(), source.read_bytes())
                    self.assertEqual(stat.S_IMODE(binary.stat().st_mode), 0o755)
                cli_link = tree / "usr/bin/weave"
                self.assertTrue(cli_link.is_symlink())
                self.assertEqual(os.readlink(cli_link), "/usr/lib/parallel-workspace/parallel-core")
                icon = tree / "usr/share/icons/hicolor/scalable/apps" / (entry["Icon"] + ".svg")
                self.assertEqual(icon.read_bytes(), (ROOT / "web/public/brand.svg").read_bytes())
                control = (tree / "DEBIAN/control").read_text(encoding="utf-8")
                self.assertIn("Provides: weave\n", control)
                self.assertIn(f"Architecture: {architecture}\n", control)
                self.assertIn(f"Version: {RELEASE}\n", control)
                self.assertIn("libwebkit2gtk-4.1-0", control)
                self.assertIn("libsqlite3-0 (>= 3.40.1)", control)
                self.assertEqual((tree / "usr/share/doc/parallel-workspace/copyright").read_bytes(), b"Notices\n")

                package = root / "preview.deb"
                PACKAGING["deb_linux"](package, tree)
                SITE_RELEASE["check_linux"](package, architecture, RELEASE, METADATA, FRONTEND)
                with self.assertRaisesRegex(ValueError, "Debian 版本或架构不符"):
                    SITE_RELEASE["check_linux"](package, architecture, "0.7.9-34", METADATA)
                with self.assertRaisesRegex(ValueError, "assets/map.js"):
                    SITE_RELEASE["check_linux"](package, architecture, RELEASE, METADATA, {"assets/map.js": b"new script"})
                self.assertEqual(subprocess.check_output(["ar", "-t", package], text=True).splitlines(),
                                 ["debian-binary", "control.tar.gz", "data.tar.gz"])
                self.assertEqual(subprocess.check_output(["ar", "-p", package, "debian-binary"]), b"2.0\n")
                for member, base, expected in (
                    ("control.tar.gz", tree / "DEBIAN", {"control"}),
                    ("data.tar.gz", tree, {binary.relative_to(tree).as_posix() for binary in
                                           (path, path.with_name("parallel-core"), icon, entry_file,
                                            tree / "usr/share/doc/parallel-workspace/copyright")}),
                ):
                    archive = subprocess.check_output(["ar", "-p", package, member])
                    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as compressed:
                        members = compressed.getmembers()
                        files = {entry.name.removeprefix("./"): entry for entry in members if entry.isfile()}
                        self.assertEqual(set(files), expected)
                        for name, entry in files.items():
                            self.assertEqual((entry.uid, entry.gid), (0, 0))
                            self.assertEqual(entry.mode, stat.S_IMODE((base / name).stat().st_mode))
                            self.assertEqual(compressed.extractfile(entry).read(), (base / name).read_bytes())
                        if member == "data.tar.gz":
                            symlinks = {entry.name.removeprefix("./"): entry for entry in members if entry.issym()}
                            self.assertIn("usr/bin/weave", symlinks)
                            self.assertEqual(symlinks["usr/bin/weave"].linkname, "/usr/lib/parallel-workspace/parallel-core")
                            self.assertEqual((symlinks["usr/bin/weave"].uid, symlinks["usr/bin/weave"].gid), (0, 0))

    def test_accepts_only_frontend_bytes_present_in_the_verified_service(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            dist = root / "web" / "dist"
            for name, contents in FRONTEND.items():
                path = dist / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(contents)
            (root / "package.json").write_bytes(METADATA)
            verified = root / "parallel"
            verified.write_bytes(METADATA + b"".join(FRONTEND.values()))
            self.assertEqual(load_assets(verified, root), FRONTEND)
            (dist / "assets/map.js").write_text("stale")
            with self.assertRaisesRegex(ValueError, "assets/map.js"):
                load_assets(verified, root)
            (root / "package.json").write_bytes(METADATA.replace(b"36", b"37"))
            with self.assertRaisesRegex(ValueError, "版本元数据"):
                load_assets(verified, root)

    def test_rejects_a_stale_frontend_in_one_mac_architecture(self):
        with tempfile.TemporaryDirectory() as temp:
            destination = Path(temp) / "mac.zip"
            expected = METADATA + b"".join(FRONTEND.values())
            for arm64 in (expected, METADATA):
                write_mac_archive(destination, "0.7.9", "36", arm64, expected)
                if arm64 == expected:
                    self.assertEqual(SITE_RELEASE["check_mac"](destination, "0.7.9", "36", METADATA, FRONTEND), "14.0")
                else:
                    with self.assertRaisesRegex(ValueError, "arm64.*index.html"):
                        SITE_RELEASE["check_mac"](destination, "0.7.9", "36", METADATA, FRONTEND)

    def test_reads_the_architecture_from_the_mac_preview_executables(self):
        content = METADATA + b"".join(FRONTEND.values())
        arm, intel = 0x0100000C, 0x01000007
        cases = (
            ("arm64", thin_mac(arm), thin_mac(arm, content)),
            ("x86_64", thin_mac(intel), thin_mac(intel, content)),
            ("universal", universal_core(thin_mac(arm), thin_mac(intel)),
             universal_core(thin_mac(arm, content), thin_mac(intel, content))),
        )
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "preview.zip"
            check = SITE_RELEASE["check_mac_preview"]
            for architecture, launcher, binary in cases:
                with self.subTest(architecture=architecture):
                    write_mac_preview(archive, "0.7.9", "36", launcher, binary)
                    self.assertEqual(check(archive, "0.7.9", "36", METADATA, FRONTEND), ("14.0", architecture))
            write_mac_preview(archive, "0.7.9", "36", thin_mac(arm), thin_mac(arm, content), legacy=True)
            self.assertEqual(check(archive, "0.7.9", "36", METADATA, FRONTEND), ("14.0", "arm64"))
            write_mac_preview(archive, "0.7.9", "36", thin_mac(intel), thin_mac(arm, content))
            with self.assertRaisesRegex(ValueError, "需要相同的 macOS 架构"):
                check(archive, "0.7.9", "36", METADATA)
            write_mac_archive(archive, "0.7.9", "36", METADATA, METADATA)
            with self.assertRaisesRegex(ValueError, "应只包含 Weave Preview"):
                check(archive, "0.7.9", "36", METADATA)

    def test_stages_mac_preview_downloads_at_distinct_immutable_urls(self):
        metadata = (ROOT / "package.json").read_bytes()
        settings = json.loads(metadata)
        version, build = settings["version"], settings["macosBuildVersion"]
        index = (ROOT / "site/dist/index.html").read_text()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "index.html").write_text(index)
            archive = root / "weave-local-preview.zip"
            launcher = thin_mac(0x0100000C)
            assemble = SITE_RELEASE["assemble"]
            copies = {}
            for extra in (b"first", b"second"):
                write_mac_preview(archive, version, build, launcher, thin_mac(0x0100000C, metadata + extra))
                manifest = assemble(root, archive, None, preview=True)
                self.assertTrue(manifest["preview"])
                self.assertEqual(assemble(root, archive, None, preview=True), manifest)
                entry, = manifest["downloads"]
                self.assertEqual(entry["architecture"], "arm64")
                digest = hashlib.sha256(archive.read_bytes()).hexdigest()
                release = f"{version}-{build}-preview-{digest[:12]}"
                stored = root / "downloads" / release / entry["name"]
                copies[stored] = archive.read_bytes()
                self.assertEqual(entry["sha256"], digest)
                html = (root / "index.html").read_text()
                self.assertIn(f'data-release="{release}"', html)
                self.assertIn(f'href="downloads/{release}/{entry["name"]}"', html)
                self.assertIn("macOS 14+ · Apple Silicon", html)
                self.assertIn("解压后打开 Weave Preview.app", html)
                self.assertNotIn("Weave Demo.app", html)
            self.assertEqual(len(copies), 2)
            for stored, content in copies.items():
                self.assertEqual(stored.read_bytes(), content)

    def test_stages_verified_downloads_for_mac_preview_selected_targets_and_full_release(self):
        metadata = (ROOT / "package.json").read_bytes()
        settings = json.loads(metadata)
        version, build = settings["version"], settings["macosBuildVersion"]
        release = f"{version}-{build}"
        index = (ROOT / "site/dist/index.html").read_text()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            mac = root / f"weave-{version}-macos-universal-app.zip"
            write_mac_archive(mac, version, build, metadata, metadata)
            preview, partial, full = root / "mac-site", root / "preview-site", root / "full-site"
            for site in (preview, partial, full):
                site.mkdir()
                (site / "index.html").write_text(index)

            assemble = SITE_RELEASE["assemble"]
            with self.assertRaisesRegex(ValueError, "--portable-target 需要 --portable"):
                assemble(preview, mac, None, portable_targets=("windows/amd64",))
            with self.assertRaisesRegex(ValueError, "请指定有效的适配目标"):
                assemble(full, mac, root, portable_targets=("linux/riscv64",))
            with self.assertRaises(FileNotFoundError):
                assemble(full, mac, root)
            self.assertEqual((full / "index.html").read_text(), index)
            self.assertFalse((full / "downloads").exists())
            preview_manifest = assemble(preview, mac, None)
            self.assertEqual([entry["platform"] for entry in preview_manifest["downloads"]], ["macos"])
            preview_index = (preview / "index.html").read_text()
            for marker in ("<h3>Windows</h3>", "<h3>Linux</h3>", "安装包暂未上架"):
                self.assertNotIn(marker, preview_index)

            for architecture, pe, elf in (("amd64", 0x8664, 62), ("arm64", 0xAA64, 183)):
                launcher, core = root / "Weave.exe", root / "parallel-core.exe"
                launcher.write_bytes(pe_header(pe, 2, True))
                core.write_bytes(pe_header(pe, 3, False) + metadata)
                folder = f"weave-{release}-windows-{architecture}-preview"
                win = root / (folder + ".zip")
                PACKAGING["zip_windows"](win, folder, release, architecture, launcher, core, "Notices\n")
                launcher, core = root / "Weave", root / "parallel-core"
                launcher.write_bytes(elf_header(elf))
                core.write_bytes(elf_header(elf) + metadata)
                tree = root / architecture
                PACKAGING["stage_linux"](tree, release, architecture, launcher, core, "Notices\n")
                deb = root / f"weave_{release}_{architecture}.deb"
                PACKAGING["deb_linux"](deb, tree)
                for package in (win, deb):
                    digest = hashlib.sha256(package.read_bytes()).hexdigest()
                    package.with_name(package.name + ".sha256").write_text(f"{digest}  {package.name}\n")

            missing = root / f"weave-{release}-windows-arm64-preview.zip"
            held = missing.with_suffix(".pending")
            missing.rename(held)
            with self.assertRaises(FileNotFoundError):
                assemble(full, mac, root)
            self.assertEqual((full / "index.html").read_text(), index)
            self.assertFalse((full / "downloads").exists())
            selection = ("windows/amd64", "linux/arm64")
            partial_manifest = assemble(partial, mac, root, portable_targets=selection)
            self.assertEqual(
                [f"{entry['platform']}/{entry['architecture']}" for entry in partial_manifest["downloads"]],
                ["macos/universal", *selection],
            )
            partial_index = (partial / "index.html").read_text()
            self.assertNotIn(missing.name, partial_index)
            self.assertNotIn(f"weave_{release}_amd64.deb", partial_index)
            self.assertIn(f"sudo apt install ./weave_{release}_arm64.deb", partial_index)
            self.assertEqual(partial_index.count("<code>sudo apt install"), 1)
            self.assertFalse((partial / "downloads" / release / missing.name).exists())
            held.rename(missing)
            full_manifest = assemble(full, mac, root)
            self.assertEqual(len(full_manifest["downloads"]), 5)
            self.assertEqual(assemble(full, mac, root), full_manifest)
            for site, manifest in ((preview, preview_manifest), (partial, partial_manifest), (full, full_manifest)):
                download_dir = site / "downloads" / release
                self.assertEqual(json.loads((download_dir / "release.json").read_text()), manifest)
                html = (site / "index.html").read_text()
                for entry in manifest["downloads"]:
                    name = entry["name"]
                    self.assertIn(f'href="downloads/{release}/{name}"', html)
                    self.assertEqual(hashlib.sha256((download_dir / name).read_bytes()).hexdigest(), entry["sha256"])


class PrepareReleaseTests(unittest.TestCase):
    def setUp(self):
        self.prepare = runpy.run_path(str(ROOT / "tools/prepare-release.py"))

    def make_repo(self, root: Path, version="1.0.0", build="42"):
        (root / "package.json").write_text(
            json.dumps({"name": "parallel-workspace", "version": version, "macosBuildVersion": build}, indent=2) + "\n",
            encoding="utf-8",
        )
        contracts = root / "contracts"
        contracts.mkdir(parents=True, exist_ok=True)
        (contracts / "agent-contract.json").write_text(
            json.dumps({"standardVersion": "1.0.0", "schemaVersion": 14, "appVersion": version}, indent=2) + "\n",
            encoding="utf-8",
        )

    def test_computes_semver_bumps_and_prerelease_tags(self):
        compute_plan = self.prepare["compute_plan"]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.make_repo(root, "1.2.3", "45")
            self.assertEqual(compute_plan(root, bump="patch")["tag"], "v1.2.4")
            self.assertEqual(compute_plan(root, bump="patch")["build"], "46")
            self.assertEqual(compute_plan(root, bump="minor")["tag"], "v1.3.0")
            self.assertEqual(compute_plan(root, bump="major")["tag"], "v2.0.0")
            rc = compute_plan(root, bump="minor", prerelease=True)
            self.assertEqual(rc["tag"], "v1.3.0-rc.1")
            self.assertTrue(rc["prerelease"])
            explicit = compute_plan(root, bump="explicit", explicit_version="1.5.0", prerelease_suffix="beta.2")
            self.assertEqual(explicit["tag"], "v1.5.0-beta.2")
            self.assertTrue(explicit["prerelease"])
            with self.assertRaises(ValueError):
                compute_plan(root, bump="explicit", explicit_version="not-semver")
            with self.assertRaises(ValueError):
                compute_plan(root, bump="explicit", explicit_version="1.5.0", explicit_tag="v1.4.0")

    def test_dry_run_preserves_files_and_apply_updates_package_and_contract(self):
        main = self.prepare["main"]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.make_repo(root, "1.0.0", "42")
            gh_out = root / "github_output.txt"
            rc = main(["--root", str(root), "--bump", "patch", "--dry-run", "--skip-checks",
                       "--github-output", str(gh_out), "--json"])
            self.assertEqual(rc, 0)
            self.assertEqual(json.loads((root / "package.json").read_text())["version"], "1.0.0")
            self.assertIn("tag=v1.0.1\n", gh_out.read_text(encoding="utf-8"))

            rc = main(["--root", str(root), "--bump", "minor", "--skip-checks", "--json"])
            self.assertEqual(rc, 0)
            pkg = json.loads((root / "package.json").read_text(encoding="utf-8"))
            self.assertEqual((pkg["version"], pkg["macosBuildVersion"]), ("1.1.0", "43"))
            contract = json.loads((root / "contracts/agent-contract.json").read_text(encoding="utf-8"))
            self.assertEqual(contract["appVersion"], "1.1.0")


if __name__ == "__main__":
    unittest.main(verbosity=2)
