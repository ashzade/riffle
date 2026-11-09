/**
 * Abstract Fallback Generator (docs/smartscroll-v2.md §3.2).
 *
 * Light, category-tied mesh gradients used when high-relevance media is
 * missing or fails. All palettes stay in the light editorial posture
 * (#FBFBFB / #FAFAF9 / ink-black type) — no heavy dark blocks.
 */

const DEFAULT_GRADIENT_CLASS = 'bg-gradient-to-br from-stone-100 via-neutral-50 to-stone-200';
const DEFAULT_GRADIENT_CSS = 'linear-gradient(135deg, #f5f5f4, #fafaf9 55%, #e7e5e4)';

interface Palette {
  match: RegExp;
  className: string;
  css: string;
}

const CATEGORY_PALETTES: Palette[] = [
  // History / archaeology: warm alabaster + bronze
  {
    match: /histor|ancient|archaeo|empire|war|roman|greek|medieval|civilization|engineering|shipwreck|artifact/i,
    className: 'bg-gradient-to-br from-amber-50 via-orange-100/70 to-stone-200',
    css: 'linear-gradient(135deg, #fffbeb, #ffedd5 55%, #e7e5e4)',
  },
  // Science / space / ocean: cool ice + slate
  {
    match: /science|phenomenon|space|cosmic|astronomy|physics|biology|ocean|deep sea|trench|volcano|fossil|dinosaur/i,
    className: 'bg-gradient-to-br from-sky-50 via-slate-100 to-indigo-100',
    css: 'linear-gradient(135deg, #f0f9ff, #f1f5f9 55%, #e0e7ff)',
  },
  // Culture / pop / myth: soft rose + cream
  {
    match: /culture|pop|music|film|myth|lore|hoax|legend|religion|art|literature/i,
    className: 'bg-gradient-to-br from-rose-50 via-amber-50 to-orange-100/60',
    css: 'linear-gradient(135deg, #fff1f2, #fffbeb 55%, #ffedd5)',
  },
  // Biography / people: muted violet + alabaster
  {
    match: /biograph|death|person|impostor|hermit|disappear|figure/i,
    className: 'bg-gradient-to-br from-violet-50 via-stone-100 to-fuchsia-100/60',
    css: 'linear-gradient(135deg, #f5f3ff, #f5f5f4 55%, #fae8ff)',
  },
];

/**
 * Returns a Tailwind gradient class string for a topic category.
 * Falls back to a neutral light palette for unknown categories.
 */
export function getCategoryGradient(category?: string): string {
  if (!category) return DEFAULT_GRADIENT_CLASS;
  const hit = CATEGORY_PALETTES.find((p) => p.match.test(category));
  return hit ? hit.className : DEFAULT_GRADIENT_CLASS;
}

/**
 * Raw CSS gradient for the same palette — used by the share-card canvas
 * renderer (html2canvas cannot parse Tailwind v4 oklch() colors).
 */
export function getCategoryGradientCss(category?: string): string {
  if (!category) return DEFAULT_GRADIENT_CSS;
  const hit = CATEGORY_PALETTES.find((p) => p.match.test(category));
  return hit ? hit.css : DEFAULT_GRADIENT_CSS;
}
