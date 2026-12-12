"""Unregister only the App bundles staged for a native verification run."""

import json
from pathlib import Path
import plistlib
import subprocess


LSREGISTER = Path("/System/Library/Frameworks/CoreServices.framework/Frameworks/"
                  "LaunchServices.framework/Support/lsregister")
ARCHIVE_APP_IDS = {"Weave.app": "local.parallel.desktop", "Weave Demo.app": "local.parallel.desktop.demo",
                   "Weave Preview.app": "local.parallel.desktop.preview",
                   "并行.app": "local.parallel.desktop", "并行演示.app": "local.parallel.desktop.demo"}
WEAVE_LAUNCHER = "Weave"
WEAVE_CORE = "WeaveCore"
VERIFICATION_ID = "local.parallel.desktop.verification"
REGISTRATION_QUERY = """
ObjC.import("AppKit");
function run(identifiers) {
    const workspace = $.NSWorkspace.sharedWorkspace;
    const paths = [];
    for (const identifier of identifiers) {
        const urls = workspace.URLsForApplicationsWithBundleIdentifier(identifier);
        for (let index = 0; index < urls.count; index++) {
            paths.push(ObjC.unwrap(urls.objectAtIndex(index).path));
        }
    }
    return JSON.stringify(paths);
}
"""


def bundled_core_name(launcher):
    return WEAVE_CORE if launcher == WEAVE_LAUNCHER else "parallel"


def test_bundles(workspace):
    if workspace.is_symlink():
        return []
    workspace = workspace.resolve()
    if not workspace.name.startswith("parallel-desktop-test-"):
        return []
    candidates = [(workspace / "ParallelVerification.app", VERIFICATION_ID)]
    candidates.extend((path, ARCHIVE_APP_IDS[path.name]) for path in (workspace / "package").glob("*/*.app")
                      if path.name in ARCHIVE_APP_IDS)
    owned = []
    for path, expected in candidates:
        if not path.is_dir() or path.resolve() != path:
            continue
        try:
            info = plistlib.loads((path / "Contents/Info.plist").read_bytes())
        except (OSError, ValueError, plistlib.InvalidFileException):
            continue
        if isinstance(info, dict) and info.get("CFBundleIdentifier") == expected:
            owned.append(path)
    return owned


def unregister_test_bundles(workspaces):
    bundles = sorted({str(path) for workspace in workspaces for path in test_bundles(workspace)})
    result = {"bundles": bundles, "remaining": []}
    if not bundles:
        return result
    unregister = subprocess.run([LSREGISTER, "-u", *bundles], capture_output=True, text=True, timeout=10)
    result["commandStatus"] = unregister.returncode
    identifiers = sorted({ARCHIVE_APP_IDS.get(Path(path).name, VERIFICATION_ID) for path in bundles})
    listing = subprocess.check_output(
        ["/usr/bin/osascript", "-l", "JavaScript", "-e", REGISTRATION_QUERY, *identifiers], text=True, timeout=12,
    )
    paths = json.loads(listing)
    if not isinstance(paths, list) or any(not isinstance(path, str) or not Path(path).is_absolute() for path in paths):
        raise ValueError("LaunchServices did not return absolute bundle paths")
    registered = {str(Path(path).resolve()) for path in paths}
    result["remaining"] = [path for path in bundles if path in registered]
    if result["remaining"]:
        result["diagnostics"] = (unregister.stdout + unregister.stderr).strip()
    return result
