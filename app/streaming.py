"""Signal synchronous generation when an SSE client leaves, on all ASGI versions."""

import contextvars

import anyio
from fastapi.responses import StreamingResponse


def _in_context(context: contextvars.Context, events):
    """Advance `events` inside the request's context. Starlette steps a sync
    stream on pool threads carrying the response task's context instead, which
    lost what the request set -- model.allow above all, so every streamed
    answer silently fell back to the rules."""
    while True:
        try:
            yield context.run(next, events)
        except StopIteration:
            return


class GenerationResponse(StreamingResponse):
    def __init__(self, events, cancelled):
        # Built in the endpoint's thread, so this is the request's context.
        context = contextvars.copy_context()
        self.events = events
        self._close_in = context
        self.cancelled = cancelled
        super().__init__(
            _in_context(context, events),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    async def __call__(self, scope, receive, send):
        try:
            async with anyio.create_task_group() as tasks:

                async def transmit():
                    try:
                        await self.stream_response(send)
                    except OSError:
                        pass  # A closed client socket is cancellation, not an app fault.
                    finally:
                        self.cancelled.set()
                        tasks.cancel_scope.cancel()

                tasks.start_soon(transmit)
                try:
                    await self.listen_for_disconnect(receive)
                finally:
                    self.cancelled.set()
                    tasks.cancel_scope.cancel()
        finally:
            self.cancelled.set()
            # The task group has settled any in-flight threadpool next() first.
            close = getattr(self.events, "close", None)
            if close:
                with anyio.CancelScope(shield=True):
                    await anyio.to_thread.run_sync(self._close_in.run, close)
