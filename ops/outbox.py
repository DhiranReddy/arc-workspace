"""Inspect exhausted assignment emails and explicitly requeue one item."""

import argparse
import json
from uuid import UUID

from app import delivery


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    failed = commands.add_parser("failed", help="list exhausted deliveries without message content")
    failed.add_argument("--limit", type=int, default=200)
    retry = commands.add_parser("retry", help="requeue one exhausted delivery")
    retry.add_argument("delivery_id", type=UUID)
    retry.add_argument(
        "--confirm-at-least-once",
        action="store_true",
        help="acknowledge the provider may duplicate a message whose prior result was uncertain",
    )
    args = parser.parse_args(argv)

    if args.command == "failed":
        try:
            rows = delivery.failed_deliveries(args.limit)
        except ValueError as error:
            parser.error(str(error))
        print(
            json.dumps(
                [
                    {
                        "id": str(row.id),
                        "kind": row.kind,
                        "attempts": row.attempts,
                        "failed_at": row.failed_at.isoformat(),
                    }
                    for row in rows
                ]
            )
        )
        return 0

    if not args.confirm_at_least_once:
        parser.error("retry requires --confirm-at-least-once")
    if not delivery.replay_failed(args.delivery_id):
        print("No exhausted delivery found with that ID.")
        return 1
    print(
        f"Delivery {args.delivery_id} was requeued. Email delivery is at-least-once; "
        "a previously accepted message may be sent again."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
