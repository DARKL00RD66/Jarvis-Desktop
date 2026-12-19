"""API routes for task-aware NVIDIA NIM model fallback settings."""

from __future__ import annotations

import re
import threading
from pathlib import Path
from typing import List

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/model-routing", tags=["model-routing"])
_CONFIG_WRITE_LOCK = threading.Lock()
_MODEL_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/_-]{0,199}$")


class ModelRoutingUpdate(BaseModel):
    quick_fallback_models: List[str] = Field(default_factory=list)
    quality_fallback_models: List[str] = Field(default_factory=list)
    quality_fallback_to_quick: bool = True
    fallback_max_attempts: int = Field(default=3, ge=1, le=10)
    free_endpoint_confirmed: bool = False


def _clean_model_list(values: List[str], field_name: str) -> List[str]:
    if len(values) > 20:
        raise HTTPException(
            status_code=422,
            detail=f"{field_name} accepts at most 20 model IDs.",
        )
    cleaned: List[str] = []
    seen: set[str] = set()
    for raw in values:
        model_id = raw.strip()
        if not model_id:
            continue
        if not _MODEL_ID.fullmatch(model_id):
            raise HTTPException(
                status_code=422,
                detail=f"Invalid NVIDIA NIM model ID in {field_name}: {model_id!r}",
            )
        if model_id not in seen:
            cleaned.append(model_id)
            seen.add(model_id)
    return cleaned


def _get_config(request: Request):
    config = getattr(request.app.state, "config", None)
    if config is None:
        from openjarvis.core.config import load_config

        config = load_config()
        request.app.state.config = config
    return config


def _cached_engine_key(engine, model_id: str) -> str | None:
    """Resolve model ownership without triggering remote model discovery.

    MultiEngine populates its ownership map during startup. Reading that cache
    keeps this settings endpoint responsive; it must not make a slow network
    call merely because a user opened or saved Settings.
    """
    current = engine
    visited: set[int] = set()
    while current is not None and id(current) not in visited:
        visited.add(id(current))
        engine_id = str(getattr(current, "engine_id", "")).lower()
        if engine_id == "adaptive_failover":
            # GuardrailsEngine delegates engine_id but stores its wrapped
            # runtime under _engine; AdaptiveFailoverEngine stores _inner.
            current = getattr(current, "_inner", None) or getattr(
                current, "_engine", None
            )
            continue

        model_key_map = getattr(current, "_model_key_map", None)
        if isinstance(model_key_map, dict):
            owner = model_key_map.get(model_id)
            return str(owner).lower() if owner is not None else None

        if engine_id == "nim":
            return "nim"
        current = getattr(current, "_inner", None) or getattr(
            current, "_engine", None
        )
    return None


def _validate_nim_candidates(engine, candidates: List[str]) -> None:
    for model_id in candidates:
        if _cached_engine_key(engine, model_id) != "nim":
            raise HTTPException(
                status_code=422,
                detail=(
                    f"{model_id!r} is not recognized as a model provided by "
                    "the configured NVIDIA NIM engine. Check its exact ID and "
                    "make sure NIM model discovery completed successfully."
                ),
            )


def _persist_settings(config, payload: ModelRoutingUpdate) -> None:
    import tomlkit

    from openjarvis.core.paths import get_config_path
    from openjarvis.security.file_utils import secure_write_text

    config_path = Path(
        getattr(config, "_config_path", None) or get_config_path()
    ).expanduser()
    with _CONFIG_WRITE_LOCK:
        if config_path.exists():
            try:
                document = tomlkit.parse(config_path.read_text(encoding="utf-8"))
            except Exception as exc:
                raise HTTPException(
                    status_code=500,
                    detail=f"Could not read the current Jarvis configuration: {exc}",
                ) from exc
        else:
            document = tomlkit.document()

        if "intelligence" not in document:
            document.add("intelligence", tomlkit.table())
        section = document["intelligence"]
        section["quick_fallback_models"] = payload.quick_fallback_models
        section["quality_fallback_models"] = payload.quality_fallback_models
        section["quality_fallback_to_quick"] = payload.quality_fallback_to_quick
        section["fallback_max_attempts"] = payload.fallback_max_attempts
        section["adaptive_routing_enabled"] = True

        try:
            secure_write_text(config_path, tomlkit.dumps(document))
        except Exception as exc:
            raise HTTPException(
                status_code=500,
                detail=f"Could not save Jarvis model routing settings: {exc}",
            ) from exc


@router.get("")
def get_model_routing_settings(request: Request):
    """Return the persisted quick/quality fallback preferences."""
    intelligence = _get_config(request).intelligence
    return {
        "adaptive_routing_enabled": bool(intelligence.adaptive_routing_enabled),
        "quick_fallback_models": list(intelligence.quick_fallback_models or []),
        "quality_fallback_models": list(intelligence.quality_fallback_models or []),
        "quality_fallback_to_quick": bool(intelligence.quality_fallback_to_quick),
        "fallback_max_attempts": int(intelligence.fallback_max_attempts),
    }


@router.put("")
def update_model_routing_settings(payload: ModelRoutingUpdate, request: Request):
    """Persist explicit NIM fallback allow-lists and update the live engine."""
    config = _get_config(request)
    quick = _clean_model_list(payload.quick_fallback_models, "quick_fallback_models")
    quality = _clean_model_list(
        payload.quality_fallback_models, "quality_fallback_models"
    )
    candidates = list(dict.fromkeys([*quick, *quality]))
    if candidates and not payload.free_endpoint_confirmed:
        raise HTTPException(
            status_code=422,
            detail=(
                "Confirm that every fallback model is currently labeled Free Endpoint "
                "in NVIDIA Build before saving this list."
            ),
        )
    engine = getattr(request.app.state, "engine", None)
    if engine is None:
        raise HTTPException(status_code=503, detail="Inference engine is unavailable.")

    _validate_nim_candidates(engine, candidates)
    if candidates:
        primary_model = str(getattr(request.app.state, "model", "") or "")
        if _cached_engine_key(engine, primary_model) != "nim":
            raise HTTPException(
                status_code=409,
                detail=(
                    "NVIDIA NIM fallback requires the active primary model to be "
                    "served by NVIDIA NIM. Select a NIM primary model first."
                ),
            )
    normalized = ModelRoutingUpdate(
        quick_fallback_models=quick,
        quality_fallback_models=quality,
        quality_fallback_to_quick=payload.quality_fallback_to_quick,
        fallback_max_attempts=payload.fallback_max_attempts,
    )
    _persist_settings(config, normalized)

    intelligence = config.intelligence
    intelligence.quick_fallback_models = quick
    intelligence.quality_fallback_models = quality
    intelligence.quality_fallback_to_quick = normalized.quality_fallback_to_quick
    intelligence.fallback_max_attempts = normalized.fallback_max_attempts
    intelligence.adaptive_routing_enabled = True

    # The desktop server normally wraps this engine during startup. Keep the
    # API resilient for custom server embeddings that did not create the
    # wrapper because their fallback lists were previously empty.
    if getattr(engine, "engine_id", "") != "adaptive_failover":
        from openjarvis.engine.adaptive_failover import AdaptiveFailoverEngine

        engine = AdaptiveFailoverEngine(
            engine,
            intelligence,
            primary_model=getattr(request.app.state, "model", ""),
        )
        request.app.state.engine = engine
    engine._quick_models = list(quick)
    engine._quality_models = list(quality)
    engine._quality_to_quick = normalized.quality_fallback_to_quick
    engine._max_attempts = normalized.fallback_max_attempts

    return {
        "status": "saved",
        "adaptive_routing_enabled": True,
        "quick_fallback_models": quick,
        "quality_fallback_models": quality,
        "quality_fallback_to_quick": normalized.quality_fallback_to_quick,
        "fallback_max_attempts": normalized.fallback_max_attempts,
        "pricing_note": (
            "The API verifies that configured IDs belong to NVIDIA NIM, but NVIDIA's "
            "model endpoint does not certify Free Endpoint pricing. Add only IDs "
            "currently marked Free Endpoint in NVIDIA Build."
        ),
    }


__all__ = ["router", "ModelRoutingUpdate", "_cached_engine_key"]
