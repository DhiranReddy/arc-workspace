# syntax=docker/dockerfile:1
FROM python:3.12-slim AS base

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /srv

# Dependencies first, so a code change does not reinstall them.
COPY pyproject.toml README.md ./
COPY app ./app
RUN pip install --no-cache-dir '.[observability]'

COPY frontend ./frontend

# Nothing here runs as root.
RUN useradd --system --uid 1001 scrum && chown -R scrum /srv
USER scrum

EXPOSE 8000

# No --reload: it watches the filesystem and restarts on change, which is a
# development convenience and a liability in production.
#
# AUTH_SECRET has no default and the app refuses to start without one, so this
# image will not come up misconfigured. Pass it, and MONGODB_URL, at runtime:
#   docker run -e AUTH_SECRET=... -e MONGODB_URL=... -p 8000:8000 <image>
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
