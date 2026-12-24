// 検索：タイトル・タグ・メモ・チェック・チャンネル名・AI要約（要約/要点/キーワード/見どころ）をまとめて探し、関連度順に並べる

import type { Video } from './library';
import { formatTime } from './gemini';
import { activeCheckpoints } from './checkpoints';

/** 全角/半角・大文字/小文字・カタカナ/ひらがなの違いを吸収する */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

interface Field {
  label: string;
  text: string;
  weight: number;
  /** ヒット箇所として表示するか（タイトル等はカードに見えているので出さない） */
  snippet: boolean;
}

function fieldsOf(v: Video): Field[] {
  const f: Field[] = [
    { label: 'タイトル', text: v.title, weight: 10, snippet: false },
    { label: 'タグ', text: v.tags.join(' '), weight: 8, snippet: false },
    { label: 'メモ', text: v.memo, weight: 6, snippet: true },
    { label: 'チャンネル', text: v.channel, weight: 4, snippet: false },
  ];
  f.push(...activeCheckpoints(v).map((c) => ({ label: `チェック ${formatTime(c.t)}`, text: c.memo, weight: 6, snippet: true })));
  const ai = v.ai;
  if (ai) {
    f.push(
      { label: 'キーワード', text: ai.keywords.join('、'), weight: 6, snippet: true },
      { label: 'AIタグ', text: ai.tags.join(' '), weight: 5, snippet: false },
      { label: '要約', text: ai.summary, weight: 3, snippet: true },
      ...ai.points.map((p) => ({ label: '要点', text: p, weight: 3, snippet: true })),
      ...ai.chapters.map((c) => ({ label: `見どころ ${formatTime(c.t)}`, text: c.text, weight: 3, snippet: true })),
    );
  }
  return f.filter((x) => x.text);
}

interface Indexed {
  all: string;
  fields: (Field & { norm: string })[];
}
const cache = new WeakMap<Video, Indexed>();

function indexOf(v: Video): Indexed {
  let ix = cache.get(v);
  if (!ix) {
    const fields = fieldsOf(v).map((f) => ({ ...f, norm: normalizeText(f.text) }));
    ix = { fields, all: fields.map((f) => f.norm).join('\n') };
    cache.set(v, ix);
  }
  return ix;
}

export interface ParsedQuery {
  include: string[];
  exclude: string[];
}

/** スペース区切りの語はすべて含む（AND）。"-語" はその語を含むものを除外。 */
export function parseQuery(query: string): ParsedQuery {
  const terms = normalizeText(query).split(/\s+/).filter(Boolean);
  return {
    include: terms.filter((t) => !t.startsWith('-') || t.length === 1),
    exclude: terms.filter((t) => t.startsWith('-') && t.length > 1).map((t) => t.slice(1)),
  };
}

export interface Snippet {
  label: string;
  before: string;
  match: string;
  after: string;
}

export interface SearchHit {
  video: Video;
  score: number;
  snippet?: Snippet;
}

export type SortOrder = 'relevance' | 'newest' | 'oldest' | 'title';
export type AiFilter = 'all' | 'done' | 'pending';

export interface SearchOptions {
  tag?: string;
  onlyDead?: boolean;
  ai?: AiFilter;
  sort?: SortOrder;
}

export function search(videos: Video[], query: string, o: SearchOptions = {}): SearchHit[] {
  const q = parseQuery(query);
  const hits: SearchHit[] = [];
  for (const v of videos) {
    if (o.tag && !v.tags.includes(o.tag)) continue;
    if (o.onlyDead && v.status !== 'dead') continue;
    if (o.ai === 'done' && !v.ai) continue;
    if (o.ai === 'pending' && v.ai) continue;
    const ix = indexOf(v);
    if (!q.include.every((t) => ix.all.includes(t))) continue;
    if (q.exclude.some((t) => ix.all.includes(t))) continue;
    let score = 0;
    let snippet: Snippet | undefined;
    for (const t of q.include) {
      let best = 0;
      for (const f of ix.fields) {
        const at = f.norm.indexOf(t);
        if (at < 0) continue;
        // 語の先頭や全体一致は少し高く
        const bonus = at === 0 ? 1.2 : 1;
        best = Math.max(best, f.weight * bonus);
        if (!snippet && f.snippet) snippet = makeSnippet(f.label, f.text, t);
      }
      score += best;
    }
    hits.push({ video: v, score, snippet });
  }
  const sort = o.sort ?? (q.include.length ? 'relevance' : 'newest');
  const byNew = (a: SearchHit, b: SearchHit) => b.video.addedAt - a.video.addedAt;
  hits.sort(
    sort === 'relevance'
      ? (a, b) => b.score - a.score || byNew(a, b)
      : sort === 'oldest'
        ? (a, b) => a.video.addedAt - b.video.addedAt
        : sort === 'title'
          ? (a, b) => (a.video.title || a.video.id).localeCompare(b.video.title || b.video.id, 'ja')
          : byNew,
  );
  return hits;
}

/** 正規化した語が、元の文章のどこに当たるかを探して前後を切り出す */
export function makeSnippet(label: string, text: string, normTerm: string, radius = 30): Snippet | undefined {
  // 1文字ずつ正規化し、正規化後の位置 → 元の位置の対応表を作る
  let norm = '';
  const map: number[] = [];
  const chars = Array.from(text);
  let pos = 0;
  for (const ch of chars) {
    const n = normalizeText(ch);
    for (let k = 0; k < n.length; k++) map.push(pos);
    norm += n;
    pos += ch.length;
  }
  map.push(text.length);
  const at = norm.indexOf(normTerm);
  if (at < 0) return undefined;
  const start = map[at];
  const end = map[at + normTerm.length] ?? text.length;
  const from = Math.max(0, start - radius);
  const to = Math.min(text.length, end + radius);
  return {
    label,
    before: (from > 0 ? '…' : '') + text.slice(from, start),
    match: text.slice(start, end),
    after: text.slice(end, to) + (to < text.length ? '…' : ''),
  };
}

/** 互換用：条件に合う動画だけを返す */
export function searchVideos(videos: Video[], query: string, tag?: string): Video[] {
  return search(videos, query, { tag }).map((h) => h.video);
}

/** タグごとの件数（多い順） */
export function tagCounts(videos: Video[], order: string[] = []): [string, number][] {
  const counts = new Map<string, number>();
  for (const v of videos) for (const t of v.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  // 自分で決めた並び順のタグを先に、まだ並べていないタグは本数の多い順で後ろに
  const rank = new Map(order.map((t, i) => [t, i]));
  const r = (t: string) => rank.get(t) ?? Infinity;
  return [...counts.entries()].sort((a, b) => r(a[0]) - r(b[0]) || b[1] - a[1] || a[0].localeCompare(b[0], 'ja'));
}
