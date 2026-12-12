from pathlib import Path
import subprocess


def read_output(*command, cwd):
    return subprocess.check_output(command, cwd=cwd, text=True, encoding="utf-8").strip()


def linked_modules(go, directory, binary):
    lines = read_output(go, "version", "-m", binary, cwd=directory).splitlines()
    if not lines or ": " not in lines[0]:
        raise ValueError(f"No Go build information in {binary}")
    version = lines[0].rsplit(": ", 1)[-1]
    modules = []
    for line in lines[1:]:
        fields = line.split("\t")
        if len(fields) >= 4 and fields[1] == "dep":
            modules.append((fields[2], fields[3]))
    return version, modules


def go_notice_files(go, directory, binaries, bundled_notices=None):
    goroot = Path(read_output(go, "env", "GOROOT", cwd=directory))
    go_license = goroot / "LICENSE"
    if not go_license.is_file() and goroot.name == "libexec":
        go_license = goroot.parent / "LICENSE"
    bundled_notices = bundled_notices or {}
    files = {}
    for binary in binaries:
        version, modules = linked_modules(go, directory, binary)
        files[f"Go {version}"] = go_license
        for module, dependency_version in modules:
            label = f"{module} {dependency_version}"
            if label in files:
                continue
            path = read_output(go, "list", "-m", "-f", "{{.Dir}}", module, cwd=directory)
            if not path:
                raise ValueError(f"No local module directory for {label}")
            source = Path(path)
            for filename in ("LICENSE", "LICENSE.txt", "LICENSE.md", "COPYING"):
                if (source / filename).is_file():
                    files[label] = source / filename
                    break
            else:
                raise ValueError(f"No license file found for {label}")
            for filename in ("NOTICE", "NOTICE.txt", "PATENTS"):
                if (source / filename).is_file():
                    files[f"{label} {filename}"] = source / filename
            for title, relative_path in bundled_notices.get(module, {}).items():
                files[title] = source / relative_path
    return files


def render_notices(files):
    return "\n\n".join(name + "\n\n" + path.read_text(encoding="utf-8").strip()
                       for name, path in files.items()) + "\n"
