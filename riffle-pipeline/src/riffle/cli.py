"""`riffle` command line entrypoint.

Subcommands map onto spec stages. A stage that has not landed yet is reported
instead of silently doing nothing.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

from .config import Config
from .prompts import PromptBook

#: Populated as stages are implemented; keys are spec stages.
COMMANDS: dict[str, str] = {
    "doctor": "check config, prompts, API key and optional spaCy",
}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="riffle", description=__doc__)
    parser.add_argument("--config", type=Path, default=None, help="path to config yaml")
    parser.add_argument("--override", type=Path, action="append", default=[], help="extra config to merge")
    parser.add_argument("-v", "--verbose", action="store_true")
    parser.add_argument("--offline", action="store_true", help="do not call Gemini")
    sub = parser.add_subparsers(dest="command")

    doctor = sub.add_parser("doctor", help=COMMANDS["doctor"])
    doctor.add_argument("--json", action="store_true")

    for name, help_text in _planned_commands().items():
        stub = sub.add_parser(name, help=help_text)
        stub.set_defaults(stubbed=True)
    return parser


def _planned_commands() -> dict[str, str]:
    return {
        "curate": "stage 1: score candidate articles",
        "fetch": "stage 2: fetch + clean an article into numbered sentences",
        "plan": "stage 3: plan a deck with Gemini Pro",
        "validate": "stage 4: deterministic validators over a deck",
        "judge": "stage 5: LLM reader-test judge",
        "build": "stages 2-8: article -> validated deck JSON",
        "report": "stage 9: drop-rate / coverage metrics from the event log",
    }


def load_config(args: argparse.Namespace) -> Config:
    cfg = Config.load(args.config, args.override)
    if args.offline:
        cfg.offline = True
    return cfg


def load_prompts(cfg: Config) -> PromptBook:
    return PromptBook(cfg.path("paths.prompts_dir"))


def cmd_doctor(args: argparse.Namespace, cfg: Config) -> int:
    prompts = load_prompts(cfg)
    partial_text, partial_version, partial_sha = prompts.partial("hard_rules")
    report = {
        "config_root": str(cfg.root),
        "offline": cfg.offline,
        "api_key_present": bool(cfg.api_key),
        "flash_model": cfg.flash_model,
        "pro_model": cfg.pro_model,
        "prompts": prompts.manifest(),
        "hard_rules_partial": {"version": partial_version, "sha": partial_sha, "chars": len(partial_text)},
        "out_dir": str(cfg.path("paths.out_dir")),
        "warnings": [],
    }
    if not cfg.api_key and not cfg.offline:
        report["warnings"].append("GEMINI_API_KEY is not set; use --offline or set the key")
    try:
        import spacy  # noqa: F401

        report["spacy"] = True
    except Exception:  # noqa: BLE001 - optional dependency
        report["spacy"] = False
        report["warnings"].append("spaCy not installed: fragment check uses the heuristic fallback")

    if args.json:
        print(json.dumps(report, indent=2, sort_keys=True))
    else:
        for key, value in report.items():
            if key == "prompts":
                print("prompts:")
                if not value:
                    print("  (none yet)")
                for name, meta in value.items():
                    print(f"  {name}: v{meta['version']} ({meta['file']}, sha {meta['sha']})")
            else:
                print(f"{key}: {value}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    if not args.command:
        parser.print_help()
        return 2

    cfg = load_config(args)
    if getattr(args, "stubbed", False):
        print(
            f"`riffle {args.command}` is not implemented yet (see the phase plan in README.md)",
            file=sys.stderr,
        )
        return 3

    handlers = {"doctor": cmd_doctor}
    return handlers[args.command](args, cfg)


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
