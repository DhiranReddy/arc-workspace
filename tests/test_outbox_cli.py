import json
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import pytest

from ops.outbox import main


def test_failed_delivery_cli_lists_only_operational_metadata(capsys):
    row = SimpleNamespace(
        id=uuid4(),
        kind="assignment",
        attempts=5,
        failed_at=datetime(2026, 11, 3, tzinfo=UTC),
        sprint="PRIVATE SPRINT",
        issue_ids=[uuid4()],
        user_id=uuid4(),
    )
    with patch("ops.outbox.delivery.failed_deliveries", return_value=[row]):
        assert main(["failed"]) == 0

    [item] = json.loads(capsys.readouterr().out)
    assert item == {
        "id": str(row.id),
        "kind": "assignment",
        "attempts": 5,
        "failed_at": "2026-11-03T00:00:00+00:00",
    }
    assert "PRIVATE SPRINT" not in json.dumps(item)
    assert str(row.user_id) not in json.dumps(item)


def test_replay_requires_duplicate_risk_acknowledgement(capsys):
    delivery_id = uuid4()
    with patch("ops.outbox.delivery.replay_failed") as replay:
        with pytest.raises(SystemExit):
            main(["retry", str(delivery_id)])
        replay.assert_not_called()

        replay.return_value = True
        assert main(["retry", str(delivery_id), "--confirm-at-least-once"]) == 0
        replay.assert_called_once_with(delivery_id)
    assert "may be sent again" in capsys.readouterr().out
