import dotenv from 'dotenv';
dotenv.config({ override: true, quiet: true });

import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  DEFAULT_MIN_FACT_SCORE,
  DEFAULT_SCORING_WEIGHTS,
  RejectReason,
  ScoringWeights,
  SnippetSourceKind,
  evaluateStructuralGate,
  extractCandidateFeatures,
  extractParagraphsFromMediaWikiHtml,
  resolveOpenerConservatively,
  runDeterministicPipeline,
  scoreFeatures,
  splitSentencesSafe,
  cleanSnippetText,
} from '../src/utils/snippetPipeline.js';
import { judgeDeckQualityWithAi } from './aiCurator.js';

export type HumanEvalLabel = 'interesting' | 'neutral' | 'bad';

export interface LabeledSnippetItem {
  id: string;
  title: string;
  sectionTitle: string;
  sourceKind: SnippetSourceKind;
  leadSummary: string;
  priorSentence?: string;
  text: string;
  label: HumanEvalLabel;
  expectedRejectReason?: RejectReason;
}

export interface EvalSummary {
  totalItems: number;
  gatePassCount: number;
  gateRejectCount: number;
  gateRejectPrecisionOnBad: number;
  gateFalsePositiveInteresting: number;
  expectedReasonAccuracy: number;
  precisionAtK: Record<number, { strictInteresting: number; nonBad: number }>;
  baselinePrecisionAtK: Record<number, { strictInteresting: number; nonBad: number }>;
}

/**
 * Where the labeled corpus lives, resolved from the repo root the CLI is run from.
 *
 * It used to be `data/eval/labeledSnippets.json`. `2dfeb73` ("Untrack runtime data/ and logs/")
 * turned that directory into gitignored environment-specific state, and the corpus was never
 * regenerated — so the precision@k test was green on any machine that had ever run the app and
 * died `ENOENT` on a fresh clone, which is what CI saw. An eval corpus is a fixture, not runtime
 * state: it is tracked, under `tests/fixtures/`, and a caller can name it explicitly.
 */
export const DEFAULT_DATASET_PATH = path.resolve(process.cwd(), 'tests/fixtures/labeledSnippets.json');

export function loadLabeledSnippets(filePath = DEFAULT_DATASET_PATH): LabeledSnippetItem[] {
  const raw = fs.readFileSync(filePath, 'utf-8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Invalid labeled dataset at ${filePath}`);
  }
  return parsed as LabeledSnippetItem[];
}

export function computePrecisionAtK(
  ranked: Array<{ label: HumanEvalLabel }>,
  kValues: number[] = [5, 10, 20, 50]
): Record<number, { strictInteresting: number; nonBad: number }> {
  const result: Record<number, { strictInteresting: number; nonBad: number }> = {};
  for (const k of kValues) {
    const slice = ranked.slice(0, Math.min(k, ranked.length));
    if (slice.length === 0) {
      result[k] = { strictInteresting: 0, nonBad: 0 };
      continue;
    }
    const interesting = slice.filter((x) => x.label === 'interesting').length;
    const nonBad = slice.filter((x) => x.label !== 'bad').length;
    result[k] = {
      strictInteresting: Number((interesting / slice.length).toFixed(4)),
      nonBad: Number((nonBad / slice.length).toFixed(4)),
    };
  }
  return result;
}

/**
 * Evaluates structural gate accuracy + `precision@k` on the labeled snippet set.
 */
export function evaluateLabeledDataset(
  items: LabeledSnippetItem[],
  weights: ScoringWeights = DEFAULT_SCORING_WEIGHTS,
  minScore = DEFAULT_MIN_FACT_SCORE
): EvalSummary {
  let gatePassCount = 0;
  let gateRejectCount = 0;
  let gateRejectTrueBad = 0;
  let gateFalsePositiveInteresting = 0;
  let expectedReasonTotal = 0;
  let expectedReasonMatched = 0;

  const scoredPool: Array<{ item: LabeledSnippetItem; score: number }> = [];
  const baselinePool: Array<{ item: LabeledSnippetItem; score: number }> = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    let gate = evaluateStructuralGate(item.text, item.title);

    if (item.expectedRejectReason) {
      expectedReasonTotal += 1;
      if (!gate.passed && gate.rejectReason === item.expectedRejectReason) {
        expectedReasonMatched += 1;
      }
    }

    if (!gate.passed && gate.rejectReason === 'dangling_pronoun' && item.priorSentence) {
      const resolved = resolveOpenerConservatively(item.text, item.priorSentence);
      if (resolved.resolved) {
        gate = evaluateStructuralGate(resolved.resolved, item.title);
      }
    }

    if (gate.passed) {
      gatePassCount += 1;
      const features = extractCandidateFeatures(
        {
          text: gate.text,
          priorSentence: item.priorSentence,
          sectionTitle: item.sectionTitle,
          paragraphIndex: i,
          sourceKind: item.sourceKind,
        },
        item.leadSummary,
        item.title
      );
      const s = scoreFeatures(features, weights);
      if (s >= minScore) {
        scoredPool.push({ item, score: s });
      }
      baselinePool.push({ item, score: 0 });
    } else {
      gateRejectCount += 1;
      if (item.label === 'bad') gateRejectTrueBad += 1;
      if (item.label === 'interesting') gateFalsePositiveInteresting += 1;
      baselinePool.push({ item, score: 0 });
    }
  }

  // Sort scored items descending (simulating top-k selection by the upgraded scorer)
  const rankedByScorer = [...scoredPool]
    .sort((a, b) => b.score - a.score)
    .map((x) => x.item);

  // Baseline preserves raw input ordering without structural gate or surprise scoring
  const baselineRanked = baselinePool.map((x) => x.item);

  return {
    totalItems: items.length,
    gatePassCount,
    gateRejectCount,
    gateRejectPrecisionOnBad:
      gateRejectCount > 0 ? Number((gateRejectTrueBad / gateRejectCount).toFixed(4)) : 0,
    gateFalsePositiveInteresting,
    expectedReasonAccuracy:
      expectedReasonTotal > 0 ? Number((expectedReasonMatched / expectedReasonTotal).toFixed(4)) : 1,
    precisionAtK: computePrecisionAtK(rankedByScorer),
    baselinePrecisionAtK: computePrecisionAtK(baselineRanked),
  };
}

/**
 * Fits feature weights via coordinate ascent on the labeled dataset (maximizing
 * separation + precision@20/precision@50 on gated candidates) without external deps.
 */
export function fitScoringWeights(
  items: LabeledSnippetItem[],
  initial: ScoringWeights = DEFAULT_SCORING_WEIGHTS
): {
  weights: ScoringWeights;
  before: EvalSummary;
  after: EvalSummary;
} {
  const before = evaluateLabeledDataset(items, initial);
  const current: ScoringWeights = { ...initial };
  const keys = Object.keys(current) as Array<keyof ScoringWeights>;

  const objective = (w: ScoringWeights): number => {
    const summary = evaluateLabeledDataset(items, w, 0.5);
    const p10 = summary.precisionAtK[10]?.strictInteresting ?? 0;
    const p20 = summary.precisionAtK[20]?.strictInteresting ?? 0;
    const p50 = summary.precisionAtK[50]?.strictInteresting ?? 0;
    const nonBad50 = summary.precisionAtK[50]?.nonBad ?? 0;
    return p10 * 0.25 + p20 * 0.35 + p50 * 0.25 + nonBad50 * 0.15;
  };

  let bestObj = objective(current);
  const stepSizes = [0.8, 0.4];

  for (const step of stepSizes) {
    for (const key of keys) {
      for (const delta of [-step, step]) {
        const candidate: ScoringWeights = {
          ...current,
          [key]: Number((current[key] + delta).toFixed(3)),
        };
        const obj = objective(candidate);
        if (obj > bestObj) {
          bestObj = obj;
          current[key] = candidate[key];
        }
      }
    }
  }

  const after = evaluateLabeledDataset(items, current);
  return { weights: current, before, after };
}

export interface FixedArticleSample {
  title: string;
  leadSummary: string;
  html: string;
}

export const FIXED_ARTICLE_EVAL_SAMPLES: FixedArticleSample[] = [
  {
    title: 'Antikythera mechanism',
    leadSummary:
      'The Antikythera mechanism is an ancient Greek hand-powered bronze astronomical calculator recovered from a shipwreck in 1901.',
    html: `
      <table class="infobox"><tr><td><p>Weight: 2 kg | Fragments: 82 | ISBN 978-0-387-12345-6</p></td></tr></table>
      <h2>Discovery</h2>
      <p>Sponge divers stumbled upon the corroded bronze gears at 45 meters depth off Antikythera in 1900. Because seawater turned the casing into a green lump, museum curators initially overlooked the mechanical clockwork inside.</p>
      <p>Decades later, X-ray tomography revealed 30 meshing bronze gears capable of predicting solar eclipses and the four-year cycle of the ancient Olympic Games.</p>
      <h2>Mechanism</h2>
      <p>Although ancient engineers lacked modern differential calculus, a pin-and-slot gear train modeled the irregular elliptical speed of the Moon accurately.</p>
      <p>Not reemerging until fourteenth-century Europe.</p>
      <h2>Controversy</h2>
      <p>Contrary to early claims that the device came from Rhodes workshop records, high-resolution scans of Corinthian month names point to Syracuse or colonists influenced by Archimedes.</p>
      <h2>References</h2>
      <p>Archived from the original on 2021-03-14. Retrieved 12 October 2022.</p>
    `,
  },
  {
    title: 'Voyager Golden Record',
    leadSummary:
      'The Voyager Golden Records are two gold-plated phonograph discs launched aboard both Voyager spacecraft in 1977.',
    html: `
      <table class="infobox"><tr><td><p>Track 1 | Side A | Runtime 55:10</p></td></tr></table>
      <h2>Origins</h2>
      <p>Carl Sagan chaired the NASA committee assembled in 1977 to choose terrestrial sounds and music in less than six weeks. Despite tight deadlines, engineers etched pulsar timing maps and hydrogen spin-flip diagrams onto protective aluminum covers expected to endure for over a billion years.</p>
      <p>Because the Beatles record label refused to waive copyright fees, NASA had to cut "Here Comes the Sun" from the final copper master.</p>
      <h2>Misconceptions</h2>
      <p>Although news outlets dubbed the discs alien greeting cards, Sagan admitted they functioned primarily as a symbolic bottle cast into the cosmic ocean rather than a practical radio beacon.</p>
      <p>Inside the engraved electroplated groove, researchers encoded 116 analog photographs using spiral audio waveform scans.</p>
      <p>Among the unexpected greetings, six-year-old Nick Sagan recorded the line "Hello from the children of planet Earth."</p>
      <h2>Track listing</h2>
      <p>Track 04 | Side 1 | Duration 3:44 | Label RCA</p>
    `,
  },
  {
    title: 'Where in the World Is Carmen Sandiego? (game show)',
    leadSummary:
      'Where in the World Is Carmen Sandiego? is an American children’s geography television game show broadcast on PBS.',
    html: `
      <h2>Origin</h2>
      <p>Producers created the mystery geography show after a 1989 National Geographic survey shocked educators by finding one in four American adults could not locate the Pacific Ocean.</p>
      <p>Instead of canned studio applause, producers hired a cappella vocalists Rockapella to serve as the program’s live house band and comedic Greek chorus.</p>
      <h2>Broadcast</h2>
      <p>The series aired 295 episodes across five seasons between 1991 and 1995.</p>
      <h2>Gameplay</h2>
      <p>Actress Lynne Thigpen portrayed the stern yet witty Chief who delivered rapid-fire geographical briefings to young detectives in every round.</p>
      <p>In the final lightning round, contestants raced across a giant painted floor map placing blinking foam sirens on correct countries within forty-five seconds.</p>
      <p>Because studio schedules packed five tapings into a single weekend day, child contestants often wore matching blazers across marathon production shoots.</p>
      <h2>Impact</h2>
      <p>Teachers across public school districts credited the daytime trivia broadcasts with sparking measurable jumps in atlas sales and student map competitions.</p>
    `,
  },
];

export function buildBaselineVsV2ArticleDecks(sample: FixedArticleSample): {
  title: string;
  baselineFacts: string[];
  v2Facts: string[];
} {
  const plain = cleanSnippetText(sample.html);
  const baselineFacts = splitSentencesSafe(plain, sample.title)
    .filter((s) => s.length > 30)
    .slice(0, 6);

  const candidates = extractParagraphsFromMediaWikiHtml(sample.html, sample.title, 'wikipedia_html');
  const pipeline = runDeterministicPipeline(candidates, {
    articleTitle: sample.title,
    leadSummary: sample.leadSummary,
    maxFacts: 6,
  });

  return {
    title: sample.title,
    baselineFacts,
    v2Facts: pipeline.selected.map((s) => s.text),
  };
}

/** `--dataset <path>` for the CLI, so a corpus can be pointed at without editing the default. */
function datasetPathFromArgs(args: string[]): string {
  const index = args.indexOf('--dataset');
  return index >= 0 && args[index + 1] ? path.resolve(args[index + 1]) : DEFAULT_DATASET_PATH;
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  const useFit = args.includes('--fit');
  const useJudge = args.includes('--judge');

  const dataset = loadLabeledSnippets(datasetPathFromArgs(args));
  const baselineSummary = evaluateLabeledDataset(dataset);

  console.log('\n=== Riffle Snippet Quality Evaluation ===');
  console.log(`Dataset size: ${baselineSummary.totalItems} labeled snippets`);
  console.log(
    `Structural Gate: passed=${baselineSummary.gatePassCount}, rejected=${baselineSummary.gateRejectCount}, ` +
      `rejectPrecisionOnBad=${(baselineSummary.gateRejectPrecisionOnBad * 100).toFixed(1)}%, ` +
      `falsePositiveInteresting=${baselineSummary.gateFalsePositiveInteresting}, ` +
      `expectedReasonAccuracy=${(baselineSummary.expectedReasonAccuracy * 100).toFixed(1)}%`
  );

  console.log('\nPrecision@k (Strict Interesting / Non-Bad):');
  for (const k of [5, 10, 20, 50]) {
    const sc = baselineSummary.precisionAtK[k];
    const bl = baselineSummary.baselinePrecisionAtK[k];
    console.log(
      `  P@${String(k).padEnd(2)}: scorer=${(sc.strictInteresting * 100).toFixed(1)}% (${(sc.nonBad * 100).toFixed(1)}% non-bad)` +
        ` | raw-baseline=${(bl.strictInteresting * 100).toFixed(1)}% (${(bl.nonBad * 100).toFixed(1)}% non-bad)`
    );
  }

  if (useFit) {
    const fitted = fitScoringWeights(dataset);
    console.log('\nFitted Scoring Weights (coordinate ascent):');
    console.log(JSON.stringify(fitted.weights, null, 2));
    console.log('Post-fit Precision@20:', fitted.after.precisionAtK[20]);
    console.log('Post-fit Precision@50:', fitted.after.precisionAtK[50]);
  }

  if (useJudge) {
    if (!process.env.GEMINI_API_KEY) {
      console.log('\n[LLM-as-Judge] Skipped: GEMINI_API_KEY is not set.');
    } else {
      for (const sample of FIXED_ARTICLE_EVAL_SAMPLES) {
        const comp = buildBaselineVsV2ArticleDecks(sample);
        const verdict = await judgeDeckQualityWithAi(
          comp.title,
          comp.v2Facts,
          comp.baselineFacts
        );
        console.log(`\n[LLM-as-Judge] ${comp.title} (Deck A=v2 vs Deck B=baseline):`, verdict || 'unavailable');
      }
    }
  }
}

const isMainModule =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  runCli().catch((err) => {
    console.error('[evalQuality] Failed:', err);
    process.exit(1);
  });
}
