#!/usr/bin/env python3
"""Cross-platform local full-stack verification runner for Weave (Linux & macOS).

Stages:
  static    vue-tsc, frontend build + 65 KiB startup budget, check-site, py_compile, go vet
  go        TestManifestDrift, Go race tests (default, sqlite_fts5, Linux libsqlite3+fts5), desktop Go tests
  frontend  TypeScript unit tests with V8 coverage
  python    package-notices, portable-packaging, and verify-qa Python test suites
  simulate  Comprehensive local full-stack simulation against the real compiled `.parallel` binary:
            - CLI `-version` & `mcp schema` parity vs `contracts/agent-contract.json`
            - Isolated `weave mcp install/status/doctor/print/uninstall` CLI round-trip
            - Canonical Weave Agent Standard v1.0.0 stdio MCP lifecycle (capabilities, projects,
              batch_mutate subtree create, ready_leaves, get_task, claim_task, heartbeat_task,
              log_focus, attach_image, get_task_images, submit_for_review, list_runs, get_backlinks,
              release_lease, all 6 MCP Resources, and all 4 Prompts)
            - Live `.parallel` backup export -> destructive delete + empty trash -> import restore
              round-trip verifying data & attached PNG preservation (and zero secret leakage)
            - Live two-instance multi-device LocalDir + AES-256-GCM E2EE sync convergence
  e2e       Playwright site & app smoke tests against the built `.parallel` binary

Examples:
  python3 tools/verify-local.py
  python3 tools/verify-local.py --quick
  python3 tools/verify-local.py --stage static --stage go --stage simulate
  python3 tools/verify-local.py --stage e2e --full-e2e
"""

from __future__ import annotations

import argparse
import base64
from contextlib import contextmanager
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import stat
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
import zlib


ROOT = Path(__file__).resolve().parents[1]
ALL_STAGES = ("static", "go", "frontend", "python", "simulate", "e2e")
E2E_SMOKE_SPECS = [
    "tests/site-docs.spec.ts",
    "tests/experience.spec.ts",
    "tests/creation-undo.spec.ts",
    "tests/ux-motion-regression.spec.ts",
    "tests/v1-cockpit.spec.ts",
    "tests/agent-plans.spec.ts",
    "tests/p2-features.spec.ts",
]
E2E_FULL_SPECS = [
    "tests/site-docs.spec.ts",
    "tests/agent-plans.spec.ts",
    "tests/canvas.spec.ts",
    "tests/creation-undo.spec.ts",
    "tests/experience.spec.ts",
    "tests/i18n-en.spec.ts",
    "tests/mind-motion.spec.ts",
    "tests/mind.spec.ts",
    "tests/p1-features.spec.ts",
    "tests/p2-features.spec.ts",
    "tests/p3-features.spec.ts",
    "tests/settings-motion.spec.ts",
    "tests/task-actions.spec.ts",
    "tests/task-images.spec.ts",
    "tests/task-map-ux.spec.ts",
    "tests/task-marks.spec.ts",
    "tests/ux-motion-regression.spec.ts",
    "tests/ux-polish.spec.ts",
    "tests/v1-cockpit.spec.ts",
    "tests/workflow.spec.ts",
    "tests/workspace-authoring.spec.ts",
]


def has_pkg_config(*packages: str) -> bool:
    if not shutil.which("pkg-config"):
        return False
    res = subprocess.run(
        ["pkg-config", "--exists", *packages],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    return res.returncode == 0


def run_step(name: str, cmd: list[str], *, cwd: Path = ROOT, env: dict[str, str] | None = None) -> None:
    print(f"  -> {name}: {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, cwd=cwd, env=env, check=True)


def run_static_stage(root: Path) -> None:
    run_step("vue-tsc", ["npx", "vue-tsc", "--noEmit"], cwd=root)
    run_step("build-frontend", ["node", "tools/build-frontend.mjs"], cwd=root)
    run_step("startup-budget", ["node", "tools/build-frontend.mjs", "--check-startup"], cwd=root)
    run_step("check-site", ["node", "tools/check-site.mjs", "--require-pages-files"], cwd=root)
    py_files = sorted(str(p) for p in (root / "tools").glob("*.py")) + sorted(
        str(p) for p in (root / "tests").glob("*.py")
    )
    run_step("py_compile", [sys.executable, "-B", "-m", "py_compile", *py_files], cwd=root)
    cgo_env = {**os.environ, "CGO_ENABLED": "1"}
    run_step("go vet (default)", ["go", "vet", "./..."], cwd=root, env=cgo_env)
    run_step("go vet (sqlite_fts5)", ["go", "vet", "-tags", "sqlite_fts5", "./..."], cwd=root, env=cgo_env)
    if sys.platform == "linux" and has_pkg_config("sqlite3"):
        run_step(
            "go vet (libsqlite3,sqlite_fts5)",
            ["go", "vet", "-tags", "libsqlite3,sqlite_fts5", "./..."],
            cwd=root,
            env=cgo_env,
        )


def run_go_stage(root: Path, *, quick: bool) -> None:
    cgo_env = {**os.environ, "CGO_ENABLED": "1"}
    run_step(
        "TestManifestDrift",
        ["go", "test", "-count=1", "-v", "-run", "TestManifestDrift", "./internal/agent"],
        cwd=root,
        env=cgo_env,
    )
    if quick:
        run_step(
            "go test (sqlite_fts5 -race)",
            ["go", "test", "-tags", "sqlite_fts5", "-race", "-count=1", "./..."],
            cwd=root,
            env=cgo_env,
        )
    else:
        run_step("go test (default -race)", ["go", "test", "-race", "-cover", "-count=1", "./..."], cwd=root, env=cgo_env)
        run_step(
            "go test (sqlite_fts5 -race)",
            ["go", "test", "-tags", "sqlite_fts5", "-race", "-cover", "-count=1", "./..."],
            cwd=root,
            env=cgo_env,
        )
    if sys.platform == "linux" and has_pkg_config("sqlite3"):
        run_step(
            "go test (libsqlite3,sqlite_fts5 -race)",
            ["go", "test", "-tags", "libsqlite3,sqlite_fts5", "-race", "-cover", "-count=1", "./..."],
            cwd=root,
            env=cgo_env,
        )
    desktop = root / "desktop"
    if sys.platform == "linux" and has_pkg_config("gtk+-3.0", "webkit2gtk-4.1"):
        run_step("desktop go vet (gtk3)", ["go", "vet", "-tags", "gtk3", "./..."], cwd=desktop, env=cgo_env)
        run_step(
            "desktop go test (gtk3 -race)",
            ["go", "test", "-race", "-cover", "-tags", "gtk3", "-count=1", "./..."],
            cwd=desktop,
            env=cgo_env,
        )
    else:
        run_step(
            "desktop pure-Go tests",
            ["go", "test", "-count=1", "./cmd/parallel-winres/...", "./internal/..."],
            cwd=desktop,
        )


def run_frontend_stage(root: Path) -> None:
    run_step("npm test:coverage", ["npm", "run", "test:coverage"], cwd=root)


def run_python_stage(root: Path) -> None:
    for script in ("tests/package-notices.test.py", "tests/portable-packaging.test.py", "tests/verify-qa.test.py"):
        run_step(script, [sys.executable, "-B", script], cwd=root)


def build_sim_binary(root: Path, destination: Path) -> Path:
    cgo_env = {**os.environ, "CGO_ENABLED": "1"}
    run_step(
        "build .parallel binary",
        ["go", "build", "-tags", "sqlite_fts5", "-trimpath", "-o", str(destination), "."],
        cwd=root,
        env=cgo_env,
    )
    return destination


def make_tiny_png(width: int = 2, height: int = 2) -> bytes:
    """Create a minimal valid RGB PNG byte sequence using stdlib zlib only."""
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw_rows = b"".join(b"\x00" + b"\x32\x4e\x78" * width for _ in range(height))
    idat = zlib.compress(raw_rows)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def http_bytes(
    url: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    data: bytes | None = None,
) -> tuple[int, bytes]:
    req = urllib.request.Request(url, data=data, method=method)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as err:
        body = err.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {err.code} for {method} {url}: {body}") from None


def http_json(
    url: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    body: dict | None = None,
) -> dict:
    hdrs = dict(headers or {})
    payload = None
    if body is not None:
        payload = json.dumps(body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    _, raw = http_bytes(url, method=method, headers=hdrs, data=payload)
    return json.loads(raw.decode("utf-8")) if raw.strip() else {}


class LiveServer:
    def __init__(self, origin: str, db_path: Path, runtime_dir: Path, ui_session: str, home_dir: Path):
        self.origin = origin
        self.db_path = db_path
        self.runtime_dir = runtime_dir
        self.request_key = ui_session[:64]
        self.resource_key = ui_session[64:]
        self.home_dir = home_dir

    @property
    def ui_headers(self) -> dict[str, str]:
        return {
            "Origin": self.origin,
            "X-Weave-UI-Session": self.request_key,
        }


@contextmanager
def running_weave_server(binary: Path, work_dir: Path, *, demo: bool = False, empty: bool = False):
    db_path = work_dir / "sim.db"
    runtime_dir = work_dir / "runtime"
    home_dir = work_dir / "home"
    home_dir.mkdir(parents=True, exist_ok=True)
    ui_session = secrets.token_hex(64)
    args = [str(binary), "-port", "0", "-open=false", "-db", str(db_path)]
    if demo:
        args.append("-demo")
    if empty:
        args.append("-empty")
    env = {
        **os.environ,
        "HOME": str(home_dir),
        "XDG_CONFIG_HOME": str(home_dir / ".config"),
        "WEAVE_RUNTIME_DIR": str(runtime_dir),
        "WEAVE_UI_SESSION": ui_session,
    }
    proc = subprocess.Popen(
        args,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        env=env,
    )
    assert proc.stdout is not None and proc.stderr is not None
    origin = None
    deadline = time.monotonic() + 10.0
    try:
        while time.monotonic() < deadline:
            line = proc.stdout.readline()
            if not line:
                if proc.poll() is not None:
                    raise RuntimeError(f"Server exited early ({proc.returncode}):\n{proc.stderr.read()}")
                time.sleep(0.05)
                continue
            if "http://127.0.0.1:" in line:
                origin = line[line.index("http://127.0.0.1:"):].strip().split()[0]
                break
        if not origin:
            raise TimeoutError("Timed out waiting for loopback origin from .parallel server")
        yield LiveServer(origin, db_path, runtime_dir, ui_session, home_dir)
    finally:
        if proc.poll() is None:
            proc.send_signal(signal.SIGTERM)
            try:
                rc = proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
                raise RuntimeError("Server did not exit cleanly on SIGTERM") from None
            if rc != 0:
                raise RuntimeError(f"Server exited with non-zero code {rc} on SIGTERM")


class StdioMCPClient:
    def __init__(self, binary: Path, env: dict[str, str], *, allow_images: bool = True):
        cmd = [str(binary), "agent"]
        if allow_images:
            cmd.append("-allow-images")
        self.proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            env=env,
        )
        assert self.proc.stdin is not None and self.proc.stdout is not None and self.proc.stderr is not None
        self._next_id = 0

    def __enter__(self) -> "StdioMCPClient":
        return self

    def __exit__(self, *_exc) -> None:
        if self.proc.stdin and not self.proc.stdin.closed:
            self.proc.stdin.close()
        try:
            self.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.proc.terminate()
            self.proc.wait(timeout=5)

    def notify(self, method: str, params: dict | None = None) -> None:
        assert self.proc.stdin is not None
        msg: dict[str, object] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            msg["params"] = params
        self.proc.stdin.write(json.dumps(msg) + "\n")
        self.proc.stdin.flush()

    def request(self, method: str, params: dict | None = None) -> dict:
        assert self.proc.stdin is not None and self.proc.stdout is not None and self.proc.stderr is not None
        self._next_id += 1
        req_id = self._next_id
        msg: dict[str, object] = {"jsonrpc": "2.0", "id": req_id, "method": method}
        if params is not None:
            msg["params"] = params
        self.proc.stdin.write(json.dumps(msg) + "\n")
        self.proc.stdin.flush()

        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            line = self.proc.stdout.readline()
            if not line:
                stderr_out = self.proc.stderr.read()
                raise RuntimeError(f"MCP server closed stdout prematurely on {method}:\n{stderr_out}")
            stripped = line.strip()
            if not stripped:
                continue
            parsed = json.loads(stripped)
            if parsed.get("id") == req_id:
                if "error" in parsed:
                    raise RuntimeError(f"MCP JSON-RPC error on {method}: {parsed['error']}")
                return parsed["result"]
        raise TimeoutError(f"Timed out waiting for JSON-RPC response to {method} (id={req_id})")

    def call_tool(self, name: str, arguments: dict | None = None) -> dict:
        res = self.request("tools/call", {"name": name, "arguments": arguments or {}})
        if res.get("isError"):
            raise RuntimeError(f"MCP tool {name} returned isError=true: {res}")
        if "structuredContent" in res and isinstance(res["structuredContent"], dict):
            return res["structuredContent"]
        for item in res.get("content", []):
            if item.get("type") == "text" and item.get("text"):
                return json.loads(item["text"])
        return res

    def read_resource_json(self, uri: str) -> dict:
        res = self.request("resources/read", {"uri": uri})
        contents = res.get("contents") or []
        if not contents:
            raise RuntimeError(f"Resource {uri} returned empty contents: {res}")
        text = contents[0].get("text", "")
        return json.loads(text)


def simulate_mcp_cli_roundtrip(binary: Path, srv: LiveServer, project_id: int, token: str) -> None:
    cli_env = {
        **os.environ,
        "HOME": str(srv.home_dir),
        "XDG_CONFIG_HOME": str(srv.home_dir / ".config"),
        "WEAVE_RUNTIME_DIR": str(srv.runtime_dir),
        "WEAVE_AGENT_TOKEN": token,
    }
    claude_cfg = srv.home_dir / "claude_desktop_config.json"
    codex_cfg = srv.home_dir / "codex_config.toml"

    printed = subprocess.check_output(
        [str(binary), "mcp", "print", "--client", "claude", "--write", "--images"],
        text=True,
        encoding="utf-8",
        env=cli_env,
    )
    if '"weave"' not in printed or "-allow-images" not in printed:
        raise RuntimeError(f"mcp print output missing canonical weave/allow-images config:\n{printed}")

    subprocess.run(
        [
            str(binary), "mcp", "install",
            "--client", "claude",
            "--config", str(claude_cfg),
            "--db", str(srv.db_path),
            "--project-id", str(project_id),
            "--write", "--images",
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=cli_env,
    )
    cfg_doc = json.loads(claude_cfg.read_text(encoding="utf-8"))
    weave_entry = cfg_doc.get("mcpServers", {}).get("weave")
    if not weave_entry or "-port" in weave_entry.get("args", []):
        raise RuntimeError(f"Invalid installed claude MCP entry (must use 'weave' and omit -port): {cfg_doc}")
    if stat.S_IMODE(claude_cfg.stat().st_mode) != 0o600:
        raise RuntimeError(f"Installed config mode must be 0600, got {oct(stat.S_IMODE(claude_cfg.stat().st_mode))}")

    # Also verify TOML install for Codex
    subprocess.run(
        [
            str(binary), "mcp", "install",
            "--client", "codex",
            "--config", str(codex_cfg),
            "--db", str(srv.db_path),
            "--write",
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=cli_env,
    )
    if "[mcp_servers.weave]" not in codex_cfg.read_text(encoding="utf-8"):
        raise RuntimeError("Codex TOML install did not write [mcp_servers.weave]")

    status_raw = subprocess.check_output(
        [str(binary), "mcp", "status", "--db", str(srv.db_path), "--json"],
        text=True,
        encoding="utf-8",
        env=cli_env,
    )
    status_doc = json.loads(status_raw)
    if not isinstance(status_doc, dict):
        raise RuntimeError(f"Invalid mcp status JSON: {status_raw}")

    doctor_raw = subprocess.check_output(
        [str(binary), "mcp", "doctor", "--db", str(srv.db_path), "--json"],
        text=True,
        encoding="utf-8",
        env=cli_env,
    )
    doctor_doc = json.loads(doctor_raw)
    if not isinstance(doctor_doc, dict):
        raise RuntimeError(f"Invalid mcp doctor JSON: {doctor_raw}")

    subprocess.run(
        [str(binary), "mcp", "uninstall", "--client", "claude", "--config", str(claude_cfg)],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=cli_env,
    )
    after_uninstall = json.loads(claude_cfg.read_text(encoding="utf-8"))
    if "weave" in after_uninstall.get("mcpServers", {}):
        raise RuntimeError(f"mcp uninstall failed to remove weave entry: {after_uninstall}")

    print("  OK mcp CLI round-trip (print, install [claude JSON + codex TOML], status, doctor, uninstall)")


def simulate_mcp_stdio_lifecycle(
    binary: Path, srv: LiveServer, project_id: int, token: str
) -> tuple[int, int, bytes]:
    mcp_env = {
        **os.environ,
        "HOME": str(srv.home_dir),
        "WEAVE_RUNTIME_DIR": str(srv.runtime_dir),
        "WEAVE_AGENT_TOKEN": token,
    }
    png_bytes = make_tiny_png(2, 2)
    with StdioMCPClient(binary, mcp_env, allow_images=True) as mcp:
        init = mcp.request(
            "initialize",
            {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": {"name": "verify-local", "version": "1.0.0"},
            },
        )
        if init.get("protocolVersion") not in ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"):
            raise RuntimeError(f"Unexpected negotiated MCP protocolVersion: {init}")
        mcp.notify("notifications/initialized")

        tools = mcp.request("tools/list", {})["tools"]
        static_res = mcp.request("resources/list", {})["resources"]
        tmpl_res = mcp.request("resources/templates/list", {})["resourceTemplates"]
        prompts = mcp.request("prompts/list", {})["prompts"]
        if len(tools) != 22 or len(static_res) != 3 or len(tmpl_res) != 3 or len(prompts) != 4:
            raise RuntimeError(
                f"Unexpected MCP inventory: tools={len(tools)} static_res={len(static_res)} "
                f"tmpl_res={len(tmpl_res)} prompts={len(prompts)}"
            )

        caps = mcp.call_tool("weave_get_capabilities")
        if caps.get("limits", {}).get("sseRingSize") != 4096 or not caps.get("allowWrite") or not caps.get("allowImages"):
            raise RuntimeError(f"Unexpected weave_get_capabilities response: {caps}")

        projects = mcp.call_tool("weave_list_projects")
        if not any(p.get("id") == project_id for p in projects.get("projects", [])):
            raise RuntimeError(f"Approved project {project_id} missing from weave_list_projects: {projects}")

        # Create a 2-task subtree with a blocking dependency via weave_batch_mutate (canonical creation tool)
        batch_req_id = str(uuid.uuid4())
        created = mcp.call_tool(
            "weave_batch_mutate",
            {
                "projectId": project_id,
                "requestId": batch_req_id,
                "createSubtree": {
                    "projectId": project_id,
                    "requestId": batch_req_id,
                    "items": [
                        {
                            "key": "sim_leaf",
                            "title": "Sim Canonical Leaf Task",
                            "notes": "Simulated execution leaf with image attachment",
                            "priority": "high",
                            "tags": ["sim", "ci"],
                            "acceptanceCriteria": [{"id": "c1", "text": "Simulation passes", "done": False}],
                        },
                        {
                            "key": "sim_downstream",
                            "title": "Sim Downstream Blocked Task",
                            "notes": "Waits for sim_leaf completion",
                            "dependsOnKeys": ["sim_leaf"],
                        },
                    ],
                },
            },
        )
        refs = created.get("createdTasks", [])
        if len(refs) != 2:
            raise RuntimeError(f"Expected 2 created tasks from weave_batch_mutate, got: {created}")
        leaf_id = int(refs[0]["id"])
        downstream_id = int(refs[1]["id"])

        # Verify ready_leaves & get_task
        ready = mcp.call_tool("weave_ready_leaves", {"projectId": project_id, "limit": 50})
        if not any(int(item.get("task", item).get("id", 0)) == leaf_id for item in ready.get("leaves", [])):
            raise RuntimeError(f"Created leaf {leaf_id} not returned by weave_ready_leaves: {ready}")
        detail = mcp.call_tool("weave_get_task", {"id": leaf_id})
        leaf_version = int(detail.get("task", detail)["version"])

        # Exercise claim -> voluntary release_lease -> re-claim -> heartbeat -> focus -> attach image -> submit
        probe_session = f"sim-release-{uuid.uuid4().hex[:8]}"
        probe_claim = mcp.call_tool(
            "weave_claim_task",
            {
                "taskId": leaf_id,
                "version": leaf_version,
                "agentName": "verify-local",
                "sessionId": probe_session,
                "ttlSeconds": 300,
                "requestId": str(uuid.uuid4()),
            },
        )
        released = mcp.call_tool(
            "weave_release_lease",
            {
                "taskId": leaf_id,
                "runId": int(probe_claim["run"]["id"]),
                "sessionId": probe_session,
                "reason": "simulation handoff",
                "requestId": str(uuid.uuid4()),
            },
        )
        if not released:
            raise RuntimeError("weave_release_lease returned empty response")

        detail_after_release = mcp.call_tool("weave_get_task", {"id": leaf_id})
        leaf_version = int(detail_after_release.get("task", detail_after_release)["version"])

        # Claim -> Heartbeat -> Log Focus -> Attach Image -> Get Images -> Submit for Review
        session_id = f"sim-session-{uuid.uuid4().hex[:8]}"
        claimed = mcp.call_tool(
            "weave_claim_task",
            {
                "taskId": leaf_id,
                "version": leaf_version,
                "agentName": "verify-local",
                "sessionId": session_id,
                "branch": "sim/full-stack",
                "ttlSeconds": 600,
                "requestId": str(uuid.uuid4()),
            },
        )
        run_id = int(claimed["run"]["id"])

        hb = mcp.call_tool(
            "weave_heartbeat_task",
            {
                "taskId": leaf_id,
                "runId": run_id,
                "sessionId": session_id,
                "ttlSeconds": 900,
                "commitSha": "deadbeef1234",
                "diffSummary": "+42 -3 in simulation",
                "testSummary": "verify-local full-stack PASS",
            },
        )
        if hb.get("run", {}).get("status") != "running":
            raise RuntimeError(f"Unexpected heartbeat result: {hb}")

        # Resource #3: weave://runs/active while lease is running
        active_runs_res = mcp.read_resource_json("weave://runs/active")
        if not any(int(r.get("run", r).get("id", 0)) == run_id for r in active_runs_res.get("runs", [])):
            raise RuntimeError(f"weave://runs/active missing active run {run_id}: {active_runs_res}")

        focus = mcp.call_tool(
            "weave_log_focus",
            {"taskId": leaf_id, "seconds": 300, "requestId": str(uuid.uuid4())},
        )
        if int(focus.get("focusSeconds", 0)) < 300:
            raise RuntimeError(f"Expected focusSeconds >= 300, got: {focus}")
        after_focus_version = int(focus.get("task", focus)["version"])

        attached = mcp.call_tool(
            "weave_attach_image",
            {
                "taskId": leaf_id,
                "name": "sim-proof.png",
                "dataBase64": base64.b64encode(png_bytes).decode("ascii"),
            },
        )
        img_id = int(attached["image"]["id"])
        images = mcp.call_tool("weave_get_task_images", {"taskId": leaf_id, "preview": False, "includeData": True})
        if not any(int(img.get("id", 0)) == img_id for img in images.get("images", [])):
            raise RuntimeError(f"Attached image {img_id} missing from weave_get_task_images: {images}")

        submitted = mcp.call_tool(
            "weave_submit_for_review",
            {
                "taskId": leaf_id,
                "runId": run_id,
                "version": after_focus_version,
                "sessionId": session_id,
                "branch": "sim/full-stack",
                "commitSha": "deadbeef1234",
                "diffSummary": "+42 -3 in simulation",
                "testSummary": "verify-local full-stack PASS",
                "acceptanceCriteria": [{"id": "c1", "text": "Simulation passes", "done": True}],
                "requestId": str(uuid.uuid4()),
            },
        )
        if submitted.get("task", {}).get("status") != "review" or submitted.get("run", {}).get("status") != "review":
            raise RuntimeError(f"Expected review status after submit_for_review, got: {submitted}")

        runs = mcp.call_tool("weave_list_runs", {"projectId": project_id, "status": "review"})
        if not any(int(r.get("run", r).get("id", 0)) == run_id for r in runs.get("runs", [])):
            raise RuntimeError(f"Submitted run {run_id} missing from weave_list_runs: {runs}")

        downstream_detail = mcp.call_tool("weave_get_task", {"id": downstream_id})
        mcp.call_tool(
            "weave_update_task",
            {
                "id": downstream_id,
                "version": int(downstream_detail.get("task", downstream_detail)["version"]),
                "requestId": str(uuid.uuid4()),
                "notes": f"Follow-up referencing #{leaf_id} after simulation review.",
            },
        )
        backlinks = mcp.call_tool("weave_get_backlinks", {"id": leaf_id})
        backlink_entries = (
            backlinks.get("backlinks")
            or backlinks.get("referencingTasks")
            or backlinks.get("dependents")
            or backlinks.get("tasks")
            or []
        )
        if not any(int(b.get("taskId", b.get("id", 0))) == downstream_id for b in backlink_entries):
            raise RuntimeError(f"Downstream task {downstream_id} missing from weave_get_backlinks: {backlinks}")

        # Read remaining 5 MCP Resources (all 6 total verified!)
        contract_res = mcp.read_resource_json("weave://contract")
        if contract_res.get("limits", {}).get("sseRingSize") != 4096:
            raise RuntimeError(f"weave://contract sseRingSize mismatch: {contract_res.get('limits')}")
        projects_res = mcp.read_resource_json("weave://projects")
        if not projects_res.get("projects"):
            raise RuntimeError(f"weave://projects empty: {projects_res}")
        ready_res = mcp.read_resource_json(f"weave://projects/{project_id}/ready-leaves")
        if "leaves" not in ready_res:
            raise RuntimeError(f"weave://projects/{project_id}/ready-leaves invalid: {ready_res}")
        review_res = mcp.read_resource_json(f"weave://projects/{project_id}/review-queue")
        review_items = review_res.get("tasks") or review_res.get("runs") or review_res.get("items") or []
        if not any(
            int(item.get("task", item).get("id", item.get("taskId", item.get("run", {}).get("taskId", 0)))) == leaf_id
            for item in review_items
        ):
            raise RuntimeError(f"weave://projects/{project_id}/review-queue missing leaf {leaf_id}: {review_res}")
        task_res = mcp.read_resource_json(f"weave://tasks/{leaf_id}")
        if int(task_res.get("task", task_res).get("id", 0)) != leaf_id:
            raise RuntimeError(f"weave://tasks/{leaf_id} mismatch: {task_res}")

    print(
        "  OK full Agent Standard v1.0.0 stdio MCP lifecycle "
        "(22 tools, 6/6 resources read, 4/4 prompts, claim->heartbeat->focus->image->submit->runs->backlinks)"
    )
    return leaf_id, img_id, png_bytes


def simulate_backup_restore_roundtrip(srv: LiveServer, leaf_id: int, token: str) -> None:
    prep = http_json(f"{srv.origin}/api/backup", method="POST", headers=srv.ui_headers)
    backup_url = prep.get("url", "")
    if not backup_url.startswith("/api/backup/"):
        raise RuntimeError(f"Unexpected backup prepare response: {prep}")
    _, backup_bytes = http_bytes(f"{srv.origin}{backup_url}?resourceKey={srv.resource_key}")
    if not backup_bytes.startswith(b"SQLite format 3\x00"):
        raise RuntimeError("Exported .parallel backup does not start with SQLite header")
    if token.encode("utf-8") in backup_bytes:
        raise RuntimeError("SECURITY VIOLATION: agent bearer token leaked into .parallel backup")

    # Destructive delete of downstream dependent first, then prerequisite leaf, then empty trash
    ws_before = http_json(f"{srv.origin}/api/workspace", headers=srv.ui_headers)
    downstream_task = next((t for t in ws_before["tasks"] if t.get("title") == "Sim Downstream Blocked Task"), None)
    if downstream_task:
        http_json(
            f"{srv.origin}/api/tasks/{downstream_task['id']}",
            method="DELETE",
            headers=srv.ui_headers,
            body={"version": downstream_task["version"]},
        )
    ws_mid = http_json(f"{srv.origin}/api/workspace", headers=srv.ui_headers)
    target_task = next((t for t in ws_mid["tasks"] if int(t["id"]) == leaf_id), None)
    if not target_task:
        raise RuntimeError(f"Task {leaf_id} not found before destructive delete")
    http_json(
        f"{srv.origin}/api/tasks/{leaf_id}",
        method="DELETE",
        headers=srv.ui_headers,
        body={"version": target_task["version"]},
    )
    http_json(f"{srv.origin}/api/v1/trash", method="DELETE", headers=srv.ui_headers)

    ws_deleted = http_json(f"{srv.origin}/api/workspace", headers=srv.ui_headers)
    if any(t.get("title") == "Sim Canonical Leaf Task" for t in ws_deleted["tasks"]):
        raise RuntimeError("Expected Sim Canonical Leaf Task to be removed after delete + empty trash")

    # Import the .parallel snapshot back and verify both tasks + PNG image are restored
    import_id = str(uuid.uuid4())
    import_headers = {**srv.ui_headers, "Content-Type": "application/octet-stream"}
    status, raw = http_bytes(
        f"{srv.origin}/api/backup/import/{import_id}",
        method="POST",
        headers=import_headers,
        data=backup_bytes,
    )
    if status not in (200, 201):
        raise RuntimeError(f"Backup import failed ({status}): {raw.decode('utf-8', errors='replace')}")

    ws_restored = http_json(f"{srv.origin}/api/workspace", headers=srv.ui_headers)
    restored = next((t for t in ws_restored["tasks"] if t.get("title") == "Sim Canonical Leaf Task"), None)
    restored_down = next((t for t in ws_restored["tasks"] if t.get("title") == "Sim Downstream Blocked Task"), None)
    if (
        not restored
        or not restored_down
        or int(restored.get("imageCount", 0)) < 1
        or not restored.get("coverImageId")
        or int(restored.get("focusSeconds", 0)) != 300
        or restored["id"] not in (restored_down.get("dependsOn") or [])
    ):
        raise RuntimeError(f"Restored backup missing expected fields/image/deps: leaf={restored}, down={restored_down}")
    restored_img_id = restored["coverImageId"]
    _, img_bytes = http_bytes(
        f"{srv.origin}/api/tasks/{restored['id']}/images/{restored_img_id}?resourceKey={srv.resource_key}"
    )
    if not img_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        raise RuntimeError("Restored task image is not valid PNG bytes")

    print("  OK live .parallel backup export -> destructive delete/trash -> import restore (task + PNG intact, zero token leak)")


def simulate_two_device_e2ee_sync(binary: Path, work_dir: Path) -> None:
    shared_dir = work_dir / "shared-e2ee-sync"
    shared_dir.mkdir(parents=True, exist_ok=True)
    passphrase = "SIM_E2EE_PASSPHRASE_" + secrets.token_hex(12)

    dev_a_dir = work_dir / "device-a"
    dev_b_dir = work_dir / "device-b"
    dev_a_dir.mkdir()
    dev_b_dir.mkdir()

    sync_cfg = {
        "enabled": True,
        "provider": "local",
        "localDir": str(shared_dir),
        "encrypted": True,
        "passphrase": passphrase,
    }

    with (
        running_weave_server(binary, dev_a_dir, empty=True) as dev_a,
        running_weave_server(binary, dev_b_dir, empty=True) as dev_b,
    ):
        for label, dev in (("Device A", dev_a), ("Device B", dev_b)):
            res = http_json(f"{dev.origin}/api/v1/sync/config", method="PUT", headers=dev.ui_headers, body=sync_cfg)
            if passphrase in json.dumps(res):
                raise RuntimeError(f"SECURITY VIOLATION: passphrase echoed in PUT /api/v1/sync/config on {label}")
            cfg_file = dev.runtime_dir / "sync-config.json"
            if not cfg_file.is_file() or stat.S_IMODE(cfg_file.stat().st_mode) != 0o600:
                raise RuntimeError(f"Expected 0600 sync-config.json on {label}")

        # Device A creates task Alpha and pushes encrypted ops
        http_json(
            f"{dev_a.origin}/api/v1/capture",
            method="POST",
            headers=dev_a.ui_headers,
            body={"title": "E2EE Synced Task Alpha", "notes": "Confidential sync payload alpha"},
        )
        push_a = http_json(f"{dev_a.origin}/api/v1/sync/now", method="POST", headers=dev_a.ui_headers, body={})
        if not push_a.get("ok") or push_a.get("result", {}).get("pushedOps", 0) < 1:
            raise RuntimeError(f"Device A sync push failed: {push_a}")

        # Verify on-disk sync blobs are actually encrypted (no plaintext title or passphrase)
        blob_files = [p for p in shared_dir.rglob("*") if p.is_file()]
        if not blob_files:
            raise RuntimeError("Shared LocalDir sync folder has no synced blobs after Device A push")
        for blob in blob_files:
            raw = blob.read_bytes()
            if b"Confidential sync payload alpha" in raw or passphrase.encode("utf-8") in raw:
                raise RuntimeError(f"SECURITY VIOLATION: plaintext or passphrase found in E2EE sync file {blob.name}")

        # Device B pulls Alpha, creates Beta, and pushes back
        pull_b = http_json(f"{dev_b.origin}/api/v1/sync/now", method="POST", headers=dev_b.ui_headers, body={})
        if not pull_b.get("ok") or pull_b.get("result", {}).get("pulledOps", 0) < 1:
            raise RuntimeError(f"Device B sync pull failed: {pull_b}")
        ws_b = http_json(f"{dev_b.origin}/api/workspace", headers=dev_b.ui_headers)
        if not any(t.get("title") == "E2EE Synced Task Alpha" for t in ws_b["tasks"]):
            raise RuntimeError(f"Device B missing synced Task Alpha: {ws_b['tasks']}")

        http_json(
            f"{dev_b.origin}/api/v1/capture",
            method="POST",
            headers=dev_b.ui_headers,
            body={"title": "E2EE Synced Task Beta", "notes": "Confidential sync payload beta"},
        )
        push_b = http_json(f"{dev_b.origin}/api/v1/sync/now", method="POST", headers=dev_b.ui_headers, body={})
        if not push_b.get("ok") or push_b.get("result", {}).get("pushedOps", 0) < 1:
            raise RuntimeError(f"Device B sync push failed: {push_b}")

        # Device A pulls Beta -> both devices converge to {Alpha, Beta}
        pull_a = http_json(f"{dev_a.origin}/api/v1/sync/now", method="POST", headers=dev_a.ui_headers, body={})
        if not pull_a.get("ok") or pull_a.get("result", {}).get("pulledOps", 0) < 1:
            raise RuntimeError(f"Device A sync pull failed: {pull_a}")
        titles_a = {t.get("title") for t in http_json(f"{dev_a.origin}/api/workspace", headers=dev_a.ui_headers)["tasks"]}
        titles_b = {t.get("title") for t in http_json(f"{dev_b.origin}/api/workspace", headers=dev_b.ui_headers)["tasks"]}
        expected = {"E2EE Synced Task Alpha", "E2EE Synced Task Beta"}
        if not expected <= titles_a or not expected <= titles_b:
            raise RuntimeError(f"Two-device E2EE sync did not converge: A={titles_a}, B={titles_b}")

    print("  OK two-instance LocalDir + AES-256-GCM E2EE sync convergence (ciphertext verified, clean shutdown)")


def run_simulate_stage(root: Path, binary: Path) -> None:
    pkg = json.loads((root / "package.json").read_text(encoding="utf-8"))
    expected_version = f"Weave {pkg['version']}"
    actual_version = subprocess.check_output([str(binary), "-version"], text=True, encoding="utf-8").strip()
    if actual_version != expected_version:
        raise RuntimeError(f"-version mismatch: got {actual_version!r}, want {expected_version!r}")
    print(f"  OK -version -> {actual_version}")

    schema_raw = subprocess.check_output([str(binary), "mcp", "schema"], text=True, encoding="utf-8")
    schema = json.loads(schema_raw)
    committed = json.loads((root / "contracts" / "agent-contract.json").read_text(encoding="utf-8"))
    for key in ("standardVersion", "schemaVersion", "serverName", "limits", "tools", "resources", "prompts", "clients", "errors"):
        if schema.get(key) != committed.get(key):
            raise RuntimeError(f"mcp schema drifted from contracts/agent-contract.json on key {key!r}")
    if schema["limits"]["sseRingSize"] != 4096:
        raise RuntimeError(f"Expected sseRingSize=4096, got {schema['limits']['sseRingSize']}")
    print("  OK mcp schema matches contracts/agent-contract.json (4096 SSE ring, 22 tools, 6 resources, 4 prompts)")

    with tempfile.TemporaryDirectory(prefix="weave-sim-") as tmp:
        tmp_dir = Path(tmp)
        primary_dir = tmp_dir / "primary"
        primary_dir.mkdir()
        with running_weave_server(binary, primary_dir, demo=True) as srv:
            health = http_json(f"{srv.origin}/api/health")
            if not health.get("ok"):
                raise RuntimeError(f"/api/health failed: {health}")
            print(f"  OK live loopback /api/health at {srv.origin}")

            runtime_file = srv.runtime_dir / "runtime.json"
            if not runtime_file.is_file():
                raise RuntimeError(f"Expected runtime.json at {runtime_file}")
            if stat.S_IMODE(srv.runtime_dir.stat().st_mode) != 0o700:
                raise RuntimeError(f"Expected runtime dir mode 0700, got {oct(stat.S_IMODE(srv.runtime_dir.stat().st_mode))}")
            if stat.S_IMODE(runtime_file.stat().st_mode) != 0o600:
                raise RuntimeError(f"Expected runtime.json mode 0600, got {oct(stat.S_IMODE(runtime_file.stat().st_mode))}")

            workspace = http_json(f"{srv.origin}/api/workspace", headers=srv.ui_headers)
            project_id = int(workspace["projects"][0]["id"])
            grant = http_json(
                f"{srv.origin}/api/agent/v1/access",
                method="PUT",
                headers=srv.ui_headers,
                body={
                    "enabled": True,
                    "projectId": project_id,
                    "projectIds": [project_id],
                    "allowWrite": True,
                    "allowImages": True,
                    "remember": True,
                },
            )
            token = grant.get("token") or grant.get("access", {}).get("token")
            if not token:
                raise RuntimeError(f"Agent grant did not return a bearer token: {grant}")
            grant_file = srv.runtime_dir / "agent-grant.json"
            if not grant_file.is_file() or stat.S_IMODE(grant_file.stat().st_mode) != 0o600:
                raise RuntimeError(f"Expected 0600 agent-grant.json at {grant_file}")
            if token.encode("utf-8") in srv.db_path.read_bytes():
                raise RuntimeError("SECURITY VIOLATION: agent token leaked into workspace.db")

            simulate_mcp_cli_roundtrip(binary, srv, project_id, token)
            leaf_id, _img_id, _png = simulate_mcp_stdio_lifecycle(binary, srv, project_id, token)
            simulate_backup_restore_roundtrip(srv, leaf_id, token)

        sync_dir = tmp_dir / "sync-sim"
        sync_dir.mkdir()
        simulate_two_device_e2ee_sync(binary, sync_dir)

    print("  OK all simulated servers exited cleanly on SIGTERM (exit 0)")


def run_e2e_stage(root: Path, binary: Path, *, full: bool) -> None:
    specs = E2E_FULL_SPECS if full else E2E_SMOKE_SPECS
    env = {
        **os.environ,
        "PARALLEL_BIN": str(binary),
        "PARALLEL_CAPTURE_ONLY": "1",
    }
    run_step(
        f"playwright ({'full' if full else 'smoke'}, {len(specs)} specs)",
        ["npx", "playwright", "test", *specs, "--workers=1", "--retries=0"],
        cwd=root,
        env=env,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Cross-platform local verification runner for Weave.")
    parser.add_argument(
        "--stage",
        action="append",
        choices=ALL_STAGES,
        help="Run only specified stage(s); repeatable (default: all stages)",
    )
    parser.add_argument("--skip", action="append", choices=ALL_STAGES, default=[], help="Skip specified stage(s)")
    parser.add_argument("--quick", action="store_true", help="Faster local run (skip redundant Go default tag, smoke E2E)")
    parser.add_argument("--full-e2e", action="store_true", help="Run full functional Playwright spec set in e2e stage")
    parser.add_argument("--binary", type=Path, default=None, help="Reuse an already built .parallel binary")
    parser.add_argument("--json", action="store_true", help="Emit JSON summary report")
    args = parser.parse_args(argv)

    selected = list(dict.fromkeys(args.stage or ALL_STAGES))
    selected = [s for s in selected if s not in set(args.skip)]

    results: list[dict[str, object]] = []
    built_tmp: tempfile.TemporaryDirectory[str] | None = None
    binary = args.binary.resolve() if args.binary else None
    overall_ok = True

    try:
        for stage in selected:
            started = time.monotonic()
            print(f"\n=== Stage: {stage} ===", flush=True)
            try:
                if stage == "static":
                    run_static_stage(ROOT)
                elif stage == "go":
                    run_go_stage(ROOT, quick=args.quick)
                elif stage == "frontend":
                    run_frontend_stage(ROOT)
                elif stage == "python":
                    run_python_stage(ROOT)
                elif stage in ("simulate", "e2e"):
                    if binary is None:
                        built_tmp = tempfile.TemporaryDirectory(prefix="weave-bin-")
                        binary = build_sim_binary(ROOT, Path(built_tmp.name) / ".parallel")
                    if stage == "simulate":
                        run_simulate_stage(ROOT, binary)
                    else:
                        run_e2e_stage(ROOT, binary, full=args.full_e2e)
                elapsed = round(time.monotonic() - started, 2)
                results.append({"stage": stage, "status": "passed", "seconds": elapsed})
                print(f"PASS {stage} ({elapsed:.2f}s)", flush=True)
            except Exception as exc:
                elapsed = round(time.monotonic() - started, 2)
                results.append({"stage": stage, "status": "failed", "seconds": elapsed, "error": str(exc)})
                print(f"FAIL {stage} ({elapsed:.2f}s): {exc}", file=sys.stderr, flush=True)
                overall_ok = False
                break
    finally:
        if built_tmp is not None:
            built_tmp.cleanup()

    if args.json:
        print(json.dumps({"ok": overall_ok, "stages": results}, indent=2))
    else:
        print("\n=== Verification Summary ===")
        for item in results:
            print(f"  {item['stage']:10s}  {str(item['status']).upper():6s}  {item['seconds']:.2f}s")
    return 0 if overall_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
