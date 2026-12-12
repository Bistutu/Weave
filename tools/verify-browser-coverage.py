#!/usr/bin/env python3
"""Collect application JavaScript coverage from the existing Mac Playwright suite."""

import argparse
from pathlib import Path
import signal
import sys

from browser_checkpoint import collect_browser, write_coverage_index
from qa_mac import MacGuard, QAStop, mac_lock
from verify import DIST, ROOT, create_output, source_stamps


def verify(output, binary, options, guard):
    stamps = source_stamps(output)

    def run(name, command, seconds, env=None):
        print("运行 " + name, flush=True)
        receipt = guard.run(command, cwd=ROOT, evidence=output, name=name, limit=seconds, env=env or {})
        log = output / (name + ".log")
        if receipt["exitCode"] or receipt["state"] != "finished" or receipt["remaining"] or not receipt["temporaryDirectoryRemoved"]:
            print("\n".join(log.read_text(errors="replace").splitlines()[-20:]), flush=True)
            raise QAStop(f"{name} 未通过。{receipt['reason'] or log}")
        if source_stamps(output) != stamps:
            raise QAStop("覆盖率验收期间源码发生变化，请重新运行。")

    mapped, raw = output / "mapped", output / "browser-coverage"
    run("isolated-sourcemaps", ["node", "tools/browser-coverage/build-maps.mjs", str(mapped)], 90)
    run("check-browser-build", ["node", "tools/browser-coverage/build.mjs", str(mapped), str(binary)], 35)

    browser = ["npm", "run", "test:e2e", "--", "--workers=1", "--update-snapshots=none"]
    if options.grep:
        browser.extend(["--grep", options.grep])
    run("browser-coverage", browser, 390, {
        "PARALLEL_BIN": str(binary), "PARALLEL_UI_COVERAGE": str(raw),
        "PARALLEL_QA_JOURNAL": str(output), "PARALLEL_CAPTURE_ONLY": "",
        "PARALLEL_TEST_OUTPUT": str(output / "browser-results"),
        "PARALLEL_EVIDENCE": str(output / "screenshots-and-diagnostics"),
        "PLAYWRIGHT_HTML_OUTPUT_DIR": str(output / "browser-report"),
    })
    state = {}
    collect_browser(state, output, [], True, coverage_root=output)
    index = write_coverage_index(output, state)
    command = [sys.executable, "tools/report-ui-coverage.py", str(index), str(binary),
               str(mapped), str(output / "source-coverage")]
    if options.offline:
        command.append("--offline")
    run("report-browser-coverage", command, 160)
    print("覆盖率报告 " + str(output / "source-coverage/index.html"), flush=True)


def main():
    parser = argparse.ArgumentParser(description="在本机 Mac 统计 Chromium 界面回归覆盖的应用源码")
    parser.add_argument("output", type=Path, help="验收证据目录")
    parser.add_argument("--binary", type=Path, default=ROOT / ".parallel", help="已经构建的 Weave 服务")
    parser.add_argument("--grep", help="只运行匹配的 Playwright 用例")
    parser.add_argument("--offline", action="store_true", help="从本地 npm 缓存安装报表工具")
    options = parser.parse_args()
    if sys.platform != "darwin":
        parser.exit(2, "请在本机 Mac 上运行 Weave 验收。\n")
    guard = MacGuard()
    for flag in (signal.SIGINT, signal.SIGTERM):
        signal.signal(flag, guard.stop)
    try:
        with mac_lock():
            binary = options.binary.resolve(strict=True)
            requested = options.output.resolve()
            release_dirs = {DIST, ROOT / "site/dist"}
            if requested == ROOT or requested in ROOT.parents or any(
                requested == directory or directory in requested.parents for directory in release_dirs
            ):
                raise QAStop("覆盖证据应保存在独立目录。")
            output = create_output(requested)
            print("验收证据 " + str(output), flush=True)
            verify(output, binary, options, guard)
    except (OSError, ValueError, QAStop) as error:
        print(str(error), file=sys.stderr)
        return 130 if guard.requested else 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
