"""Versioned prompt files.

Spec: "Keep prompts in versioned files, not inline strings." Each prompt is a
markdown file next to this module named ``<name>.v<N>.md``:

    ---
    name: planner
    version: 1
    model: pro
    description: Stage 3 deck planning
    ---

    ## System
    ...

    ## User
    Sentences:
    {{ numbered_sentences }}

Placeholders are ``{{ snake_case }}`` (no ``str.format`` brace clashes with JSON
examples in prompts). The file content is hashed into the Gemini cache key, so
editing a prompt invalidates the cache for it automatically.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path

_FRONT_MATTER = re.compile(r"\A---\n(.*?)\n---\n", re.DOTALL)
_SECTION = re.compile(r"^##\s+([A-Za-z_ ]+)\s*$", re.MULTILINE)
_PLACEHOLDER = re.compile(r"\{\{\s*([a-z0-9_]+)\s*\}\}")


class PromptError(Exception):
    pass


@dataclass(frozen=True)
class Prompt:
    name: str
    version: int
    model_role: str
    description: str
    system: str
    user_template: str
    path: Path

    @property
    def sha(self) -> str:
        digest = hashlib.sha256()
        digest.update(self.system.encode("utf-8"))
        digest.update(b"\x00")
        digest.update(self.user_template.encode("utf-8"))
        return digest.hexdigest()[:16]

    def placeholders(self) -> set[str]:
        return set(_PLACEHOLDER.findall(self.system)) | set(_PLACEHOLDER.findall(self.user_template))

    def render(self, **variables: object) -> tuple[str, str]:
        missing = self.placeholders() - set(variables)
        if missing:
            raise PromptError(f"prompt {self.name} v{self.version} missing variables: {sorted(missing)}")
        extra = set(variables) - self.placeholders()
        if extra:
            raise PromptError(f"prompt {self.name} v{self.version} unused variables: {sorted(extra)}")

        def sub(text: str) -> str:
            return _PLACEHOLDER.sub(lambda m: str(variables[m.group(1)]), text)

        return sub(self.system).strip(), sub(self.user_template).strip()


def _parse(path: Path) -> Prompt:
    raw = path.read_text(encoding="utf-8")
    match = _FRONT_MATTER.match(raw)
    if not match:
        raise PromptError(f"{path.name}: missing YAML front matter")
    meta = {}
    for line in match.group(1).splitlines():
        if ":" in line:
            key, _, value = line.partition(":")
            meta[key.strip()] = value.strip()

    name_from_file, version_from_file = _name_version(path)
    name = meta.get("name", name_from_file)
    version = int(meta.get("version", version_from_file))

    body = raw[match.end() :]
    sections: dict[str, str] = {}
    marks = list(_SECTION.finditer(body))
    if not marks:
        raise PromptError(f"{path.name}: no '## System' / '## User' sections")
    for i, mark in enumerate(marks):
        end = marks[i + 1].start() if i + 1 < len(marks) else len(body)
        sections[mark.group(1).strip().lower()] = body[mark.end() : end].strip()

    if "system" not in sections:
        raise PromptError(f"{path.name}: missing '## System' section")
    return Prompt(
        name=name,
        version=version,
        model_role=meta.get("model", "flash"),
        description=meta.get("description", ""),
        system=sections.get("system", ""),
        user_template=sections.get("user", ""),
        path=path,
    )


def _name_version(path: Path) -> tuple[str, int]:
    stem = path.name.removesuffix(".md")
    match = re.match(r"(.+)\.v(\d+)$", stem)
    if match:
        return match.group(1), int(match.group(2))
    return stem, 1


class PromptBook:
    """Discovers and resolves prompt files under a directory.

    ``partials/`` holds shared text (the hard-rules block is quoted by the
    planner, judge and repair prompts); it is not a prompt on its own.
    """

    def __init__(self, directory: Path):
        self.directory = Path(directory)
        if not self.directory.is_dir():
            raise PromptError(f"prompts directory not found: {self.directory}")
        self._by_name: dict[str, dict[int, Prompt]] = {}
        for path in sorted(self.directory.glob("*.md")):
            if path.name == "README.md":
                continue
            prompt = _parse(path)
            self._by_name.setdefault(prompt.name, {})[prompt.version] = prompt

    def get(self, name: str, version: int | None = None) -> Prompt:
        if name not in self._by_name:
            raise PromptError(f"no prompt named {name!r}; available: {sorted(self._by_name)}")
        versions = self._by_name[name]
        if version is None:
            version = max(versions)
        if version not in versions:
            raise PromptError(f"prompt {name!r} has no version {version}; available: {sorted(versions)}")
        return versions[version]

    def partial(self, name: str, version: int | None = None) -> tuple[str, int, str]:
        """Return (text, version, sha) for ``partials/<name>.v<N>.md``."""
        folder = self.directory / "partials"
        candidates = sorted(folder.glob(f"{name}.v*.md"))
        if not candidates:
            raise PromptError(f"no partial named {name!r} in {folder}")
        if version is None:
            path = candidates[-1]
        else:
            matches = [p for p in candidates if _name_version(p)[1] == version]
            if not matches:
                raise PromptError(f"partial {name!r} has no version {version}")
            path = matches[0]
        text = path.read_text(encoding="utf-8").strip()
        return text, _name_version(path)[1], hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]

    def names(self) -> list[str]:
        return sorted(self._by_name)

    def manifest(self) -> dict[str, dict[str, object]]:
        """name -> {version, sha, file}; recorded in deck output for reproducibility."""
        out: dict[str, dict[str, object]] = {}
        for name, versions in self._by_name.items():
            prompt = versions[max(versions)]
            out[name] = {
                "version": prompt.version,
                "sha": prompt.sha,
                "file": prompt.path.name,
            }
        return out
