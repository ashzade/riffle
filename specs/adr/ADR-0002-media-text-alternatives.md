# ADR-0002: Every `<img>` in the media viewer carries a written decorative-or-content decision

- **Status:** Accepted
- **Date:** 2026-12-06
- **Story:** e08s03 (specs/epics/e08-feed-structure-and-alternatives/e08s03-image-alternatives.md)
- **Amends:** ADR-0001 obligations 7 and 10 — obligation 7 ("text alternatives for Wikipedia media
  are thin … AA 1.1.1 needs a per-surface decision") is *discharged* by this record; obligation 10
  ("decorative surfaces are hidden … a decision worth naming") is *applied* to the two poster
  surfaces below. (The e08 capsule's `animation_boundary` block mislabels obligation 10 as reduced
  motion; reduced motion is ADR-0001 item 3, already shipped in e09.)
- **Method:** every `file:line` was read from this repository at commit 2431da6 (the e08s03 kickoff
  commit on `feat/e08s03-image-alternatives`).

## Context

ADR-0001 obligation 7 required a per-surface decorative-or-content decision for each `<img>` in the
reader, and the e08 epic carries it as exit criterion 3. At HEAD there are exactly four `<img>`
elements, all in `src/components/media/RiffleMediaViewer.tsx` (repo-wide `grep -n "<img" src/`
confirms no others outside comments) — plus two `document.createElement('img')` export bitmaps in
`src/utils/share.ts`, which this record decides as row 5. Two declare themselves decorative (`alt=""` + `aria-hidden`);
two are content images carrying `alt={card.title}` while a better description — `card.mediaCaption` —
ships through the pipeline unused.

Amendment (guard realignment, `fix-guard-alignment`): a later UI change added the up-next hero preview `<img>` on `SummaryCard.tsx` — a content image, decided as row 6 when the pinned-site guard tripped. The tree now carries exactly five `<img>` elements (four in the viewer, one on SummaryCard) plus the two `createElement('img')` export bitmaps. Earlier decisions are unchanged.

The material finding from planning: `mediaCaption` is not a future field. It is declared
(`src/types/index.ts:37`), populated from Wikipedia during sourcing
(`src/services/wikipediaService.ts:143`, `:286`, `:449`), delivered to the client
(`src/services/feedService.ts:211`, `:419`), and present in the shipped deck pool
(`data/contentPool.json` — hundreds of real captions). No component reads it. The honest-description
ladder `mediaCaption || card.title` therefore needs **zero upstream metadata edits**.

One structural trap the record must cover: the subject image's `aria-label`
(`RiffleMediaViewer.tsx:1291`) **silently overrides** its `alt` for assistive technology. Fixing
only `alt` would leave screen readers on today's weaker string, and the ADR's own constraint is
that no attribute may silently override the decided one.

## Decision

One decorative-or-content decision per surface, with the reason that makes it falsifiable:

| # | Surface (anchor at 2431da6) | Decision | Reason |
|---|---|---|---|
| 1 | Video poster `:1040-1042` (`alt=""` + `aria-hidden`) | **Decorative** | Transient pre-first-frame placeholder with `pointer-events-none`; the real video follows and is the content carrier. Announcing the poster would announce the same subject twice. |
| 2 | YouTube poster `:1187-1189` (`alt=""` + `aria-hidden`) | **Decorative** | Sits behind the live iframe (`z-10` under the player); the iframe is the content carrier. Same double-announcement argument as #1. |
| 3 | Subject image `:1281-1285` (`alt={card.title}`, `role="button"` `:1289`, `tabIndex={0}` `:1290`, `aria-label` `:1291`) | **Content — `card.mediaCaption \|\| card.title`** | This is the informational image: the deck's subject picture and the button that opens it. Its `aria-label` must name the *same* description as `alt` so neither attribute overrides the decided one. The aria-label keeps the `View full uncropped image:` action prefix (it is the button's name); the description portion uses the ladder. |
| 4 | Full-image modal `:1407-1409` (`alt={card.title}`) | **Content — `card.mediaCaption \|\| card.title`** | The enlarged informational view of the same subject; the dialog is the surface a sighted magnifier user reads, so its alt is the description itself, with no action prefix. The dialog's own accessible name (`Full image view: …`) stays title-based by design — it names the view, not the asset, so it need not track the ladder. |
| 5 | Share-card export bitmaps `src/utils/share.ts` (:88 background, :196 QR) | **Decorative (transient, offscreen)** | host `aria-hidden`, no alt | `document.createElement('img')` surfaces rasterized into a PNG offscreen (`left:-10000px`); never presented to any user or AT. The export host carries `aria-hidden` so its transient children cannot enter the accessibility tree mid-export. |
| 6 | Up-next hero preview `src/components/cards/SummaryCard.tsx` (added after 2431da6; `alt` derived from the next topic's display name) | **Content — `Preview for <display name>`** | The hero image previews the next deck's subject, so the alt names both the preview and its subject (`Preview for ${nextTopic.displayName}`, falling back to `Next topic preview` when no name resolves). With no image candidate the surface renders a designed gradient empty state (`aria-hidden`) instead, so an unlabelled image never reaches the reader. |
| 7 | Eval curation slide preview `src/components/eval/EvalCurateView.tsx` `SlideImage` (added by the eval-studio work; `alt={slide.headline \|\| \`${detail.title} slide ${slide.slideIndex}\`}`) | **Content — slide headline, falling back to `<title> slide <n>`** | An internal evaluation surface, but the image is the slide's actual media and the alt names what it shows — the headline, or the owning topic and slide position when no headline resolves. The `yt:`/`!src`/`failed` branches render text/icon placeholders instead of an image, so no unlabelled image reaches the operator. |

**The ladder:** both content sites render `card.mediaCaption || card.title`. Cards without a
caption degrade to today's behavior (title), never to an empty alt on a content image. That is the
whole change surface: two attribute values and one aria-label reconciliation.

**Why no upstream metadata change is required:** the caption column already exists end-to-end
(declare → populate → deliver → shipped pool). The only missing link was a component reading it.
Enriching captions for cards that lack them is a data-pipeline story (explicitly out of scope here).

## Consequences

- `tests/mediaAltPolicy.test.ts` pins the six-row contract — each surface's alt/aria-hidden
  shape — plus a guard: any new `<img>` tag or `createElement('img')` in `src/` fails the test.
  Clearing the guard is two steps: record the decision here, then update the guard's expected
  count and site list in the test. The guard forces the decision; it does not read this file, and it
  does not prescribe the answer.
- The subject-image button's accessible name keeps its action prefix and gains the caption ladder;
  axe's `button-name` and the e08s02 no-drag probe (which keys on `View full uncropped image`)
  are unaffected in shape. The frozen control in `scripts/a11y-audit.sh` that pins the rendered
  label `View full uncropped image: The Voynich Manuscript` is a downstream consumer of this row's
  name string: it holds only while that pinned card's hook carries no `mediaCaption` (true at
  2431da6 — verified); a caption-bearing hook card requires re-freezing the control.
- Decorative surfaces stay `aria-hidden`: obligation 10's IntroCard reasoning, applied rather than
  re-invented.
- Residual risk, accepted: a future decorative background image added as `<img>` trips the
  guard's red — by design, with the test message naming the site so the decision is one ADR row
  (and one guard-count update) away. The guard covers literal `<img` tags and
  `createElement('img')` in `src/**` `.ts/.tsx/.js/.jsx`; CSS backgrounds and server-rendered
  HTML escape it.