"""Keep the API image's lazy imports backed by files copied into the image."""

from __future__ import annotations

import ast
import os
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

import pytest


REPO_ROOT = Path(__file__).resolve().parents[3]
API_ROOT = REPO_ROOT / "apps" / "api"
DOCKERFILE = API_ROOT / "Dockerfile"


def _copy_docker_sources(
    dockerfile_text: str,
    image_root: Path,
    *,
    repo_root: Path = REPO_ROOT,
) -> None:
    """Materialize the Dockerfile COPY instructions under a simulated /app."""
    for raw_line in dockerfile_text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or not line.startswith("COPY "):
            continue
        parts = shlex.split(line)
        if len(parts) != 3 or parts[1] in {"requirements.txt", "apps/api/requirements.txt"}:
            continue

        source = repo_root / parts[1].removesuffix("/")
        target = parts[2].removesuffix("/")
        target_path = image_root / target.removeprefix("/app/").removeprefix("/app")
        if target in {".", "./", "/app", "/app/"}:
            target_path = image_root
        if source.is_dir():
            shutil.copytree(source, target_path, dirs_exist_ok=True)
        else:
            if target_path == image_root:
                target_path = image_root / source.name
            target_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target_path)


def _local_import_roots(api_root: Path) -> set[str]:
    return {
        path.name for path in api_root.iterdir()
        if path.is_dir() and (path / "__init__.py").exists()
    } | {path.stem for path in api_root.glob("*.py")}


def _assert_local_imports_are_packaged(image_root: Path, api_root: Path) -> None:
    local_roots = _local_import_roots(api_root)
    missing: list[str] = []
    for source_path in image_root.rglob("*.py"):
        tree = ast.parse(source_path.read_text(), filename=str(source_path))
        imported_roots: set[str] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported_roots.update(alias.name.split(".", 1)[0] for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                imported_roots.add(node.module.split(".", 1)[0])

        for root in sorted(imported_roots & local_roots):
            package_path = image_root / root
            module_path = image_root / f"{root}.py"
            if not ((package_path / "__init__.py").exists() or module_path.exists()):
                missing.append(f"{source_path.relative_to(image_root)} -> {root}")

    assert not missing, "local imports are missing from the simulated image: " + ", ".join(missing)


def _materialize_and_check(
    dockerfile_text: str,
    image_root: Path,
    *,
    repo_root: Path = REPO_ROOT,
    api_root: Path = API_ROOT,
) -> None:
    _copy_docker_sources(dockerfile_text, image_root, repo_root=repo_root)
    _assert_local_imports_are_packaged(image_root, api_root)


def test_dockerfile_copies_lazy_reserve_imports_and_imports_from_simulated_image(tmp_path):
    image_root = tmp_path / "app"
    image_root.mkdir()
    _materialize_and_check(DOCKERFILE.read_text(), image_root)

    env = {
        "PATH": os.environ.get("PATH", ""),
        "PYTHONPATH": str(image_root),
        "JETSCOPE_DATABASE_URL": f"sqlite:///{tmp_path / 'image.sqlite3'}",
        "JETSCOPE_MARKET_REFRESH_INTERVAL_SECONDS": "0",
    }
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "import app.main, adapters.iea; "
            "assert str(app.main.__file__).startswith(__import__('os').getcwd()); "
            "assert str(adapters.iea.__file__).startswith(__import__('os').getcwd())",
        ],
        cwd=image_root,
        env=env,
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize("missing_package", ["adapters", "models", "constants"])
def test_packaging_check_fails_when_a_required_copy_is_removed(tmp_path, missing_package):
    dockerfile_text = "\n".join(
        line
        for line in DOCKERFILE.read_text().splitlines()
        if f"COPY apps/api/{missing_package} " not in line
    )
    image_root = tmp_path / "app"
    image_root.mkdir()
    with pytest.raises(AssertionError, match="local imports are missing"):
        _materialize_and_check(dockerfile_text, image_root)


def test_packaging_check_finds_delayed_import_of_new_local_package(tmp_path):
    repo_root = tmp_path / "repo"
    api_root = repo_root / "apps" / "api"
    app_root = api_root / "app"
    new_package_root = api_root / "newpkg"
    app_root.mkdir(parents=True)
    new_package_root.mkdir()
    (app_root / "__init__.py").write_text(
        "def load_new_package():\n"
        "    import newpkg\n"
        "    return newpkg.VALUE\n"
    )
    (new_package_root / "__init__.py").write_text("VALUE = 1\n")

    dockerfile_text = "COPY apps/api/app ./app\n"
    missing_image_root = tmp_path / "missing" / "app"
    missing_image_root.mkdir(parents=True)
    with pytest.raises(AssertionError, match="local imports are missing"):
        _materialize_and_check(
            dockerfile_text,
            missing_image_root,
            repo_root=repo_root,
            api_root=api_root,
        )

    complete_image_root = tmp_path / "complete" / "app"
    complete_image_root.mkdir(parents=True)
    _materialize_and_check(
        f"{dockerfile_text}COPY apps/api/newpkg ./newpkg\n",
        complete_image_root,
        repo_root=repo_root,
        api_root=api_root,
    )
