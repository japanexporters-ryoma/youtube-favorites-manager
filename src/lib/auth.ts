// Googleログイン（Google Identity Services のトークン方式）。サーバーなしでブラウザだけで動く。

import { GOOGLE_CLIENT_ID, GOOGLE_SCOPES } from '../config';

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}
interface TokenClient {
  requestAccessToken(overrides?: { prompt?: string; login_hint?: string }): void;
}
declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient(config: {
            client_id: string;
            scope: string;
            callback: (r: TokenResponse) => void;
            error_callback?: (e: { type: string; message?: string }) => void;
          }): TokenClient;
          revoke(token: string, done?: () => void): void;
        };
      };
    };
  }
}

const STORAGE_KEY = 'google-auth';
interface Saved {
  token: string;
  expiresAt: number;
  email?: string;
}

let saved: Saved | null = readSaved();
let gisLoaded: Promise<void> | null = null;

function readSaved(): Saved | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as Saved | null;
    return s && s.expiresAt > Date.now() + 60_000 ? s : null;
  } catch {
    return null;
  }
}

/** 前回ログインしたメールアドレス（ログイン状態の表示と、再ログイン時の候補に使う） */
export function rememberedEmail(): string | undefined {
  return localStorage.getItem('google-email') ?? undefined;
}

export function isConfigured(): boolean {
  return GOOGLE_CLIENT_ID.length > 0;
}

function loadGis(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  gisLoaded ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      gisLoaded = null;
      reject(new Error('Googleのログイン部品を読み込めませんでした。通信状態を確認してください。'));
    };
    document.head.append(s);
  });
  return gisLoaded;
}

/**
 * 有効なアクセストークンを返す。期限切れなら取り直す
 * （一度許可していれば、ほとんどの場合ポップアップが一瞬出るだけで済む）。
 */
export async function getAccessToken(interactive = true): Promise<string> {
  if (saved && saved.expiresAt > Date.now() + 60_000) return saved.token;
  if (!interactive) throw new Error('ログインが必要です');
  if (!isConfigured()) throw new Error('Googleログインの設定（クライアントID）がまだありません。');
  await loadGis();
  const response = await new Promise<TokenResponse>((resolve, reject) => {
    const client = window.google!.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: GOOGLE_SCOPES,
      callback: resolve,
      error_callback: (e) =>
        reject(new Error(e.type === 'popup_closed' ? 'ログインがキャンセルされました。' : `ログインできませんでした（${e.type}）。ポップアップがブロックされていないか確認してください。`)),
    });
    client.requestAccessToken({ prompt: '', login_hint: rememberedEmail() });
  });
  if (!response.access_token) throw new Error(`ログインできませんでした（${response.error_description ?? response.error ?? '不明なエラー'}）`);
  saved = { token: response.access_token, expiresAt: Date.now() + (response.expires_in ?? 3600) * 1000 };
  saved.email = await fetchEmail(saved.token).catch(() => undefined);
  if (saved.email) localStorage.setItem('google-email', saved.email);
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  return saved.token;
}

async function fetchEmail(token: string): Promise<string | undefined> {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return undefined;
  return ((await res.json()) as { email?: string }).email;
}

export function signOut(): void {
  if (saved && window.google) window.google.accounts.oauth2.revoke(saved.token);
  saved = null;
  sessionStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem('google-email');
}

/** トークンが無効になった（401）ときに呼ぶ */
export function forgetToken(): void {
  saved = null;
  sessionStorage.removeItem(STORAGE_KEY);
}
