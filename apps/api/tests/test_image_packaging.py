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
LOCAL_TOP_LEVEL_PACKAGES = {"app", "adapters", "models", "constants"}


def _copy_docker_sources(dockerfile_text: str, image_root: Path) -> None:
    """Materialize the Dockerfile COPY instructions under a simulated /app."""
    for raw_line in dockerfile_text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or not line.startswith("COPY "):
            continue
        parts = shlex.split(line)
        if len(parts) != 3 or parts[1] in {"requirements.txt", "apps/api/requirements.txt"}:
            continue

        source = REPO_ROOT / parts[1].removesuffix("/")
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


def _local_import_roots(image_root: Path) -> set[str]:
    return {
        path.name
        for path in image_root.iterdir()
        if path.is_dir() and (path / "__init__.py").exists()
    } | {path.stem for path in image_root.glob("*.py")}


def _assert_local_imports_are_packaged(image_root: Path) -> None:
    roots = _local_import_roots(image_root)
    assert LOCAL_TOP_LEVEL_PACKAGES <= roots, (
        "Dockerfile does not copy all local import roots: "
        f"missing={sorted(LOCAL_TOP_LEVEL_PACKAGES - roots)}"
    )

    missing: list[str] = []
    for source_path in image_root.rglob("*.py"):
        tree = ast.parse(source_path.read_text(), filename=str(source_path))
        imported_roots: set[str] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported_roots.update(alias.name.split(".", 1)[0] for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                imported_roots.add(node.module.split(".", 1)[0])

        for root in sorted(imported_roots & LOCAL_TOP_LEVEL_PACKAGES):
            package_path = image_root / root
            module_path = image_root / f"{root}.py"
            if not ((package_path / "__init__.py").exists() or module_path.exists()):
                missing.append(f"{source_path.relative_to(image_root)} -> {root}")

    assert not missing, "local imports are missing from the simulated image: " + ", ".join(missing)


def _materialize_and_check(dockerfile_text: str, image_root: Path) -> None:
    _copy_docker_sources(dockerfile_text, image_root)
    _assert_local_imports_are_packaged(image_root)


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


@pytest.mark.parametrize("missing_package", sorted(LOCAL_TOP_LEVEL_PACKAGES - {"app"}))
def test_packaging_check_fails_when_a_required_copy_is_removed(tmp_path, missing_package):
    dockerfile_text = "\n".join(
        line
        for line in DOCKERFILE.read_text().splitlines()
        if f"COPY apps/api/{missing_package} " not in line
    )
    image_root = tmp_path / "app"
    image_root.mkdir()
    with pytest.raises(AssertionError, match="local import roots"):
        _materialize_and_check(dockerfile_text, image_root)
