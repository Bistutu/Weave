"""Track browser results and their coverage across acceptance attempts."""

import gzip
from hashlib import sha256
import json
import re
import zlib

from qa_mac import QAStop, write_json


def read_json(path, default=None):
    if path.is_file():
        return json.loads(path.read_text(encoding="utf-8"))
    return default


def browser_selection(state, attempt):
    browser = state.get("browser", {})
    passed = set(browser.get("passed", []))
    plan = browser.get("plan", [])
    completed = [test["id"] for test in plan if test["id"] in passed and test["resumable"]]
    if not completed or len(completed) == len(plan):
        return []
    write_json(attempt / "browser-resume.json", {"planned": [test["id"] for test in plan], "completed": completed})
    return completed


def capture_result(root, attempt, case):
    segments = case.get("coverage")
    retry = case.get("retry")
    if (not isinstance(retry, int) or retry < 0 or not isinstance(segments, list)
            or any(not isinstance(segment, str) or not re.fullmatch(r"[a-z][a-z0-9-]*", segment) for segment in segments)
            or len(set(segments)) != len(segments)):
        raise QAStop("浏览器用例缺少有效的覆盖率记录 " + case["id"])
    identifier = sha256(case["id"].encode()).hexdigest()
    files = []
    for segment in segments:
        path = attempt / "browser-coverage" / f"{identifier}-{retry}-{segment}.json.gz"
        try:
            contents = path.read_bytes()
            datum = json.loads(gzip.decompress(contents))
        except (OSError, EOFError, ValueError, zlib.error):
            return None
        if not isinstance(datum, dict) or (datum.get("id"), datum.get("retry"), datum.get("segment")) != (
                case["id"], retry, segment):
            return None
        files.append({"segment": segment, "path": path.relative_to(root).as_posix(),
                      "sha256": sha256(contents).hexdigest()})
    return {"attempt": attempt.relative_to(root).as_posix(), "retry": retry, "files": files}


def drop_unavailable_captures(state, root):
    root = root.resolve()
    browser = state.get("browser", {})
    captures = browser.get("captures", {})
    passed = browser.get("passed", [])
    retained = {}
    for identifier in passed:
        capture = captures.get(identifier)
        if not capture:
            continue
        paths = [(root / file["path"], file["sha256"]) for file in capture["files"]]
        if all(path.resolve().is_relative_to(root) and path.is_file() and sha256(path.read_bytes()).hexdigest() == digest
               for path, digest in paths):
            retained[identifier] = capture
    if len(retained) < len(passed):
        print(f"有 {len(passed) - len(retained)} 项覆盖记录缺失或变化，将重新运行对应的用例。", flush=True)
        browser.update(passed=sorted(retained), captures=retained)
        browser.pop("result", None)
        for name in ("browser", "browser-source-coverage"):
            state["checks"].pop(name, None)


def collect_browser(state, attempt, excluded, successful, *, coverage_root=None):
    plan = read_json(attempt / "browser-plan.json")
    browser = state.get("browser", {})
    if not plan:
        if successful:
            raise QAStop("浏览器验收未生成用例清单。")
        return
    original = browser.get("plan", plan)
    planned = {test["id"] for test in original}
    selected = {test["id"] for test in plan}
    if len(planned) != len(original) or len(selected) != len(plan) or selected != planned - set(excluded):
        state["browser"] = {"plan": original, "passed": []}
        raise QAStop("这次执行的浏览器用例与原始清单不符。")
    journal = attempt / "browser-cases.jsonl"
    outcomes = {}
    if journal.is_file():
        # An interrupted append may leave a partial final record.
        for line in journal.read_bytes().split(b"\n")[:-1]:
            case = json.loads(line)
            if case["id"] not in selected:
                raise QAStop("浏览器报告包含清单外的用例。")
            outcomes[case["id"]] = case
    completed = {key: case for key, case in outcomes.items() if case["status"] == case["expected"] == "passed"}
    passed = set(excluded) | completed.keys()
    captures = {}
    if coverage_root is not None:
        captures = {key: browser["captures"][key] for key in excluded}
        for key, case in completed.items():
            capture = capture_result(coverage_root, attempt, case)
            if capture is not None:
                captures[key] = capture
        passed &= captures.keys()
    state["browser"] = {
        "plan": original, "passed": sorted(passed),
        "lastAttempt": str(attempt), "reused": len(excluded), "executed": len(outcomes),
    }
    if coverage_root is not None:
        state["browser"]["captures"] = captures
    if successful:
        end = read_json(attempt / "browser-end.json", {})
        if end.get("status") != "passed" or selected != set(outcomes):
            raise QAStop("浏览器退出后仍有用例缺少终态。")
        if coverage_root is not None and passed != planned:
            raise QAStop("浏览器覆盖数据不完整，续跑时将补采缺少的用例。")
        result = {}
        for case in outcomes.values():
            result[case["status"]] = result.get(case["status"], 0) + 1
        result["passed"] = result.get("passed", 0) + len(excluded)
        state["browser"]["result"] = result
    print(f"浏览器已通过 {len(passed)} / {len(original)} 项，本轮复用 {len(excluded)} 项", flush=True)


def write_coverage_index(root, state):
    browser = state["browser"]
    plan, captures = browser["plan"], browser["captures"]
    if browser.get("result") != {"passed": len(plan)} or set(captures) != {case["id"] for case in plan}:
        raise QAStop("需要完整通过的浏览器结果才能生成覆盖率报告。")
    path = root / "browser-coverage-index.json"
    write_json(path, {
        "passed": len(plan), "reused": browser["reused"],
        "cases": [{**case, "capture": captures[case["id"]]} for case in plan],
    })
    return path
