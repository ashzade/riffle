# VERIFICATION — media-failure reporting noise check (negative result)

Date: 2026-12-11. Code state: `main` @ `9e77585`. Kanban: t_e0c5cd95 (parent verification
t_fc74f7c1). This note is the durable record of the audit question "is broken-media
reporting noisy?" — the verdict itself existed only in the body of unmerged commit
`66b0c92` (branch `riffle/t_3df441b0-implement-things-to-fix-in-docs-audit_re`) and is
recorded here so it survives on `main`.

## Question

AUDIT_REPORT_SIMPLIFIED.md §1 row 5, second claim; source [F10]: 2 `/api/media/failure`
events fired during ordinary browsing with no visible impact. Behavior CONFIRMED, impact
SUSPECTED. Done-properly: noise confirmed and fixed, OR a documented negative result
stating what was observed and why no change was made.

## Verdict: NOISE NOT CONFIRMED — documented negative result

The two observed browse-time events were definitive dead-media failures handled
correctly, not noise. No preventive code change was made.

### Why the reports are definitive, not noisy

1. **Every automatic report sits behind exhausted fallbacks.**
   `reportMediaFailure` fires only after all retry paths have failed:
   - Poster load (`src/components/media/RiffleMediaViewer.tsx:438-447`): the loader
     first tries the proxy src, then retries the raw poster, and reports only when
     both fail (`:444`).
   - Video error (`:673-679`): the first error switches to the proxy path
     (`if (!usingProxy && card.videoUrl) { setUsingProxy(true); return; }`) and
     reports only once the proxy path also fails (`:679`).
   - Poster-error handler (`:686-691`): retries `rawPoster` before reporting
     (`:691`).
   - The one remaining call site (`:759`) is the user's deliberate "Report" tap on
     the unavailable fallback — an intentional signal, not an automatic one.
2. **Repeated failures are aggregated per URL, not duplicated.**
   `server/mediaFailureLog.ts` keys entries by URL: `MediaFailureEntry.count`
   (`:24`) is incremented on repeat (`:82`) instead of appending new entries, so a
   persistently dead asset produces one aggregated record with a count, not a stream
   of duplicates.

### Why no change was made

Adding throttling, sampling, or dedup on top of fallback-gated reporting plus per-URL
aggregation would be preventive machinery with no observed defect to justify it
(minimal-footprint rule; CONVENTIONS.md "fix-or-log ladder" applies to defects, and
none exists here). If browse-time reporting ever becomes noisy again, the aggregation
count in `mediaFailureLog` is the first place to look — a high count on one URL means
one dead asset, many events.

## Provenance

- Original verdict text: body of commit `66b0c92` ("fix(bookmarks): order the device
  handshake before the save mirror"), second half — not reachable from `main`
  (`git merge-base --is-ancestor 66b0c92 main` exits 1; main's copy is squash commit
  `9e77585`, whose message omits it).
- Facts re-verified against `main` @ `9e77585` in kanban task t_fc74f7c1 and re-anchored
  in this note; all line numbers above are from that commit.
- The source document (`docs/AUDIT_REPORT_SIMPLIFIED.md`) is itself untracked on `main`
  (working-copy file only); the claim quoted above is reproduced here verbatim so this
  note stands on its own.