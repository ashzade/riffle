/**
 * Rejection log (docs/content_sourcing_prd.md §6): every rejected candidate
 * is logged with source, item id, title, and reason so blocklists can be
 * tuned against real rejections. Append-only JSONL at logs/sourcing_rejections.jsonl.
 */

import fs from 'fs';
import path from 'path';
import { LOG_DIR } from '../paths.js';
import { SourcingRejectReason, SourcingSourceName } from './types.js';

export interface RejectionEntry {
  at: string; // ISO
  source: SourcingSourceName;
  itemId: string;
  title: string;
  reason: SourcingRejectReason | string;
  detail?: string;
  wordCount?: number;
}

const LOG_FILE = path.join(LOG_DIR, 'sourcing_rejections.jsonl');

export function logRejection(entry: Omit<RejectionEntry, 'at'>): void {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  } catch (err) {
    console.warn('[Sourcing] Failed to write rejection log:', err);
  }
}
