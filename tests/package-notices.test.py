from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from package_notices import go_notice_files, linked_modules, render_notices


class PackageNotices(unittest.TestCase):
    def test_collects_linked_modules_from_both_mac_architectures(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            go = root / "go"
            (go / "libexec").mkdir(parents=True)
            (go / "LICENSE").write_text("Go license\n", encoding="utf-8")
            sdk = root / "mcp"
            sdk.mkdir()
            (sdk / "LICENSE").write_text("MCP license\n", encoding="utf-8")
            (sdk / "NOTICE").write_text("MCP notice\n", encoding="utf-8")
            image = root / "image"
            image.mkdir()
            (image / "COPYING").write_text("Image license\n", encoding="utf-8")
            bundled = sdk / "vendor"
            bundled.mkdir()
            (bundled / "LICENSE").write_text("Bundled library license\n", encoding="utf-8")
            arm, intel = root / "parallel-arm64", root / "parallel-amd64"
            calls = {
                ("go", "env", "GOROOT"): str(go / "libexec"),
                ("go", "version", "-m", arm): self.build_info(arm, ("example.org/mcp", "v1.0.0")),
                ("go", "version", "-m", intel): self.build_info(
                    intel, ("example.org/mcp", "v1.0.0"), ("example.org/image", "v2.0.0")),
                ("go", "list", "-m", "-f", "{{.Dir}}", "example.org/mcp"): str(sdk),
                ("go", "list", "-m", "-f", "{{.Dir}}", "example.org/image"): str(image),
            }
            with patch("package_notices.read_output", side_effect=lambda *args, cwd: calls[args]) as output:
                files = go_notice_files("go", root, (arm, intel), {"example.org/mcp": {
                    "Bundled library": "vendor/LICENSE",
                }})
            output.assert_any_call("go", "version", "-m", arm, cwd=root)
            output.assert_any_call("go", "version", "-m", intel, cwd=root)
            self.assertEqual(output.call_count, 5)
            self.assertEqual(render_notices(files), "\n\n".join((
                "Go go1.23.5\n\nGo license",
                "example.org/mcp v1.0.0\n\nMCP license",
                "example.org/mcp v1.0.0 NOTICE\n\nMCP notice",
                "Bundled library\n\nBundled library license",
                "example.org/image v2.0.0\n\nImage license",
            )) + "\n")

    def test_reports_missing_build_information(self):
        with patch("package_notices.read_output", return_value=""):
            with self.assertRaisesRegex(ValueError, "No Go build information"):
                linked_modules("go", ROOT, Path("parallel"))

    def test_rejects_missing_license_and_missing_module_directory(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            binary = root / "parallel-arm64"
            build = self.build_info(binary, ("example.org/mcp", "v1.0.0"))
            for directory, message in ((str(root), "No license file"), ("", "No local module directory")):
                with self.subTest(directory=directory):
                    with patch("package_notices.read_output", side_effect=(str(root), build, directory)):
                        with self.assertRaisesRegex(ValueError, f"{message}.*example.org/mcp v1.0.0"):
                            go_notice_files("go", root, (binary,))

    @staticmethod
    def build_info(binary, *modules):
        return "\n".join([
            f"{binary}: go1.23.5",
            "\tpath\tparallel",
            *[f"\tdep\t{name}\t{version}\th1:check" for name, version in modules],
            "\tbuild\tGOOS=darwin",
        ])


if __name__ == "__main__":
    unittest.main(verbosity=2)
