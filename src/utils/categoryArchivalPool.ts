/**
 * Curated public domain / CC archival image pool segmented by narrative group & category.
 * Used as a high-fidelity visual fallback for image-sparse Wikipedia articles (e.g. urban legends,
 * fringe science, esoteric biographies) so facts maintain the intended ~75% visual cadence
 * instead of degrading to 100% text-only.
 */

export interface FallbackArchivalImage {
  url: string;
  attribution: string;
  caption: string;
  filename?: string;
}

export const CATEGORY_ARCHIVAL_POOLS: Record<string, FallbackArchivalImage[]> = {
  HISTORICAL_MYSTERY: [
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ae/Eph%C3%A8be_Antikythera_NAMA_%CE%A713396.jpg/960px-Eph%C3%A8be_Antikythera_NAMA_%CE%A713396.jpg',
      attribution: 'National Archaeological Museum Athens · CC0 · via Wikimedia Commons',
      caption: 'Ancient Greek bronze statue recovered from an underwater shipwreck',
      filename: 'Antikythera bronze statue shipwreck artifact',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/59/AntikytheraMechanismSchematic-Freeth12.png/960px-AntikytheraMechanismSchematic-Freeth12.png',
      attribution: 'Freeth et al. · CC BY-SA 3.0 · via Wikimedia Commons',
      caption: 'Mechanical schematic reconstruction of ancient differential gear train',
      filename: 'Antikythera mechanical gear schematic reconstruction',
    },
    {
      url: 'https://upload.wikimedia.org/wikipedia/commons/4/4f/Heinrich_Leutemann_-_Insurrection_by_the_Praetorian_Guard_in_Rome_in_193.jpg',
      attribution: 'Heinrich Leutemann · Public domain · via Wikimedia Commons',
      caption: 'Insurrection and auction of the empire by the Praetorian Guard in 193 AD',
      filename: 'Praetorian guard insurrection historical illustration',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/aa/Antikythera_Fragment_A_%28Back%29.webp/960px-Antikythera_Fragment_A_%28Back%29.webp',
      attribution: 'Marsyas · CC BY-SA 4.0 · via Wikimedia Commons',
      caption: 'Calcified bronze fragment with visible epicyclic gear teeth and Greek text',
      filename: 'Antikythera calcified bronze gear fragment',
    },
    {
      url: 'https://upload.wikimedia.org/wikipedia/commons/8/80/Dupondius-Didius_Julianus-RIC_0012_%28obverse%29.jpg',
      attribution: 'Classical Numismatic Group · CC BY-SA 3.0 · via Wikimedia Commons',
      caption: 'Imperial bronze dupondius coin portrait minted in Rome',
      filename: 'Roman imperial dupondius coin numismatic',
    },
  ],

  SCIENTIFIC_PHENOMENON: [
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ad/Astrolabio_%2816787706916%29.jpg/960px-Astrolabio_%2816787706916%29.jpg',
      attribution: 'Museo Galileo · CC BY-SA 4.0 · via Wikimedia Commons',
      caption: 'Historical brass astrolabe used for celestial coordinate projection',
      filename: 'Astrolabe celestial projection instrument',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a4/Tunguska_Ereignis-1.jpg/960px-Tunguska_Ereignis-1.jpg',
      attribution: 'Leonid Kulik Expedition (1927) · Public domain · via Wikimedia Commons',
      caption: 'Taiga forest leveled radially by extreme atmospheric shockwave',
      filename: 'Tunguska taiga shockwave devastation forest',
    },
    {
      url: 'https://upload.wikimedia.org/wikipedia/commons/6/63/1987_CPA_5892.jpg',
      attribution: 'USSR Post · Public domain · via Wikimedia Commons',
      caption: 'Commemorative stamp depicting the Uralmash deep continental drilling derrick',
      filename: 'Kola deep drilling derrick stamp',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/af/Euclid_Vat_ms_no_190_I_prop_47.jpg/960px-Euclid_Vat_ms_no_190_I_prop_47.jpg',
      attribution: 'Vatican Library · Public domain · via Wikimedia Commons',
      caption: 'Medieval Greek mathematical proof manuscript with geometric diagrams',
      filename: 'Euclid geometry mathematical manuscript proof',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/4/40/%D0%A1%D0%B0%D0%BC%D0%B0_%D1%81%D0%BA%D0%B2%D0%B0%D0%B6%D0%B8%D0%BD%D0%B0%28%D0%B7%D0%B0%D0%B2%D0%B0%D1%80%D0%B5%D0%BD%D0%B0%29%2C_%D0%B0%D0%B2%D0%B3%D1%83%D1%81%D1%82_2012.JPG/960px-%D0%A1%D0%B0%D0%BC%D0%B0_%D1%81%D0%BA%D0%B2%D0%B0%D0%B6%D0%B8%D0%BD%D0%B0%28%D0%B7%D0%B0%D0%B2%D0%B0%D1%80%D0%B5%D0%BD%D0%B0%29%2C_%D0%B0%D0%B2%D0%B3%D1%83%D1%81%D1%82_2012.JPG',
      attribution: 'Ralf.R · CC BY-SA 3.0 · via Wikimedia Commons',
      caption: 'Bolted and welded steel cap sealing the 12,262-meter borehole into Earth\'s crust',
      filename: 'Kola superdeep borehole welded metal cap',
    },
  ],

  BIOGRAPHICAL_INTRIGUE: [
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a4/Ada_Lovelace_portrait.jpg/960px-Ada_Lovelace_portrait.jpg',
      attribution: 'Margaret Sarah Carpenter · Public domain · via Wikimedia Commons',
      caption: 'Oil portrait of Countess Ada Lovelace, pioneer of algorithmic computing',
      filename: 'Ada Lovelace portrait painting',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/f/f4/George_Gordon_Byron%2C_6th_Baron_Byron_by_Richard_Westall_%282%29.jpg/960px-George_Gordon_Byron%2C_6th_Baron_Byron_by_Richard_Westall_%282%29.jpg',
      attribution: 'Richard Westall · Public domain · via Wikimedia Commons',
      caption: 'Romantic oil portrait of Lord Byron, painted in London in 1813',
      filename: 'Lord Byron portrait painting',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/aa/Hypatia%2C_by_Julia_Margaret_Cameron.jpg/960px-Hypatia%2C_by_Julia_Margaret_Cameron.jpg',
      attribution: 'Julia Margaret Cameron (1867) · Public domain · via Wikimedia Commons',
      caption: 'Victorian albumen portrait photograph depicting the philosopher Hypatia',
      filename: 'Hypatia albumen portrait photograph',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b1/Ada_Byron_aged_seventeen_%281832%29.jpg/960px-Ada_Byron_aged_seventeen_%281832%29.jpg',
      attribution: 'Alfred Edward Chalon · Public domain · via Wikimedia Commons',
      caption: 'Watercolor portrait of Ada Byron at age seventeen before meeting Babbage',
      filename: 'Ada Byron watercolor portrait',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/5c/Buste_de_Didius_Iulianus5.jpg/960px-Buste_de_Didius_Iulianus5.jpg',
      attribution: 'Capitoline Museums Rome · CC0 · via Wikimedia Commons',
      caption: 'Classical marble portrait bust excavated in central Rome',
      filename: 'Roman marble portrait bust sculpture',
    },
  ],

  CULTURAL_LORE: [
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/4/46/Catalan_Atlas_BNF_Sheet_6_Mansa_Musa_%28cropped%29.jpg/960px-Catalan_Atlas_BNF_Sheet_6_Mansa_Musa_%28cropped%29.jpg',
      attribution: 'Bibliothèque nationale de France · Public domain · via Wikimedia Commons',
      caption: '1375 Catalan Atlas manuscript illuminated with gold leaf depicting trans-Saharan trade',
      filename: 'Catalan atlas medieval illuminated map mansa musa',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/9/93/Voynich_Manuscript_%2832%29.jpg/960px-Voynich_Manuscript_%2832%29.jpg',
      attribution: 'Beinecke Rare Book & Manuscript Library · Public domain · via Wikimedia Commons',
      caption: 'Astronomical and cosmological circular diagrams in the Voynich manuscript',
      filename: 'Voynich manuscript cosmological diagrams vellum',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/6/6a/Voynich_Manuscript_%28158%29.jpg/960px-Voynich_Manuscript_%28158%29.jpg',
      attribution: 'Beinecke Rare Book & Manuscript Library · Public domain · via Wikimedia Commons',
      caption: 'Balneological nymph illustrations connected by intricate pipeline conduits',
      filename: 'Voynich manuscript balneological nymphs vellum',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/52/Roger_Bacon_in_his_observatory_at_Merton_College%2C_Oxford._Oi_Wellcome_M0001840.jpg/960px-Roger_Bacon_in_his_observatory_at_Merton_College%2C_Oxford._Oi_Wellcome_M0001840.jpg',
      attribution: 'Wellcome Collection · CC BY 4.0 · via Wikimedia Commons',
      caption: 'Historical engraving of early medieval scientific and cryptographic scholarship',
      filename: 'Medieval scholar observatory engraving',
    },
    {
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/e/ed/Micha%C5%82_Wojnicz_w%C5%9Br%C3%B3d_ksi%C4%85%C5%BCek_w_swoim_antykwariacie_na_Soho_Square.jpg/960px-Micha%C5%82_Wojnicz_w%C5%9Br%C3%B3d_ksi%C4%85%C5%BCek_w_swoim_antykwariacie_na_Soho_Square.jpg',
      attribution: 'Biblioteka Narodowa · Public domain · via Wikimedia Commons',
      caption: 'Wilfrid Voynich surrounded by rare manuscripts and incunabula in his antiquarian bookstore',
      filename: 'Wilfrid Voynich antiquarian bookshop rare manuscripts',
    },
  ],
};

/**
 * Normalizes a category or narrative group string into one of the four core keys:
 * HISTORICAL_MYSTERY, SCIENTIFIC_PHENOMENON, BIOGRAPHICAL_INTRIGUE, CULTURAL_LORE.
 */
export function normalizeNarrativeKey(categoryOrGroup?: string): string {
  if (!categoryOrGroup) return 'HISTORICAL_MYSTERY';
  const c = categoryOrGroup.toUpperCase().replace(/\s+/g, '_');
  if (c.includes('SCIENCE') || c.includes('SCIENTIFIC') || c.includes('FRINGE') || c.includes('ANOMAL') || c.includes('DISCOVER')) {
    return 'SCIENTIFIC_PHENOMENON';
  }
  if (c.includes('BIO') || c.includes('PEOPLE') || c.includes('IMPOSTOR') || c.includes('HERMIT') || c.includes('DEATH')) {
    return 'BIOGRAPHICAL_INTRIGUE';
  }
  if (c.includes('CULTUR') || c.includes('MYTH') || c.includes('LORE') || c.includes('HOAX') || c.includes('LEGEND') || c.includes('MISCONCEPTION')) {
    return 'CULTURAL_LORE';
  }
  return 'HISTORICAL_MYSTERY';
}

/**
 * Retrieves fallback archival images for a given narrative group or category.
 */
export function getCategoryFallbackImages(categoryOrGroup?: string): FallbackArchivalImage[] {
  const key = normalizeNarrativeKey(categoryOrGroup);
  return CATEGORY_ARCHIVAL_POOLS[key] || CATEGORY_ARCHIVAL_POOLS.HISTORICAL_MYSTERY;
}
