import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  onSnapshot,
  collection,
  query,
  where,
  serverTimestamp,
  Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import { extractMediaKeys, mediaReportDocId } from './utils/mediaIdentity';

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// CRITICAL: Must pass firebaseConfig.firestoreDatabaseId
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

const REPORTED_MEDIA_COLLECTION = 'reported_media';
let connectionTested = false;

/**
 * Validates connection to Firestore on application boot using getDocFromServer.
 */
export async function testFirestoreConnection(): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  void testFirestoreConnection();
}

export interface ReportedMediaInput {
  mediaId: string;
  mediaUrl?: string;
  mediaKeys?: string[];
  topicId?: string;
  sourceUrl?: string;
  deviceId?: string;
}

/**
 * Defensive payload sanitization matching firebase-blueprint.json -> ReportedMedia limits.
 */
function buildReportedMediaPayload(input: ReportedMediaInput) {
  const cleanMediaId = (input.mediaId || '').trim().slice(0, 1024);
  const rawKeys = new Set<string>([
    ...extractMediaKeys(cleanMediaId),
    ...extractMediaKeys(input.mediaUrl),
    ...(Array.isArray(input.mediaKeys)
      ? input.mediaKeys.flatMap((k) => extractMediaKeys(k))
      : []),
  ]);
  const mediaKeys = Array.from(rawKeys)
    .map((k) => k.trim().slice(0, 1024))
    .filter(Boolean)
    .slice(0, 16);

  if (mediaKeys.length === 0 && cleanMediaId) {
    mediaKeys.push(cleanMediaId);
  }

  const payload: Record<string, unknown> = {
    mediaId: cleanMediaId,
    mediaKeys,
    active: true,
    createdAt: serverTimestamp(),
  };

  const cleanMediaUrl = (input.mediaUrl || '').trim().slice(0, 1024);
  if (cleanMediaUrl) payload.mediaUrl = cleanMediaUrl;

  const cleanTopicId = (input.topicId || '').trim().slice(0, 256);
  if (cleanTopicId) payload.topicId = cleanTopicId;

  const cleanSourceUrl = (input.sourceUrl || '').trim().slice(0, 1024);
  if (cleanSourceUrl) payload.sourceUrl = cleanSourceUrl;

  const cleanDeviceId = (input.deviceId || '').trim().slice(0, 128);
  if (cleanDeviceId) payload.deviceId = cleanDeviceId;

  return payload;
}

/**
 * Writes a newly reported media asset to Firestore `/reported_media/{reportId}`.
 * Append-only (`update` is denied in rules): if the deterministic document
 * already exists, skips overwriting so duplicate user reports never trigger
 * a false update permission error.
 */
export async function writeReportedMediaToFirestore(
  input: ReportedMediaInput
): Promise<void> {
  const cleanMediaId = (input.mediaId || '').trim().slice(0, 1024);
  if (!cleanMediaId) return;

  const reportId = mediaReportDocId(cleanMediaId);
  const docPath = `${REPORTED_MEDIA_COLLECTION}/${reportId}`;
  const docRef = doc(db, REPORTED_MEDIA_COLLECTION, reportId);

  try {
    const existing = await getDoc(docRef);
    if (existing.exists()) {
      return;
    }
  } catch {
    // Offline or unreadable cache: proceed to setDoc attempt below
  }

  const payload = buildReportedMediaPayload({ ...input, mediaId: cleanMediaId });

  try {
    await setDoc(docRef, payload);
  } catch (error) {
    // Check whether another client created the exact same report concurrently
    // (updating an existing doc is denied by append-only rules).
    try {
      const snap = await getDocFromServer(docRef);
      if (snap.exists()) return;
    } catch {
      // Fall through to handleFirestoreError
    }
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

/**
 * Fetches all globally suppressed media keys from Firestore once.
 */
export async function fetchReportedMediaFromFirestore(): Promise<string[]> {
  const q = query(
    collection(db, REPORTED_MEDIA_COLLECTION),
    where('active', '==', true)
  );
  try {
    const snapshot = await getDocs(q);
    const keys = new Set<string>();
    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      if (typeof data?.mediaId === 'string') {
        extractMediaKeys(data.mediaId).forEach((k) => keys.add(k));
      }
      if (typeof data?.mediaUrl === 'string') {
        extractMediaKeys(data.mediaUrl).forEach((k) => keys.add(k));
      }
      if (Array.isArray(data?.mediaKeys)) {
        for (const k of data.mediaKeys) {
          if (typeof k === 'string') {
            extractMediaKeys(k).forEach((norm) => keys.add(norm));
          }
        }
      }
    });
    return Array.from(keys);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, REPORTED_MEDIA_COLLECTION);
  }
}

/**
 * Subscribes to live global `reported_media` updates across all users/devices.
 */
export function subscribeToReportedMedia(
  onKeys: (keys: string[]) => void
): Unsubscribe {
  const q = query(
    collection(db, REPORTED_MEDIA_COLLECTION),
    where('active', '==', true)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const keys = new Set<string>();
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        if (typeof data?.mediaId === 'string') {
          extractMediaKeys(data.mediaId).forEach((k) => keys.add(k));
        }
        if (typeof data?.mediaUrl === 'string') {
          extractMediaKeys(data.mediaUrl).forEach((k) => keys.add(k));
        }
        if (Array.isArray(data?.mediaKeys)) {
          for (const k of data.mediaKeys) {
            if (typeof k === 'string') {
              extractMediaKeys(k).forEach((norm) => keys.add(norm));
            }
          }
        }
      });
      if (keys.size > 0) {
        onKeys(Array.from(keys));
      }
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, REPORTED_MEDIA_COLLECTION);
    }
  );
}
