# Riffle – wide-screen layout spec

Implementation brief for tablet and desktop layouts. Visual reference: the canvas "Riffle – tablet & desktop layouts" (https://claude.ai/artifact/LWG8XuXVWx9Sv493vtZDGY). The existing mobile designs (390×844) stay as they are; this spec adds layouts for wider screens.

## 1. Scope and breakpoints

| Name | Width | Status |
| --- | --- | --- |
| Mobile | under 768px | Existing designs, unchanged |
| Tablet | 768–1199px | Designed for landscape (1024×768) |
| Desktop | 1200px and up | Designed at 1440×900 |

Screens covered: media card, text-only card, intro, loading. Not designed yet: tablet portrait (see section 8).

The mockups use fixed heights (900 and 768) only because they are static frames. Implement fluid: the shell is `height: 100dvh`, `main` has `min-height: 0`, and the media pane flexes to fill. Nothing may clip at other viewport sizes. Centre content and cap line lengths past 1440px wide rather than stretching.

## 2. Design tokens

Colour (from the brand kit):

| Token | Hex | Use |
| --- | --- | --- |
| green | #1F7A4D | Primary button, active progress, links |
| ink | #10231A | Text, dark chips |
| paper | #F7F5EE | Page background |
| paper-card | #F5F4EF | Text-card surface |
| mint | #CFE8D5 | Inactive progress, soft fills |
| lime | #C6F04A | Highlight (decor only, on dark or tinted ground) |
| marigold | #F2B138 | Quote glyph, gesture icon fill (icons only, never text) |
| moss | #5B6B61 | Labels, captions, counters (5.2:1 on paper) |
| hairline | #C9CFC8 | Pill outlines |
| divider | #E1E3DC | Footer rule inside cards |
| sage | #8CCB9F | Decorative card on intro |

Loading-screen extras: bg #F7F6F1, track #DDE4D8, fill #3E7B52, chip bg #E8EFE4, chip text #25422F, body grey #4F5F55, skeleton #E6E8DF / #F3F4EC. Note: the mobile loading design used #3E7B52 for its button; the wide mockups use green #1F7A4D. Standardise on #1F7A4D.

Type:

| Role | Font | Spec |
| --- | --- | --- |
| Display and titles | Outfit 600 | letter-spacing -0.02em, line-height 1.05 |
| Body | DM Sans 400/500 | line-height 1.6 |
| Labels, buttons, counters | JetBrains Mono 500 | uppercase, letter-spacing 0.14em (buttons 0.1em, hints 0.08em) |

Radii: cards 28px (text card 32px), skeleton and loading card 24px, pills 999px, loading button 14px. Shadows: info card `0 2px 14px rgba(16,35,26,.10)`; text card `0 12px 40px rgba(16,35,26,.10)`; intro cards `0 6px 20px rgba(16,35,26,.15)`.

## 3. Shared components

**TopBar** (desktop and tablet only; mobile has none). Height 72px, horizontal padding 48px (tablet 32px), flex, space-between, gap 32px.

- Left: logo mark 36×36 plus wordmark "Riffle" (Outfit 600, 26px, -0.02em).
- Centre: segmented progress, `flex: 1`, max-width 320px, 8 segments, each 4px tall, 2px radius, 4px gap. Active segment green, others mint. Decorative: `aria-hidden`.
- Right: Wiki pill (see Pill).

**Pill button.** Min-height 44px, padding 0 18px, 1px solid hairline, transparent bg, ink text, JetBrains Mono 12px caps, letter-spacing 0.1em, inline icon 15–16px with 8px gap. Icon-only variant: 44×44 circle, needs `aria-label`.

**Primary button ("Next").** Pill with no border, green bg, white text, weight 600, 14px, min-height 52px, padding 0 28px.

**Reason chip** ("Something different", "Skipped earlier", etc). Inline-flex, min-height 40px, padding 0 16px 0 14px, radius 999px, bg `rgba(16,35,26,.78)`, white text DM Sans 14px/500, leading 16px stroke icon, 8px gap. Contrast over video must hold: the 78% ink bg guarantees it.

**Counter.** Row, gap 10px, mono 14px moss: one 28×8 active pill in green, then 8×8 mint dots (show at most 3 leading dots), then "1/12".

**Keyboard hint.** Mono 11px caps, letter-spacing 0.08em, moss. Content: "→ Deeper · ↓ Next topic" (see section 8 for a mockup mismatch). Hide on touch-primary devices (`@media (pointer: coarse)`).

**Action row.** Flex, gap 8px, wraps. Order: Like (icon), Dislike (icon, same glyph rotated 180°), Save pill ("♡ Save"), Share pill (share icon + label).

**Category label.** Mono 13px caps, letter-spacing 0.14em, moss, 8px gap to its leading icon (18px). On the media card the icon is a filled marigold quote glyph. On the text card it is the quote-mark stroke icon in moss.

## 4. Media card (desktop 1440×900, tablet 1024×768)

Shell: column flex, bg paper. TopBar, then `main`.

`main` is a 2-column grid with `min-height: 0`:

|  | Desktop | Tablet landscape |
| --- | --- | --- |
| Columns | 1.3fr 1fr | 1fr 1fr |
| Gap | 48px | 28px |
| Padding | 0 48px 40px | 0 32px 24px |

**Left: media column** (flex column, gap 10px).

- Media pane: `flex: 1`, radius 28px, relative, overflow hidden. Video, image or archive document content is centred and `object-fit: cover` (use `contain` for archive documents so nothing crops). Placeholder bg #C8D2D8 until loaded.
- Reason chip: absolute, left 20px, top 20px.
- Attribution line below: DM Sans 13px moss, padding 0 4px, format "creator · licence ↗" as a link opening the source.

**Right: info card.** White, radius 28px, column flex, gap 20px, shadow per tokens. Padding 48px (tablet 32px). Top to bottom:

1. Category label.
2. Title (h1): Outfit 600, 56px (tablet 40px).
3. Body: DM Sans 22px (tablet 19px), line-height 1.6, max-width 540px.
4. Action row.
5. Flex spacer (`flex: 1`) pushes the footer to the bottom.
6. Footer: border-top 1px divider, padding-top 20px, flex, space-between, wrap, gap 16px. Left: counter. Right: keyboard hint then Primary Next, gap 16px.

If the info card content overflows at short heights, the card body scrolls internally (`overflow-y: auto` on the card between title and footer); the media pane shrinks first.

## 5. Text-only card

Used when a topic has no media. Same TopBar. Page bg `linear-gradient(155deg, #F3EEDF 0%, #F7F6F1 45%, #D8E6DA 100%)`.

`main`: column flex, centred both ways, gap 20px, padding 0 48px 40px (tablet 0 32px 24px). Every child is `width: 100%; max-width: 1120px`.

1. Reason chip row (chip left-aligned, no overlay).
2. Card: paper-card bg, radius 32px, text-card shadow, padding 48px (tablet 36px).
   - Desktop: grid `0.9fr 1.1fr`, gap 40px. Left column is flex column, `justify-content: space-between`, gap 16px: category label, then h1 (Outfit 600, 72px, line-height 1.02, letter-spacing -0.025em), then Wiki pill aligned start. Right column is flex column, gap 28px: body (24px, line-height 1.6, max-width 600px) then the action row.
   - Tablet: single column, gap 24px, same order. h1 52px, body 21px.
3. Bottom row: flex, space-between, wrap, gap 16px. Topic pill (label "Topic" plus a down-arrow icon) left; counter centre; keyboard hint and Next right.

The Wiki link lives inside this card (as on mobile). Do not repeat it in the TopBar on this screen (see section 8).

## 6. Intro

Desktop 1440×900 (below 1100px wide, stack: art above text and scale the art down to fit).

Page: radial-gradient(ellipse at 70% 40%, mint 0%, paper 60%). Content is vertically centred, flex row, gap 64px, padding 0 96px, overflow hidden. No TopBar.

**Left column** (`flex: 1`, max-width 560px, flex column, gap 20px):

1. Wordmark: Outfit 600, 120px, -0.03em, line-height 1.
2. Pronunciation: mono 14px, letter-spacing 0.08em, moss. "verb · /ˈrɪf.əl/".
3. Paragraph: DM Sans 22px, line-height 1.5.
4. Three gesture rows (flex column, gap 16px, margin-top 8px). Each row: 44px circle (icon 22px) with 16px gap to text (18px, line-height 1.4). Lead phrase is weight 500 in green. Rows 1 and 2: green circle, white icon (up arrow, left arrow). Row 3: marigold circle, ink icon (refresh). Desktop copy: "Scroll or press ↓ for a new topic…", "Press → to go deeper…", "Your feed learns…". On touch devices keep the mobile swipe copy.
5. CTA row (flex, align centre, gap 16px, wrap, margin-top 12px): primary "Start exploring →" (min-height 56px, padding 0 36px, 15px) and trust text (mono 11px, letter-spacing 0.06em, moss): "No AI summaries · Creative Commons media".

**Right column** (`flex: 1`, max-width 560px, height 520px, relative, `aria-hidden`): four absolutely positioned cards, each 200×272px, radius 24px, padding 18px, mono 12px label (letter-spacing 0.12em), intro-card shadow:

| Card | Fill | Label | Left, top | Rotation |
| --- | --- | --- | --- | --- |
| 1 | sage #8CCB9F | Ancient engineering | 40, 150 | -18° |
| 2 | mint | Historical enigmas | 130, 100 | -5° |
| 3 | lime | Odd economics | 225, 90 | 8° |
| 4 | white | Your next find (plus title "The Roman Empire Auction", Outfit 600, 26px) | 315, 120 | 21° |

Positions are for the 560px column; express them as percentages of the column so the fan scales.

## 7. Loading

Desktop 1440×900. Page bg #F7F6F1, column flex. TopBar as in section 3, but all progress segments use the track colour #DDE4D8 (nothing active yet).

`main`: flex row, centred, gap 80px, padding 0 96px 48px.

**Left column** (`flex: 1`, max-width 520px, column, gap 20px):

1. "12 read today": 15px, #4F5F55.
2. h1 "Shuffling 10 new stories": Outfit 600, 56px, line-height 1.1, -0.02em.
3. Subtext: 19px, line-height 1.5, #4F5F55.
4. Progress bar: 6px tall, radius 3px, track #DDE4D8, fill #3E7B52. Fill animates width 8%→92% over 6s, `ease-out`, `forwards`. Give the bar `role="progressbar"` and update `aria-valuenow` from real progress if available; otherwise mark it indeterminate.
5. "Coming up": label 14px/600 #4F5F55, then chips (flex wrap, gap 8px). Chip: padding 10px 16px, radius 999px, bg #E8EFE4, text #25422F 15px/500, with an 8px dot #3E7B52 that pulses opacity .35→1 over 1.2s, staggered 0.3s per chip.
6. Button (self-start, margin-top 12px): "Revisit previous topics while you wait". Green fill, white text, DM Sans 16px/600, radius 14px, min-height 52px, padding 0 28px.

**Right column**: skeleton card, `flex: 1.1`, max-width 640px, white, radius 24px, padding 20px, column, gap 18px, `aria-hidden`.

- Media block: 300px tall, radius 14px.
- Category bar: 14px tall, 110px wide, radius 7px.
- Title: two bars, 26px tall (100%, 70%), gap 10px.
- Body: two bars, 14px tall (100%, 84%), gap 8px.
- Shimmer on every bar: `linear-gradient(90deg, #E6E8DF 0%, #F3F4EC 50%, #E6E8DF 100%)`, background-size 400px, 1.4s linear infinite, background-position -400px→400px.

Below 1100px wide, stack the columns and put the skeleton card first.

## 8. Behaviour, accessibility and known gaps

Keyboard (desktop and tablet with keyboard):

- ↓ or scroll: next topic. ↑: previous topic.
- →: go deeper into the current topic. ←: back.
- Next button: next card in the current topic (the "n/12" counter).
- Every shortcut also has a visible, focusable control. Do not hide any action behind a gesture or key alone. Do not add global key handlers that fire while focus is in an input.

Accessibility:

- All interactive targets at least 44×44px. Visible focus ring on every control (2px green outline, 2px offset; on dark chips use white).
- Real `<button>` and `<a>` elements. Icon-only buttons need `aria-label` (Like, Dislike). Decorative SVGs, the intro fan and the skeleton are `aria-hidden`.
- Text contrast at least 4.5:1. Moss is for text on paper and white only; marigold and lime are decoration only.
- Respect `prefers-reduced-motion`: replace the shimmer, pulse and bar fill with a static state.
- Announce the loading state once with `aria-live="polite"`; do not announce every progress tick.

Known gaps and corrections for the mockups (the spec above is authoritative):

1. **Hint direction.** The mockups' keyboard hints read "← Deeper" but the intro says "→ to go deeper" (matching mobile swipe-left). Use → for deeper everywhere.
2. **Duplicate Wiki on the text card.** The text-card mockups show Wiki in both the TopBar and inside the card. Keep only the in-card one.
3. **Tablet portrait is not designed.** Suggested default until it is: use the mobile layouts, centred with `max-width: 640px`, TopBar hidden, on the paper background.
4. **Tablet intro and loading** are not mocked. Suggested default: reuse the desktop versions at the 1100px stacking breakpoint.
5. **Variants.** The "skipped earlier" card reuses the media or text layout with a different reason chip (history icon, label "Skipped earlier"). Archive-document media uses the same media layout, with the document shown `contain` on #E4E4E0.
6. **Content assumptions.** All copy in the mockups is placeholder from the mobile designs. Attribution reads "\[creator\] · \[licence\] ↗" until real data is wired in.
