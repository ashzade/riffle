# Riffle: Revisions to `implementation_plan.md`

This addendum amends the existing plan ("Smart Intro Cadence & Fresh-First Feed with Skipped Topic Resurfacing"). Where this document conflicts with the plan, **this document wins**. Everything not mentioned here stays as written in the plan.

Global UI rule for every change below: **no new pills, badges, chips, or status dots.** Any new label or hint is unboxed text, matching the existing `feedReason` slot on `NarrativeHookCard`.

Make every threshold a named constant in one config module so values can be tuned without code changes.

---

## 1. Resurface cooldown: 24 hours

**Replaces:** the 15-minute cooldown for skipped topics.

- A skipped topic becomes eligible to resurface only **24 hours or more** after it was last seen (`now - lastSeenAt >= RESURFACE_COOLDOWN_MS`, default `24 * 60 * 60 * 1000`).
- A skipped topic is never resurfaced in the same session it was skipped in.
- The cap of **2 resurface appearances** per topic stays. After the second, the topic is retired from the skipped pool.
- The skipped and engaged definitions in the plan (`lastIndex <= 1`, not completed, saved, shared, or feedback) are unchanged.
- Update `seenIds` and `skippedIds` categorization to use the new cooldown. Update any tests that assume 15 minutes.

**Acceptance:** a topic skipped at 10:00 is not returned in any `/api/feed` response before 10:00 the next day, and is retired after two resurfaces.

---

## 2. Intro return interval: 14 days

**Replaces:** the 7-day threshold.

- `shouldShowIntro` is `true` if `!introSeenAt` or `now - lastVisitAt >= INTRO_RETURN_DAYS` where `INTRO_RETURN_DAYS = 14`.
- Deep links (`?t=`) still bypass the intro.
- Update the flow diagram, copy, and tests that reference 7 days.

---

## 3. Thumbs-down: no undo

No undo toast. A thumbs-down remains an immediate, permanent personal mute as the plan specifies. Nothing to change.

---

## 4. Improved thumbs-down feed algorithm

**Replaces:** Decision 3 in the plan ("Strengthening Global Impact of Thumbs-Down").

### Goals

- A thumbs-down is an immediate, certain **personal** mute for that user.
- Its effect on **everyone else** is calibrated, so a niche or odd topic is not buried by one person's taste, and a genuinely poor topic still sinks.
- Resistant to brigading, to users who thumbs-down everything, and to noisy early data.
- Penalized topics can recover.

### Layer A: personal effect (immediate)

1. Mute the topic for this device or user permanently, and evict it from the fresh-feed cache and skipped pool (as in the plan).
2. **Soft tag penalty:** for each tag or category on the topic, subtract a small amount from the user's interest affinity. Use exponential decay with a half-life of about 30 days, and a floor so no category drops below `0.3x` of its normal weight. One thumbs-down must never remove a whole category.
3. **Short-term session dampening:** for the next 10 slots, down-rank topics that share 2 or more tags with the downvoted topic.

### Layer B: global effect (calibrated)

Compute these per topic on the server, inside `MetricsStore` and `QualityScore`.

**1. Count only meaningful impressions.** An impression counts when the hook card was visible for at least 1 second. Fast flicks don't dilute or inflate the rate.

**2. Weighted votes.** Each thumbs-down has a weight `w` between 0 and 1:
- `w = voterReliability × fitFactor × recency`
- `voterReliability = 1 / (1 + max(0, userDownRate / catalogDownRate - 2))`. A user who downvotes far more than average counts for less. Cap at one vote per user per topic.
- `fitFactor = 1.0` normally, and `0.5` if the user's affinity for the topic's category was below the user's median when they voted ("not for me" is weaker evidence than "bad topic").
- `recency = 0.5 ^ (ageInDays / 90)`, so old votes fade and topics can recover.

**3. Bayesian smoothing.** Let `μ` be the catalogue-wide weighted dislike rate, and `k` a prior strength (default 30 impressions).
- `dislikeRate = (weightedDown + k·μ) / (impressions + k)`
- `relativeDislike = dislikeRate / μ`

New topics start near the catalogue average, and a few early votes can't swing them.

**4. Disapproval dampener.**
- `dampener = max(DAMPENER_FLOOR, 1 / (1 + γ · max(0, relativeDislike - 1)))`
- Defaults: `γ = 0.6`, `DAMPENER_FLOOR = 0.25`.
- `globalQuality = baseQuality × dampener`.
- Topics at or below the catalogue average dislike rate are not penalized at all.

**5. Anchor exclusion.** Exclude a topic from the Slot 1 top-quality bracket when `relativeDislike >= 2` and `impressions >= 50`. It can still appear in later slots.

**6. Probation and recovery.** Reserve about 5% of mid-feed slots for penalized topics so they keep collecting fresh evidence. If new data brings `relativeDislike` back under 1.5, the dampener relaxes automatically.

**7. Review queue.** Topics with `relativeDislike >= 2.5` and `impressions >= 100` go to an editorial review list, since a persistently disliked topic may have an accuracy or quality problem.

### Optional (default off, behind a flag)

After a thumbs-down, an unboxed, dismissible text prompt can offer **"Not for me"** or **"Inaccurate or low quality"**. "Not for me" sets `fitFactor = 0.25` for the global effect (personal mute is unchanged). "Inaccurate or low quality" sets it to `1.0`. With no answer, the default weights above apply. Ship the algorithm without this prompt first, and enable it only if the data shows too much noise.

### Acceptance

- A user's thumbs-down never shows that topic to them again.
- A topic with fewer than about 30 impressions is penalized only slightly, regardless of vote count.
- A user who thumbs-downs most of what they see has a measurably smaller effect on global scores.
- A penalized topic's score recovers when votes stop and the 90-day decay applies.
- All formulas are unit tested with fixed inputs, and parameters (`k`, `γ`, floor, half-lives, thresholds) are configurable.

---

## 5. Freshness pools: new arrivals, wildcard, and variety

**Adds to:** the "Partition & Blend" step of the server feed engine. Previously there were two pools (fresh and skipped).

### Pools for a 10-topic batch (defaults, configurable)

| Pool | Count | Definition | Reason text (unboxed) |
| --- | --- | --- | --- |
| Anchor | 1 (Slot 1) | Fresh, unseen, high quality, relevant to the user's recent interests, passes the dislike exclusion | none, or "Because you explored X" |
| New arrivals | up to 2 | Added since `lastVisitAt` and not older than 14 days | "New since your last visit" |
| Skipped (resurfaced) | up to 2 (Slots 4 and 8) | As in the plan, with the 24-hour cooldown | "Skipped earlier — still curious?" |
| Wildcard | up to 2 | Unseen, quality above median, user affinity below median | "Something different" |
| Matched fresh | remainder | Unseen, ranked by interest match and quality | none |

If a pool is empty, its slots fall back to matched fresh topics. If the user has seen most of the catalogue, shift slots toward new arrivals and skipped topics. Never repeat completed topics to fill a batch.

### Variety rules

- No more than 2 consecutive topics from the same category.
- Avoid 3 or more consecutive topics with the same dominant media type (video, image, text-led).
- Placement must be deterministic for a batch, so Back and forward navigation never reshuffles an already-delivered batch.

---

## 6. Contextual tips, metrics, and rollout

### Contextual tips

Small, unboxed, dismissible text hints (no pills). Each tip is shown at most twice, dismissal is permanent for that tip, and at most one tip appears per session. Never show a tip on the first topic of a session.

- **Help gesture hint (needed because the `?` button is removed):** on the first 3 repeat visits, show a subtle line on Slide 0, such as "Swipe right for help". Stop once the user has used the gesture once.
- **Next-only user:** after 3 sessions of tapping Next and never swiping, show "Swipe up for a new topic".
- **Go Deeper not discovered:** after 3 completed topics with no swipe-left, show "Swipe left to go deeper".
- **Feedback unused:** after 5 topics with no feedback action, show a one-line note on how Save and More or Less like this shape the feed.

Store tip state in `localStorage` as `tipsShown: { [tipId]: { count, dismissed } }`, and gesture counts per session and lifetime.

### Metrics

Add telemetry and dashboards for:
- Day-1, Day-7, and Day-30 return rate.
- Intro dismissal rate, and help-gesture usage.
- Gesture adoption before and after each tip.
- Skip rate on resurfaced cards versus first-time cards.
- Completion and Go Deeper rate by pool (anchor, new, skipped, wildcard, matched).
- Thumbs-down rate by pool (a guard against annoying repeats).
- Share of topics under dampening, and the recovery rate.

### Rollout

Put each of these behind its own feature flag, and compare against the current behavior:
1. Intro cadence and the help gesture.
2. Fresh-feed cache.
3. Pools, variety rules, and the 24-hour resurfacing.
4. New thumbs-down algorithm (Layers A and B), initially in **shadow mode**: compute the new scores and log them next to the current scores for a period before they affect ranking.
5. Contextual tips.

---

## 7. Remove the `?` button; swipe-right on Slide 0 is the help gesture

**Replaces:** the `?` help icon in the bottom footer.

- **Remove** the `?` button from `TopicCardFooter`, with its hit target and styles. The footer returns to its previous layout. The accessible name and touch-target requirements for the remaining controls are unchanged.
- **Keep** the swipe-right-on-Slide-0 gesture as specified in the plan: a deliberate right swipe (`dx > 45px`, horizontally dominant) on `activeFactIndex === 0` calls `onOpenHelp('swipe')` instead of `GESTURE_ERROR('right')`. The overlay slides in from the left, and closes via swipe left, a "Back to topic" control inside the overlay, or `Escape`, restoring the exact topic and slide index.
- **Accessibility (required, since there is no visible button):**
  - Keyboard: pressing `?` or `H` opens help, and `ArrowRight` on Slide 0 does the same on desktop.
  - Screen reader and keyboard users get a visually hidden, focusable "How Riffle works" control that triggers the same overlay. It adds no visible chrome.
  - Pointer devices on desktop support a horizontal drag equivalent.
- Update the intro and help copy so the gesture is described ("Swipe right on a topic's first card for help").
- Because the gesture is hidden, the help gesture hint in section 6 is part of this change and must ship with it.
- Update the plan's sections on the footer, the thumb zone, and the flow diagram to remove references to the `?` button.

---

## Definition of done

- Sections 1, 2, 4, 5, 6, and 7 are implemented behind flags where noted, and the plan's unchanged parts still work.
- Unit tests cover the thumbs-down formulas, the cooldown logic, the pool composition, and the tip caps.
- No new pill or badge UI exists anywhere in the diff.
- The PR description lists each section, what was implemented, what was deferred, and the default value of every configurable threshold.
