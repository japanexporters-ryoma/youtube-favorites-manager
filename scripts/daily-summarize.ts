// GitHub Actions から毎日実行する自動要約（案B）。使い方は README の「毎日の自動要約」を参照。
// 必要な Secrets: GEMINI_API_KEY, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN
// （GOOGLE_CLIENT_ID は .env の公開値を使う）

import { readFileSync } from 'node:fs';
import { runDaily } from '../src/lib/daily';
import { listModels, pickModel, summarizeVideo } from '../src/lib/gemini';
import { syncLibrary } from '../src/lib/sync';

function env(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) {
    console.error(`::error::GitHub の Secrets に ${name} が登録されていません。`);
    process.exit(1);
  }
  return v;
}

const clientId =
  process.env.GOOGLE_CLIENT_ID?.trim() || /VITE_GOOGLE_CLIENT_ID=(.+)/.exec(readFileSync(new URL('../.env', import.meta.url), 'utf8'))?.[1].trim() || '';
const clientSecret = env('GOOGLE_CLIENT_SECRET');
const refreshToken = env('GOOGLE_REFRESH_TOKEN');
const geminiKey = env('GEMINI_API_KEY');

let cached: { token: string; until: number } | null = null;
async function getToken(): Promise<string> {
  if (cached && cached.until > Date.now()) return cached.token;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
  });
  const body = (await res.json()) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!res.ok || !body.access_token) {
    throw new Error(
      `Googleドライブの許可を取得できませんでした（${body.error ?? res.status}: ${body.error_description ?? ''}）。` +
        'GOOGLE_REFRESH_TOKEN を作り直して登録し直してください。',
    );
  }
  cached = { token: body.access_token, until: Date.now() + ((body.expires_in ?? 3600) - 300) * 1000 };
  return cached.token;
}

const model = process.env.GEMINI_MODEL?.trim() || pickModel(await listModels(geminiKey));
if (!model) throw new Error('このAPIキーで使えるGeminiのモデルが見つかりませんでした。');
console.log(`モデル: ${model}`);

const result = await runDaily({
  sync: (lib, channels) => syncLibrary(lib, { getToken, onAuthError: () => (cached = null) }, channels),
  summarize: (id, tags) => summarizeVideo(id, geminiKey, model, fetch, tags),
  maxVideos: Number(process.env.MAX_VIDEOS) || 500,
  log: (m) => console.log(m),
});

if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import('node:fs');
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### 毎日の自動要約\n- 要約: ${result.done} 本\n- 失敗: ${result.failed} 本\n- 残り: ${result.pendingAfter} 本\n` +
      (result.stoppedBy === 'quota' ? '- 今日の無料枠を使い切ったため、続きは明日です。\n' : ''),
  );
}
// APIキーの間違いなどは失敗として終わらせ、GitHubからメールで気づけるようにする
if (result.stoppedBy === 'auth') process.exit(1);
