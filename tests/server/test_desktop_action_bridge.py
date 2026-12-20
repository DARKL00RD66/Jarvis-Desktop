"""Tests for the chat-scoped native desktop action request/response bridge."""

from __future__ import annotations

import asyncio
import threading
import time

from openjarvis.server.desktop_action_bridge import (
    DesktopActionBroker,
    DesktopActionSession,
)


def test_session_delivers_and_resolves_a_one_time_action():
    async def scenario():
        loop = asyncio.get_running_loop()
        session = DesktopActionSession(loop)
        output = {}

        def worker():
            output["response"] = session.request(
                "list_windows",
                {},
                summary="List visible windows",
                requires_confirmation=False,
                timeout=2,
            )

        thread = threading.Thread(target=worker)
        thread.start()
        request = await asyncio.wait_for(session.events.get(), timeout=1)

        assert request["session_id"] == session.session_id
        assert request["action"] == "list_windows"
        assert request["requires_confirmation"] is False
        assert isinstance(request["expires_at_ms"], int)
        assert request["expires_at_ms"] > int(time.time() * 1000)
        assert session.resolve(
            request["request_id"],
            approved=True,
            success=True,
            result=[{"title": "Notepad"}],
        )

        await asyncio.to_thread(thread.join, 1)
        assert not thread.is_alive()
        assert output["response"] == {
            "approved": True,
            "success": True,
            "result": [{"title": "Notepad"}],
            "error": "",
        }
        assert not session.resolve(
            request["request_id"],
            approved=True,
            success=True,
            result="replay",
        )
        session.close()

    asyncio.run(scenario())


def test_timed_out_action_rejects_late_responses():
    async def scenario():
        session = DesktopActionSession(asyncio.get_running_loop())
        output = {}

        def worker():
            try:
                output["response"] = session.request(
                    "list_windows",
                    {},
                    summary="List visible windows",
                    requires_confirmation=False,
                    timeout=0.05,
                )
            except TimeoutError:
                output["timed_out"] = True

        thread = threading.Thread(target=worker)
        thread.start()
        request = await asyncio.wait_for(session.events.get(), timeout=1)
        await asyncio.to_thread(thread.join, 1)

        assert not thread.is_alive()
        assert output["timed_out"] is True
        assert not session.resolve(
            request["request_id"],
            approved=True,
            success=True,
            result=[{"title": "Late window"}],
        )
        session.close()


def test_closing_session_releases_waiting_tool_thread():
    async def scenario():
        session = DesktopActionSession(asyncio.get_running_loop())
        output = {}

        def worker():
            output["response"] = session.request(
                "click_pointer",
                {"x": 10, "y": 10},
                summary="Click",
                requires_confirmation=True,
                timeout=5,
            )

        thread = threading.Thread(target=worker)
        thread.start()
        await asyncio.wait_for(session.events.get(), timeout=1)
        session.close()
        await asyncio.to_thread(thread.join, 1)

        assert not thread.is_alive()
        assert output["response"]["approved"] is False
        assert output["response"]["success"] is False

    asyncio.run(scenario())


def test_broker_only_resolves_actions_in_the_owning_session():
    async def scenario():
        broker = DesktopActionBroker()
        session = broker.create_session(asyncio.get_running_loop())
        output = {}

        thread = threading.Thread(
            target=lambda: output.setdefault(
                "response",
                session.request(
                    "foreground_window",
                    {},
                    summary="Read foreground window",
                    requires_confirmation=False,
                    timeout=2,
                ),
            )
        )
        thread.start()
        request = await asyncio.wait_for(session.events.get(), timeout=1)

        assert not broker.resolve(
            "0" * 32,
            request["request_id"],
            approved=True,
            success=True,
            result={},
        )
        assert broker.resolve(
            session.session_id,
            request["request_id"],
            approved=True,
            success=True,
            result={"title": "Editor"},
        )
        await asyncio.to_thread(thread.join, 1)
        assert output["response"]["result"] == {"title": "Editor"}

        broker.close_session(session.session_id)
        assert not broker.resolve(
            session.session_id,
            request["request_id"],
            approved=True,
            success=True,
            result={},
        )

    asyncio.run(scenario())


def test_oversized_response_is_rejected():
    session = DesktopActionSession(asyncio.new_event_loop())
    # Payload-size validation is also applied to the response before accepting it.
    session._pending["a" * 32] = type("Pending", (), {
        "response": None,
        "completed": threading.Event(),
        "deadline": time.monotonic() + 1,
    })()
    assert not session.resolve(
        "a" * 32,
        approved=True,
        success=True,
        result="x" * (DesktopActionSession.MAX_PAYLOAD_BYTES + 1),
    )
    session.close()
    session._loop.close()
