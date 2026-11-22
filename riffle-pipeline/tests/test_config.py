"""Config loading, overrides, env aliasing."""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from riffle.config import Config, ConfigError, env_with_dotenv, parse_dotenv

ROOT = Path(__file__).resolve().parents[1]


def test_default_config_loads():
    cfg = Config.load(env={})
    assert cfg.offline is False
    assert cfg.require("cards.max_sentences_per_card") == 3
    assert cfg.require("cards.min_sentences_per_card") == 1
    assert cfg.require("validation.spacy_model") == "en_core_web_sm"
    assert cfg.pro_model and cfg.flash_model
    assert cfg.get("repair.does_not_exist", "fallback") == "fallback"


def test_env_overrides_use_dotted_paths():
    cfg = Config.load(env={"RIFFLE_cards.target_min_cards": "5", "RIFFLE_MODEL_PRO": "gemini-x"})
    assert cfg.get("cards.target_min_cards") == 5
    assert cfg.pro_model == "gemini-x"


def test_offline_alias_and_api_key():
    cfg = Config.load(env={"RIFFLE_OFFLINE": "true", "GEMINI_API_KEY": "k"})
    assert cfg.offline is True
    assert cfg.api_key == "k"


def test_overlay_deep_merges(tmp_path: Path):
    overlay = tmp_path / "o.yaml"
    overlay.write_text(yaml.safe_dump({"cards": {"target_max_cards": 40}}))
    cfg = Config.load(overlays=[overlay], env={})
    assert cfg.get("cards.target_max_cards") == 40
    assert cfg.get("cards.target_min_cards") == 12  # untouched keys survive the merge


def test_missing_config_raises(tmp_path: Path):
    with pytest.raises(ConfigError):
        Config.load(tmp_path / "nope.yaml", env={})


def test_paths_resolve_relative_to_project_root():
    cfg = Config.load(env={})
    assert cfg.root == ROOT
    assert cfg.path("paths.prompts_dir") == ROOT / "src" / "riffle" / "prompts"


def test_dotenv_files_are_parsed_and_env_overrides_them(tmp_path: Path):
    (tmp_path / ".env").write_text('# comment\nGEMINI_API_KEY="from-dotenv"\nOTHER=1\n\n')
    assert parse_dotenv('# comment\nGEMINI_API_KEY="from-dotenv"\nOTHER=1\n\n') == {
        "GEMINI_API_KEY": "from-dotenv",
        "OTHER": "1",
    }
    merged = env_with_dotenv(tmp_path, {"GEMINI_API_KEY": "from-env"})
    assert merged["GEMINI_API_KEY"] == "from-env", "a real environment variable wins"
    assert merged["OTHER"] == "1"


def test_config_picks_up_the_key_from_the_repo_env_file():
    """A checkout works with just the repo .env, no exporting."""
    cfg = Config.load(env={})
    if (ROOT.parent / ".env").exists():
        assert cfg.api_key
    else:  # pragma: no cover - CI without a checked-in .env
        assert cfg.api_key is None
    cfg = Config.load(env={})
    assert cfg.cost_per_mtoken("gemini-3.6-flash") is not None
    assert cfg.cost_per_mtoken("unknown-model") is None
