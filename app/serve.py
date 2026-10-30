"""Supported server entry point for Arc's initial single-process deployment."""

import argparse
import os

import uvicorn

from .config import settings


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Run the Arc application server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=os.environ.get("PORT", "8000"))
    parser.add_argument(
        "--workers",
        type=int,
        default=os.environ.get("WEB_CONCURRENCY", str(settings.web_concurrency)),
    )
    parser.add_argument("--reload", action="store_true")
    args = parser.parse_args(argv)
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    if args.workers < 1:
        parser.error("--workers must be at least 1")
    if args.reload and args.workers != 1:
        parser.error("--reload requires exactly one worker")
    if settings.environment == "production":
        if args.workers != 1:
            parser.error(
                "Production currently requires exactly one worker: rate limits and "
                "PostgreSQL realtime notifications are process-local. "
                "Deploy exactly one application instance."
            )
        if args.reload:
            parser.error("--reload is not supported in production")
    uvicorn.run(
        "app.main:app",
        host=args.host,
        port=args.port,
        workers=args.workers,
        reload=args.reload,
        forwarded_allow_ips=settings.forwarded_allow_ips,
    )


if __name__ == "__main__":
    main()
