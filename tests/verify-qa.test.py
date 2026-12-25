import gzip
from hashlib import sha256
import json
import os
from pathlib import Path
import plistlib
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from qa_mac import MacGuard, Process, QAStop, Workload, mac_lock, parse_processes, read_processes, write_json
from mac_test_apps import LSREGISTER, unregister_test_bundles
from browser_checkpoint import drop_unavailable_captures, write_coverage_index
from verify import (
    ROOT, browser_selection, checks, collect_browser, coverage_scope, digest, open_state, selected_checks,
    verification_selection, verify,
)


class ProcessOwnership(unittest.TestCase):
    def test_keeps_a_detached_child_and_ignores_a_reused_pid(self):
        root = Process(51, 49, 51, 501, "parent", "node")
        child = Process(52, 51, 52, 501, "child", "chromium")
        workload = Workload(root.group, Path("/tmp/parallel-qa-fixture"), uid=501)
        self.assertEqual(set(workload.observe({51: root, 52: child})), {51, 52})
        detached = Process(52, 1, 52, 501, "child", "chromium")
        self.assertEqual(set(workload.observe({52: detached})), {52})
        replacement = Process(52, 1, 52, 501, "new", "swiftc")
        another_user = Process(53, 1, 51, 502, "other", "clang")
        self.assertEqual(workload.observe({52: replacement, 53: another_user}), {})

    def test_matches_a_reparented_process_with_the_phase_directory(self):
        owner = Workload(60, Path("/tmp/parallel-qa-fixture"), uid=501)
        process = Process(61, 1, 61, 501, "now", "browser --user-data-dir=/tmp/parallel-qa-fixture/profile")
        unrelated = Process(62, 1, 62, 501, "now", "browser --user-data-dir=/tmp/parallel-qa-fixture-other/profile")
        self.assertEqual(set(owner.observe({61: process, 62: unrelated})), {61})

    def test_process_snapshot_uses_start_time_and_excludes_zombies(self):
        rows = parse_processes(
            " 51 49 51 501 S+ Sun Nov 22 11:10:01 2026 /path/node test\n"
            " 52 51 51 501 Z  Sun Nov 22 11:10:02 2026 (node)\n"
        )
        self.assertEqual(rows[51].identity, (501, "Sun Nov 22 11:10:01 2026"))
        self.assertEqual(rows[51].name, "node")
        self.assertNotIn(52, rows)


class ControlledMacPhase(unittest.TestCase):
    def test_uses_the_same_exclusive_lock_as_macos_lockf(self):
        with tempfile.TemporaryDirectory() as directory:
            lock = Path(directory) / "run.lock"
            if Path("/usr/bin/lockf").exists():
                probe = ["/usr/bin/lockf", "-k", "-s", "-t", "0", str(lock), "/usr/bin/true"]
            else:
                probe = [
                    sys.executable, "-c",
                    "import fcntl, sys\n"
                    "with open(sys.argv[1], 'a+') as fh:\n"
                    "    fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)\n",
                    str(lock),
                ]
            with patch.dict(os.environ, PARALLEL_MAC_LOCK=str(lock)):
                with mac_lock():
                    competing = subprocess.run(probe, timeout=5, check=False, capture_output=True)
                    self.assertNotEqual(competing.returncode, 0)
                subprocess.run(probe, timeout=5, check=True)

    def test_timeout_reaps_the_owned_detached_process_and_removes_temporary_files(self):
        source = """
import os, subprocess, sys, time
marker = os.path.join(os.environ["TMPDIR"], "profile")
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(45)", marker],
                         start_new_session=True)
print(child.pid, flush=True)
time.sleep(45)
"""
        with tempfile.TemporaryDirectory() as temporary:
            evidence = Path(temporary)
            guard = MacGuard()
            with patch.object(guard, "read_host", return_value={"pressure": 1, "competing": []}):
                receipt = guard.run([sys.executable, "-c", source], cwd=evidence,
                                    evidence=evidence, name="timeout", limit=2)
            self.assertEqual(receipt["state"], "interrupted")
            self.assertIn("超过", receipt["reason"])
            self.assertEqual(receipt["remaining"], [])
            self.assertTrue(receipt["temporaryDirectoryRemoved"])
            detached = int((evidence / "timeout.log").read_text().strip())
            self.assertIn(detached, {process["pid"] for process in receipt["observedProcesses"]})
            self.assertNotIn(detached, read_processes())

    def test_increased_pressure_stops_only_the_workload(self):
        with tempfile.TemporaryDirectory() as temporary:
            evidence = Path(temporary)
            guard = MacGuard()
            samples = iter((1, 2))
            with patch.object(guard, "read_host", side_effect=lambda *_: {"pressure": next(samples), "competing": []}):
                receipt = guard.run(["/bin/sleep", "45"], cwd=evidence,
                                    evidence=evidence, name="pressure", limit=5)
            self.assertEqual(receipt["state"], "interrupted")
            self.assertIn("资源状态变化", receipt["reason"])
            self.assertEqual(receipt["remaining"], [])
            self.assertTrue(receipt["temporaryDirectoryRemoved"])

    def test_records_external_termination_as_an_interruption(self):
        terminated = "import os\nimport signal\nos.kill(os.getpid(), signal.SIGTERM)"
        failed = "raise SystemExit(3)"
        for source, exit_code, state, reason in (
            (terminated, -signal.SIGTERM, "interrupted", "SIGTERM"),
            (failed, 3, "finished", None),
        ):
            with self.subTest(exit_code=exit_code), tempfile.TemporaryDirectory() as temporary:
                evidence = Path(temporary)
                guard = MacGuard()
                with patch.object(guard, "read_host", return_value={"pressure": 1, "competing": []}):
                    receipt = guard.run([sys.executable, "-c", source], cwd=evidence,
                                        evidence=evidence, name="termination", limit=5)
                self.assertEqual(receipt["state"], state)
                self.assertEqual(receipt["exitCode"], exit_code)
                if reason:
                    self.assertIn(reason, receipt["reason"])
                else:
                    self.assertIsNone(receipt["reason"])
                self.assertEqual(receipt["remaining"], [])
                self.assertTrue(receipt["temporaryDirectoryRemoved"])


def test_case(id):
    return {"id": id, "resumable": True}


def journal(directory, plan, outcomes, end=None):
    write_json(directory / "browser-plan.json", [test_case(id) for id in plan])
    if end:
        write_json(directory / "browser-end.json", {"status": end})
    rows = [json.dumps(row if isinstance(row, dict) else {"id": row[0], "status": row[1], "expected": "passed"})
            for row in outcomes]
    (directory / "browser-cases.jsonl").write_text("\n".join(rows) + "\n")


class TargetedVerification(unittest.TestCase):
    def test_reports_go_coverage_by_source_package_and_counts_shared_blocks_once(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder)
            go = next(check for check in checks(output, output) if check.name == "go-unit")
            self.assertIn("-coverpkg=.,./internal/...", go.command)
            frontend_log = output / "frontend-unit.log"
            frontend_log.write_text(
                "#   agentConnection.ts | 100.00 | 100.00 | 100.00 |\n"
                "# all files            | 100.00 | 100.00 | 100.00 |\n"
            )
            go_log = output / "go-unit.log"
            go_log.write_text("ok\tparallel/internal/agent\t0.1s\tcoverage: 10.0% of statements in ., ./internal/...\n")
            (output / "go-coverage.out").write_text(
                "mode: atomic\n"
                "parallel/internal/httpapi/agent.go:1.1,2.2 3 0\n"
                "parallel/internal/httpapi/agent.go:2.3,3.4 2 0\n"
                "parallel/internal/httpapi/agent.go:1.1,2.2 3 4\n"
                "parallel/internal/httpapi/agent.go:1.1,2.2 3 0\n"
                "parallel/internal/agent/server.go:1.1,2.2 2 1\n"
            )
            coverage_scope(output, {
                "frontend-unit": {"result": "passed", "log": str(frontend_log)},
                "go-unit": {"result": "passed", "log": str(go_log)},
            })
            report = json.loads((output / "coverage-scope.json").read_text())
            self.assertEqual(report["goStatements"], {
                "parallel/internal/httpapi": 60.0,
                "parallel/internal/agent": 100.0,
            })
            self.assertEqual(report["goStatementCounts"], {
                "parallel/internal/httpapi": {"covered": 3, "total": 5},
                "parallel/internal/agent": {"covered": 2, "total": 2},
            })

    def test_selects_browser_prerequisites_and_keeps_typechecking_in_the_full_suite(self):
        path = Path("/tmp/parallel-qa-selection")
        available = checks(path, path, browser_grep="Agent | sidebar")
        chosen = selected_checks(available, {"checks": ["browser"], "browserGrep": "Agent | sidebar"})
        self.assertEqual([check.name for check in chosen], [
            "frontend-build", "embedded-build", "browser-startup", "browser",
        ])
        self.assertEqual(chosen[-1].command[-2:], ("--grep", "Agent | sidebar"))
        self.assertIn("frontend-types", [check.name for check in selected_checks(available, {})])

    def test_runs_hidden_canvas_and_keyboard_checks_with_the_verified_service_before_the_browser(self):
        output = Path("/tmp/parallel-qa-selection")
        available = checks(output, output / "attempt")
        names = [check.name for check in selected_checks(available, {})]
        for mode in ("canvas", "keyboard"):
            with self.subTest(mode=mode):
                name = "native-" + mode
                chosen = selected_checks(available, {"checks": [name]})
                self.assertEqual([check.name for check in chosen], ["frontend-build", "embedded-build", name])
                self.assertEqual(chosen[-1].command[-3:], ("--binary", str(output / "parallel"), "--" + mode + "-only"))
                self.assertLess(names.index(name), names.index("browser-startup"))

    def test_rejects_unknown_stages_and_unused_browser_filters(self):
        path = Path("/tmp/parallel-qa-selection")
        available = checks(path, path)
        with self.assertRaisesRegex(QAStop, "invalid"):
            selected_checks(available, {"checks": ["invalid"]})
        with self.assertRaisesRegex(QAStop, "browser"):
            selected_checks(available, {"checks": ["go-unit"], "browserGrep": "Agent"})
        with self.assertRaisesRegex(QAStop, "浏览器用例"):
            verification_selection({}, None, " ", resume=False)

    def test_resumes_the_selected_browser_cases_and_reuses_built_assets(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder).resolve()
            dist = output / "dist"
            calls = []
            browser_runs = 0
            grep = "Agent|sidebar"

            def run(command, *, cwd, evidence, name, limit, env):
                nonlocal browser_runs
                calls.append(name)
                self.assertEqual(cwd, ROOT)
                self.assertGreater(limit, 0)
                receipt = {"state": "finished", "exitCode": 0, "remaining": [],
                           "temporaryDirectoryRemoved": True, "reason": ""}
                if name == "frontend-build":
                    dist.mkdir()
                    (dist / "index.html").write_text("<html></html>")
                if name == "embedded-build":
                    (evidence / "parallel").write_bytes(b"verified server")
                if name == "browser":
                    browser_runs += 1
                    self.assertEqual(command[-2:], ["--grep", grep])
                    self.assertEqual(env["PARALLEL_BIN"], str(output / "parallel"))
                    if browser_runs == 1:
                        journal(evidence, ("agent", "sidebar"), (("agent", "passed"),))
                        receipt.update(state="interrupted", exitCode=130, reason="guarded stop")
                    else:
                        resume = json.loads((evidence / "browser-resume.json").read_text())
                        self.assertEqual(resume, {"planned": ["agent", "sidebar"], "completed": ["agent"]})
                        journal(evidence, ("sidebar",), (("sidebar", "passed"),), "passed")
                (evidence / f"{name}.log").write_text(name)
                write_json(evidence / f"{name}-lifecycle.json", receipt)
                return receipt

            guard = Mock()
            guard.run.side_effect = run
            with (patch("verify.source_stamps", return_value={}),
                  patch("verify.inputs", return_value={"sourceSha256": "checkout"}),
                  patch("verify.DIST", dist)):
                with self.assertRaisesRegex(QAStop, "guarded stop"):
                    verify(output, guard, resume=False, browser_grep=grep)
                with self.assertRaisesRegex(QAStop, "原来的验收范围"):
                    verify(output, guard, resume=True, check_names=["desktop"])
                self.assertEqual(verify(output, guard, resume=True), 0)

            self.assertEqual(calls, ["frontend-build", "embedded-build", "browser-startup", "browser", "browser"])
            state = json.loads((output / "qa-state.json").read_text())
            self.assertEqual(state["selection"], {"checks": ["browser"], "browserGrep": grep})
            self.assertEqual(state["browser"]["result"], {"passed": 2})
            self.assertEqual(set(state["checks"]), set(calls))


def capture_case(id, directory, *, retry=0, status="passed", segments=("workspace",), write=True):
    raw = directory / "browser-coverage"
    raw.mkdir(exist_ok=True)
    if write:
        for segment in segments:
            identifier = sha256(id.encode()).hexdigest()
            data = {"id": id, "retry": retry, "segment": segment, "documents": 1, "scripts": []}
            (raw / f"{identifier}-{retry}-{segment}.json.gz").write_bytes(gzip.compress(json.dumps(data).encode()))
    return {"id": id, "retry": retry, "status": status, "expected": "passed", "coverage": list(segments)}


class NativeAppCleanup(unittest.TestCase):
    def test_unregisters_expected_bundles_by_path_and_ignores_external_installations(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            work = root / "parallel-desktop-test-fixture"
            verify_app = work / "ParallelVerification.app"
            demo_app = work / "package" / "preview" / "并行演示.app"
            preview_app = work / "package" / "preview" / "Weave Preview.app"
            formal = root / "Applications" / "并行.app"
            for app, identity in (
                (verify_app, "local.parallel.desktop.verification"),
                (demo_app, "local.parallel.desktop.demo"),
                (preview_app, "local.parallel.desktop.preview"),
                (formal, "local.parallel.desktop"),
            ):
                info = app / "Contents/Info.plist"
                info.parent.mkdir(parents=True)
                info.write_bytes(plistlib.dumps({"CFBundleIdentifier": identity}))
            (demo_app.parent / "并行.app").symlink_to(formal, target_is_directory=True)
            stray_workspace = root / "parallel-desktop-test-linked"
            stray_workspace.symlink_to(work, target_is_directory=True)
            with patch("mac_test_apps.subprocess.run") as unregister, patch("mac_test_apps.subprocess.check_output") as query:
                unregister.return_value.returncode = 1
                unregister.return_value.stdout = unregister.return_value.stderr = ""
                query.return_value = json.dumps([str(formal)])
                result = unregister_test_bundles((work, stray_workspace, formal.parent))
                self.assertEqual(result["remaining"], [])
                wanted = [LSREGISTER, "-u", *sorted(map(str, (verify_app, demo_app, preview_app)))]
                self.assertEqual(unregister.call_args.args[0], wanted)
                self.assertEqual(query.call_args.args[0][-3:],
                                 ["local.parallel.desktop.demo", "local.parallel.desktop.preview", "local.parallel.desktop.verification"])

                query.return_value = json.dumps([str(formal), str(verify_app)])
                self.assertEqual(unregister_test_bundles((work,))["remaining"], [str(verify_app)])

    def test_guard_checks_for_staged_apps_after_a_failed_phase_before_removing_its_directory(self):
        with tempfile.TemporaryDirectory() as temporary:
            evidence = Path(temporary)
            checked = []

            def cleanup(workspaces):
                [workspace] = list(workspaces)
                self.assertTrue(workspace.is_dir())
                checked.append(workspace)
                return {"bundles": [str(workspace / "ParallelVerification.app")], "remaining": []}

            script = "import os,pathlib; (pathlib.Path(os.environ['TMPDIR'])/'parallel-desktop-test-fixture').mkdir(); raise SystemExit(3)"
            guard = MacGuard()
            with (patch.object(guard, "read_host", return_value={"pressure": 1, "competing": []}),
                  patch("qa_mac.unregister_test_bundles", side_effect=cleanup)):
                receipt = guard.run([sys.executable, "-c", script], cwd=evidence,
                                    evidence=evidence, name="leftover-app", limit=12)
            self.assertEqual(receipt["exitCode"], 3)
            self.assertEqual(receipt["nativeAppCleanup"]["remaining"], [])
            self.assertTrue(receipt["temporaryDirectoryRemoved"])
            self.assertFalse(checked[0].exists())


class VerificationCheckpoint(unittest.TestCase):
    def test_playwright_excludes_the_completed_id_before_running_workers(self):
        command = [
            "node", "node_modules/playwright/cli.js", "test", "canvas.spec.ts", "workflow.spec.ts",
            "--list", "--workers=1", "--grep", "keeps the card under the pointer|creates a personal project, captures a batch",
        ]
        with tempfile.TemporaryDirectory() as temporary:
            original = Path(temporary) / "original"
            resumed = Path(temporary) / "resumed"
            original.mkdir()
            resumed.mkdir()

            def discover(directory):
                return subprocess.run(command, cwd=ROOT, timeout=12, check=False,
                                      text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=dict(
                                          os.environ, PARALLEL_QA_JOURNAL=str(directory),
                                          PARALLEL_TEST_OUTPUT=str(directory / "cases"),
                                          PLAYWRIGHT_HTML_OUTPUT_DIR=str(directory / "report")))

            listing = discover(original)
            self.assertEqual(listing.returncode, 0, listing.stdout)
            plan = json.loads((original / "browser-plan.json").read_text())
            self.assertEqual(len(plan), 2, listing.stdout)
            self.assertTrue(all(case["resumable"] for case in plan))
            checkpoint = resumed / "browser-resume.json"
            write_json(checkpoint, {"planned": [case["id"] for case in plan], "completed": [plan[0]["id"]]})
            listing = discover(resumed)
            self.assertEqual(listing.returncode, 0, listing.stdout)
            self.assertEqual(json.loads((resumed / "browser-plan.json").read_text()), plan[1:])
            write_json(checkpoint, {"planned": ["unknown"], "completed": ["unknown"]})
            listing = discover(resumed)
            self.assertNotEqual(listing.returncode, 0, listing.stdout)
            self.assertIn("discovered browser tests do not match", listing.stdout)

    def test_resumes_only_completed_cases_and_verifies_the_remaining_plan(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            original, resumed = directory / "original", directory / "resumed"
            original.mkdir()
            resumed.mkdir()
            state = {}
            journal(original, ("a", "b", "c"), (("a", "passed"), ("b", "failed")))
            with (original / "browser-cases.jsonl").open("a") as output:
                output.write('{"id":"c","status":"pa')
            collect_browser(state, original, [], False)
            excluded = browser_selection(state, resumed)
            self.assertEqual(excluded, ["a"])
            self.assertEqual(json.loads((resumed / "browser-resume.json").read_text()),
                             {"planned": ["a", "b", "c"], "completed": ["a"]})
            journal(resumed, ("b", "c"), (("b", "passed"), ("c", "passed")), "passed")
            collect_browser(state, resumed, excluded, True)
            self.assertEqual(state["browser"]["result"], {"passed": 3})
            self.assertEqual(state["browser"]["reused"], 1)
            self.assertEqual(browser_selection(state, resumed), [])

    def test_keeps_tests_in_serial_suites_in_the_resume_plan(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            state = {"browser": {"plan": [{"id": "serial", "resumable": False}, test_case("independent")],
                                 "passed": ["serial", "independent"]}}
            self.assertEqual(browser_selection(state, directory), ["independent"])

    def test_rejects_an_incomplete_or_unexpected_selection(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            state = {"browser": {"plan": list(map(test_case, ("a", "b", "c"))), "passed": ["a"]}}
            journal(directory, ("b",), (("b", "passed"),), "passed")
            with self.assertRaises(QAStop):
                collect_browser(state, directory, ["a"], True)
            self.assertEqual(state["browser"]["passed"], [])
            journal(directory, ("a", "b", "c"), (("a", "passed"), ("c", "passed")), "passed")
            with self.assertRaises(QAStop):
                collect_browser(state, directory, [], True)
            self.assertNotIn("result", state["browser"])

    def test_resumes_only_with_the_original_inputs_and_binary(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            server = directory / "parallel"
            server.write_bytes(b"known server")
            inputs = {"sourceSha256": "known checkout"}
            state = {"schema": 1, "inputs": inputs, "checks": {}, "assets": {"server": digest((server,), directory)}}
            write_json(directory / "qa-state.json", state)
            self.assertEqual(open_state(directory, inputs, True), state)
            with self.assertRaises(QAStop):
                open_state(directory, {"sourceSha256": "different checkout"}, True)
            server.write_bytes(b"unverified server")
            with self.assertRaises(QAStop):
                open_state(directory, inputs, True)

    def test_coverage_uses_the_completed_attempt_and_successful_retry_for_each_case(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            original, resumed = root / "original", root / "resumed"
            original.mkdir()
            resumed.mkdir()
            state = {}
            journal(original, ("first", "retries", "site"), (
                capture_case("first", original), capture_case("retries", original, status="failed"),
            ))
            collect_browser(state, original, [], False, coverage_root=root)
            excluded = browser_selection(state, resumed)
            self.assertEqual(excluded, ["first"])
            journal(resumed, ("retries", "site"), (
                capture_case("retries", resumed, status="failed"),
                capture_case("retries", resumed, retry=1, segments=("workspace", "motion")),
                capture_case("site", resumed, segments=()),
            ), "passed")
            collect_browser(state, resumed, excluded, True, coverage_root=root)
            index = json.loads(write_coverage_index(root, state).read_text())
            self.assertEqual((index["passed"], index["reused"]), (3, 1))
            first, retried, site = (test["capture"] for test in index["cases"])
            self.assertEqual((first["attempt"], first["retry"]), ("original", 0))
            self.assertEqual((retried["attempt"], retried["retry"]), ("resumed", 1))
            self.assertEqual([file["segment"] for file in retried["files"]], ["workspace", "motion"])
            self.assertEqual(site["files"], [])
            for file in first["files"] + retried["files"]:
                self.assertEqual(sha256((root / file["path"]).read_bytes()).hexdigest(), file["sha256"])

    def test_missing_and_modified_captures_only_invalidate_the_affected_cases(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "evidence"
            root.mkdir()
            alias = Path(temporary) / "evidence-alias"
            alias.symlink_to(root, target_is_directory=True)
            original, resumed = root / "original", root / "resumed"
            original.mkdir()
            resumed.mkdir()
            state = {"checks": {name: {"result": "passed"} for name in
                                ("frontend-build", "browser", "browser-source-coverage")}}
            tests = ("missing", "modified", "good")
            journal(original, tests, [capture_case(id, original) for id in tests], "passed")
            collect_browser(state, original, [], True, coverage_root=root)
            sources = state["browser"]["captures"]
            (root / sources["missing"]["files"][0]["path"]).unlink()
            (root / sources["modified"]["files"][0]["path"]).write_bytes(b"changed")
            drop_unavailable_captures(state, alias)
            self.assertEqual(browser_selection(state, resumed), ["good"])
            self.assertEqual(set(state["checks"]), {"frontend-build"})
            self.assertNotIn("result", state["browser"])

    def test_a_passing_case_without_its_declared_capture_is_not_reused(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            original, resumed = root / "original", root / "resumed"
            original.mkdir()
            resumed.mkdir()
            state = {}
            journal(original, ("retained", "lost", "corrupt"), (
                capture_case("retained", original), capture_case("lost", original, write=False),
                capture_case("corrupt", original),
            ), "passed")
            identifier = sha256(b"corrupt").hexdigest()
            (original / "browser-coverage" / f"{identifier}-0-workspace.json.gz").write_bytes(b"truncated")
            with self.assertRaisesRegex(QAStop, "覆盖数据不完整"):
                collect_browser(state, original, [], True, coverage_root=root)
            self.assertEqual(browser_selection(state, resumed), ["retained"])
            with self.assertRaises(QAStop):
                write_coverage_index(root, state)


if __name__ == "__main__":
    unittest.main(verbosity=2)
