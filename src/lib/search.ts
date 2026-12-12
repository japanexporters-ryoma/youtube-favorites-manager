// 簡易検索（ステップ4で本格的な全文検索に置き換える予定）

import type { Video } from './library';

/** 全角/半角・大文字/小文字・カタカナ/ひらがなの違いを吸収する */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

const cache = new WeakMap<Video, string>();

function haystack(v: Video): string {
  let h = cache.get(v);
  if (h === undefined) {
    const ai = v.ai;
    h = normalizeText(
      [
        v.title,
        v.channel,
        v.tags.join(' '),
        v.memo,
        ai ? [ai.summary, ai.points.join('\n'), ai.keywords.join(' '), ai.tags.join(' '), ai.chapters.map((c) => c.text).join('\n')].join('\n') : '',
      ].join('\n'),
    );
    cache.set(v, h);
  }
  return h;
}

/** スペース区切りの語をすべて含む動画を返す（AND検索）。"-語" で除外。 */
export function searchVideos(videos: Video[], query: string, tag?: string): Video[] {
  const terms = normalizeText(query).split(/\s+/).filter(Boolean);
  const include = terms.filter((t) => !t.startsWith('-') || t.length === 1);
  const exclude = terms.filter((t) => t.startsWith('-') && t.length > 1).map((t) => t.slice(1));
  return videos.filter((v) => {
    if (tag && !v.tags.includes(tag)) return false;
    const h = haystack(v);
    return include.every((t) => h.includes(t)) && exclude.every((t) => !h.includes(t));
  });
}

/** タグごとの件数（多い順） */
export function tagCounts(videos: Video[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const v of videos) for (const t of v.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja'));
}
