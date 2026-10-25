import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_local_markdown_links_resolve() -> None:
    """Release documentation must not send an operator to a missing runbook."""
    missing = []
    for document in (ROOT / "README.md", ROOT / "COMPANY_READINESS.md", ROOT / "ops/README.md"):
        for target in re.findall(r"\[[^]]+\]\(([^)]+)\)", document.read_text()):
            if "://" in target or target.startswith(("#", "mailto:")):
                continue
            path = target.split("#", 1)[0]
            if path and not (document.parent / path).resolve().exists():
                missing.append(f"{document.relative_to(ROOT)} -> {target}")
    assert missing == []
