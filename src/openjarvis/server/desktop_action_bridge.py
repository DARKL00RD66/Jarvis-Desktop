"""Request/response bridge for one chat turn's native desktop actions.

The agent runs in a worker thread while the desktop UI receives a typed request
over the active chat SSE stream and returns the result through an authenticated
local API endpoint. Requests are one-shot and are cancelled when the stream
ends.
"""

from __future__ import annotations

import asyncio
import json
import math
import threading
import time
import uuid
from contextvars import ContextVar, Token
from typing import Any


class PendingDesktopAction:
    def __init__(self, deadline: float) -> None:
        self.deadline = deadline
        self.completed = threading.Event()
        self.response: dict[str, Any] | None = None


class DesktopActionSession:
    """A single streaming chat's pending native-action exchange."""

    MAX_PENDING = 4
    MAX_PAYLOAD_BYTES = 1_200_000
    MAX_ACTION_WAIT_SECONDS = 120.0

    def __init__(self, loop: asyncio.AbstractEventLoop) -> None:
        self.session_id = uuid.uuid4().hex
        self.created_at = time.monotonic()
        self._loop = loop
        self.events: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._lock = threading.Lock()
        self._pending: dict[str, PendingDesktopAction] = {}
        self._closed = False

    def request(
        self,
        action: str,
        parameters: dict[str, Any],
        *,
        summary: str,
        requires_confirmation: bool,
        timeout: float = 120.0,
    ) -> dict[str, Any]:
        if not isinstance(action, str) or not action or len(action) > 80:
            raise ValueError("Invalid desktop action name.")
        if not isinstance(parameters, dict):
            raise ValueError("Desktop action parameters must be an object.")

        if (
            isinstance(timeout, bool)
            or not isinstance(timeout, (int, float))
            or not math.isfinite(timeout)
            or not 0 < timeout <= self.MAX_ACTION_WAIT_SECONDS
        ):
            raise ValueError("Invalid desktop action timeout.")

        deadline = time.monotonic() + timeout
        request_id = uuid.uuid4().hex
        pending = PendingDesktopAction(deadline)
        payload = {
            "session_id": self.session_id,
            "request_id": request_id,
            "action": action,
            "parameters": parameters,
            "summary": summary[:500],
            "requires_confirmation": bool(requires_confirmation),
            "expires_at_ms": int((time.time() + timeout) * 1000),
        }
        encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        if len(encoded.encode("utf-8")) > self.MAX_PAYLOAD_BYTES:
            raise ValueError("Desktop action request is too large.")

        with self._lock:
            if self._closed:
                raise RuntimeError("The desktop action session is closed.")
            if len(self._pending) >= self.MAX_PENDING:
                raise RuntimeError("Too many desktop actions are awaiting approval.")
            self._pending[request_id] = pending

        try:
            self._loop.call_soon_threadsafe(self.events.put_nowait, payload)
        except RuntimeError as exc:
            with self._lock:
                self._pending.pop(request_id, None)
            raise RuntimeError("The chat stream is no longer available.") from exc

        remaining = max(0.0, deadline - time.monotonic())
        if not pending.completed.wait(remaining):
            with self._lock:
                response = pending.response
                self._pending.pop(request_id, None)
            if response is None:
                raise TimeoutError("The desktop action was not answered in time.")
            return response

        with self._lock:
            self._pending.pop(request_id, None)
            response = pending.response

        if response is None:
            raise RuntimeError("The desktop action ended without a result.")
        return response

    def resolve(
        self,
        request_id: str,
        *,
        approved: bool,
        success: bool,
        result: Any = None,
        error: str = "",
    ) -> bool:
        if not isinstance(request_id, str) or len(request_id) != 32:
            return False
        if type(approved) is not bool or type(success) is not bool:
            return False

        response = {
            "approved": approved,
            "success": bool(approved and success),
            "result": result if approved and success else None,
            "error": str(error)[:2048] if approved and not success else "",
        }
        try:
            encoded = json.dumps(response, ensure_ascii=False, separators=(",", ":"))
        except (TypeError, ValueError):
            return False
        if len(encoded.encode("utf-8")) > self.MAX_PAYLOAD_BYTES:
            return False

        with self._lock:
            pending = self._pending.get(request_id)
            if (
                self._closed
                or pending is None
                or pending.response is not None
                or time.monotonic() >= pending.deadline
            ):
                return False
            pending.response = response
            pending.completed.set()
            return True

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            pending = list(self._pending.values())
            for item in pending:
                if item.response is None:
                    item.response = {
                        "approved": False,
                        "success": False,
                        "result": None,
                        "error": (
                            "The chat stream ended before the action was completed."
                        ),
                    }
                item.completed.set()


class DesktopActionBroker:
    """Owns active chat sessions and routes one-time action responses."""

    MAX_SESSIONS = 16
    SESSION_TTL_SECONDS = 15 * 60

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sessions: dict[str, DesktopActionSession] = {}

    def create_session(self, loop: asyncio.AbstractEventLoop) -> DesktopActionSession:
        now = time.monotonic()
        with self._lock:
            expired = [
                key
                for key, session in self._sessions.items()
                if (
                    session._closed
                    or now - session.created_at > self.SESSION_TTL_SECONDS
                )
            ]
            for key in expired:
                old = self._sessions.pop(key, None)
                if old is not None:
                    old.close()
            if len(self._sessions) >= self.MAX_SESSIONS:
                raise RuntimeError("The desktop action service is busy.")
            session = DesktopActionSession(loop)
            self._sessions[session.session_id] = session
            return session

    def resolve(
        self,
        session_id: str,
        request_id: str,
        *,
        approved: bool,
        success: bool,
        result: Any = None,
        error: str = "",
    ) -> bool:
        if not isinstance(session_id, str) or len(session_id) != 32:
            return False
        with self._lock:
            session = self._sessions.get(session_id)
        if session is None:
            return False
        return session.resolve(
            request_id,
            approved=approved,
            success=success,
            result=result,
            error=error,
        )

    def close_session(self, session_id: str) -> None:
        with self._lock:
            session = self._sessions.pop(session_id, None)
        if session is not None:
            session.close()


_CURRENT_SESSION: ContextVar[DesktopActionSession | None] = ContextVar(
    "jarvis_desktop_action_session",
    default=None,
)


def set_current_desktop_action_session(
    session: DesktopActionSession | None,
) -> Token:
    return _CURRENT_SESSION.set(session)


def reset_current_desktop_action_session(token: Token) -> None:
    _CURRENT_SESSION.reset(token)


def get_current_desktop_action_session() -> DesktopActionSession | None:
    return _CURRENT_SESSION.get()


__all__ = [
    "DesktopActionBroker",
    "DesktopActionSession",
    "get_current_desktop_action_session",
    "reset_current_desktop_action_session",
    "set_current_desktop_action_session",
]
