"""Resolve reporting dependencies and assemble the captured Playwright coverage."""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("index", type=Path)
    parser.add_argument("binary", type=Path)
    parser.add_argument("mapped", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--build-maps", action="store_true")
    parser.add_argument("--offline", action="store_true")
    options = parser.parse_args()
    if sys.platform != "darwin":
        parser.exit(2, "请在本机 Mac 上生成 Weave 覆盖率报告。\n")
    if options.build_maps:
        subprocess.run(["node", "tools/browser-coverage/build-maps.mjs", options.mapped], cwd=ROOT, check=True)

    with tempfile.TemporaryDirectory(prefix="parallel-coverage-packages-") as temporary:
        dependencies = Path(temporary)
        for filename in ("package.json", "package-lock.json"):
            shutil.copyfile(ROOT / "tools/browser-coverage" / filename, dependencies / filename)
        install = ["npm", "ci", "--prefix", dependencies, "--ignore-scripts", "--no-audit", "--no-fund"]
        cache = os.environ.get("PARALLEL_COVERAGE_NPM_CACHE")
        if cache:
            install.extend(["--cache", cache])
        if options.offline:
            install.append("--offline")
        subprocess.run(install, cwd=ROOT, check=True)

        subprocess.run(["node", "tools/browser-coverage/report.mjs", options.mapped, options.index,
                        options.output, dependencies, options.binary], cwd=ROOT, check=True)
    print("覆盖率报告 " + str(options.output / "index.html"), flush=True)


if __name__ == "__main__":
    main()
