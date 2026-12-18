"""Tests for task-aware NVIDIA NIM model-routing settings."""

from __future__ import annotations

import tomllib

from fastapi.testclient import TestClient

from openjarvis.core.config import JarvisConfig
from openjarvis.engine.adaptive_failover import AdaptiveFailoverEngine
from openjarvis.server.app import create_app


class FakeInferenceEngine:
    def __init__(self, engine_id: str = "nim", models=None):
        self.engine_id = engine_id
        self._models = list(
            models or ["primary-model", "quick-model", "quality-model"]
        )
        self.is_cloud = True

    def list_models(self):
        return list(self._models)

    def health(self):
        return True

    def can_serve(self, model):
        return model in self._models

    def prepare(self, model):
        return None

    def close(self):
        return None

    def generate(
        self, messages, *, model, temperature=0.7, max_tokens=1024, **kwargs
    ):
        return {"content": "ok", "model": model, "usage": {}}

    async def stream(
        self, messages, *, model, temperature=0.7, max_tokens=1024, **kwargs
    ):
        yield "ok"


def _client(engine_id="nim", config=None):
    config = config or JarvisConfig()
    inner = FakeInferenceEngine(engine_id=engine_id)
    engine = AdaptiveFailoverEngine(
        inner, config.intelligence, primary_model="primary-model"
    )
    app = create_app(
        engine, "primary-model", engine_name="adaptive_failover", config=config
    )
    return TestClient(app), config, engine


def test_get_model_routing_settings_returns_current_config():
    client, config, _ = _client()
    config.intelligence.quick_fallback_models = ["quick-model"]
    config.intelligence.quality_fallback_models = ["quality-model"]

    response = client.get("/api/model-routing")

    assert response.status_code == 200
    assert response.json()["quick_fallback_models"] == ["quick-model"]
    assert response.json()["quality_fallback_models"] == ["quality-model"]
    assert response.json()["adaptive_routing_enabled"] is True


def test_update_saves_nim_allow_lists_and_updates_live_engine(tmp_path, monkeypatch):
    config_path = tmp_path / "config.toml"
    monkeypatch.setattr(
        "openjarvis.core.paths.get_config_path",
        lambda: config_path,
    )
    client, config, engine = _client()

    response = client.put(
        "/api/model-routing",
        json={
            "quick_fallback_models": ["quick-model"],
            "quality_fallback_models": ["quality-model"],
            "quality_fallback_to_quick": True,
            "fallback_max_attempts": 2,
            "free_endpoint_confirmed": True,
        },
    )

    assert response.status_code == 200
    assert response.json()["quick_fallback_models"] == ["quick-model"]
    assert engine._quick_models == ["quick-model"]
    assert engine._quality_models == ["quality-model"]
    assert engine._max_attempts == 2
    assert config.intelligence.adaptive_routing_enabled is True

    saved = tomllib.loads(config_path.read_text(encoding="utf-8"))
    assert saved["intelligence"]["quick_fallback_models"] == ["quick-model"]
    assert saved["intelligence"]["quality_fallback_models"] == ["quality-model"]
    assert config_path.stat().st_mode & 0o077 == 0


def test_update_rejects_models_not_served_by_nvidia_nim(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "openjarvis.core.paths.get_config_path",
        lambda: tmp_path / "config.toml",
    )
    client, _, _ = _client(engine_id="ollama")

    response = client.put(
        "/api/model-routing",
        json={
            "quick_fallback_models": ["quick-model"],
            "quality_fallback_models": [],
            "free_endpoint_confirmed": True,
        },
    )

    assert response.status_code == 422
    assert (
        "not recognized as a model provided by the configured NVIDIA NIM"
        in response.json()["detail"]
    )


def test_update_rejects_invalid_model_identifiers():
    client, _, _ = _client()

    response = client.put(
        "/api/model-routing",
        json={
            "quick_fallback_models": ["model id with spaces"],
            "quality_fallback_models": [],
        },
    )

    assert response.status_code == 422


def test_update_rejects_too_many_fallback_attempts():
    client, _, _ = _client()

    response = client.put(
        "/api/model-routing",
        json={
            "quick_fallback_models": [],
            "quality_fallback_models": [],
            "fallback_max_attempts": 11,
        },
    )

    assert response.status_code == 422


def test_update_does_not_trigger_remote_model_discovery(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "openjarvis.core.paths.get_config_path",
        lambda: tmp_path / "config.toml",
    )
    config = JarvisConfig()
    inner = FakeInferenceEngine()

    def unexpected_discovery():
        raise AssertionError("Settings save must not make a remote discovery request")

    inner.list_models = unexpected_discovery
    engine = AdaptiveFailoverEngine(
        inner, config.intelligence, primary_model="primary-model"
    )
    client = TestClient(
        create_app(
            engine, "primary-model", engine_name="adaptive_failover", config=config
        )
    )

    response = client.put(
        "/api/model-routing",
        json={
            "quick_fallback_models": ["quick-model"],
            "quality_fallback_models": ["quality-model"],
            "free_endpoint_confirmed": True,
        },
    )

    assert response.status_code == 200


def test_update_requires_free_endpoint_confirmation(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "openjarvis.core.paths.get_config_path",
        lambda: tmp_path / "config.toml",
    )
    client, _, _ = _client()

    response = client.put(
        "/api/model-routing",
        json={
            "quick_fallback_models": ["quick-model"],
            "quality_fallback_models": [],
            "free_endpoint_confirmed": False,
        },
    )

    assert response.status_code == 422
    assert "labeled Free Endpoint" in response.json()["detail"]
