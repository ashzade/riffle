/**
 * Phase 6: Central license normalizer and allowlist gate (`normalizeLicense()`).
 * Rejects NC, ND, All Rights Reserved, Fair Use, and unknown/copyrighted licenses.
 */

export interface NormalizedLicense {
  ok: boolean;
  spdx: string;
  attributionRequired: boolean;
  label: string;
}

const NON_PERMISSIVE_RE =
  /(all rights reserved|copyrighted|non-?commercial|nc-|\bnc\b|no-?deriv|\bnd\b|fair use|fair dealing|in copyright|permission required|proprietary|editorial use only)/i;

const PUBLIC_DOMAIN_RE =
  /^(pd|public domain|publicdomain|cc0|cc0-1\.0|cc-pdm|pdm|no known copyright restrictions|no copyright|us government|nasa|smithsonian open access)/i;

export function normalizeLicense(
  rawLicense?: string | null,
  rawUrl?: string | null,
  options: { allowYouTubeStandard?: boolean; sourceId?: string } = {}
): NormalizedLicense {
  const raw = (rawLicense || '').trim();
  const uri = (rawUrl || '').trim().toLowerCase();
  const combined = `${raw} ${uri}`.trim();

  // Explicit YouTube non-CC embed mode (when enabled by YOUTUBE_LICENSE_MODE)
  if (
    options.allowYouTubeStandard &&
    (combined.toLowerCase() === 'youtube_standard' || combined.toLowerCase() === 'standard youtube license')
  ) {
    return {
      ok: true,
      spdx: 'YOUTUBE-STANDARD',
      attributionRequired: true,
      label: 'YouTube Embed (Standard License)',
    };
  }

  if (!combined) {
    return {
      ok: false,
      spdx: 'UNKNOWN',
      attributionRequired: true,
      label: 'Unknown License',
    };
  }

  // Strictly reject NC, ND, Fair Use, In Copyright
  if (
    NON_PERMISSIVE_RE.test(combined) ||
    uri.includes('/by-nc') ||
    uri.includes('/by-nd') ||
    uri.includes('rightsstatements.org/vocab/inc') ||
    uri.includes('rightsstatements.org/vocab/cne')
  ) {
    return {
      ok: false,
      spdx: 'RESTRICTED',
      attributionRequired: true,
      label: raw || 'Restricted',
    };
  }

  // Public Domain / CC0 / PDM / LoC No Known Restrictions / RightsStatements NoC
  if (
    PUBLIC_DOMAIN_RE.test(raw) ||
    uri.includes('/publicdomain/zero') ||
    uri.includes('/publicdomain/mark') ||
    uri.includes('rightsstatements.org/vocab/noc') ||
    uri.includes('rightsstatements.org/vocab/nkcr') ||
    /public\s*domain|cc0|no known copyright|cc-pdm|usgov/i.test(combined)
  ) {
    const isCc0 = /cc0|publicdomain\/zero/i.test(combined);
    return {
      ok: true,
      spdx: isCc0 ? 'CC0-1.0' : 'PD',
      attributionRequired: false,
      label: isCc0 ? 'CC0' : 'Public Domain',
    };
  }

  // CC-BY-SA
  const bySa = combined.match(/cc[\s-]*by[\s-]*sa(?:[\s/-]*(\d+(?:\.\d+)?))?/i) || uri.match(/\/licenses\/by-sa\/(\d+(?:\.\d+)?)/i);
  if (bySa) {
    const ver = bySa[1] || '4.0';
    return {
      ok: true,
      spdx: `CC-BY-SA-${ver}`,
      attributionRequired: true,
      label: `CC BY-SA ${ver}`,
    };
  }

  // CC-BY
  const by = combined.match(/cc[\s-]*by(?:[\s/-]*(\d+(?:\.\d+)?))?/i) || uri.match(/\/licenses\/by\/(\d+(?:\.\d+)?)/i);
  if (by) {
    const ver = by[1] || '4.0';
    return {
      ok: true,
      spdx: `CC-BY-${ver}`,
      attributionRequired: true,
      label: `CC BY ${ver}`,
    };
  }

  // Pexels / Pixabay ambient-only stock licenses (strictly allowed ONLY when tagged ambient stock)
  if (options.sourceId === 'pexels' || options.sourceId === 'pixabay') {
    return {
      ok: true,
      spdx: options.sourceId === 'pexels' ? 'PEXELS-AMBIENT' : 'PIXABAY-AMBIENT',
      attributionRequired: true,
      label: options.sourceId === 'pexels' ? 'Pexels Ambient Clip' : 'Pixabay Ambient Clip',
    };
  }

  return {
    ok: false,
    spdx: 'UNVERIFIED',
    attributionRequired: true,
    label: raw || 'Unverified',
  };
}
