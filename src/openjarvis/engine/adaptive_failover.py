"""Task-aware model fallback for explicitly configured NVIDIA NIM models."""

from __future__ import annotations

import logging
import re
from collections.abc import AsyncIterator, Sequence
from typing import Any, Dict, List

import httpx

from openjarvis.engine._base import EngineConnectionError
from openjarvis.engine._stubs import InferenceEngine, StreamChunk

logger = logging.getLogger(__name__)

_RETRYABLE_STATUS_CODES = frozenset({402, 404, 408, 425, 429, 500, 502, 503, 504})
_QUALITY_TASK_PATTERN = re.compile(
    r"\b(program\w*|c[oó]digo\w*|desenvolv\w*|depur\w*|debug\w*|"
    r"bug\w*|projet\w*|arquitetur\w*|architectur\w*|implemen\w*|"
    r"refator\w*|refactor\w*|plugin\w*|software|script\w*|compil\w*|"
    r"code\w*|develop\w*|project\w*)\b",
    re.IGNORECASE,
)


def _last_user_text(messages: Sequence[Any]) -> str:
    """Return the newest user message, not the entire conversation history."""
    for message in reversed(messages):
        role = getattr(message, "role", "")
        role = getattr(role, "value", role)
        if str(role).lower() != "user":
            continue
        text = getattr(message, "text", None)
        if not isinstance(text, str):
            content = getattr(message, "content", "")
            text = content if isinstance(content, str) else ""
        return text
    return ""


def _is_quality_task(messages: Sequence[Any]) -> bool:
    query = _last_user_text(messages)
    if _QUALITY_TASK_PATTERN.search(query):
        return True
    try:
        from openjarvis.learning.routing.complexity import score_complexity

        result = score_complexity(query)
        signals = result.signals
        has_code = signals.get("has_code")
        has_math = signals.get("has_math")
        return bool(has_code or has_math or result.score >= 0.55)
    except Exception:
        return False


def _is_retryable(exc: BaseException) -> bool:
    if isinstance(
        exc, (EngineConnectionError, httpx.RequestError, TimeoutError, ConnectionError)
    ):
        return True
    if isinstance(exc, httpx.HTTPStatusError):
        return exc.response.status_code in _RETRYABLE_STATUS_CODES
    return False


class AdaptiveFailoverEngine(InferenceEngine):
    """Retry configured NIM models with quick or quality-first routing.

    The quality list must be ordered from highest capability downward. Both
    lists should contain only NVIDIA Build Free Endpoint IDs unless paid use
    has been separately approved. Candidate models are never sent to other
    providers, which also prevents use of unrelated API keys.
    """

    engine_id = "adaptive_failover"

    def __init__(self, engine: InferenceEngine, config: Any, *, primary_model: str):
        self._inner = engine
        self._primary_model = primary_model
        self._quick_models = list(getattr(config, "quick_fallback_models", []) or [])
        self._quality_models = list(
            getattr(config, "quality_fallback_models", []) or []
        )
        self._quality_to_quick = bool(
            getattr(config, "quality_fallback_to_quick", True)
        )
        self._max_attempts = max(
            0, min(int(getattr(config, "fallback_max_attempts", 3)), 10)
        )

    @property
    def is_cloud(self) -> bool:
        return bool(getattr(self._inner, "is_cloud", False))

    @property
    def _publishes_events(self) -> bool:
        return bool(getattr(self._inner, "_publishes_events", False))

    def _engine_key_for(self, model: str) -> str | None:
        current: Any = self._inner
        visited: set[int] = set()
        while current is not None and id(current) not in visited:
            visited.add(id(current))
            lookup = getattr(current, "engine_key_for", None)
            if callable(lookup):
                try:
                    key = lookup(model)
                except Exception:
                    key = None
                if key:
                    return str(key).lower()
            if str(getattr(current, "engine_id", "")).lower() == "nim":
                return "nim"
            current = getattr(current, "_inner", None) or getattr(
                current, "_engine", None
            )
        return None

    def _configured_candidates(
        self, messages: Sequence[Any], primary_model: str | None = None
    ) -> tuple[str, List[str]]:
        strategy = "quality" if _is_quality_task(messages) else "quick"
        configured = list(self._quality_models)
        if strategy == "quick":
            configured = list(self._quick_models)
        elif self._quality_to_quick:
            configured.extend(self._quick_models)

        primary_model = primary_model or self._primary_model
        if self._max_attempts <= 0 or self._engine_key_for(primary_model) != "nim":
            return strategy, []

        candidates: List[str] = []
        seen = {primary_model}
        for item in configured:
            if not isinstance(item, str):
                continue
            candidate = item.strip()
            if not candidate or candidate in seen:
                continue
            seen.add(candidate)
            # First implementation is deliberately NIM-only.
            if self._engine_key_for(candidate) == "nim":
                candidates.append(candidate)
            else:
                logger.debug(
                    "Ignoring non-NIM or undiscovered fallback model %r", candidate
                )
            if len(candidates) >= self._max_attempts:
                break
        return strategy, candidates

    def generate(
        self,
        messages: Sequence[Any],
        *,
        model: str,
        temperature: float = 0.7,
        max_tokens: int = 1024,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        strategy, candidates = self._configured_candidates(messages, model)
        try:
            return self._inner.generate(
                messages,
                model=model,
                temperature=temperature,
                max_tokens=max_tokens,
                **kwargs,
            )
        except Exception as exc:
            if not _is_retryable(exc) or not candidates:
                raise
            last_error: BaseException = exc

        attempted = [model]
        for candidate in candidates:
            attempted.append(candidate)
            logger.warning(
                "NIM model %r failed for %s task; trying fallback %r",
                model,
                strategy,
                candidate,
            )
            try:
                result = dict(
                    self._inner.generate(
                        messages,
                        model=candidate,
                        temperature=temperature,
                        max_tokens=max_tokens,
                        **kwargs,
                    )
                )
                result["fallback_used"] = True
                result["fallback_from"] = model
                result["model"] = result.get("model") or candidate
                return result
            except Exception as exc:
                if not _is_retryable(exc):
                    raise
                last_error = exc

        logger.error(
            "All configured NIM fallback models failed: %s", ", ".join(attempted)
        )
        raise last_error

    async def stream(
        self,
        messages: Sequence[Any],
        *,
        model: str,
        temperature: float = 0.7,
        max_tokens: int = 1024,
        **kwargs: Any,
    ) -> AsyncIterator[str]:
        strategy, candidates = self._configured_candidates(messages, model)
        models = [model, *candidates]
        for index, candidate in enumerate(models):
            emitted = False
            try:
                async for token in self._inner.stream(
                    messages,
                    model=candidate,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    **kwargs,
                ):
                    emitted = True
                    yield token
                return
            except Exception as exc:
                if emitted or not _is_retryable(exc) or index == len(models) - 1:
                    raise
                logger.warning(
                    "NIM stream failed before output for %s task; trying %r",
                    strategy,
                    models[index + 1],
                )

    async def stream_full(
        self,
        messages: Sequence[Any],
        *,
        model: str,
        temperature: float = 0.7,
        max_tokens: int = 1024,
        **kwargs: Any,
    ) -> AsyncIterator[StreamChunk]:
        strategy, candidates = self._configured_candidates(messages, model)
        models = [model, *candidates]
        for index, candidate in enumerate(models):
            emitted = False
            try:
                async for chunk in self._inner.stream_full(
                    messages,
                    model=candidate,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    **kwargs,
                ):
                    emitted = True
                    yield chunk
                return
            except Exception as exc:
                if emitted or not _is_retryable(exc) or index == len(models) - 1:
                    raise
                logger.warning(
                    "NIM full stream failed before output for %s task; trying %r",
                    strategy,
                    models[index + 1],
                )

    def list_models(self) -> List[str]:
        return self._inner.list_models()

    def health(self) -> bool:
        return self._inner.health()

    def can_serve(self, model: str) -> bool:
        return self._inner.can_serve(model)

    def prepare(self, model: str) -> None:
        self._inner.prepare(model)

    def close(self) -> None:
        self._inner.close()


__all__ = ["AdaptiveFailoverEngine"]
