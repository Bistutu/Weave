"""Reuse the frontend embedded in a previously verified workspace service."""

from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parents[1]


def check_assets(binary, assets, label):
    for name, contents in assets.items():
        if contents not in binary:
            raise ValueError(f"{label} 中的 {name} 与已验收的前端不一致")


def load_assets(verified_core, root=ROOT):
    dist = root / "web" / "dist"
    assets = {}
    for file in sorted(dist.rglob("*")):
        relative = file.relative_to(dist)
        if file.is_file() and not any(part.startswith((".", "_")) for part in relative.parts):
            assets[relative.as_posix()] = file.read_bytes()
    if not assets.get("index.html") or not any(contents and name.endswith(".js") for name, contents in assets.items()):
        raise ValueError("web/dist 缺少应用入口或 JavaScript 产物")
    binary = verified_core.read_bytes()
    if (root / "package.json").read_bytes() not in binary:
        raise ValueError(f"{verified_core.name} 的版本元数据与当前 package.json 不符")
    check_assets(binary, assets, verified_core.name)
    return assets


if __name__ == "__main__":
    try:
        if len(sys.argv) != 2:
            raise ValueError("用法 python3 tools/verified_frontend.py /path/to/verified/parallel")
        verified = load_assets(Path(sys.argv[1]))
    except (OSError, ValueError) as error:
        raise SystemExit(str(error)) from None
    print(f"已核对 {len(verified)} 个前端文件，复用验收产物。")
