/**
 * The only Gemini models this product is allowed to call.
 *
 * The app and the Python pipeline share one pair, and the pipeline's cost
 * tracking is priced against exactly these two (riffle-pipeline/config/default.yaml:
 * `curation.models`, `curation.allowed_models`, `curation.cost_per_mtok`). A third
 * name — however it gets there — has no price, no measured latency and no quota
 * history anywhere in the product.
 *
 * So a name outside the pair is not sent to the API: it is corrected to the job's
 * default and reported once. A typo in `.env` degrades to "the sanctioned model
 * runs", not to "every request 404s and the feed quietly stops improving".
 */

/** Writes and rewrites prose: snippet curation, the pipeline's planning stages. */
export const FLASH = 'gemini-3.6-flash';
/** Judgement calls: scoring, quality gates, media relevance. */
export const FLASH_LITE = 'gemini-3.5-flash-lite';

export const ALLOWED_MODELS: readonly string[] = [FLASH, FLASH_LITE];
export type FlashModel = typeof FLASH | typeof FLASH_LITE;

const warned = new Set<string>();

export function isAllowedModel(name: string): boolean {
  return ALLOWED_MODELS.includes((name || '').trim());
}

/**
 * Resolve a configured model name to an allowed one.
 *
 * @param requested the value read from the environment (may be empty or off-list)
 * @param fallback  the model this job should use by default
 * @param envName   the variable name, for the warning
 */
export function resolveFlashModel(
  requested: string | undefined,
  fallback: FlashModel,
  envName: string,
): FlashModel {
  const name = (requested || '').trim();
  if (!name) return fallback;
  if (isAllowedModel(name)) return name as FlashModel;

  if (!warned.has(`${envName}:${name}`)) {
    warned.add(`${envName}:${name}`);
    console.warn(
      `[AiModels] ${envName}="${name}" is not one of ${ALLOWED_MODELS.join(', ')}; ` +
      `using ${fallback}. Add it to the pipeline's cost table if it is meant to be used.`,
    );
  }
  return fallback;
}

/** Test seam: warnings are once-per-process by design, tests need them reset. */
export function resetModelWarnings(): void {
  warned.clear();
}
