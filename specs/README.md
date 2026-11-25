# Specs

All planning documents for this project. Bigpowers cockpit.

- `state.yaml` — session cockpit; read first, update on handoff.
- `product/` — vision, scope, glossary.
- `tech-architecture/` — tech stack, plans, security.
- `epics/` — epic capsules (`eNN-slug/`); `epics/archive/` for shipped.
- `plans/` — implementation plans.
- `verifications/` — verify-work evidence.
- `bugs/` — `registry.yaml` + `BUG-*.md`.
- `adr/` — architecture decision records.

Gate: `bash scripts/validate-specs-yaml.sh` (green once `release-plan.yaml` has ≥1 epic).
