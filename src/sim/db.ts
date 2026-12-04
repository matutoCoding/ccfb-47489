/** IndexedDB 持久化：所有实体（含 Float32Array 温度场）结构化克隆存储 */
import type { AppData, SimResult } from './types';

const DB_NAME = 'river-table-sim';
const DB_VERSION = 1;
const STORE = 'kv';
const DATA_KEY = 'app-data';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadData(): Promise<AppData | null> {
  const db = await openDb();
  try {
    const data = await tx<AppData | undefined>(db, 'readonly', (s) => s.get(DATA_KEY));
    return data ?? null;
  } finally {
    db.close();
  }
}

export async function saveData(data: AppData): Promise<void> {
  const db = await openDb();
  try {
    await tx(db, 'readwrite', (s) => s.put(structuredClone(data), DATA_KEY));
  } finally {
    db.close();
  }
}

export async function clearData(): Promise<void> {
  const db = await openDb();
  try {
    await tx(db, 'readwrite', (s) => s.delete(DATA_KEY));
  } finally {
    db.close();
  }
}

/** 单独保存仿真结果（温度场较大，独立记录避免主数据膨胀） */
export async function saveResult(result: SimResult): Promise<void> {
  const db = await openDb();
  try {
    await tx(db, 'readwrite', (s) => s.put(structuredClone(result), `result:${result.id}`));
  } finally {
    db.close();
  }
}

export async function loadResult(id: string): Promise<SimResult | null> {
  const db = await openDb();
  try {
    const r = await tx<SimResult | undefined>(db, 'readonly', (s) => s.get(`result:${id}`));
    return r ?? null;
  } finally {
    db.close();
  }
}

export async function listResultIds(): Promise<string[]> {
  const db = await openDb();
  try {
    const keys = await tx<IDBValidKey[]>(db, 'readonly', (s) => s.getAllKeys());
    return keys.filter((k) => typeof k === 'string' && k.startsWith('result:')).map((k) => String(k).slice(7));
  } finally {
    db.close();
  }
}
