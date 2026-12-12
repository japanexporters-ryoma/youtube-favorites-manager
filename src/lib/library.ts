// 動画ライブラリのデータ構造と、追加・編集・取り込みの純粋な処理

import type { BookmarkEntry } from './bookmarks';
import { watchUrl } from './youtube';
import type { AiSummary } from './gemini';

export type LinkStatus = 'unchecked' | 'ok' | 'dead' | 'unknown';

export interface Video {
  /** YouTubeの動画ID（11文字）。ライブラリ内で一意。 */
  id: string;
  url: string;
  title: string;
  channel: string;
  tags: string[];
  memo: string;
  addedAt: number;
  updatedAt: number;
  status: LinkStatus;
  checkedAt?: number;
  /** Geminiによる要約（ステップ3） */
  ai?: AiSummary;
  /** 要約に失敗したときの理由（まとめて要約するときは飛ばす） */
  aiError?: string;
  /** 削除した時刻。同期のために記録だけ残す（一覧には出さない）。 */
  deletedAt?: number;
}

export type Library = Record<string, Video>;

export function newVideo(id: string, now: number, init: Partial<Video> = {}): Video {
  return {
    id,
    url: watchUrl(id),
    title: '',
    channel: '',
    tags: [],
    memo: '',
    addedAt: now,
    updatedAt: now,
    status: 'unchecked',
    ...init,
  };
}

/** 表示対象（削除済みでない）動画を新しい順に返す */
export function activeVideos(lib: Library): Video[] {
  return Object.values(lib)
    .filter((v) => !v.deletedAt)
    .sort((a, b) => b.addedAt - a.addedAt);
}

export function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const t = raw.normalize('NFKC').trim().replace(/^#/, '');
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out;
}

/** 「料理, 和食 #時短」のような入力をタグの配列にする */
export function parseTagInput(text: string): string[] {
  return normalizeTags(text.split(/[,、，\s#]+/));
}

export interface ImportResult {
  added: number;
  /** すでに登録済みで、タグだけ追加したもの */
  merged: number;
  /** 取り込みファイル内での重複 */
  duplicatesInFile: number;
}

/**
 * ブックマークを取り込む。フォルダ名はタグにする。
 * 既に登録済みの動画は上書きせず、足りないタグだけ足す。削除済みの動画は復活させる。
 */
export function importBookmarks(
  lib: Library,
  entries: BookmarkEntry[],
  now: number,
  ignoredFolders: string[] = DEFAULT_IGNORED_FOLDERS,
): ImportResult {
  const result: ImportResult = { added: 0, merged: 0, duplicatesInFile: 0 };
  const seenInFile = new Set<string>();
  const ignored = new Set(ignoredFolders);
  for (const e of entries) {
    const firstInFile = !seenInFile.has(e.videoId);
    seenInFile.add(e.videoId);
    if (!firstInFile) result.duplicatesInFile++;
    const folderTags = normalizeTags(e.folders.filter((f) => !ignored.has(f)));
    const existing = lib[e.videoId];
    if (existing && !existing.deletedAt) {
      const tags = normalizeTags([...existing.tags, ...folderTags]);
      if (tags.length !== existing.tags.length) {
        lib[e.videoId] = { ...existing, tags, updatedAt: now };
      }
      if (firstInFile) result.merged++;
    } else {
      lib[e.videoId] = newVideo(e.videoId, now, {
        title: cleanTitle(e.title),
        tags: folderTags,
        addedAt: e.addedAt ?? now,
      });
      result.added++;
    }
  }
  return result;
}

/** Chromeが保存するタイトルの末尾「 - YouTube」や先頭の通知数「(3) 」を取り除く */
export function cleanTitle(title: string): string {
  return title
    .replace(/^\(\d+\)\s*/, '')
    .replace(/\s*-\s*YouTube\s*$/i, '')
    .trim();
}

export const DEFAULT_IGNORED_FOLDERS = [
  'ブックマーク バー',
  'ブックマークバー',
  'その他のブックマーク',
  'モバイルのブックマーク',
  'Bookmarks bar',
  'Bookmarks Bar',
  'Other bookmarks',
  'Mobile bookmarks',
  'Bookmarks',
  'ブックマーク',
];
