"""NVIDIA NIM configuration and discovery tests."""

from __future__ import annotations

from openjarvis.core.config import JarvisConfig, load_config
from openjarvis.engine._discovery import _make_engine


def test_nim_host_and_fallback_lists_load_from_toml(tmp_path):
    config_path = tmp_path / "config.toml"
    config_path.write_text(
        """
[engine]
default = "nim"

[engine.nim]
host = "https://nim.example.test"

[intelligence]
default_model = "primary"
quick_fallback_models = ["quick"]
quality_fallback_models = ["quality"]
quality_fallback_to_quick = true
fallback_max_attempts = 2
adaptive_routing_enabled = true
""".strip(),
        encoding="utf-8",
    )

    load_config.cache_clear()
    try:
        config = load_config(config_path)
        assert config.engine.nim.host == "https://nim.example.test"
        assert config.intelligence.quick_fallback_models == ["quick"]
        assert config.intelligence.quality_fallback_models == ["quality"]
        assert config.intelligence.quality_fallback_to_quick is True
        assert config.intelligence.fallback_max_attempts == 2
        assert config.intelligence.adaptive_routing_enabled is True
    finally:
        load_config.cache_clear()


def test_nim_engine_discovery_uses_configured_host():
    config = JarvisConfig()
    config.engine.nim.host = "https://nim.example.test"
    engine = _make_engine("nim", config)
    try:
        assert engine._host == "https://nim.example.test"
    finally:
        engine.close()


def test_nim_environment_host_overrides_configured_host(monkeypatch):
    monkeypatch.setenv("NIM_HOST", "http://localhost:8000")

    config = JarvisConfig()
    config.engine.nim.host = "https://nim.example.test"
    engine = _make_engine("nim", config)
    try:
        assert engine._host == "http://localhost:8000"
    finally:
        engine.close()
