#!/usr/bin/env python3
"""Prepare, validate, and optionally commit/tag a Weave release atomically.

Usage examples:
  python3 tools/prepare-release.py --bump patch --dry-run
  python3 tools/prepare-release.py --bump minor --commit --create-tag
  python3 tools/prepare-release.py --bump explicit --version 1.1.0 --prerelease-suffix rc.1
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
SEMVER_RE = re.compile(r"^([0-9]+)\.([0-9]+)\.([0-9]+)$")
BUILD_RE = re.compile(r"^[1-9][0-9]*$")
PRERELEASE_SUFFIX_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z.-]*$")
TAG_RE = re.compile(r"^v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$")
PRERELEASE_MARKERS = ("-alpha", "-beta", "-rc", "-preview")


def parse_semver(value: str) -> tuple[int, int, int]:
    match = SEMVER_RE.fullmatch(value.strip())
    if not match:
        raise ValueError(f"Invalid semantic version {value!r}; expected major.minor.patch")
    return int(match.group(1)), int(match.group(2)), int(match.group(3))


def parse_build(value: str) -> int:
    if not BUILD_RE.fullmatch(str(value).strip()):
        raise ValueError(f"Invalid positive integer macosBuildVersion: {value!r}")
    return int(str(value).strip())


def compute_next_version(current: str, bump: str, explicit_version: str = "") -> str:
    major, minor, patch = parse_semver(current)
    if bump == "patch":
        return f"{major}.{minor}.{patch + 1}"
    if bump == "minor":
        return f"{major}.{minor + 1}.0"
    if bump == "major":
        return f"{major + 1}.0.0"
    if bump == "explicit":
        if not explicit_version:
            raise ValueError("--version is required when --bump explicit is used")
        parse_semver(explicit_version)
        return explicit_version.strip()
    raise ValueError(f"Unsupported bump type: {bump!r}")


def is_prerelease_tag(tag: str) -> bool:
    lower = tag.lower()
    return any(marker in lower for marker in PRERELEASE_MARKERS)


def compute_plan(
    root: Path,
    *,
    bump: str = "patch",
    explicit_version: str = "",
    explicit_build: int | None = None,
    prerelease: bool = False,
    prerelease_suffix: str = "",
    explicit_tag: str = "",
) -> dict[str, object]:
    pkg_path = root / "package.json"
    meta = json.loads(pkg_path.read_text(encoding="utf-8"))
    current_version = str(meta["version"])
    current_build = parse_build(str(meta["macosBuildVersion"]))
    parse_semver(current_version)

    next_version = compute_next_version(current_version, bump, explicit_version)
    next_build = current_build + 1 if explicit_build is None else explicit_build
    if next_build < 1:
        raise ValueError(f"Build number must be positive, got {next_build}")
    if explicit_build is not None and next_build <= current_build and next_version == current_version:
        raise ValueError(
            f"Explicit build {next_build} must be greater than current build {current_build} when version is unchanged"
        )

    suffix = prerelease_suffix.strip().lstrip("-")
    if prerelease and not suffix and not explicit_tag:
        suffix = "rc.1"
    if suffix and not PRERELEASE_SUFFIX_RE.fullmatch(suffix):
        raise ValueError(f"Invalid prerelease suffix {prerelease_suffix!r}")

    if explicit_tag:
        tag = explicit_tag.strip()
        if not TAG_RE.fullmatch(tag):
            raise ValueError(f"Invalid release tag {tag!r}")
        if not (tag == f"v{next_version}" or tag.startswith(f"v{next_version}-")):
            raise ValueError(f"Explicit tag {tag!r} does not match target version {next_version!r}")
    elif suffix:
        tag = f"v{next_version}-{suffix}"
    else:
        tag = f"v{next_version}"

    effective_prerelease = bool(prerelease or is_prerelease_tag(tag))
    return {
        "currentVersion": current_version,
        "currentBuild": str(current_build),
        "version": next_version,
        "build": str(next_build),
        "releaseId": f"{next_version}-{next_build}",
        "tag": tag,
        "prerelease": effective_prerelease,
    }


def write_text_atomic(path: Path, content: str) -> None:
    mode = path.stat().st_mode & 0o777 if path.exists() else 0o644
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=path.parent, prefix=f".{path.name}.", delete=False
    ) as tmp:
        tmp.write(content)
        tmp_path = Path(tmp.name)
    try:
        tmp_path.chmod(mode)
        os.replace(tmp_path, path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def update_package_json(pkg_path: Path, version: str, build: str) -> bool:
    original = pkg_path.read_text(encoding="utf-8")
    updated = re.sub(
        r'("version"\s*:\s*")[^"]+(")',
        rf"\g<1>{version}\g<2>",
        original,
        count=1,
    )
    updated = re.sub(
        r'("macosBuildVersion"\s*:\s*")[^"]+(")',
        rf"\g<1>{build}\g<2>",
        updated,
        count=1,
    )
    parsed = json.loads(updated)
    if parsed.get("version") != version or parsed.get("macosBuildVersion") != build:
        raise ValueError("Failed to update version and macosBuildVersion cleanly in package.json")
    if updated == original:
        return False
    write_text_atomic(pkg_path, updated)
    return True


def sync_contract_manifest(root: Path, version: str) -> bool:
    contract_path = root / "contracts" / "agent-contract.json"
    if not contract_path.is_file():
        return False
    original = contract_path.read_text(encoding="utf-8")

    # Prefer live `go run . mcp schema` when web/dist exists so the manifest reflects the full binary contract.
    web_index = root / "web" / "dist" / "index.html"
    if web_index.is_file():
        try:
            rendered = subprocess.check_output(
                ["go", "run", ".", "mcp", "schema"],
                cwd=root,
                text=True,
                encoding="utf-8",
            )
            parsed = json.loads(rendered)
            if parsed.get("appVersion") == version:
                if rendered != original:
                    write_text_atomic(contract_path, rendered)
                    return True
                return False
        except (OSError, subprocess.SubprocessError, ValueError):
            pass

    parsed = json.loads(original)
    if parsed.get("appVersion") == version:
        return False
    updated = re.sub(
        r'("appVersion"\s*:\s*")[^"]*(")',
        rf"\g<1>{version}\g<2>",
        original,
        count=1,
    )
    if json.loads(updated).get("appVersion") != version:
        parsed["appVersion"] = version
        updated = json.dumps(parsed, indent=2, ensure_ascii=False) + "\n"
    write_text_atomic(contract_path, updated)
    return True


def run_command(cmd: list[str], cwd: Path) -> None:
    subprocess.run(cmd, cwd=cwd, check=True)


def ensure_git_ready(root: Path, tag: str, *, allow_dirty: bool) -> None:
    if not allow_dirty:
        status = subprocess.check_output(
            ["git", "status", "--porcelain"], cwd=root, text=True, encoding="utf-8"
        ).strip()
        if status:
            raise ValueError(f"Working tree is not clean; commit or stash changes first:\n{status}")
    existing = subprocess.check_output(
        ["git", "tag", "--list", tag], cwd=root, text=True, encoding="utf-8"
    ).strip()
    if existing == tag:
        raise ValueError(f"Git tag {tag!r} already exists locally")


def run_validation_checks(root: Path) -> None:
    checks = [
        ["node", "tools/check-site.mjs", "--require-pages-files"],
        [sys.executable, "-B", "-m", "py_compile", *sorted(str(p) for p in (root / "tools").glob("*.py"))],
        ["go", "test", "-count=1", "./internal/agentcontract/...", "./internal/agent/..."],
    ]
    for cmd in checks:
        run_command(cmd, cwd=root)


def write_github_outputs(path: Path, plan: dict[str, object]) -> None:
    lines = [
        f"current_version={plan['currentVersion']}\n",
        f"current_build={plan['currentBuild']}\n",
        f"version={plan['version']}\n",
        f"build={plan['build']}\n",
        f"release_id={plan['releaseId']}\n",
        f"tag={plan['tag']}\n",
        f"prerelease={'true' if plan['prerelease'] else 'false'}\n",
    ]
    with path.open("a", encoding="utf-8") as fh:
        fh.writelines(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Prepare and validate a Weave release bump.")
    parser.add_argument("--root", type=Path, default=ROOT, help="Repository root directory")
    parser.add_argument("--bump", choices=("patch", "minor", "major", "explicit"), default="patch")
    parser.add_argument("--version", default="", help="Explicit semver version (when --bump explicit)")
    parser.add_argument("--build", type=int, default=None, help="Explicit positive integer macosBuildVersion")
    parser.add_argument("--prerelease", action="store_true", help="Mark as pre-release (defaults suffix to rc.1)")
    parser.add_argument("--prerelease-suffix", default="", help="Optional prerelease suffix, e.g. rc.1 or beta.2")
    parser.add_argument("--tag", default="", help="Optional explicit tag override (must match target version)")
    parser.add_argument("--dry-run", action="store_true", help="Compute and validate plan without modifying files")
    parser.add_argument("--skip-checks", action="store_true", help="Skip site/python/contract validation checks")
    parser.add_argument("--allow-dirty", action="store_true", help="Allow running with uncommitted local changes")
    parser.add_argument("--commit", action="store_true", help="Commit release metadata updates")
    parser.add_argument("--create-tag", action="store_true", help="Create annotated git tag vX.Y.Z")
    parser.add_argument("--push", action="store_true", help="Push commit and/or tag to origin")
    parser.add_argument("--remote", default="origin", help="Git remote name for --push (default: origin)")
    parser.add_argument("--json", action="store_true", help="Emit JSON summary")
    parser.add_argument("--github-output", type=Path, default=None, help="Append key=value lines to GITHUB_OUTPUT")
    args = parser.parse_args(argv)

    root = args.root.resolve()
    plan = compute_plan(
        root,
        bump=args.bump,
        explicit_version=args.version,
        explicit_build=args.build,
        prerelease=args.prerelease,
        prerelease_suffix=args.prerelease_suffix,
        explicit_tag=args.tag,
    )

    if args.commit or args.create_tag or args.push:
        ensure_git_ready(root, str(plan["tag"]), allow_dirty=args.allow_dirty)

    changed_files: list[str] = []
    if not args.dry_run:
        if update_package_json(root / "package.json", str(plan["version"]), str(plan["build"])):
            changed_files.append("package.json")
        if sync_contract_manifest(root, str(plan["version"])):
            changed_files.append("contracts/agent-contract.json")
        if not args.skip_checks:
            run_validation_checks(root)
        if args.commit and changed_files:
            run_command(["git", "add", "--", *changed_files], cwd=root)
            run_command(
                ["git", "commit", "-m", f"chore(release): prepare {plan['tag']} (build {plan['build']})"],
                cwd=root,
            )
        if args.create_tag:
            run_command(
                ["git", "tag", "-a", str(plan["tag"]), "-m", f"Weave {plan['tag']} (build {plan['build']})"],
                cwd=root,
            )
        if args.push:
            if args.commit:
                run_command(["git", "push", args.remote, "HEAD"], cwd=root)
            if args.create_tag:
                run_command(["git", "push", args.remote, str(plan["tag"])], cwd=root)

    plan["dryRun"] = bool(args.dry_run)
    plan["changedFiles"] = changed_files

    if args.github_output is not None:
        write_github_outputs(args.github_output, plan)

    if args.json:
        print(json.dumps(plan, indent=2))
    else:
        mode = "DRY RUN" if args.dry_run else "PREPARED"
        print(
            f"[{mode}] Weave {plan['currentVersion']} (build {plan['currentBuild']}) -> "
            f"{plan['version']} (build {plan['build']}), tag={plan['tag']}, prerelease={plan['prerelease']}"
        )
        if changed_files:
            print("Updated files: " + ", ".join(changed_files))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
        print(f"prepare-release error: {exc}", file=sys.stderr)
        raise SystemExit(1) from None
