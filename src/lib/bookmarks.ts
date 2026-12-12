// Chromeの「ブックマークをエクスポート」で作られるHTMLを読み取る

import { extractVideoId } from './youtube';

export interface BookmarkEntry {
  videoId: string;
  url: string;
  title: string;
  /** ブックマークのフォルダ階層（例: ["ブックマーク バー", "料理"]） */
  folders: string[];
  /** ブックマークに追加された日時（ミリ秒）。不明なら undefined */
  addedAt?: number;
}

export interface BookmarkParseResult {
  videos: BookmarkEntry[];
  /** YouTube動画ではなかったリンクの数 */
  skipped: number;
}

/** Netscape形式のブックマークHTMLからYouTube動画のリンクだけを取り出す */
export function parseChromeBookmarks(html: string): BookmarkParseResult {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const videos: BookmarkEntry[] = [];
  let skipped = 0;
  const anchors = Array.from(doc.querySelectorAll('a[href]'));
  for (const a of anchors) {
    const href = a.getAttribute('href') ?? '';
    const videoId = extractVideoId(href);
    if (!videoId) {
      skipped++;
      continue;
    }
    const addDate = Number(a.getAttribute('add_date'));
    videos.push({
      videoId,
      url: href,
      title: (a.textContent ?? '').trim(),
      folders: folderPath(a),
      addedAt: Number.isFinite(addDate) && addDate > 0 ? addDate * 1000 : undefined,
    });
  }
  return { videos, skipped };
}

/** <A> の祖先をたどってフォルダ名（<H3>）の並びを作る */
function folderPath(anchor: Element): string[] {
  const path: string[] = [];
  let node: Element | null = anchor.parentElement;
  while (node) {
    if (node.tagName === 'DL') {
      // フォルダは <DT><H3>名前</H3><DL>…</DL> の形。DLの直前の兄弟か親DTのH3が名前。
      const h3 = findFolderHeading(node);
      if (h3) path.unshift((h3.textContent ?? '').trim());
    }
    node = node.parentElement;
  }
  return path.filter((p) => p.length > 0);
}

function findFolderHeading(dl: Element): Element | null {
  let prev = dl.previousElementSibling;
  while (prev && prev.tagName === 'P') prev = prev.previousElementSibling;
  if (prev?.tagName === 'H3') return prev;
  const parent = dl.parentElement;
  if (parent?.tagName === 'DT') {
    const h3 = parent.querySelector(':scope > h3');
    if (h3) return h3;
  }
  return null;
}
