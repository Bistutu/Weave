#!/usr/bin/env python3
"""Exercise the production AppKit and WKWebView code in an isolated test bundle."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import secrets
import selectors
import shutil
import signal
import socket
import sqlite3
import subprocess
import tempfile
import time
import uuid
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from mac_test_apps import ARCHIVE_APP_IDS, WEAVE_CORE, WEAVE_LAUNCHER, bundled_core_name, unregister_test_bundles


ROOT = Path(__file__).resolve().parents[1]
MAC_ARCHITECTURES = {"arm64", "x86_64"}
HIDDEN_STAGES = {"paste": "native-paste.json", "keyboard": "native-keyboard.json", "canvas": "native-canvas.json",
                 "example": "native-example.json"}


def smoke_packaged_app(launcher, database, log):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    address = f"http://127.0.0.1:{port}/api/health"
    with log.open("wb") as diagnostics, subprocess.Popen(
        [launcher, "-db", database, "-port", str(port)], stdout=diagnostics, stderr=subprocess.STDOUT,
        start_new_session=True,
    ) as process:
        try:
            deadline = time.monotonic() + 12
            while time.monotonic() < deadline and process.poll() is None:
                try:
                    with urlopen(address, timeout=1) as response:
                        data = json.load(response)
                except URLError:
                    time.sleep(0.08)
                    continue
                if not data["ok"] or not database.is_file():
                    raise RuntimeError("The packaged demo did not seed its temporary workspace")
                with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as db:
                    if db.execute("SELECT count(*) FROM tasks").fetchone() != (12,):
                        raise RuntimeError("The packaged demo is missing its sample tasks")
                break
            else:
                raise RuntimeError("The packaged demo did not start its workspace service")
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()
        if process.returncode:
            raise RuntimeError(f"The packaged demo exited with status {process.returncode}")
    with socket.socket() as connection:
        connection.settimeout(1)
        if connection.connect_ex(("127.0.0.1", port)) == 0:
            raise RuntimeError("The packaged app left its service running after quitting")


def verify_app_architectures(launcher, binary, *, preview):
    def slices(executable):
        return set(subprocess.check_output(["lipo", "-archs", executable], text=True).split())

    launcher_architectures = slices(launcher)
    architectures = slices(binary)
    if not architectures or not architectures <= MAC_ARCHITECTURES or launcher_architectures != architectures:
        raise RuntimeError("The launcher and workspace service must have the same supported Mac architectures")
    if not preview and architectures != MAC_ARCHITECTURES:
        raise RuntimeError("The release app must contain both Mac architectures")
    return sorted(architectures)


def verify_package(archive, directory):
    expanded = directory / "package"
    subprocess.run(["ditto", "-x", "-k", archive, expanded], check=True)
    package_names = (("Weave", "Weave Demo"), ("并行", "并行演示"), ("Weave Preview",))
    (contents_dir, names), = ((item, names) for item in expanded.iterdir() for names in package_names
                              if (item / (names[0] + ".app")).is_dir())
    preview = names == ("Weave Preview",)
    if preview and {app.name for app in contents_dir.glob("*.app")} != {"Weave Preview.app"}:
        raise RuntimeError("The preview archive must contain only Weave Preview.app")
    apps = {}
    for index, name in enumerate(names):
        demo = index == 1
        app = contents_dir / (name + ".app")
        subprocess.run(["codesign", "--verify", "--deep", "--strict", "--all-architectures", app], check=True)
        contents = app / "Contents"
        metadata = plistlib.loads((contents / "Info.plist").read_bytes())
        if (metadata["LSMinimumSystemVersion"] != "14.0" or metadata["ParallelDemo"] is not demo or
                metadata.get("WeavePreview", False) is not preview or metadata["CFBundleIdentifier"] != ARCHIVE_APP_IDS[app.name]):
            raise RuntimeError(f"{app.name} has incorrect deployment metadata")
        if name.startswith("Weave") and any(metadata.get(key) != name for key in ("CFBundleName", "CFBundleDisplayName")):
            raise RuntimeError(f"{app.name} needs its Weave menu and display names")
        executable = metadata["CFBundleExecutable"]
        launcher = contents / "MacOS" / executable
        binary = contents / "MacOS" / bundled_core_name(executable)
        if executable == WEAVE_LAUNCHER and not (binary.parent / "parallel").samefile(binary):
            raise RuntimeError(f"{app.name} lacks the compatibility path for Agent clients")
        architectures = verify_app_architectures(launcher, binary, preview=preview)
        for executable in (launcher, binary):
            for architecture in architectures:
                build = subprocess.check_output(["xcrun", "vtool", "-arch", architecture, "-show-build", executable],
                                                text=True)
                minimum = re.search(r"^\s*minos\s+(\S+)", build, re.MULTILINE)
                if not minimum or minimum[1] != metadata["LSMinimumSystemVersion"]:
                    raise RuntimeError(f"{app.name}/{executable.name} ({architecture}) has a different minimum macOS")
        version = subprocess.check_output([binary, "-version"], text=True).strip()
        prefix = "并行 " if names[0] == "并行" else "Weave "
        if version != prefix + metadata["CFBundleShortVersionString"]:
            raise RuntimeError(f"{app.name} has inconsistent version information")
        apps[name] = (launcher, binary, metadata)
    _, binary, metadata = apps[names[0]]
    demo_launcher = None
    if not preview:
        demo_launcher, _, demo_metadata = apps[names[1]]
        for key in ("CFBundleShortVersionString", "CFBundleVersion"):
            if metadata[key] != demo_metadata[key]:
                raise RuntimeError("The packaged app and demo have different versions")
    return binary, demo_launcher, {
        "version": metadata["CFBundleShortVersionString"],
        "build": metadata["CFBundleVersion"],
        "preview": preview,
        "bundleIdentifier": metadata["CFBundleIdentifier"],
        "displayName": metadata.get("CFBundleDisplayName", names[0]),
        "executable": metadata["CFBundleExecutable"],
        "serviceExecutable": binary.name,
        "minimumMacOS": metadata["LSMinimumSystemVersion"],
        "architectures": architectures,
    }


@contextmanager
def workspace_server(binary, database, *, preview=False):
    mode = "-preview" if preview else "-demo"
    keys = secrets.token_hex(64)
    with subprocess.Popen([binary, mode, "-open=false", "-port", "0", "-db", database],
                          stdout=subprocess.PIPE, env=dict(os.environ, WEAVE_UI_SESSION=keys)) as process:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ)
                if not selector.select(8):
                    raise RuntimeError("Timed out starting the workspace fixture")
            origin = re.search(rb"http://127\.0\.0\.1:\d+", process.stdout.readline())
            if not origin:
                raise RuntimeError("Workspace fixture did not report its address")
            address = origin.group().decode()

            def fetch(path, data=None, *, method=None):
                headers = {"X-Weave-UI-Session": keys[:64]}
                if data is not None:
                    headers.update({"Content-Type": "application/json", "Origin": address})
                    data = json.dumps(data).encode()
                return urlopen(Request(address + path, data, headers, method=method), timeout=8)

            yield address, fetch
        finally:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=8)


def verify_packaged_service(binary, database, *, preview=False):
    with workspace_server(binary, database, preview=preview) as (address, fetch):
        with fetch("/") as reply:
            page = reply.read()
        scripts = re.findall(rb'src="(/assets/[^"]+\.js)"', page)
        if not scripts:
            raise RuntimeError("The packaged service has no workspace script")
        for script in scripts:
            with fetch(script.decode()) as reply:
                if not reply.read(1):
                    raise RuntimeError("The packaged service did not serve its workspace script")
        try:
            with urlopen(address + "/api/workspace", timeout=8):
                raise RuntimeError("The packaged service exposed private workspace data without an App session")
        except HTTPError as error:
            if error.code != 401:
                raise
            error.close()
        with fetch("/api/workspace") as reply:
            original = json.load(reply)
        if preview:
            if [project["name"] for project in original["projects"]] != ["周末去看海"] or len(original["tasks"]) != 9:
                raise RuntimeError("The preview workspace is missing its first-launch example")
            with fetch("/api/agent/v1/connection") as reply:
                connection = json.load(reply)
            if (connection["name"] != "weave-preview" or not Path(connection["command"]).samefile(binary) or
                    connection["args"] != ["agent", "-port", address.rsplit(":", 1)[1]] or connection["enabled"] is not False or
                    "token" in connection):
                raise RuntimeError("The preview Agent connection does not identify its own service")
            plan = {"inbox": True, "requestId": str(uuid.uuid4()),
                    "items": [{"key": "moving", "title": "确认搬运时间", "status": "doing"}]}
            with fetch("/api/plans", plan) as reply:
                plan_change = json.load(reply)
            with fetch("/api/workspace") as reply:
                original = json.load(reply)
            if ([project["name"] for project in original["projects"]] != ["周末去看海", "收集箱"] or
                    original["revision"] != plan_change["revision"]):
                raise RuntimeError("The preview did not save the first task to the inbox")
        task = next(task for task in original["tasks"] if task["status"] == "doing")
        unchanged_url = f'/api/workspace?knownRevision={original["revision"]}'
        with fetch(unchanged_url) as reply:
            if reply.status != 204 or reply.read():
                raise RuntimeError("The package returned a full workspace without changes")
        with fetch(f'/api/tasks/{task["id"]}/status', {"version": task["version"], "status": "done"}, method="PATCH") as reply:
            changed = json.load(reply)
        with fetch(unchanged_url) as reply:
            latest = json.load(reply)
        updated = next(item for item in latest["tasks"] if item["id"] == task["id"])
        if latest["revision"] != changed["revision"] or updated["status"] != "done":
            raise RuntimeError("The packaged service did not persist the completed task")
    with workspace_server(binary, database, preview=preview) as (_, fetch):
        with fetch(f'/api/tasks/{task["id"]}') as reply:
            saved = json.load(reply)
        if saved["status"] != "done":
            raise RuntimeError("The restarted service did not retain the completed task")


def seed(binary, database, *, restart_only=False):
    with workspace_server(binary, database) as (_, fetch):
        def post(path, value):
            with fetch("/api/" + path, value) as reply:
                return json.load(reply)

        if restart_only:
            result = post("projects", {"name": "周末出游", "color": "blue"})
            titles = ["选出游日期", "确认住宿", "预订车票"]
            titles.extend(f"行前待办 {index}" for index in range(1, 46))
            post("tasks", {"projectId": result["projects"][0]["id"], "titles": titles, "status": "todo"})
            return

        for project in range(10):
            result = post("projects", {"name": f"性能测试项目 {project + 1}", "color": "blue"})
            project_id = result["projects"][0]["id"]
            prerequisite = []
            for depth in range(5):
                titles = [f"任务 {project + 1}.{depth + 1}.{row + 1}" for row in range(100)]
                result = post("tasks", {"projectId": project_id, "titles": titles, "status": "todo",
                                         "dependsOn": prerequisite})
                prerequisite = [result["tasks"][0]["id"]]


def bundle(binary, directory, *, preview=False):
    contents = directory / "ParallelVerification.app" / "Contents"
    (contents / "MacOS").mkdir(parents=True)
    (contents / "Resources").mkdir()
    runner = contents / "MacOS" / "ParallelVerification"
    subprocess.run([
        "xcrun", "clang", "-arch", platform.machine(), "-fobjc-arc", "-framework", "Cocoa", "-framework", "WebKit",
        "-Os", "-Wall", "-Wextra", "-Wno-unused-parameter", "-o", runner, ROOT / "tools" / "verify-desktop.m",
    ], check=True)
    shutil.copy2(binary, contents / "MacOS" / WEAVE_CORE)
    shutil.copy2(ROOT / "tools" / "desktop-verification.js", contents / "Resources")
    with (contents / "Info.plist").open("wb") as target:
        plistlib.dump({
            "CFBundlePackageType": "APPL",
            "CFBundleIdentifier": "local.parallel.desktop.verification",
            "CFBundleName": "Weave · 自动验收",
            "CFBundleExecutable": runner.name,
            "CFBundleVersion": "1",
            "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
            "WeavePreview": preview,
        }, target)
    return runner


def verify(runner, database, port, env, *, timeout=55, empty=False):
    args = [runner, "-db", database, "-port", str(port)]
    if empty:
        args.append("-empty")
    with subprocess.Popen(args, env=env, start_new_session=True) as process:
        try:
            status = process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            process.terminate()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
            raise RuntimeError("Native desktop verification timed out") from None
    failure = Path(env["PARALLEL_NATIVE_EVIDENCE"]) / "native-failure.txt"
    if failure.is_file():
        raise RuntimeError(failure.read_text().strip())
    if status:
        raise RuntimeError("Native desktop verification failed")


def verify_native_workflow(runner, database, evidence, *, stage):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    if stage in HIDDEN_STAGES:
        env = dict(os.environ, PARALLEL_NATIVE_EVIDENCE=str(evidence), PARALLEL_NATIVE_STAGE=stage)
        env.pop("PARALLEL_NATIVE_PROFILE", None)
        verify(runner, database, port, env, timeout=30, empty=stage != "example")
        return
    profile = str(uuid.uuid4())
    (evidence / "native-profile.txt").write_text(profile + "\n")
    env = dict(os.environ, PARALLEL_NATIVE_EVIDENCE=str(evidence), PARALLEL_NATIVE_PROFILE=profile)
    try:
        verify(runner, database, port, dict(env, PARALLEL_NATIVE_STAGE=stage),
               timeout=55 if stage == "prepare-restart" else 90)
        if stage != "experience":
            verify(runner, database, port, dict(env, PARALLEL_NATIVE_STAGE="restart"))
    finally:
        subprocess.run([runner], env=dict(env, PARALLEL_NATIVE_STAGE="cleanup"), check=True, timeout=8)


def verify_native_backup(artifacts, results):
    backup = artifacts / "native-workspace.parallel"
    with sqlite3.connect(backup.as_uri() + "?mode=ro", uri=True) as database:
        marker = database.execute("PRAGMA application_id").fetchone()
        integrity = database.execute("PRAGMA quick_check").fetchone()
        count = database.execute("SELECT count(*) FROM tasks").fetchone()
        images = dict(database.execute("SELECT name, original FROM task_images WHERE task_id = 2"))
    expected_images = {
        "desktop-image.png": (artifacts / "native-image.png").read_bytes(),
        "desktop-detail-image.png": (artifacts / "native-detail-image.png").read_bytes(),
    }
    if (marker != (0x50415241,) or integrity != ("ok",) or count != (results["nativeTasks"],) or
            images != expected_images):
        raise RuntimeError("Native backup did not preserve the workspace and both downloaded originals")
    results["nativeBackupVerified"] = True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--binary", type=Path, default=ROOT / ".parallel")
    source.add_argument("--package", type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--package-only", action="store_true", help="Verify the archive and its bundled workspace service")
    modes.add_argument("--experience-only", dest="native_stage", action="store_const", const="experience",
                       help="Verify native window interactions")
    modes.add_argument("--restart-only", dest="native_stage", action="store_const", const="prepare-restart",
                       help="Verify native quit and relaunch on a small workspace")
    modes.add_argument("--paste-only", dest="native_stage", action="store_const", const="paste",
                       help="Validate AppKit Paste in a hidden WKWebView using clipboard fixtures")
    modes.add_argument("--keyboard-only", dest="native_stage", action="store_const", const="keyboard",
                       help="Validate AppKit edit keys and task history in a hidden WKWebView")
    modes.add_argument("--canvas-only", dest="native_stage", action="store_const", const="canvas",
                       help="Validate card width, folding and zoom in a hidden WKWebView")
    modes.add_argument("--example-only", dest="native_stage", action="store_const", const="example",
                       help="Verify first launch and native UI authentication in a hidden WKWebView")
    parser.set_defaults(native_stage="initial")
    args = parser.parse_args()
    if args.package_only and not args.package:
        parser.error("--package-only requires --package")
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="parallel-desktop-test-") as temporary:
        work = Path(temporary)
        artifacts = work / "evidence"
        artifacts.mkdir()
        database = work / "sandbox.db"
        try:
            package = None
            packaged_start_error = None
            if args.package:
                binary, demo_launcher, package = verify_package(args.package.resolve(strict=True), work)
                package_results = artifacts / "package-results.json"
                verify_packaged_service(binary, work / "packaged-service.db", preview=package["preview"])
                package["serviceSmokePassed"] = True
                package_results.write_text(json.dumps(package, ensure_ascii=False, indent=2) + "\n")
                if args.package_only:
                    print(package_results.read_text())
                    return
                if demo_launcher and args.native_stage not in HIDDEN_STAGES:
                    try:
                        smoke_packaged_app(demo_launcher, work / "package-demo.db", artifacts / "package-startup.log")
                        package["demoStartedAndQuit"] = True
                    except RuntimeError as error:
                        packaged_start_error = error
                        package["demoStartedAndQuit"] = False
                        package["demoStartupError"] = str(error)
                package_results.write_text(json.dumps(package, ensure_ascii=False, indent=2) + "\n")
            else:
                binary = args.binary.resolve(strict=True)
            if args.native_stage not in HIDDEN_STAGES:
                seed(binary, database, restart_only=args.native_stage == "prepare-restart")
            runner = bundle(binary, work, preview=bool(package and package["preview"]))
            verify_native_workflow(runner, database, artifacts, stage=args.native_stage)
            native_results = artifacts / {
                "initial": "native-results.json",
                "experience": "native-experience.json",
                "prepare-restart": "native-workspace-restart.json",
                **HIDDEN_STAGES,
            }[args.native_stage]
            if args.native_stage == "initial":
                results = json.loads(native_results.read_text())
                restart = json.loads((artifacts / "native-workspace-restart.json").read_text())
                results["nativeWorkspaceRestart"] = restart["nativeWorkspaceRestart"]
                results["nativeCompletedGroupsRestart"] = restart["nativeCompletedGroupsRestart"]
                results["nativeDraftRestart"] = restart["nativeDraftRestart"]
                results["nativeDraftCheckpoint"] = restart["nativeDraftCheckpoint"]
                results["nativeCreationReceipt"] = restart["nativeCreationReceipt"]
                results["nativeInlineDraftRestart"] = restart["nativeInlineDraftRestart"]
                verify_native_backup(artifacts, results)
                native_results.write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
            if package:
                print(json.dumps(package, ensure_ascii=False))
            print(native_results.read_text())
            if packaged_start_error:
                raise packaged_start_error
        finally:
            try:
                cleanup = unregister_test_bundles((work,))
                (artifacts / "temporary-app-registrations.json").write_text(json.dumps(cleanup, ensure_ascii=False, indent=2) + "\n")
                if cleanup["remaining"]:
                    raise RuntimeError("Temporary App registrations remain: " + ", ".join(cleanup["remaining"]))
            finally:
                for file in artifacts.iterdir():
                    shutil.copy2(file, output / file.name)


def stop_verification(signum, _):
    # Unwind the temporary workspace and WKWebView profile when the Mac guard stops the phase.
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop_verification)
    main()
