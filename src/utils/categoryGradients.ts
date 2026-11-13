/**
 * Abstract Fallback Generator (docs/riffle-v2.md §3.2).
 *
 * Light, category-tied mesh gradients used when high-relevance media is
 * missing or fails. All palettes stay in the light editorial posture
 * (#FBFBFB / #FAFAF9 / ink-black type) — no heavy dark blocks.
 */

const DEFAULT_GRADIENT_CLASS = 'bg-gradient-to-br from-[#CFE8D5] via-[#E8EFE6] to-[#F7F5EE]';
const DEFAULT_GRADIENT_CSS = 'linear-gradient(135deg, #cfe8d5, #e8efe6 55%, #f7f5ee)';

interface Palette {
  match: RegExp;
  className: string;
  css: string;
}

const CATEGORY_PALETTES: Palette[] = [
  // History / archaeology: warm paper + soft marigold tint
  {
    match: /histor|ancient|archaeo|empire|war|roman|greek|medieval|civilization|engineering|shipwreck|artifact/i,
    className: 'bg-gradient-to-br from-[#F4E6C3] via-[#F7F5EE] to-[#E5EBDF]',
    css: 'linear-gradient(135deg, #f4e6c3, #f7f5ee 55%, #e5ebdf)',
  },
  // Science / space / ocean: mint + cool sage
  {
    match: /science|phenomenon|space|cosmic|astronomy|physics|biology|ocean|deep sea|trench|volcano|fossil|dinosaur/i,
    className: 'bg-gradient-to-br from-[#CFE8D5] via-[#E4F0E9] to-[#F7F5EE]',
    css: 'linear-gradient(135deg, #cfe8d5, #e4f0e9 55%, #f7f5ee)',
  },
  // Culture / pop / myth: warm cream + pale mint
  {
    match: /culture|pop|music|film|myth|lore|hoax|legend|religion|art|literature/i,
    className: 'bg-gradient-to-br from-[#F2E9D5] via-[#F7F5EE] to-[#CFE8D5]',
    css: 'linear-gradient(135deg, #f2e9d5, #f7f5ee 55%, #cfe8d5)',
  },
  // Biography / people: sage mist + paper
  {
    match: /biograph|death|person|impostor|hermit|disappear|figure/i,
    className: 'bg-gradient-to-br from-[#DCE8DF] via-[#F7F5EE] to-[#EDE9DC]',
    css: 'linear-gradient(135deg, #dce8df, #f7f5ee 55%, #ede9dc)',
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
