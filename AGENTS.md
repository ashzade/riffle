## Development Workflow
- Always follow the `bigpowers` methodology for planning, coding, debugging, and verification in this repository.
- Before starting any task or after an interruption, read `specs/state.yaml` and load the matching `bigpowers` skill (such as `survey-context`, `plan-work`, or the skill listed in `handoff.next_skill`).

## Front-End & UI Design Quality
- When creating or modifying any front-end, UI, layout, or styling code, load the `impeccable` skill and respect `PRODUCT.md` and `DESIGN.md` if present.
- After implementing front-end changes (before final verification), run an `impeccable` review pass (`audit` and `polish`) and execute `npx impeccable detect` on the modified UI files to catch anti-patterns, spacing/contrast issues, and layout bugs.
