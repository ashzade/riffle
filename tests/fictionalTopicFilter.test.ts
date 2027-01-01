/**
 * Fictional character & pop-culture exclusion filter tests.
 *
 * Covers the Zack Fair regression (leaked through Category:Defectors →
 * Category:Fictional defectors) and verifies parity across:
 *   - src/utils/fictionalTopicFilter.ts (pure classifier + subcategory guard)
 *   - server/eligibility.ts (hard gate across ingest, servingIndex, feedEngine)
 *   - server/contentPool.ts (selectSubcatsForWalk skips fictional subcats)
 *   - server/sensitivityFilter.ts (ADR-0011 default excludedCategoryRules)
 *   - src/utils/snippetPipeline.ts (scoreTopicQuality hard-rejects fiction)
 *
 * Also pins negative controls so mythology, folklore, urban legends, ADR-0012
 * ARGs (Ben Drowned), and historical articles mentioning a game/film later in
 * the text are never falsely blocked.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateFictionalOrPopCulture,
  isFictionalOrPopCultureTitle,
  isFictionalSubcategory,
} from '../src/utils/fictionalTopicFilter.js';
import { scoreTopicQuality } from '../src/utils/snippetPipeline.js';
import { evaluateTopicEligibility } from '../server/eligibility.js';
import { selectSubcatsForWalk } from '../server/contentPool.js';
import {
  defaultSensitivityConfig,
  isTitleSensitivityExcluded,
} from '../server/sensitivityFilter.js';

const ZACK_FAIR_EXTRACT =
  'Zack Fair is a character in the Final Fantasy role-playing video game series by Square Enix. He is first introduced as a non-player character in Final Fantasy VII (1997) and later appears in the Compilation of Final Fantasy VII works Before Crisis, Last Order, Advent Children and, most prominently, Crisis Core, a prequel to the original game which focuses on him and expands on his backstory.';

const ZACK_FAIR_CATEGORIES = [
  'Category:Articles containing Japanese-language text',
  'Category:Characters designed by Tetsuya Nomura',
  'Category:Fictional defectors',
  'Category:Fictional human test subjects',
  'Category:Fictional murdered characters',
  'Category:Fictional private military members',
  'Category:Fictional soldiers in video games',
  'Category:Fictional super soldiers',
  'Category:Fictional swordfighters in video games',
  'Category:Final Fantasy VII characters',
  'Category:Genetically engineered characters in video games',
  'Category:Good articles',
  'Category:Male characters in video games',
  'Category:Video game bosses',
  'Category:Video game characters introduced in 1997',
];

test('Zack Fair regression: rejected by classifier, eligibility gate, quality scorer, and sensitivity filter', () => {
  const byFull = evaluateFictionalOrPopCulture({
    title: 'Zack Fair',
    text: ZACK_FAIR_EXTRACT,
    categories: ZACK_FAIR_CATEGORIES,
  });
  assert.equal(byFull.excluded, true);
  assert.equal(byFull.reason, 'fictional_category');

  const byLeadOnly = evaluateFictionalOrPopCulture({
    title: 'Zack Fair',
    text: ZACK_FAIR_EXTRACT,
    categories: [],
  });
  assert.equal(byLeadOnly.excluded, true);
  assert.equal(byLeadOnly.reason, 'fictional_lead');

  const elig = evaluateTopicEligibility({
    title: 'Zack Fair',
    text: ZACK_FAIR_EXTRACT,
    categories: ZACK_FAIR_CATEGORIES,
    categoriesComplete: true,
    strictPersonGate: true,
  });
  assert.equal(elig.ok, false);
  assert.ok(elig.reasons.includes('fictional_category'));

  // Even with Good article + deep + high traffic signals, scoreTopicQuality hard-rejects.
  const tq = scoreTopicQuality({
    title: 'Zack Fair',
    extract: ZACK_FAIR_EXTRACT,
    isGood: true,
    lengthBytes: 60000,
    langLinksCount: 30,
    recentPageviews: 25000,
  });
  assert.equal(tq.passed, false);
  assert.equal(tq.score, 0);
  assert.ok(tq.reasons.includes('fictional_or_pop_culture'));

  const sens = isTitleSensitivityExcluded(
    'Zack Fair',
    ZACK_FAIR_CATEGORIES,
    defaultSensitivityConfig(),
    2026
  );
  assert.equal(sens.excluded, true);
  assert.equal(sens.reason, 'excluded_category');
});

test('fictional characters and pop-culture entries are rejected across title, lead, and category signals', () => {
  const titles = [
    'Link (The Legend of Zelda)',
    'Mario (character)',
    'Batman (comics)',
    'Final Fantasy VII (video game)',
    'The Simpsons (TV series)',
    'Some Movie (2025 film)',
  ];
  for (const title of titles) {
    if (title === 'Link (The Legend of Zelda)') {
      // No generic disambiguator in title alone; caught by lead/categories below.
      assert.equal(isFictionalOrPopCultureTitle(title), false);
      continue;
    }
    assert.equal(isFictionalOrPopCultureTitle(title), true, `expected title rejected: ${title}`);
  }

  const leads: Array<{ title: string; text: string }> = [
    {
      title: 'Cloud Strife',
      text: "Cloud Strife is a player character in Square's role-playing video game Final Fantasy VII.",
    },
    {
      title: 'Sephiroth',
      text: 'Sephiroth is a fictional character and the main antagonist of the Final Fantasy VII franchise.',
    },
    {
      title: 'Sherlock Holmes',
      text: 'Sherlock Holmes is a fictional detective created by British author Arthur Conan Doyle.',
    },
    {
      title: 'Batman',
      text: 'Batman is a superhero appearing in American comic books published by DC Comics.',
    },
    {
      title: 'Ginga: Nagareboshi Gin',
      text: 'Ginga: Nagareboshi Gin is a manga and anime series that ran from 1983 to 1986.',
    },
  ];
  for (const sample of leads) {
    const res = evaluateTopicEligibility({
      title: sample.title,
      text: sample.text,
      categories: [],
    });
    assert.equal(res.ok, false, `expected lead rejected: ${sample.title}`);
  }
});

test('selectSubcatsForWalk skips fictional/pop-culture subcategories while keeping real ones', () => {
  const fictional = [
    'Category:Fictional defectors',
    'Category:Fictional fraudsters',
    'Category:Fictional feral children',
    'Category:Fictional faked deaths',
    'Category:Fictional prison escapees',
    'Category:Fictional ghost towns',
    'Category:Fictional hermits',
    'Category:Fiction about curses',
    'Category:Biographical films about fraudsters',
    'Category:Works about feral children',
  ];
  for (const cat of fictional) {
    assert.equal(isFictionalSubcategory(cat), true, `expected fictional subcat skipped: ${cat}`);
  }

  const realSubcats = [
    'Category:Cold War defectors',
    'Category:Soviet defectors',
    'Category:Promotional alternate reality games',
    'Category:Arthurian objects',
    'Category:Legendary ghost ships',
  ];
  for (const cat of realSubcats) {
    assert.equal(isFictionalSubcategory(cat), false, `expected real subcat kept: ${cat}`);
  }

  const selected = selectSubcatsForWalk(
    ['Category:Fictional defectors', 'Category:Cold War defectors', 'Category:Soviet defectors'],
    new Map()
  );
  assert.deepEqual(selected, ['Category:Cold War defectors', 'Category:Soviet defectors']);
});

test('negative controls: ARGs, mythology, urban legends, and historical articles mentioning fiction pass', () => {
  const clean: Array<{ title: string; text: string; categories: string[] }> = [
    {
      title: 'Ben Drowned',
      text: 'Ben Drowned is a three-part multimedia alternate reality game (ARG) web serial and web series created by Alexander D. Hall under the pen name Jadusable.',
      categories: [
        'Category:Alternate reality games',
        'Category:Creepypastas',
        'Category:Internet meme characters',
        'Category:Analog horror',
        'Category:American horror web series',
        'Category:Fictional cults',
      ],
    },
    {
      title: 'Polybius (urban legend)',
      text: 'Polybius is an urban legend that emerged in 2000, concerning a fictitious 1981 arcade game.',
      categories: ['Category:Urban legends', 'Category:Hoaxes in video gaming'],
    },
    {
      title: 'Atlantis',
      text: "Atlantis is a fictional island mentioned in an allegory on the hubris of nations in Plato's works Timaeus and Critias.",
      categories: ['Category:Mythological islands', 'Category:Phantom islands'],
    },
    {
      title: 'Chernobyl Nuclear Power Plant',
      text: "The Chernobyl Nuclear Power Plant is a closed nuclear power station near Pripyat in northern Ukraine. The 2007 release of the video game S.T.A.L.K.E.R. increased the site's popularity.",
      categories: ['Category:Nuclear power stations in Ukraine', 'Category:Chernobyl disaster'],
    },
    {
      title: 'Voynich manuscript',
      text: 'The Voynich manuscript is an illustrated codex, hand-written in an undeciphered script referred to as Voynichese. Hypotheses range from a natural language to a work of fiction.',
      categories: ['Category:Undeciphered historical codes and ciphers'],
    },
    {
      title: 'Antikythera mechanism',
      text: 'The Antikythera mechanism is an ancient Greek hand-powered orrery built in the 2nd century BC and discovered in 1901.',
      categories: ['Category:Ancient Greek technology'],
    },
  ];

  for (const item of clean) {
    const verdict = evaluateFictionalOrPopCulture(item);
    assert.equal(verdict.excluded, false, `expected clean topic to pass: ${item.title} (${verdict.reason}:${verdict.rule})`);
    const elig = evaluateTopicEligibility({
      ...item,
      categoriesComplete: true,
      strictPersonGate: true,
    });
    assert.equal(elig.ok, true, `expected eligible topic to pass: ${item.title} (${elig.reasons.join(',')})`);
  }
});

test('28-topic eval regressions: rejects SCP Foundation, Treehouse of Horror, and Sasuke Uchiha while preserving eval UPs', () => {
  const rejected: Array<{ title: string; text: string; categories: string[] }> = [
    {
      title: 'SCP Foundation',
      text: 'The SCP Foundation is a fictional secret organization and the premise of the SCP Wiki, a wiki-based collaborative fiction project launched in 2008.',
      categories: ['Category:Urban legends', 'Category:Collaborative fiction'],
    },
    {
      title: 'SCP Foundation',
      text: 'The SCP Foundation is a fictional secret organization and the premise of the SCP Wiki, a wiki-based collaborative fiction project launched in 2008.',
      categories: [],
    },
    {
      title: 'Treehouse of Horror',
      text: "In addition to parodies of horror, science fiction, and fantasy films, episodes include the recurring alien characters Kang and Kodos, unique opening sequences, and 'scary' pseudonyms in the credits.",
      categories: ['Category:Curses'],
    },
    {
      title: 'Treehouse of Horror',
      text: 'An annual anthology special.',
      categories: ['Category:The Simpsons episodes', 'Category:Halloween television specials'],
    },
    {
      title: 'Sasuke Uchiha',
      text: "Despite becoming empathetic toward his teammates, Sasuke's feelings of powerlessness force him to abandon his home.",
      categories: ['Category:Defectors', 'Category:Naruto characters', 'Category:Fictional ninja'],
    },
  ];
  for (const item of rejected) {
    const verdict = evaluateFictionalOrPopCulture(item);
    assert.equal(verdict.excluded, true, `expected eval down rejected: ${item.title}`);
  }

  const preserved: Array<{ title: string; text: string; categories: string[] }> = [
    {
      title: 'The Backrooms',
      text: 'The Backrooms is an urban legend originating from a 2019 4chan post about an endless maze of empty office rooms.',
      categories: ['Category:Urban legends', 'Category:Creepypastas'],
    },
    {
      title: 'Herobrine',
      text: 'Herobrine is an urban legend and creepypasta from the sandbox game Minecraft depicting a ghostly figure with white eyes.',
      categories: ['Category:Urban legends', 'Category:Creepypastas'],
    },
    {
      title: 'Liminal space',
      text: 'A liminal space is a place or state of transition that feels eerie or uncanny when empty.',
      categories: ['Category:Internet aesthetics'],
    },
    {
      title: 'Lancelot',
      text: 'Lancelot is a legendary knight of the Round Table in Arthurian legend.',
      categories: ['Category:Arthurian characters', 'Category:Legendary knights'],
    },
  ];
  for (const item of preserved) {
    const verdict = evaluateFictionalOrPopCulture(item);
    assert.equal(verdict.excluded, false, `expected eval UP preserved: ${item.title} (${verdict.reason}:${verdict.rule})`);
  }
});
