// ============================================================
// Session-level cache — store individual sessions so users can
// pick exactly what they want (Race only, Quali, etc.)
// IndexedDB for persistence + in-memory LRU for speed.
// ============================================================

import type { CarData, DriverInfo, Interval, Lap, LocationData, Stint } from './openf1';

const DB_NAME = 'apex-tel-v2';
const DB_VERSION = 1;
const SESSION_STORE = 'sessions';
const META_STORE = 'meta';

export interface CachedSession {
  sessionKey: number;
  meetingKey: number;
  location: string;
  year: number;
  sessionName: string;
  sessionType: string;
  dateStart: string;
  drivers: DriverInfo[];
  carData: Record<number, CarData[]>;  // driverNum → samples
  locationData?: Record<number, LocationData[]>; // driverNum → x/y/z track coordinates
  laps: Record<number, Lap[]>;
  intervals: Interval[];
  stints?: Stint[];
  sampleCount: number;
  cachedAt: number;
}

export interface SessionMeta {
  sessionKey: number;
  meetingKey: number;
  location: string;
  year: number;
  sessionName: string;
  sessionType: string;
  dateStart: string;
  cachedAt: number;
  sampleCount: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;
const memoryCache = new Map<number, CachedSession>();

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SESSION_STORE)) {
        db.createObjectStore(SESSION_STORE, { keyPath: 'sessionKey' });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'sessionKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function saveSession(data: CachedSession): Promise<void> {
  memoryCache.set(data.sessionKey, data);
  try {
    const db = await openDB();

    // Save full data
    const tx = db.transaction(SESSION_STORE, 'readwrite');
    tx.objectStore(SESSION_STORE).put(data);
    await new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });

    // Save lightweight meta for listing
    const tx2 = db.transaction(META_STORE, 'readwrite');
    tx2.objectStore(META_STORE).put({
      sessionKey: data.sessionKey,
      meetingKey: data.meetingKey,
      location: data.location,
      year: data.year,
      sessionName: data.sessionName,
      sessionType: data.sessionType,
      dateStart: data.dateStart,
      cachedAt: data.cachedAt,
      sampleCount: data.sampleCount,
    });
    await new Promise<void>((res, rej) => {
      tx2.oncomplete = () => res();
      tx2.onerror = () => rej(tx2.error);
    });
  } catch (e) {
    console.warn('IndexedDB save failed, keeping in memory only', e);
  }
}

export async function loadSession(sessionKey: number): Promise<CachedSession | null> {
  if (memoryCache.has(sessionKey)) return memoryCache.get(sessionKey)!;
  try {
    const db = await openDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(SESSION_STORE, 'readonly');
      const req = tx.objectStore(SESSION_STORE).get(sessionKey);
      req.onsuccess = () => {
        const result = req.result ?? null;
        if (result) memoryCache.set(sessionKey, result);
        resolve(result);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function removeSession(sessionKey: number): Promise<void> {
  memoryCache.delete(sessionKey);
  try {
    const db = await openDB();
    const tx = db.transaction(SESSION_STORE, 'readwrite');
    tx.objectStore(SESSION_STORE).delete(sessionKey);
    const tx2 = db.transaction(META_STORE, 'readwrite');
    tx2.objectStore(META_STORE).delete(sessionKey);
  } catch { /* ignore */ }
}

export async function clearAllCached(): Promise<void> {
  memoryCache.clear();
  try {
    const db = await openDB();
    db.transaction(SESSION_STORE, 'readwrite').objectStore(SESSION_STORE).clear();
    db.transaction(META_STORE, 'readwrite').objectStore(META_STORE).clear();
  } catch { /* ignore */ }
}

export async function listCachedSessions(): Promise<SessionMeta[]> {
  try {
    const db = await openDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(META_STORE, 'readonly');
      const req = tx.objectStore(META_STORE).getAll();
      req.onsuccess = () => resolve(req.result ?? []);
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function isSessionCached(sessionKey: number): Promise<boolean> {
  if (memoryCache.has(sessionKey)) return true;
  try {
    const db = await openDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(META_STORE, 'readonly');
      const req = tx.objectStore(META_STORE).get(sessionKey);
      req.onsuccess = () => resolve(!!req.result);
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

/** Check if *all* sessions of a meeting are cached */
export async function isMeetingFullyCached(meetingKey: number): Promise<boolean> {
  try {
    const db = await openDB();
    const metas: SessionMeta[] = await new Promise((resolve) => {
      const tx = db.transaction(META_STORE, 'readonly');
      const req = tx.objectStore(META_STORE).getAll();
      req.onsuccess = () => resolve(req.result ?? []);
      req.onerror = () => resolve([]);
    });
    const meetingSessions = metas.filter((m) => m.meetingKey === meetingKey);
    if (meetingSessions.length === 0) return false;
    return meetingSessions.every((m) => memoryCache.has(m.sessionKey));
  } catch {
    return false;
  }
}

export function formatSize(samples: number): string {
  // Rough: each CarData sample ≈ 120 bytes JSON
  const bytes = samples * 120;
  if (bytes > 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  if (bytes > 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}
