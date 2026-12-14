// 端末内への保存（IndexedDB）。同期はステップ2でGoogleドライブと行う。

import { emptyPrefs, type Channels, type Folders, type Library, type Prefs } from './library';

const DB_NAME = 'yt-favorites';
const STORE = 'kv';
const KEY = 'library';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function load<T>(key: string, fallback: T): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).get(key);
    req.onsuccess = () => resolve((req.result as T | undefined) ?? fallback);
    req.onerror = () => reject(req.error);
  });
}

async function save(key: string, value: unknown): Promise<void> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export const loadLibrary = () => load<Library>(KEY, {});
export const saveLibrary = (lib: Library) => save(KEY, lib);
export const loadChannels = () => load<Channels>('channels', {});
export const saveChannels = (chs: Channels) => save('channels', chs);
export const loadFolders = () => load<Folders>('folders', {});
export const saveFolders = (fs: Folders) => save('folders', fs);
export const loadPrefs = () => load<Prefs>('prefs', emptyPrefs());
export const savePrefs = (p: Prefs) => save('prefs', p);
