# SmartScroll: Overall Product Improvements

## Context for the agent
SmartScroll is a mobile-first app for "guilt-free scrolling" through bite-sized, interesting facts on odd topics, using mixed media (video, images, text). Its pitch has three parts:

1. **Discover:** move between topics quickly and skip what doesn't hook you.
2. **Go Deeper:** swipe left on any topic for deeper facts.
3. **You Shape Your Feed:** deep dives train a *living feed*, so the best user-promoted content rises for you and for others.

Its two trust commitments: **No AI Summarization** (original source material only) and **Creative Commons media** with clear links to the origin.

This document covers product and system-level improvements, as opposed to screen-level UI fixes (those are in a separate brief). Before building, review the existing data model, feed/ranking logic, and analytics, and propose a short implementation plan for each section in the PR description or a design note. Where a decision needs a product owner (marked **Decision needed**), choose a sensible default, make it configurable, and flag it.

---

## 1. Make the living feed visible and controllable
The feed adapts to deep dives, but users cannot see or steer it. That undermines the third pillar of the pitch.

**1.1 Lightweight feedback controls**
- Add per-topic actions: **Save**, **More like this**, **Less like this**.
- Place them on the end-of-topic screen, and make them reachable from a card overflow menu.
- Store them as explicit signals, distinct from implicit signals (dwell time, Go Deeper, completion).

**1.2 Explain why a topic appears**
- On each upcoming topic (the "Up Next" card and any feed preview), show a short reason: "Because you explored Ancient Engineering", "Popular with readers who went deeper on X", "Something different".
- Reasons must be generated from real ranking inputs, not invented. If no honest reason exists, show nothing.

**1.3 Exploration vs. exploitation**
- Reserve a fraction of each session (default ~20%, configurable) for topics outside the user's inferred interests, labeled as such ("Wildcard"). This prevents the feed from collapsing into a narrow loop and supports the "discover odd topics" promise.

**1.4 User control over personalization**
- Add a simple "Your interests" view listing inferred topic areas with the option to remove or boost each one.
- Add "Reset my feed". Add a clear statement of what is and isn't stored.

**1.5 "Was this worth it?" prompt**
- At the end of a topic, show an optional one-tap rating (e.g. thumbs up / meh). Show it at most once every few topics to avoid fatigue.

**Acceptance:** A user can see why the next topic was chosen, change what they get more or less of, and see the change reflected within the same session.

---

## 2. Ranking: promote genuine, user-validated content
The pitch says deep dives "promote the best stories". Define the quality signal carefully so it rewards genuine interest, not just compulsion.

- Build a per-topic and per-card quality score from: completion rate, Go Deeper rate, saves, explicit positive and negative feedback, shares, and return visits.
- **Weight deliberate actions (saves, deep dives, "more like this") above passive ones (dwell time, autoplay watch time).** Avoid optimizing purely for time spent, which would contradict "guilt-free".
- Add a cold-start strategy for new topics: a guaranteed small exposure budget, so new content can be evaluated without being buried.
- Add basic anti-gaming protections (rate limits, dedupe by user and session).
- Log ranking inputs and outcomes so results can be audited.
- **Decision needed:** whether promotion is global, cohort-based, or personal-only. Default: blend personal signals with a global quality prior.

---

## 3. Protect the "No AI Summarization" promise
This promise is the product's differentiator, so it needs enforcement beyond a line of marketing copy.

- **Provenance on every text card:** store and display the source (document, page, author, URL). Every fact card should link to where it came from.
- Prefer **short quotes and tightly sourced paraphrases** with a citation over unsourced restatement. Add a content field for the exact source passage, and a visible "See source" action.
- **Editorial checks in the content pipeline:**
  - Flag absolute or unhedged claims ("definitively proved", "completely disappeared", "first ever", "only") for human review.
  - Flag cards with no source link.
  - Check for truncated sentences and mismatched counts before publishing.
- Add a review status per card (draft, verified, flagged) and only serve verified content by default.
- If any generative tooling is used internally in content production, the product copy must be accurate about it. **Decision needed:** align the marketing claim with actual practice.

---

## 4. Media licensing and attribution system
- Store structured license data per asset: creator, license type and version, source URL, and the date it was verified.
- Validate on ingest. Reject assets with missing or incompatible licenses (for example, treat NC or ND variants according to your intended use and make that policy explicit).
- Generate the attribution string from the structured data so the UI cannot drift from it.
- Add a periodic link-check job that detects dead source URLs and flags those assets.
- Provide a "Report an issue" action on media for licensing or accuracy problems.

---

## 5. Topic structure and content design
- Standardize the topic format: a hook card, a small number of fact cards, optional media cards, then takeaways. Make card counts consistent within a topic and ensure the **declared total always matches** the actual card list.
- Set content guidelines for bite-size: one idea per card, an upper word limit for body text (for example ~45 words), and a clip-length cap for videos with a "watch full" link.
- **Go Deeper** should have a defined structure: 3 to 6 deeper cards per topic, each sourced, with a clear way back to the main track. Track deep dive depth as a ranking signal.
- Give each topic a small set of related topics so "Up Next" and Go Deeper recommendations can draw on a graph of related topics, not only popularity.

---

## 6. Sessions, pacing, and "guilt-free" design
The positioning invites features that make scrolling feel intentional.

- Add an optional **session summary** when the user leaves: topics explored, deep dives, and what they saved.
- Add a gentle **natural stopping point** (for example after ~10 topics: "You've explored 10 topics. Keep going or save for later?"). Never use manipulative retention patterns.
- Add a **Saved / Library** area for returning to topics, with a simple way to share a topic as a link.
- Optionally add a "daily odd topic" for habit formation without streak pressure. **Decision needed.**

---

## 7. Sharing and growth
- Make each topic and each card shareable by URL, with proper link previews (title, hook sentence, image).
- Sharing a card should deep-link into the topic at that card for people who have no account.
- Keep share previews free of tracking parameters that identify the sharer unless the user opts in.

---

## 8. Analytics and measurement
Track these events, and keep personally identifying data minimal:

- topic_view, card_view, card_dwell, topic_complete, go_deeper_open, go_deeper_complete
- save, more_like_this, less_like_this, share, wiki_click, source_click
- feed_reason_shown, feed_reason_clicked
- onboarding_completed, gesture_used (up, down, left, button), gesture_error (user swipes the wrong direction)

Dashboards and metrics to define:
- Topic completion rate, deep dive rate, return rate (D1 and D7), saves per session
- Share of sessions ending at a natural stopping point (versus abandoning mid-topic)
- Whether "more like this / less like this" usage correlates with retention

---

## 9. Privacy and transparency
- Explain in plain language what the feed learns from and how to reset it.
- Support anonymous use, with an optional account for syncing saves and preferences.
- Avoid collecting more than the ranking and analytics above need.

---

## Suggested sequencing
1. **Foundation:** content data model (provenance, license, review status, consistent card counts) and event tracking.
2. **Trust:** editorial checks, attribution generation, and link-checking.
3. **Feed visibility:** explicit feedback controls and "why you're seeing this" reasons.
4. **Ranking:** quality score, cold-start budget, and exploration slots.
5. **Retention features:** Saved/Library, session summary, natural stopping points.
6. **Growth:** sharing with link previews.

## Definition of done
- Each section has a short written implementation plan or design note, with open decisions listed explicitly.
- New data fields have migrations and backward-compatible defaults for existing content.
- Ranking changes are behind a feature flag, with logging to compare against the current behavior.
- The PR description lists what was implemented, what was deferred, and every **Decision needed** item with the default chosen.
