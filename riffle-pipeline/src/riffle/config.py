"""Configuration loading.

Everything the spec asks to be configurable (model names, thresholds, card
limits) lives in ``config/default.yaml``. A run can override it with
``--config other.yaml`` (deep-merged) and with ``RIFFLE_*`` environment
variables using dotted paths, e.g. ``RIFFLE_CARDS_TARGET_MIN_CARDS=8``.
"""

from __future__ import annotations

import copy
import os
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any

import yaml

DEFAULT_CONFIG_PATH = Path(__file__).resolve().parents[2] / "config" / "default.yaml"

ENV_PREFIX = "RIFFLE_"

# Flat env name -> dotted config path. Handy for the common knobs.
ENV_ALIASES = {
    "RIFFLE_MODEL_FLASH": "gemini.flash_model",
    "RIFFLE_MODEL_PRO": "gemini.pro_model",
    "RIFFLE_OUT_DIR": "paths.out_dir",
    "RIFFLE_OFFLINE": "_offline",
    "GEMINI_API_KEY": "_gemini_api_key",
    "GOOGLE_API_KEY": "_gemini_api_key",
}


class ConfigError(Exception):
    pass


def _deep_merge(base: dict, overlay: Mapping) -> dict:
    out = copy.deepcopy(base)
    for key, value in overlay.items():
        if isinstance(value, Mapping) and isinstance(out.get(key), dict):
            out[key] = _deep_merge(out[key], value)
        else:
            out[key] = copy.deepcopy(value)
    return out


def _set_path(data: dict, dotted: str, value: Any) -> None:
    parts = dotted.split(".")
    node = data
    for part in parts[:-1]:
        nxt = node.get(part)
        if not isinstance(nxt, dict):
            nxt = {}
            node[part] = nxt
        node = nxt
    node[parts[-1]] = value


def _coerce(raw: str) -> Any:
    lowered = raw.strip().lower()
    if lowered in ("true", "false"):
        return lowered == "true"
    if lowered in ("null", "none", ""):
        return None
    try:
        return int(raw)
    except ValueError:
        pass
    try:
        return float(raw)
    except ValueError:
        return raw


def parse_dotenv(text: str) -> dict[str, str]:
    """Minimal KEY="value" parser: skips comments, strips quotes."""
    out: dict[str, str] = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key:
            out[key] = value
    return out


def dotenv_candidates(root: Path) -> list[Path]:
    """``.env`` next to the pipeline and next to the repo root (repo wins later)."""
    return [p / ".env" for p in (root, root.parent) if (p / ".env").exists()]


def env_with_dotenv(root: Path, env: Mapping[str, str]) -> dict[str, str]:
    """Overlay real environment on top of ``.env`` files; real env wins."""
    merged: dict[str, str] = {}
    for path in dotenv_candidates(root):
        merged.update(parse_dotenv(path.read_text(encoding="utf-8")))
    merged.update(env)
    return merged


class Config:
    """Read-only view over the merged config dict."""

    def __init__(self, data: dict[str, Any], root: Path, offline: bool = False):
        self._data = data
        self.root = root
        self.offline = offline

    # -- construction -------------------------------------------------------
    @classmethod
    def load(
        cls,
        path: str | Path | None = None,
        overlays: Iterable[str | Path] = (),
        env: Mapping[str, str] | None = None,
    ) -> Config:
        base_path = Path(path) if path else DEFAULT_CONFIG_PATH
        if not base_path.exists():
            raise ConfigError(f"config file not found: {base_path}")
        # ``.env`` files are read relative to the config location, so a checkout
        # works without exporting anything, while a real environment overrides it.
        dotenv_root = base_path.resolve().parent.parent
        env = env_with_dotenv(dotenv_root, os.environ if env is None else env)
        data = yaml.safe_load(base_path.read_text(encoding="utf-8")) or {}
        for overlay in overlays:
            overlay_path = Path(overlay)
            if not overlay_path.exists():
                raise ConfigError(f"override config not found: {overlay_path}")
            data = _deep_merge(data, yaml.safe_load(overlay_path.read_text(encoding="utf-8")) or {})

        root = dotenv_root
        offline = False
        api_key = None
        for name, value in env.items():
            if not name.startswith(ENV_PREFIX) and name not in ENV_ALIASES:
                continue
            dotted = ENV_ALIASES.get(name, name[len(ENV_PREFIX) :].lower().replace("__", "."))
            if dotted == "_offline":
                offline = _coerce(value) is True
                continue
            if dotted == "_gemini_api_key":
                api_key = value
                continue
            _set_path(data, dotted, _coerce(value))

        cfg = cls(data, root=root, offline=offline)
        cfg._api_key = api_key
        return cfg

    # -- access -------------------------------------------------------------
    def get(self, dotted: str, default: Any = None) -> Any:
        node: Any = self._data
        for part in dotted.split("."):
            if not isinstance(node, dict) or part not in node:
                return default
            node = node[part]
        return node

    def require(self, dotted: str) -> Any:
        sentinel = object()
        value = self.get(dotted, sentinel)
        if value is sentinel:
            raise ConfigError(f"missing config key: {dotted}")
        return value

    def section(self, dotted: str) -> dict[str, Any]:
        value = self.get(dotted, {})
        if not isinstance(value, dict):
            raise ConfigError(f"config key {dotted} is not a mapping")
        return value

    def path(self, dotted: str) -> Path:
        """Resolve a configured path relative to the project root."""
        raw = self.require(dotted)
        p = Path(raw)
        return p if p.is_absolute() else (self.root / p)

    @property
    def api_key(self) -> str | None:
        return getattr(self, "_api_key", None)

    @property
    def flash_model(self) -> str:
        return self.require("gemini.flash_model")

    @property
    def pro_model(self) -> str:
        return self.require("gemini.pro_model")

    def cost_per_mtoken(self, model: str) -> dict[str, float] | None:
        table = self.get("gemini.cost_per_mtoken", {}) or {}
        entry = table.get(model)
        return entry if isinstance(entry, dict) else None

    def as_dict(self) -> dict[str, Any]:
        return copy.deepcopy(self._data)

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"Config(root={self.root}, offline={self.offline})"
