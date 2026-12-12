#!/usr/bin/env python3
"""Run the Mac acceptance suite and resume a verified checkpoint."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from hashlib import sha256
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import sys
import tempfile

from qa_mac import MacGuard, QAStop, mac_lock, probe, write_json
from browser_checkpoint import browser_selection, collect_browser, drop_unavailable_captures, read_json, write_coverage_index

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "web" / "dist"
GO_PACKAGES = (".", "./internal/...")
SOURCE = (
    "main.go", "main_test.go", "go.mod", "go.sum", "internal", "package.json", "package-lock.json",
    "vite.config.ts", "tsconfig.json", "playwright.config.ts", "web/index.html", "web/public",
    "web/src", "tools", "tests", "ui-kit", "site/dist",
    "node_modules/.package-lock.json", "node_modules/playwright-core/browsers.json",
)


def files_below(paths, *, omit=None):
    files = set()
    for path in paths:
        children = path.rglob("*") if path.is_dir() else (path,)
        for file in children:
            if omit and (file == omit or omit in file.parents):
                continue
            if "__pycache__" not in file.parts and file.name not in {".DS_Store"} and file.is_file():
                files.add(file)
    return sorted(files)


def digest(files, base):
    result = sha256()
    for file in files:
        contents = sha256()
        with file.open("rb") as handle:
            for block in iter(lambda: handle.read(1024 * 1024), b""):
                contents.update(block)
        result.update(os.fsencode(file.relative_to(base)) + b"\x00" + contents.digest())
    return result.hexdigest()


def source_files(output):
    return files_below((ROOT / path for path in SOURCE), omit=output)


def source_stamps(output):
    result = {}
    for file in source_files(output):
        stamp = file.stat()
        result[file] = (stamp.st_dev, stamp.st_ino, stamp.st_size, stamp.st_mtime_ns)
    return result


def inputs(files):
    tools = {name: shutil.which(name) for name in ("node", "npm", "go", "xcrun")}
    missing = [name for name, path in tools.items() if not path]
    if missing:
        raise QAStop("缺少验收所需的程序 " + ", ".join(missing))
    return {
        "checkout": str(ROOT), "sourceSha256": digest(files, ROOT),
        "macOS": probe("/usr/bin/sw_vers", "-buildVersion").strip(),
        "machine": platform.machine(), "tools": tools,
        "node": probe(tools["node"], "--version").strip(), "go": probe(tools["go"], "version").strip(),
        "xcode": probe("/usr/bin/xcode-select", "-p").strip(),
        "browser": os.environ.get("PARALLEL_BROWSER", ""),
        "browserInstallPath": os.environ.get("PLAYWRIGHT_BROWSERS_PATH", ""),
    }


NATIVE_COMMAND = """
xcrun clang -mmacosx-version-min=14.0 -fobjc-arc -framework Cocoa -framework WebKit -Os \
  -Wall -Wextra -Wno-unused-parameter -Werror=unguarded-availability tests/macos-menu.test.m -o "$1" &&
  "$1"
"""
BROWSER_START = """
import { chromium } from '@playwright/test'
const channel = process.env.PARALLEL_BROWSER === 'msedge' ? 'msedge' : undefined
const browser = await chromium.launch({ channel, headless: true, timeout: 8000 })
await browser.close()
"""


@dataclass(frozen=True)
class Check:
    name: str
    seconds: int
    command: tuple
    needs: tuple = ()


def checks(output, attempt, browser_coverage=None, browser_grep=None):
    browser = ("npm", "run", "test:e2e", "--", "--workers=1", "--update-snapshots=none")
    if browser_grep is not None:
        browser += ("--grep", browser_grep)
    ordered = (
        Check("qa-control", 35, (sys.executable, "tests/verify-qa.test.py")),
        Check("frontend-build", 90, ("node", "tools/build-frontend.mjs")),
        Check("frontend-types", 90, ("./node_modules/.bin/vue-tsc", "--noEmit")),
        Check("frontend-unit", 80, ("npm", "run", "test:coverage")),
        Check("package-notices", 25, (sys.executable, "tests/package-notices.test.py")),
        Check("portable-packaging", 60, (sys.executable, "tests/portable-packaging.test.py")),
        Check("go-vet", 180, ("go", "vet", "-p", "1", "./..."), ("frontend-build",)),
        Check("go-unit", 180, ("go", "test", "-p", "1", "-race", "-coverpkg=" + ",".join(GO_PACKAGES),
                                "-coverprofile", str(attempt / "go-coverage.out"), *GO_PACKAGES), ("frontend-build",)),
        Check("native-command", 60, ("/bin/sh", "-c", NATIVE_COMMAND, "native-command", str(attempt / "native-command"))),
        Check("go-bench", 100, ("go", "test", "-p", "1", "./internal/workspace", "-run", "^$", "-bench",
                                 "^BenchmarkSnapshot5000$", "-benchtime", "1s", "-count", "3", "-benchmem")),
        Check("embedded-build", 180, ("go", "build", "-p", "1", "-trimpath", "-ldflags", "-s -w",
                                      "-o", str(attempt / "parallel"), "."), ("frontend-build",)),
        Check("native-canvas", 50, (sys.executable, "tools/verify-desktop.py", str(attempt / "native-canvas"),
                                     "--binary", str(output / "parallel"), "--canvas-only"), ("embedded-build",)),
        Check("native-keyboard", 50, (sys.executable, "tools/verify-desktop.py", str(attempt / "native-keyboard"),
                                       "--binary", str(output / "parallel"), "--keyboard-only"), ("embedded-build",)),
        Check("browser-startup", 25, ("node", "--input-type=module", "-e", BROWSER_START), ("embedded-build",)),
        Check("browser", 360, browser, ("embedded-build", "browser-startup")),
        Check("native-paste", 50, (sys.executable, "tools/verify-desktop.py", str(attempt / "native-paste"),
                                   "--binary", str(output / "parallel"), "--paste-only"), ("embedded-build",)),
        Check("desktop", 165, (sys.executable, "tools/verify-desktop.py", str(attempt / "desktop"),
                              "--binary", str(output / "parallel")), ("embedded-build",)),
    )
    if browser_coverage is not None:
        command = (sys.executable, "tools/report-ui-coverage.py", str(output / "browser-coverage-index.json"),
                   str(output / "parallel"), str(attempt / "mapped"), str(attempt / "source-coverage"), "--build-maps")
        if browser_coverage["offline"]:
            command += ("--offline",)
        ordered += (Check("browser-source-coverage", 190, command, ("browser",)),)
    return ordered


def verification_selection(state, check_names, browser_grep, *, resume):
    requested = {}
    if check_names:
        requested["checks"] = sorted(set(check_names))
    if browser_grep is not None:
        if not browser_grep.strip():
            raise QAStop("请输入要匹配的浏览器用例名称。")
        requested["browserGrep"] = browser_grep
    if resume:
        saved = state.get("selection", {})
        if any(saved.get(key) != value for key, value in requested.items()):
            raise QAStop("续跑沿用原来的验收范围和浏览器筛选。更换范围时请使用新目录。")
        return saved
    if browser_grep is not None:
        requested.setdefault("checks", ["browser"])
    if requested:
        state["selection"] = requested
    return requested


def selected_checks(ordered, selection):
    requested = selection.get("checks")
    if not requested:
        return ordered
    needed = set(requested)
    unknown = needed - {check.name for check in ordered}
    if unknown:
        raise QAStop("没有可运行的验收阶段 " + ", ".join(sorted(unknown)))
    for check in reversed(ordered):
        if check.name in needed:
            needed.update(check.needs)
    if selection.get("browserGrep") is not None and "browser" not in needed:
        raise QAStop("浏览器筛选需要包含 browser 验收阶段。")
    return tuple(check for check in ordered if check.name in needed)


def coverage_directory(check):
    return Path(check["log"]).parent / "source-coverage"


def complete_coverage_report(check):
    return all((coverage_directory(check) / file).is_file() for file in ("index.html", "lcov.info", "scope.json"))


def go_statement_counts(profile):
    blocks = {}
    with profile.open(encoding="utf-8") as stream:
        if not stream.readline().startswith("mode: "):
            raise ValueError(f"Go 覆盖率文件缺少模式行：{profile}")
        for line in stream:
            span, statements, hits = line.rsplit(maxsplit=2)
            count, executed = int(statements), int(hits) > 0
            previous_count, previous_hit = blocks.get(span, (count, False))
            if count != previous_count:
                raise ValueError(f"Go 覆盖率块的语句数不一致：{span}")
            blocks[span] = (count, executed or previous_hit)

    packages = {}
    for span, (count, executed) in blocks.items():
        if count:
            package = span.rsplit("/", 1)[0]
            totals = packages.setdefault(package, {"covered": 0, "total": 0})
            totals["total"] += count
            if executed:
                totals["covered"] += count
    return packages


def coverage_scope(output, results):
    typescript = results.get("frontend-unit")
    go = results.get("go-unit")
    if not typescript or not go or typescript["result"] != "passed" or go["result"] != "passed":
        return
    frontend = Path(typescript["log"]).read_text(encoding="utf-8")
    totals = re.search(r"(?m)^# all files\s+\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)", frontend)
    measured = sorted(re.findall(r"(?m)^#\s+([\w-]+\.ts)\s+\|", frontend))
    profile = Path(go["log"]).with_name("go-coverage.out")
    if not profile.is_file():
        return
    packages = go_statement_counts(profile)
    if totals and measured and packages:
        scope = {
            "typescriptUnit": {
                "linePercent": float(totals[1]), "branchPercent": float(totals[2]), "functionPercent": float(totals[3]),
                "measured": measured,
                "outsideUnitReport": sorted(file.name for file in (ROOT / "web/src").iterdir()
                                            if file.suffix in {".ts", ".vue"} and file.name not in measured),
            },
            "goStatements": {name: round(counts["covered"] / counts["total"] * 100, 1)
                             for name, counts in packages.items()},
            "goStatementCounts": packages,
            "goScope": " ".join(GO_PACKAGES),
        }
        browser = results.get("browser-source-coverage")
        if browser and browser["result"] == "passed":
            directory = coverage_directory(browser)
            measured = read_json(directory / "scope.json")
            scope["browserSource"] = {
                "report": (directory / "index.html").relative_to(output).as_posix(),
                "details": (directory / "scope.json").relative_to(output).as_posix(),
                "plannedCases": measured["plannedCases"], "casesWithAppJavaScript": measured["casesWithAppJavaScript"],
                "reusedBrowserCases": measured["reusedBrowserCases"], "summary": measured["summary"],
            }
        write_json(output / "coverage-scope.json", scope)


def create_output(requested):
    requested.mkdir(parents=True, exist_ok=True)
    if not any(requested.iterdir()):
        return requested
    return Path(tempfile.mkdtemp(prefix="run-", dir=requested))


def open_state(output, current, resume):
    if not resume:
        return {"schema": 1, "inputs": current, "checks": {}, "assets": {}}
    state = read_json(output / "qa-state.json")
    if not state or state.get("schema") != 1:
        raise QAStop("找不到可续跑的验收记录。")
    if state["inputs"] != current or state.get("inputsChanged"):
        raise QAStop("源码或运行环境已变化，请用新的验收目录运行。")
    for receipt in output.glob("attempts/*/*-lifecycle.json"):
        lifecycle = read_json(receipt)
        if lifecycle.get("state") == "running" or lifecycle.get("remaining") or not lifecycle.get("temporaryDirectoryRemoved"):
            raise QAStop("上一轮资源清理尚未确认 " + str(receipt))
    for check in state["checks"].values():
        if check["result"] != "passed":
            continue
        lifecycle = read_json(Path(check["receipt"]), {})
        if lifecycle.get("exitCode") != 0 or lifecycle.get("state") != "finished" or not Path(check["log"]).is_file():
            raise QAStop("已通过阶段的验收证据缺失 " + check["log"])
    assert_assets(output, state["assets"])
    return state


def assert_assets(output, assets):
    if "frontend" in assets and assets["frontend"] != digest(files_below((DIST,)), DIST):
        raise QAStop("验收使用的前端产物已变化，请另开一轮。")
    binary = output / "parallel"
    if "server" in assets and (not binary.is_file() or assets["server"] != digest((binary,), output)):
        raise QAStop("验收使用的服务二进制已变化，请另开一轮。")


def save_state(output, state, ordered_checks):
    write_json(output / "qa-state.json", state)
    rows = ["check\tresult\tlog"]
    for check in ordered_checks:
        detail = state["checks"].get(check.name)
        if detail:
            rows.append("\t".join([check.name, detail["result"], detail.get("log", "")]))
    report = output / "checks.tsv.tmp"
    report.write_text("\n".join(rows) + "\n", encoding="utf-8")
    report.replace(output / "checks.tsv")


def verify(output, guard, *, resume, browser_coverage=False, offline=None, check_names=None, browser_grep=None):
    stamps = source_stamps(output)
    current = inputs(stamps)
    if source_stamps(output) != stamps:
        raise QAStop("计算验收源码摘要时文件发生变化。")
    state = open_state(output, current, resume)
    selection = verification_selection(state, check_names, browser_grep, resume=resume)
    grep = selection.get("browserGrep")
    coverage = state.get("browserCoverage")
    if browser_coverage and not resume:
        coverage = state["browserCoverage"] = {"offline": bool(offline)}
    if browser_coverage and coverage is None:
        raise QAStop("这轮验收未采集浏览器覆盖数据，请使用新目录开启采集。")
    if coverage is not None and offline is not None:
        coverage["offline"] = offline
    results = state["checks"]
    if coverage is not None and resume:
        drop_unavailable_captures(state, output)
        report = results.get("browser-source-coverage")
        if report and report["result"] == "passed" and not complete_coverage_report(report):
            del results["browser-source-coverage"]
    ordered = selected_checks(checks(output, output, coverage, grep), selection)
    if all(results.get(check.name, {}).get("result") == "passed" for check in ordered):
        coverage_scope(output, results)
        print("本轮所选验收阶段均已通过。" if selection else "本轮验收已全部通过。", flush=True)
        return 0
    attempts = output / "attempts"
    attempts.mkdir(exist_ok=True)
    attempt = Path(tempfile.mkdtemp(prefix="run-", dir=attempts))
    ordered = selected_checks(checks(output, attempt, coverage, grep), selection)
    save_state(output, state, ordered)
    for check in ordered:
        if results.get(check.name, {}).get("result") == "passed":
            continue
        if any(results.get(name, {}).get("result") != "passed" for name in check.needs):
            results[check.name] = {"result": "blocked by prerequisite"}
            save_state(output, state, ordered)
            continue
        command = list(check.command)
        excluded = []
        env = {}
        if check.name in {"embedded-build", "browser-startup", "browser", "native-paste", "native-canvas", "desktop",
                          "browser-source-coverage"}:
            assert_assets(output, state["assets"])
        if check.name == "browser":
            excluded = browser_selection(state, attempt)
            env = {
                "PARALLEL_BIN": str(output / "parallel"), "PARALLEL_CAPTURE_ONLY": "",
                "PARALLEL_QA_JOURNAL": str(attempt), "PARALLEL_EVIDENCE": str(attempt / "screenshots-and-diagnostics"),
                "PARALLEL_TEST_OUTPUT": str(attempt / "browser-results"),
                "PLAYWRIGHT_HTML_OUTPUT_DIR": str(attempt / "browser-report"),
                "PARALLEL_UI_COVERAGE": str(attempt / "browser-coverage") if coverage is not None else "",
            }
        if check.name == "browser-source-coverage":
            write_coverage_index(output, state)
        log = attempt / (check.name + ".log")
        print("运行 " + check.name, flush=True)
        receipt = guard.run(command, cwd=ROOT, evidence=attempt, name=check.name, limit=check.seconds, env=env)
        clean = receipt["remaining"] == [] and receipt["temporaryDirectoryRemoved"]
        stopped = receipt["state"] == "interrupted" or not clean
        passed = receipt["exitCode"] == 0 and not stopped
        result = "passed" if passed else "interrupted" if stopped else "failed"
        results[check.name] = {"result": result, "log": str(log),
                               "receipt": str(attempt / (check.name + "-lifecycle.json"))}
        if source_stamps(output) != stamps:
            state["inputsChanged"] = True
            results[check.name]["result"] = "inputs changed"
            save_state(output, state, ordered)
            raise QAStop("验收期间源码发生变化。")
        try:
            if passed and check.name == "frontend-build":
                state["assets"]["frontend"] = digest(files_below((DIST,)), DIST)
            if passed and check.name == "embedded-build":
                binary = output / "parallel"
                (attempt / "parallel").replace(binary)
                state["assets"]["server"] = digest((binary,), output)
            if check.name == "browser" and clean:
                collect_browser(state, attempt, excluded, passed, coverage_root=output if coverage is not None else None)
            if passed and check.name == "browser-source-coverage" and not complete_coverage_report(results[check.name]):
                raise QAStop("浏览器覆盖报告产物不完整。")
        except (QAStop, ValueError, OSError) as error:
            results[check.name]["result"] = "evidence incomplete"
            save_state(output, state, ordered)
            raise QAStop(str(error)) from error
        save_state(output, state, ordered)
        if stopped:
            raise QAStop(f"{check.name} 已中断。{receipt['reason'] or '清理结果未确认'}")
        print(("通过 " if passed else "失败 ") + str(log), flush=True)
        if not passed:
            print("\n".join(log.read_text(errors="replace").splitlines()[-25:]), flush=True)
    assert_assets(output, state["assets"])
    coverage_scope(output, results)
    return int(any(results.get(check.name, {}).get("result") != "passed" for check in ordered))


def main():
    parser = argparse.ArgumentParser(description="在本机 Mac 串行验收 Weave")
    parser.add_argument("output", nargs="?", default="verification", type=Path)
    parser.add_argument("--resume", action="store_true", help="续跑同一轮尚未通过的项目")
    parser.add_argument("--check", action="append", metavar="NAME", help="只运行指定阶段和前置步骤，可重复指定")
    parser.add_argument("--grep", help="只运行名称匹配的 Playwright 用例")
    parser.add_argument("--browser-coverage", action="store_true", help="在浏览器验收时采集源码覆盖率")
    parser.add_argument("--offline", action=argparse.BooleanOptionalAction, help="从本地 npm 缓存准备覆盖率工具")
    options = parser.parse_args()
    if sys.platform != "darwin":
        parser.exit(2, "请在本机 Mac 上运行 Weave 验收。\n")
    guard = MacGuard()
    for flag in (signal.SIGINT, signal.SIGTERM):
        signal.signal(flag, guard.stop)
    try:
        with mac_lock():
            requested = options.output.resolve()
            if requested == DIST or DIST in requested.parents:
                raise QAStop("验收证据应存放在前端构建目录外。")
            output = requested if options.resume else create_output(requested)
            if output == ROOT or output in ROOT.parents:
                raise QAStop("验收证据应存放在独立目录。")
            print("验收证据 " + str(output), flush=True)
            status = verify(output, guard, resume=options.resume, browser_coverage=options.browser_coverage,
                            offline=options.offline, check_names=options.check, browser_grep=options.grep)
    except (QAStop, OSError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 130 if guard.requested else 1
    print("验收汇总 " + str(output / "checks.tsv"), flush=True)
    return status


if __name__ == "__main__":
    sys.exit(main())
