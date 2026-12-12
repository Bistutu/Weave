"""Run one bounded Mac workload and record its cleanup."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import tempfile
import time

from mac_test_apps import unregister_test_bundles


class QAStop(RuntimeError):
    """A verification phase cannot start or needs to stop."""


def write_json(path, data):
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


@contextmanager
def mac_lock():
    shared = os.environ.get("PARALLEL_MAC_LOCK")
    if shared:
        path = Path(shared).expanduser().absolute()
    else:
        directory = Path("/private/tmp") / f"parallel-qa-lock-{os.getuid()}"
        directory.mkdir(mode=0o700, exist_ok=True)
        details = directory.lstat()
        if not stat.S_ISDIR(details.st_mode) or details.st_uid != os.getuid() or details.st_mode & 0o077:
            raise QAStop("Mac 验收锁目录必须由当前用户独占。")
        path = directory / "run.lock"
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        details = os.fstat(fd)
        if not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid() or details.st_mode & 0o022:
            raise QAStop("无法确认 Mac 验收锁文件的归属。")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise QAStop("另一个 Mac 验收正在使用同一个工作锁。") from error
        yield
    finally:
        os.close(fd)


@dataclass(frozen=True)
class Process:
    pid: int
    parent: int
    group: int
    uid: int
    started: str
    command: str

    @property
    def name(self):
        return self.command.split(maxsplit=1)[0].rsplit("/", 1)[-1]

    @property
    def identity(self):
        return self.uid, self.started


def probe(*command):
    try:
        return subprocess.check_output(command, env=dict(os.environ, LC_ALL="C"),
                                       text=True, errors="replace", stderr=subprocess.DEVNULL, timeout=3)
    except (OSError, subprocess.SubprocessError) as error:
        raise QAStop("无法读取 Mac 资源状态 " + Path(command[0]).name) from error


def memory_pressure():
    sample = probe("/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level").strip()
    if sample not in {"1", "2", "4"}:
        raise QAStop("无法判断 Mac 内存压力。")
    return int(sample)


def parse_processes(output):
    rows = {}
    for line in output.splitlines():
        fields = line.split(maxsplit=10)
        if len(fields) != 11 or not all(field.isdecimal() for field in fields[:4]):
            raise QAStop("无法校验 Mac 进程身份。")
        if fields[4].startswith("Z"):
            continue
        pid, parent, group, uid = map(int, fields[:4])
        rows[pid] = Process(pid, parent, group, uid, " ".join(fields[5:10]), fields[10])
    if not rows:
        raise QAStop("Mac 进程列表为空。")
    return rows


def read_processes():
    return parse_processes(probe("/bin/ps", "-axww", "-o", "pid=,ppid=,pgid=,uid=,state=,lstart=,command="))


HEAVY = {
    "cc", "clang", "clang++", "compile", "ld", "swiftc", "swift-driver", "swift-frontend", "xcodebuild",
    "zig", "esbuild", "ffmpeg", "chrome-headless-shell", "headless_shell", "prl_vm_app", "qemu-system-aarch64",
}
BUILD_COMMAND = re.compile(r"\b(go (build|test|vet)|npm (run )?(build|test)|"
                           r"(?:pnpm|yarn) (?:run )?(build|test)|vite build|build-frontend\.mjs|vitest|"
                           r"playwright (test|run)|vue-tsc|remotion render)\b")


def competing(rows, owned=()):
    exempt = set(owned) | {os.getpid(), os.getppid()}
    return [
        {"pid": row.pid, "program": row.name}
        for row in rows.values()
        if row.pid not in exempt and (
            row.name in HEAVY or "ParallelVerification.app/" in row.command
            or (row.name.startswith("python") and any(script in row.command for script in (
                "package-macos-apps.py", "package-portable.py", "verify-desktop.py",
            )))
            or (row.name in {"node", "npm", "npx", "pnpm", "go", "sh", "bash"}
                and BUILD_COMMAND.search(row.command))
        )
    ]


class Workload:
    def __init__(self, group, directory, uid=None):
        self.group = group
        self.token = "/" + directory.name + "/"
        self.uid = os.getuid() if uid is None else uid
        self.known = {}
        self.seen = {}
        self.group_released = False

    def observe(self, rows):
        owned = {}
        for pid, row in rows.items():
            if row.uid != self.uid:
                continue
            if (self.known.get(pid) == row.identity or self.token in row.command
                    or (not self.group_released and row.group == self.group)):
                owned[pid] = row
        self.group_released |= not any(row.group == self.group for row in owned.values())
        children = {}
        for row in rows.values():
            if row.uid == self.uid:
                children.setdefault(row.parent, []).append(row)
        pending = list(owned)
        while pending:
            for child in children.get(pending.pop(), ()):
                if child.pid not in owned:
                    owned[child.pid] = child
                    pending.append(child.pid)
        self.known = {row.pid: row.identity for row in owned.values()}
        for row in owned.values():
            self.seen[(row.pid, row.started)] = {"pid": row.pid, "group": row.group,
                                                "started": row.started, "program": row.name}
        return owned


class MacGuard:
    def __init__(self):
        self.requested = None

    def stop(self, signum, _):
        self.requested = signal.Signals(signum).name

    def read_host(self, rows, owned=()):
        return {"pressure": memory_pressure(), "competing": competing(rows, owned)}

    def wait_for_idle(self, timeout=120):
        until = time.monotonic() + timeout
        while True:
            if self.requested:
                raise QAStop(self.requested)
            host = self.read_host(read_processes())
            if host["pressure"] == 1 and not host["competing"]:
                return host
            if time.monotonic() >= until:
                raise QAStop(f"Mac 资源仍在使用 {host}")
            time.sleep(1)

    def run(self, command, *, cwd, evidence, name, limit, env=None):
        log = evidence / (name + ".log")
        receipt = evidence / (name + "-lifecycle.json")
        started = time.monotonic()
        record = {"phase": name, "timeoutSeconds": limit, "state": "checking", "exitCode": None}
        child, directory, workload = None, None, None
        stop_reason = None
        log.touch()
        try:
            record["startHost"] = self.wait_for_idle()
            directory = Path(tempfile.mkdtemp(prefix="parallel-qa-")).resolve()
            variables = dict(os.environ, **(env or {}))
            variables.update(TMPDIR=str(directory), GOMAXPROCS="1", RAYON_NUM_THREADS="1",
                             PYTHONDONTWRITEBYTECODE="1")
            with log.open("wb") as output:
                child = subprocess.Popen(["/usr/bin/nice", "-n", "10", *command],
                                         cwd=cwd, env=variables, stdout=output, stderr=subprocess.STDOUT,
                                         stdin=subprocess.DEVNULL, start_new_session=True)
                workload = Workload(child.pid, directory)
                record.update(state="running", processGroup=child.pid, temporaryDirectory=str(directory))
                write_json(receipt, record)
                deadline = time.monotonic() + limit
                while child.poll() is None:
                    rows = read_processes()
                    host = self.read_host(rows, workload.observe(rows))
                    if self.requested:
                        raise QAStop(self.requested)
                    if host["pressure"] != 1 or host["competing"]:
                        raise QAStop(f"验收期间 Mac 资源状态变化 {host}")
                    if time.monotonic() >= deadline:
                        raise QAStop(f"{name} 超过 {limit} 秒")
                    try:
                        child.wait(timeout=min(1, max(0.01, deadline - time.monotonic())))
                    except subprocess.TimeoutExpired:
                        pass
        except (QAStop, OSError) as error:
            stop_reason = str(error)
        finally:
            remaining = None
            if child and workload:
                try:
                    remaining, forced = self.reap(child, workload, interrupted=bool(stop_reason))
                    if forced and not stop_reason:
                        stop_reason = "阶段退出后仍有子进程。已关闭能确认归属的进程。"
                except (QAStop, OSError) as error:
                    stop_reason = f"{stop_reason or name}。清理校验失败 {error}"
                    # The group belongs to the child while its leader is still alive.
                    for signum, grace in ((signal.SIGTERM, 6), (signal.SIGKILL, 3)):
                        if child.poll() is not None:
                            break
                        try:
                            os.killpg(child.pid, signum)
                            child.wait(timeout=grace)
                        except ProcessLookupError:
                            pass
                        except subprocess.TimeoutExpired:
                            continue
                        except OSError as termination_error:
                            stop_reason += f"。无法关闭进程组 {termination_error}"
                            break
                record["exitCode"] = child.poll()
                if not stop_reason and record["exitCode"] in (-signal.SIGINT, -signal.SIGTERM, -signal.SIGKILL):
                    signum = signal.Signals(-record["exitCode"])
                    stop_reason = self.requested or f"{name} 收到 {signum.name} 后中断。"
                record["observedProcesses"] = list(workload.seen.values())
            else:
                remaining = []
            if directory and remaining == []:
                try:
                    cleanup = unregister_test_bundles(directory.glob("parallel-desktop-test-*"))
                    if cleanup["bundles"]:
                        record["nativeAppCleanup"] = cleanup
                    if cleanup["remaining"]:
                        stop_reason = f"{stop_reason or name}。仍有临时 App 注册 {cleanup['remaining']}"
                except (OSError, subprocess.SubprocessError) as error:
                    stop_reason = f"{stop_reason or name}。无法核对临时 App 注册 {error}"
                try:
                    shutil.rmtree(directory)
                except OSError as error:
                    stop_reason = f"{stop_reason or name}。无法移除临时目录 {error}"
            record.update(state="interrupted" if stop_reason else "finished",
                          remaining=remaining, temporaryDirectoryRemoved=not directory or not directory.exists(),
                          reason=stop_reason, elapsedSeconds=round(time.monotonic() - started, 2))
            write_json(receipt, record)
        return record

    @staticmethod
    def reap(child, workload, *, interrupted):
        def wait_until_gone(seconds):
            until = time.monotonic() + seconds
            while True:
                child.poll()
                owned = workload.observe(read_processes())
                if not owned or time.monotonic() >= until:
                    return owned
                time.sleep(0.15)

        owned = wait_until_gone(0 if interrupted else 1.5)
        forced = bool(owned)
        for signum, grace in ((signal.SIGTERM, 6), (signal.SIGKILL, 3)):
            if not owned:
                break
            current = workload.observe(read_processes())
            for pid in current:
                try:
                    os.kill(pid, signum)
                except ProcessLookupError:
                    pass
            owned = wait_until_gone(grace)
        if owned:
            raise QAStop(f"仍在运行的验收 PID {sorted(owned)}")
        return [], forced
