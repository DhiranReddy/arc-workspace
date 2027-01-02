"""Regression checks for the repository's GitHub Actions trust boundary."""

import re
from pathlib import Path

WORKFLOWS = Path(__file__).parents[1] / ".github" / "workflows"
ROOT = WORKFLOWS.parents[1]
PINNED_ACTION = re.compile(r"^\s*(?:-\s+)?uses:\s+[^@\s]+@[0-9a-f]{40}(?:\s+#.*)?\s*$")
USES_LINE = re.compile(r"^\s*(?:-\s+)?uses:\s+")


def test_every_third_party_workflow_action_is_pinned_to_a_commit() -> None:
    failures: list[str] = []
    for workflow in sorted(WORKFLOWS.glob("*.yml")):
        for line_number, line in enumerate(workflow.read_text().splitlines(), start=1):
            if USES_LINE.match(line) and not PINNED_ACTION.match(line):
                failures.append(f"{workflow.name}:{line_number}: {line.strip()}")
    assert not failures, "Unpinned GitHub Actions:\n" + "\n".join(failures)


def test_workflows_default_to_read_only_and_scope_release_write_access() -> None:
    ci = (WORKFLOWS / "ci.yml").read_text()
    desktop = (WORKFLOWS / "desktop.yml").read_text()

    assert "permissions:\n  contents: read" in ci
    assert "permissions:\n  contents: read" in desktop
    release_write_scope = (
        r"  build:\n    needs: plan\n(?:.*\n){0,5}"
        r"    permissions:\n      contents: write"
    )
    assert re.search(release_write_scope, desktop)


def test_release_builds_use_the_committed_dependency_lock_and_base_digest() -> None:
    ci = (WORKFLOWS / "ci.yml").read_text()
    dockerfile = (ROOT / "Dockerfile").read_text()

    assert (ROOT / "uv.lock").is_file()
    assert "uv sync --frozen" in ci
    assert re.search(r"FROM python:3\.12-slim@sha256:[0-9a-f]{64}", dockerfile)
    assert "uv sync --frozen --no-dev --extra observability" in dockerfile


def test_ci_has_required_dependency_secret_and_sbom_gates() -> None:
    ci = (WORKFLOWS / "ci.yml").read_text()

    for expected in (
        "name: Dependency, secret and artifact safety",
        "uv export --frozen --no-dev --extra observability --no-emit-project",
        "uv run pip-audit --strict --ignore-vuln CVE-2026-137940 -r /tmp/arc-audit",
        "npm audit --audit-level=high",
        "cargo install cargo-audit --version 0.22.0 --locked",
        "cargo audit --file desktop/src-tauri/Cargo.lock",
        "aquasecurity/trivy-action@",
        "scanners: vuln,secret",
        "anchore/sbom-action@",
        "format: cyclonedx-json",
        "name: arc-sbom",
    ):
        assert expected in ci


def test_tagged_desktop_release_configures_workspace_before_preflight() -> None:
    desktop = (WORKFLOWS / "desktop.yml").read_text()
    configure = "node scripts/configure-workspace.mjs --release"
    preflight = "run: npm run check:release"

    assert configure in desktop
    assert "secrets.ARC_WORKSPACE_URL" in desktop
    assert desktop.index(configure) < desktop.index(preflight)
