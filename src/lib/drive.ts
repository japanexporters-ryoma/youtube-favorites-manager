// Googleドライブの「アプリ専用フォルダ」に library.json を1つ置いて読み書きする

import type { Channels, Folders, Library, Prefs } from './library';

const FILE_NAME = 'library.json';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

export interface RemoteData {
  fileId: string | null;
  library: Library;
  channels: Channels;
  prefs?: Prefs;
  folders?: Folders;
}

export class DriveAuthError extends Error {}

async function call(token: string, url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } });
  if (res.status === 401) throw new DriveAuthError('ログインの有効期限が切れました。');
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Googleドライブとの通信に失敗しました（${res.status}）${text ? `: ${text.slice(0, 200)}` : ''}`);
  }
  return res;
}

export async function readRemote(token: string): Promise<RemoteData> {
  const q = encodeURIComponent(`name='${FILE_NAME}' and trashed=false`);
  const list = (await (
    await call(token, `${API}/files?spaces=appDataFolder&q=${q}&fields=files(id,modifiedTime)&orderBy=modifiedTime desc`)
  ).json()) as { files: { id: string }[] };
  const file = list.files[0];
  if (!file) return { fileId: null, library: {}, channels: {} };
  const data = (await (await call(token, `${API}/files/${file.id}?alt=media`)).json()) as { version?: number; library?: Library; channels?: Channels; prefs?: Prefs; folders?: Folders };
  return { fileId: file.id, library: data.library ?? {}, channels: data.channels ?? {}, prefs: data.prefs, folders: data.folders ?? {} };
}

export async function writeRemote(token: string, fileId: string | null, library: Library, channels: Channels = {}, prefs?: Prefs, folders: Folders = {}): Promise<string> {
  const body = JSON.stringify({ version: 2, savedAt: new Date().toISOString(), library, channels, folders, ...(prefs ? { prefs } : {}) });
  if (fileId) {
    await call(token, `${UPLOAD}/files/${fileId}?uploadType=media`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    return fileId;
  }
  const boundary = `b${Math.random().toString(36).slice(2)}`;
  const multipart =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    JSON.stringify({ name: FILE_NAME, parents: ['appDataFolder'] }) +
    `\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
  const res = await call(token, `${UPLOAD}/files?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipart,
  });
  return ((await res.json()) as { id: string }).id;
}
