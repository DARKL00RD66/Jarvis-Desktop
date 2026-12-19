"""Tests for the NVIDIA NIM task-aware fallback adapter."""

from __future__ import annotations

from types import SimpleNamespace

import httpx
import pytest

from openjarvis.core.types import Message, Role
from openjarvis.engine.adaptive_failover import AdaptiveFailoverEngine


class FakeNIMEngine:
    engine_id = "nim"
    is_cloud = True

    def __init__(self, failures=None):
        self.failures = failures or {}
        self.calls = []

    def _result(self, model):
        self.calls.append(model)
        failure = self.failures.get(model)
        if failure is not None:
            raise failure
        return {"content": f"answer from {model}", "model": model}

    def generate(self, messages, *, model, **kwargs):
        return self._result(model)

    async def stream(self, messages, *, model, **kwargs):
        self._result(model)
        yield f"answer from {model}"

    async def stream_full(self, messages, *, model, **kwargs):
        from openjarvis.engine._stubs import StreamChunk

        self._result(model)
        yield StreamChunk(content=f"answer from {model}")

    def list_models(self):
        return ["primary", "quick", "quality"]

    def health(self):
        return True

    def can_serve(self, model):
        return model in self.list_models()

    def prepare(self, model):
        pass

    def close(self):
        pass


def _rate_limited():
    request = httpx.Request(
        "POST", "https://integrate.api.nvidia.com/v1/chat/completions"
    )
    response = httpx.Response(429, request=request, json={"detail": "rate limited"})
    return httpx.HTTPStatusError("rate limited", request=request, response=response)


def _adapter(engine):
    config = SimpleNamespace(
        quick_fallback_models=["quick"],
        quality_fallback_models=["quality"],
        quality_fallback_to_quick=True,
        fallback_max_attempts=3,
    )
    return AdaptiveFailoverEngine(engine, config, primary_model="primary")


def test_task_classifier_recognizes_conjugated_development_terms():
    from openjarvis.engine.adaptive_failover import _is_quality_task

    assert _is_quality_task(
        [Message(role=Role.USER, content="Estou programando um aplicativo.")]
    )
    assert _is_quality_task(
        [Message(role=Role.USER, content="Vamos depurando esse erro.")]
    )


def test_task_classifier_keeps_short_conversation_in_quick_mode():
    from openjarvis.engine.adaptive_failover import _is_quality_task

    assert not _is_quality_task([Message(role=Role.USER, content="Olá, tudo bem?")])


def test_simple_conversation_uses_quick_fallback():
    engine = FakeNIMEngine({"primary": _rate_limited()})
    result = _adapter(engine).generate(
        [Message(role=Role.USER, content="Oi, tudo bem?")], model="primary"
    )
    assert engine.calls == ["primary", "quick"]
    assert result["fallback_used"] is True
    assert result["fallback_from"] == "primary"


def test_programming_task_prefers_quality_fallback():
    engine = FakeNIMEngine({"primary": _rate_limited()})
    _adapter(engine).generate(
        [
            Message(
                role=Role.USER,
                content="Vamos desenvolver um plugin e depurar o código.",
            )
        ],
        model="primary",
    )
    assert engine.calls == ["primary", "quality"]


def test_quality_task_downgrades_to_quick_only_after_quality_fails():
    engine = FakeNIMEngine({"primary": _rate_limited(), "quality": _rate_limited()})
    _adapter(engine).generate(
        [Message(role=Role.USER, content="Implementar a arquitetura de um projeto.")],
        model="primary",
    )
    assert engine.calls == ["primary", "quality", "quick"]


def test_authentication_error_does_not_trigger_fallback():
    request = httpx.Request(
        "POST", "https://integrate.api.nvidia.com/v1/chat/completions"
    )
    response = httpx.Response(401, request=request)
    engine = FakeNIMEngine(
        {
            "primary": httpx.HTTPStatusError(
                "unauthorized", request=request, response=response
            )
        }
    )
    with pytest.raises(httpx.HTTPStatusError):
        _adapter(engine).generate(
            [Message(role=Role.USER, content="Olá")], model="primary"
        )
    assert engine.calls == ["primary"]


@pytest.mark.asyncio
async def test_stream_switches_models_only_before_first_token():
    engine = FakeNIMEngine({"primary": _rate_limited()})
    tokens = [
        token
        async for token in _adapter(engine).stream(
            [Message(role=Role.USER, content="Olá")], model="primary"
        )
    ]
    assert tokens == ["answer from quick"]
    assert engine.calls == ["primary", "quick"]


@pytest.mark.asyncio
async def test_stream_never_restarts_after_partial_output():
    class PartialFailureEngine(FakeNIMEngine):
        async def stream(self, messages, *, model, **kwargs):
            self.calls.append(model)
            if model == "primary":
                yield "partial"
                raise _rate_limited()
            yield "fallback"

    engine = PartialFailureEngine()
    tokens = []
    with pytest.raises(httpx.HTTPStatusError):
        async for token in _adapter(engine).stream(
            [Message(role=Role.USER, content="Olá")], model="primary"
        ):
            tokens.append(token)
    assert tokens == ["partial"]
    assert engine.calls == ["primary"]


def test_server_model_owner_lookup_unwraps_adaptive_engine():
    from openjarvis.server.routes import _engine_key_for_model

    engine = _adapter(FakeNIMEngine())
    assert _engine_key_for_model(engine, "primary") == "nim"
