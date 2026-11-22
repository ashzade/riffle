# Prompts

One file per prompt, versioned in the filename: `<name>.v<N>.md`. The loader
(`riffle/prompts.py`) picks the highest version unless a version is pinned in
config or code. Never inline prompt text in Python.

Format:

```
---
name: planner
version: 1
model: pro            # flash | pro -> which configured model to use
description: Stage 3 deck planning
---

## System
...

## User
... {{ numbered_sentences }} ...
```

Rules:

- Placeholders are `{{ snake_case }}`. Rendering fails loudly on a missing or
  unused variable.
- `partials/` holds shared text. `hard_rules.v1.md` is the constraint list from
  the spec and is injected into planner, judge and repair prompts, so the rules
  live in exactly one place.
- The file contents are hashed into the Gemini cache key, so editing a prompt
  invalidates cached responses for it. Bump the version instead of editing in
  place once you have baseline numbers you want to keep comparing against.
