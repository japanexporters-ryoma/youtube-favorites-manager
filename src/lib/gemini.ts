// Gemini API で YouTube 動画の内容を要約する。
// APIキーは利用者それぞれが自分で取得し、自分の端末にだけ保存する（他の人とは共有しない）。

import { watchUrl } from './youtube';
import { clipRange, type Checkpoint } from './checkpoints';

const API = 'https://generativelanguage.googleapis.com/v1beta';

export interface AiSummary {
  /** 3〜5文の要約 */
  summary: string;
  /** 内容の要点（箇条書き） */
  points: string[];
  /** 検索用のキーワード（固有名詞・話題） */
  keywords: string[];
  /** タグの候補 */
  tags: string[];
  /** 時刻付きの見どころ（秒） */
  chapters: { t: number; text: string }[];
  model: string;
  createdAt: number;
}

/** busy: Geminiの混雑や通信の一時的な失敗（時間をおけば成功する） */
export type GeminiErrorKind = 'auth' | 'quota' | 'video' | 'busy' | 'other';
export class GeminiError extends Error {
  readonly kind: GeminiErrorKind;
  constructor(message: string, kind: GeminiErrorKind) {
    super(message);
    this.kind = kind;
  }
}

// ---- APIキーとモデルの保存（この端末のみ） ----
const KEY_STORAGE = 'gemini-api-key';
const MODEL_STORAGE = 'gemini-model';

export function getApiKey(): string {
  return localStorage.getItem(KEY_STORAGE) ?? '';
}
export function setApiKey(key: string): void {
  if (key) localStorage.setItem(KEY_STORAGE, key.trim());
  else localStorage.removeItem(KEY_STORAGE);
}
export function getModel(): string {
  return localStorage.getItem(MODEL_STORAGE) ?? '';
}
export function setModel(model: string): void {
  localStorage.setItem(MODEL_STORAGE, model);
}

// ---- モデル選び ----
export interface ModelInfo {
  name: string; // 例: "models/gemini-3.5-flash-lite"
  displayName?: string;
  supportedGenerationMethods?: string[];
}

function versionOf(id: string): number {
  const m = id.match(/gemini-(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : 0;
}

/**
 * 無料枠で回数を多く使えるのは「Flash-Lite」系（2026年12月時点で1日500回。Flashは20回）。
 * 使えるモデルの一覧から、要約に向いたものを選ぶ。
 */
export function pickModel(models: ModelInfo[]): string | null {
  const usable = models
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
    .map((m) => m.name.replace(/^models\//, ''))
    .filter((id) => /^gemini-\d/.test(id) && !/(tts|image|live|audio|embedding|robotics|transcribe|computer)/i.test(id));
  const rank = (id: string) => {
    const lite = /flash-lite/.test(id) ? 2 : /flash/.test(id) ? 1 : 0;
    const stable = /(preview|exp|latest)/.test(id) ? 0 : 1;
    return [lite, stable, versionOf(id)];
  };
  usable.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return rb[i] - ra[i];
    return a.localeCompare(b);
  });
  return usable[0] ?? null;
}

export async function listModels(apiKey: string): Promise<ModelInfo[]> {
  const res = await fetch(`${API}/models?pageSize=200`, { headers: { 'x-goog-api-key': apiKey } });
  if (!res.ok) throw toError(res.status, await res.text());
  return ((await res.json()) as { models?: ModelInfo[] }).models ?? [];
}

// ---- 要約 ----
const PROMPT = `あなたは動画の内容を整理するアシスタントです。この YouTube 動画を視聴し、
後から「どんな動画だったか」をすぐ思い出せ、検索でも見つけられるように、日本語で次の項目をまとめてください。
- summary: 動画全体の要約（3〜5文）
- points: 動画で語られている具体的な内容・要点（5〜10個、各1文）。数字・固有名詞・手順などは具体的に。
- keywords: 検索に使えるキーワード（人名・商品名・地名・専門用語・話題など、10〜20個）
- tags: 動画を分類するタグ（内容に応じて2〜10個。無理に数を増やさない）。1つ目は動画の主題そのもの（中心的に扱っている製品名・サービス名・人名・技術名など。動画内の表記どおり。例: Manus, ChatGPT, iPhone）。続けて、動画で大きく扱っている他の製品・サービス・人物・テーマ、最後に大きなジャンル（例: AI, 料理, 投資, 音楽）。
  下の「既存のタグ」に同じ意味のものがあればその表記を使う。ただし、綴りや響きが似ているだけのタグや、動画で扱っていない内容のタグは絶対に使わない
- chapters: 主な場面の開始時刻（秒）と、その場面の内容（3〜10個）
動画で実際に話されている・映っている内容だけを書き、推測で補わないでください。`;

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING' },
    points: { type: 'ARRAY', items: { type: 'STRING' } },
    keywords: { type: 'ARRAY', items: { type: 'STRING' } },
    tags: { type: 'ARRAY', items: { type: 'STRING' } },
    chapters: {
      type: 'ARRAY',
      items: { type: 'OBJECT', properties: { t: { type: 'INTEGER' }, text: { type: 'STRING' } }, required: ['t', 'text'] },
    },
  },
  required: ['summary', 'points', 'keywords', 'tags', 'chapters'],
};

function promptWithTags(existingTags: string[]): string {
  const list = existingTags.slice(0, 200).join(', ');
  return list ? `${PROMPT}\n\n既存のタグ: ${list}` : PROMPT;
}

export function buildRequest(videoId: string, light = true, existingTags: string[] = []) {
  return {
    contents: [
      {
        parts: [
          // 長い動画でも1分あたりのトークン上限（無料枠25万）に収まるよう、映像は5秒に1枚・低解像度で読む
          light ? { file_data: { file_uri: watchUrl(videoId) }, video_metadata: { fps: 0.2 } } : { file_data: { file_uri: watchUrl(videoId) } },
          { text: promptWithTags(existingTags) },
        ],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: SCHEMA,
      ...(light ? { mediaResolution: 'MEDIA_RESOLUTION_LOW' } : {}),
      temperature: 0.2,
    },
  };
}

type Fetcher = typeof fetch;

export async function summarizeVideo(
  videoId: string,
  apiKey: string,
  model: string,
  fetcher: Fetcher = fetch,
  existingTags: string[] = [],
): Promise<AiSummary> {
  const send = (light: boolean) =>
    fetcher(`${API}/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildRequest(videoId, light, existingTags)),
    });
  return parseResponse(await sendWithFallback(send), model);
}

/** モデルによっては「低解像度」「間引き」の指定を受け付けないので、その場合は指定なしで送り直す */
async function sendWithFallback(send: (light: boolean) => Promise<Response>): Promise<string> {
  let res = await send(true);
  let text = await res.text();
  if (res.status === 400 && /(video_metadata|videoMetadata|fps|media_?resolution|mediaResolution|Unknown name|Invalid JSON payload)/i.test(text)) {
    res = await send(false);
    text = await res.text();
  }
  if (!res.ok) throw toError(res.status, text);
  return text;
}

// ---- チェックポイントのメモ ----

/** チェックした場面の前後だけを切り出して、何の話をしていたかを聞く */
export function buildMomentRequest(videoId: string, title: string, c: Pick<Checkpoint, 't' | 'duration'>, light = true) {
  const { start, end } = clipRange(c);
  return {
    contents: [
      {
        parts: [
          {
            file_data: { file_uri: watchUrl(videoId) },
            video_metadata: { start_offset: `${start}s`, end_offset: `${end}s`, ...(light ? { fps: 0.2 } : {}) },
          },
          {
            text: `これは YouTube 動画「${title}」の ${formatTime(start)} から ${formatTime(end)} までの部分です。
視聴者が ${formatTime(c.t)} の時点で「重要なポイントだ」と感じて印を付けました。
その時点でどんな話をしていたかを、あとで見返して思い出せるように、日本語で1〜2文（100文字程度まで）にまとめてください。
この部分で実際に話されている・映っている内容だけを書き、推測で補わないでください。前置きや時刻は書かず、メモの本文だけを返してください。`,
          },
        ],
      },
    ],
    generationConfig: { ...(light ? { mediaResolution: 'MEDIA_RESOLUTION_LOW' } : {}), temperature: 0.2 },
  };
}

export async function describeMoment(
  video: { id: string; title: string },
  c: Pick<Checkpoint, 't' | 'duration'>,
  apiKey: string,
  model: string,
  fetcher: Fetcher = fetch,
): Promise<string> {
  const text = await sendWithFallback((light) =>
    fetcher(`${API}/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildMomentRequest(video.id, video.title, c, light)),
    }),
  );
  return responseText(text).trim();
}

function responseText(body: string): string {
  const data = JSON.parse(body) as {
    candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
    promptFeedback?: { blockReason?: string };
  };
  if (data.promptFeedback?.blockReason) throw new GeminiError(`この動画は要約できませんでした（${data.promptFeedback.blockReason}）。`, 'video');
  const cand = data.candidates?.[0];
  const raw = cand?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  if (!raw.trim()) throw new GeminiError(`要約を受け取れませんでした（${cand?.finishReason ?? '空の応答'}）。`, 'video');
  return raw;
}

export function parseResponse(body: string, model: string, now = Date.now()): AiSummary {
  const raw = responseText(body);
  let parsed: Partial<AiSummary>;
  try {
    parsed = JSON.parse(raw) as Partial<AiSummary>;
  } catch {
    throw new GeminiError('要約の形式が読み取れませんでした。もう一度お試しください。', 'other');
  }
  const strs = (a: unknown) => (Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : []);
  const base: AiSummary = {
    summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
    points: strs(parsed.points),
    keywords: strs(parsed.keywords),
    tags: [] as string[],
    chapters: Array.isArray(parsed.chapters)
      ? parsed.chapters
          .filter((c) => c && Number.isFinite(Number(c.t)) && typeof c.text === 'string')
          .map((c) => ({ t: Math.max(0, Math.round(Number(c.t))), text: c.text.trim() }))
          .sort((a, b) => a.t - b.t)
      : [],
    model,
    createdAt: now,
  };
  base.tags = refineTags(strs(parsed.tags), base);
  return base;
}

/** 1本の動画にAIが付けるタグの上限 */
export const MAX_TAGS = 10;

const norm = (t: string) => t.normalize('NFKC').toLowerCase();

/**
 * AIのタグを要約の中身と照らし合わせて整える。
 * - 英字を含むタグ（製品名・サービス名など）は、要約・要点・キーワードに出てこなければ外す（例: Manusの動画に付いた「Muse」）
 * - 要約と要点に3回以上出てくるキーワードがタグに無ければ、主題として先頭に足す（例: 「Manus」）
 */
export function refineTags(tags: string[], ai: Pick<AiSummary, 'summary' | 'points' | 'keywords' | 'chapters'>): string[] {
  const body = norm([ai.summary, ...ai.points, ...ai.chapters.map((c) => c.text)].join('\n'));
  const corpus = `${body}\n${norm(ai.keywords.join('\n'))}`;
  const kept = tags.filter((t) => !/[a-z]/i.test(t) || corpus.includes(norm(t)));
  const count = (w: string) => body.split(norm(w)).length - 1;
  const main = ai.keywords
    .filter((k) => k.length <= 20 && !kept.some((t) => norm(t) === norm(k)))
    .map((k) => ({ k, n: count(k) }))
    .filter((x) => x.n >= 3)
    .sort((a, b) => b.n - a.n)[0];
  return (main ? [main.k, ...kept] : kept).slice(0, MAX_TAGS);
}

function toError(status: number, body: string): GeminiError {
  let message = '';
  try {
    message = (JSON.parse(body) as { error?: { message?: string } }).error?.message ?? '';
  } catch {
    /* 本文がJSONでない */
  }
  if (status === 400 && /API key/i.test(message)) return new GeminiError('GeminiのAPIキーが正しくありません。設定を確認してください。', 'auth');
  if (status === 401 || status === 403) return new GeminiError('GeminiのAPIキーが使えません。設定を確認してください。', 'auth');
  if (status === 429)
    return new GeminiError('Geminiの無料枠の上限に達しました。しばらく待つか、明日また続きを実行してください。', 'quota');
  if (status === 400 || status === 404)
    return new GeminiError(`この動画は要約できませんでした（${message || status}）。非公開・年齢制限・長すぎる動画などの可能性があります。`, 'video');
  if (status >= 500 || status === 408)
    return new GeminiError(`Geminiが混み合っています（${status}）。時間をおいて自動でやり直します。`, 'busy');
  return new GeminiError(`Geminiとの通信に失敗しました（${status}${message ? `: ${message}` : ''}）。`, 'other');
}

/** 秒を「1:02:03」「4:05」の形にする */
export function formatTime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
