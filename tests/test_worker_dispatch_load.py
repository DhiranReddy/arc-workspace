"""Small in-process mixed I/O probe for routes moved off the event loop."""

import asyncio
import hashlib
import hmac
import json
import time
from uuid import UUID

import httpx
from fastapi.testclient import TestClient

from app import live
from app.main import app
from tests.image_fixtures import raster
from tests.test_review import team


def test_mixed_upload_webhook_health_and_realtime_load_keeps_loop_responsive() -> None:
    sync = TestClient(app)
    project, ada, *_ = team(sync)
    project_id = UUID(project["id"])
    secret = sync.post(
        f"/projects/{project_id}/integrations/github", headers=ada
    ).json()["secret"]
    token = ada["Authorization"].removeprefix("Bearer ")
    image = raster(size=(32, 32))

    async def exercise() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            headers = {"Authorization": f"Bearer {token}"}
            stream = live.watch(project_id, UUID(project["owner_id"]))
            assert await anext(stream) == ": watching\n\n"
            decoder_slots = asyncio.Semaphore(2)

            async def upload():
                async with decoder_slots:
                    response = await client.post(
                        f"/projects/{project_id}/attachments", headers=headers, content=image
                    )
                    assert response.status_code == 201

            async def webhook(index: int):
                body = json.dumps(
                    {
                        "action": "opened",
                        "issue": {
                            "id": 900000 + index,
                            "number": 900000 + index,
                            "title": f"Mixed-load report {index}",
                            "body": "Synthetic API worker probe",
                            "html_url": "https://github.com/example/arc/issues/1",
                        },
                    }
                ).encode()
                signature = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
                response = await client.post(
                    f"/integrations/github/{project_id}",
                    content=body,
                    headers={
                        "X-Hub-Signature-256": signature,
                        "X-GitHub-Event": "issues",
                        "Content-Type": "application/json",
                    },
                )
                assert response.status_code == 204

            async def health():
                response = await client.get("/health")
                assert response.status_code == 200

            lags = []
            stop = asyncio.Event()

            async def heartbeat():
                loop = asyncio.get_running_loop()
                target = loop.time() + 0.005
                while not stop.is_set():
                    await asyncio.sleep(max(0, target - loop.time()))
                    now = loop.time()
                    lags.append(max(0, now - target))
                    target = now + 0.005

            pulse = asyncio.create_task(heartbeat())
            try:
                async with asyncio.timeout(8):
                    await asyncio.gather(
                        *(upload() for _ in range(24)),
                        *(webhook(index) for index in range(24)),
                        *(health() for _ in range(24)),
                    )
            finally:
                stop.set()
                await pulse
            live.publish(project_id)
            assert await asyncio.wait_for(anext(stream), timeout=1) == "data: changed\n\n"
            await stream.aclose()

            assert lags, "heartbeat must observe the complete load window"
            max_lag = max(lags)
            # This is a regression bound for local worker-dispatch behavior,
            # not a production SLO or a proxy/network benchmark.
            assert max_lag < 0.250, f"event loop paused for {max_lag:.3f}s"
            print(f"mixed load: 72 requests; max event-loop scheduling lag {max_lag * 1000:.1f} ms")

    started = time.monotonic()
    asyncio.run(exercise())
    assert time.monotonic() - started < 8
