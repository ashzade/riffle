import { FeedCard, UserSession } from '../types';

const STORAGE_KEY_USER = 'smartscroll_user_session';

export function getOrCreateUserSession(): UserSession {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_USER);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    // fallback
  }

  const pseudonyms = [
    'Curator_Alexandria_108',
    'Curator_Syracuse_412',
    'Curator_Persepolis_204',
    'Curator_Nineveh_703',
    'Curator_Antikythera_088',
    'Curator_Babylon_519',
    'Curator_Cordoba_331',
    'Curator_Vostok_920',
  ];
  const chosen = pseudonyms[Math.floor(Math.random() * pseudonyms.length)];

  const newSession: UserSession = {
    pseudonym: chosen,
    savedCards: [],
    branchedTopics: [],
    cardsViewed: 0,
    totalDwellSeconds: 0,
    citationClicks: 0,
    wikiClicks: 0,
  };

  try {
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(newSession));
  } catch {
    // ignore
  }

  return newSession;
}

export function saveUserSession(session: UserSession): void {
  try {
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(session));
  } catch {
    // ignore
  }
}

// In-Memory Telemetry Queue simulating high-throughput telemetry aggregation
class TelemetryQueue {
  private queue: Array<{
    cardId: string;
    type: 'impression' | 'dwell' | 'wikipedia_click' | 'citation_click';
    value?: number;
    timestamp: number;
  }> = [];

  private metricsByCard: Map<string, {
    impressions: number;
    dwellSecondsTotal: number;
    wikiClicks: number;
    citationClicks: number;
  }> = new Map();

  recordImpression(cardId: string) {
    this.queue.push({ cardId, type: 'impression', timestamp: Date.now() });
    const cur = this.getOrInit(cardId);
    cur.impressions += 1;
  }

  recordDwellTime(cardId: string, seconds: number) {
    // Dwell Time Factor capped at 2.0 to prevent idle background tab skew
    const capped = Math.min(Math.max(seconds, 0.1), 2.0);
    this.queue.push({ cardId, type: 'dwell', value: capped, timestamp: Date.now() });
    const cur = this.getOrInit(cardId);
    cur.dwellSecondsTotal += capped;
  }

  recordWikiClick(cardId: string) {
    this.queue.push({ cardId, type: 'wikipedia_click', timestamp: Date.now() });
    const cur = this.getOrInit(cardId);
    cur.wikiClicks += 1;
  }

  recordCitationClick(cardId: string) {
    this.queue.push({ cardId, type: 'citation_click', timestamp: Date.now() });
    const cur = this.getOrInit(cardId);
    cur.citationClicks += 1;
  }

  calculateAttentionVelocity(card: FeedCard): number {
    const mem = this.metricsByCard.get(card.id);
    const dwell = mem && mem.impressions > 0 
      ? Math.min(mem.dwellSecondsTotal / mem.impressions, 2.0)
      : card.dwellTimeSeconds || 1.8;

    const impressions = Math.max((mem?.impressions || 0) + 10, 10);
    const wikiClicks = (mem?.wikiClicks || 0) + card.wikipediaClicks;
    const citationClicks = (mem?.citationClicks || 0) + card.citationClicks;

    const wikiCtrPercent = (wikiClicks / (impressions * 100)) * 100;
    const citationCtrPercent = (citationClicks / (impressions * 100)) * 100;

    // Attention Velocity Score = (Dwell Time Factor * 1.5) + (Wikipedia CTR * 1.0) + (Citation CTR * 1.5)
    const normalizedWikiCtr = Math.min(wikiCtrPercent / 10, 1.5);
    const normalizedCitationCtr = Math.min(citationCtrPercent / 10, 1.5);

    const score = (dwell * 1.5) + (normalizedWikiCtr * 1.0) + (normalizedCitationCtr * 1.5);
    return Number(score.toFixed(2));
  }

  private getOrInit(cardId: string) {
    if (!this.metricsByCard.has(cardId)) {
      this.metricsByCard.set(cardId, {
        impressions: 0,
        dwellSecondsTotal: 0,
        wikiClicks: 0,
        citationClicks: 0,
      });
    }
    return this.metricsByCard.get(cardId)!;
  }
}

export const telemetryQueue = new TelemetryQueue();
