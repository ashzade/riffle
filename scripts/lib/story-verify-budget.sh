#!/usr/bin/env bash
# story: e06s03
# Verify-timeout tiers for run-story-verify.sh, in their own sourced file so a test can ask them
# directly. The sibling story-verify-memo.sh uses the same include guard.

if [ -n "${STORY_VERIFY_BUDGET_LOADED:-}" ]; then return 0; fi
STORY_VERIFY_BUDGET_LOADED=1

# A hung unit test must die fast, so 120s is the default. The tiers above it exist because a budget
# shorter than the work is not a hang detector — it is a gate that can never pass.
VERIFY_TIMEOUT_SECONDS="${VERIFY_TIMEOUT_SECONDS:-120}"

# Browser-bound verifies: tests/a11yGate.test.ts starts a Chromium per case and measures ~305s end to
# end, and a run cut off mid-flight leaves that Chromium answering on its CDP port, which then makes
# every later a11y run correctly refuse to grade "a browser we did not launch". One story's budget
# poisoning unrelated gates is the reason this tier is per-class and not a global raise.
VERIFY_TIMEOUT_BROWSER_SECONDS="${VERIFY_TIMEOUT_BROWSER_SECONDS:-600}"

# Aggregate gates get their own ceiling because the budget has to cover the chain a verify actually
# runs, not the class of one of its legs. `npm run check` is lint + typecheck + deploy:check +
# a11y:audit (~80s measured); `npm run test:coverage` is the whole suite under the coverage gate
# (~590s measured); `npm run feed:audit:battery` is 44 mutation controls (~100s measured). e06s03#7
# chains all three (~770s measured) and names none of the browser scripts in its text, so the browser
# patterns below cannot see it and the 120s unit budget killed a verify that passes on its own.
VERIFY_TIMEOUT_AGGREGATE_SECONDS="${VERIFY_TIMEOUT_AGGREGATE_SECONDS:-1800}"

verify_budget_for() {
  case "$1" in
    *'npm run check'*|*'npm run test:coverage'*|*'npm run a11y:audit'*|*'npm run feed:audit:battery'*)
      printf '%s' "$VERIFY_TIMEOUT_AGGREGATE_SECONDS"
      return ;;
  esac
  case "$1" in
    *a11yGate.test.ts*|*a11ySurface.test.ts*|*a11y-audit.sh*|*headless-browser.mjs*)
      printf '%s' "$VERIFY_TIMEOUT_BROWSER_SECONDS"
      return ;;
  esac
  printf '%s' "$VERIFY_TIMEOUT_SECONDS"
}
