"""Make `import riffle` work straight from a checkout, without installing."""

import sys
from pathlib import Path

import pytest

SRC = Path(__file__).resolve().parent / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))


# Everything ``config/default.yaml`` puts under the checkout's ``out/``. ``paths.prompts_dir`` is
# deliberately absent: prompts are input, and reading them from a scratch directory would just
# fail.
OUTPUT_KEYS = {
    "paths.out_dir",
    "paths.cache_dir",
    "paths.decks_dir",
    "paths.published_dir",
    "paths.events_log",
    "paths.reports_dir",
}


@pytest.fixture(autouse=True, scope="session")
def _scratch_output(tmp_path_factory):
    """No test writes into the repository's own ``out/`` directory.

    Every output path in the shipped config is relative to the checkout, so an offline judge,
    repair or quality test appends its invented rows to the real ``out/events.jsonl`` — the log
    ``riffle report`` is read from, and the log section 9's metrics are measured on — and leaves
    decks in the real ``out/decks``. Test fixtures are not measurements, and a developer's cost and
    drop-rate numbers should not move because someone ran ``pytest``.

    Relative output paths are re-rooted at a scratch directory with their shape intact, so
    ``out_dir / "decks"`` is still where the loop looks (it joins rather than reading
    ``decks_dir``, and the two have to agree). A path a caller made absolute — which is how a test
    aims its own log at ``tmp_path`` — is left exactly as given.

    The one test that reads the developer's real log is left alone, and skips where there is no
    log. That is what CI is.
    """
    from riffle import config as config_module

    repo_root = SRC.parent
    scratch = tmp_path_factory.mktemp("out")
    original = config_module.Config.path

    def path(self, dotted: str) -> Path:
        resolved = original(self, dotted)
        if dotted in OUTPUT_KEYS:
            try:
                relative = resolved.relative_to(repo_root)
            except ValueError:
                # Not inside the checkout: a caller that made the path absolute, or a test whose
                # config root is already its own temporary directory. Both are deliberate.
                return resolved
            return scratch / relative
        return resolved

    config_module.Config.path = path
    try:
        yield scratch
    finally:
        config_module.Config.path = original
