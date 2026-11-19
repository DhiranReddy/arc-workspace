# syntax=docker/dockerfile:1
# `python:3.12-slim` resolved to this multi-architecture manifest on 2026-11-09.
# Renovate/Dependabot should update the tag and digest together after review.
FROM python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b AS base

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /srv

# Dependencies first, so a code change does not reinstall them. `uv.lock`
# fixes every transitive application dependency and the exact artifact hashes.
COPY pyproject.toml uv.lock README.md ./
COPY app ./app
RUN pip install --no-cache-dir 'uv==0.9.15' \
    && uv sync --frozen --no-dev --extra observability

ENV PATH="/srv/.venv/bin:$PATH"

COPY frontend ./frontend

# Nothing here runs as root.
RUN useradd --system --uid 1001 scrum && chown -R scrum /srv
USER scrum

EXPOSE 8000

# No --reload: it watches the filesystem and restarts on change, which is a
# development convenience and a liability in production.
#
# Use the guarded launcher: production requires one worker and no reload.
# Configure exactly one application instance at the deployment platform too.
# Pass production settings from a secret manager; see ops/TOPOLOGY.md.
CMD ["python", "-m", "app.serve", "--host", "0.0.0.0", "--port", "8000"]
