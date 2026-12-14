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
  /** お気に入りチャンネルの新着で、まだ「残す／いらない」を選んでいないもの */
  inbox?: boolean;
  /** YouTubeでの公開日時（チャンネルから取り込んだ動画のみ） */
  publishedAt?: number;
  /** 取り込み元のチャンネルID */
  channelId?: string;
  /** タイトルを自分で書き換えた（YouTubeの情報で上書きしない） */
  customTitle?: boolean;
  /** ショートか通常の動画か（判定済みの場合） */
  format?: 'short' | 'video';
}

/** ショート／通常の動画のタグ名 */
export const FORMAT_TAGS = { short: 'Short', video: '動画' } as const;

/** 判定結果を保存し、「Short」か「動画」のタグを付ける */
export function withFormat(v: Video, format: 'short' | 'video', now: number): Video {
  const other = FORMAT_TAGS[format === 'short' ? 'video' : 'short'];
  const tags = normalizeTags([...v.tags.filter((t) => t !== other), FORMAT_TAGS[format]]);
  return { ...v, format, tags, updatedAt: now };
}

export type Library = Record<string, Video>;

/** お気に入りチャンネル（同期のたびに新着を確認する） */
export interface Channel {
  id: string;
  title: string;
  handle?: string;
  uploads: string;
  addedAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export type Channels = Record<string, Channel>;

/** 端末をまたいで揃える設定（タグの並び順など） */
export interface Prefs {
  tagOrder: string[];
  updatedAt: number;
}

export const emptyPrefs = (): Prefs => ({ tagOrder: [], updatedAt: 0 });

export function activeChannels(chs: Channels): Channel[] {
  return Object.values(chs)
    .filter((c) => !c.deletedAt)
    .sort((a, b) => a.title.localeCompare(b.title, 'ja'));
}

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
    .filter((v) => !v.deletedAt && !v.inbox)
    .sort((a, b) => b.addedAt - a.addedAt);
}

/** 「新着」箱の動画（新しい順） */
export function inboxVideos(lib: Library): Video[] {
  return Object.values(lib)
    .filter((v) => !v.deletedAt && v.inbox)
    .sort((a, b) => (b.publishedAt ?? b.addedAt) - (a.publishedAt ?? a.addedAt));
}

/** 未要約の動画。新着を先に、そのあとは新しい順（アプリと毎日の自動要約で共通）。 */
export function pendingAiVideos(lib: Library): Video[] {
  const recency = (v: Video) => v.publishedAt ?? v.addedAt;
  return Object.values(lib)
    .filter((v) => !v.deletedAt && !v.ai && !v.aiError && v.status !== 'dead')
    .sort((a, b) => Number(!!b.inbox) - Number(!!a.inbox) || recency(b) - recency(a));
}

/** AI要約を保存する。初めての要約ならAIのタグも自動で付ける。 */
export function withAiSummary(v: Video, ai: AiSummary, now: number): Video {
  // 再要約のときは、前回AIが付けたタグを新しいものに入れ替える（チャンネル名のタグや自分で付けたタグは残す）
  const old = new Set((v.ai?.tags ?? []).map((t) => t.toLowerCase()));
  const keep = v.tags.filter((t) => !old.has(t.toLowerCase()) || t === v.channel);
  return { ...v, ai, tags: normalizeTags([...keep, ...ai.tags]), aiError: undefined, updatedAt: now };
}

/** 以前の版で付いた、内容と合わないAIタグを外し、主題のタグを足す。変えた本数を返す。 */
export function cleanupAiTags(lib: Library, refine: (tags: string[], ai: AiSummary) => string[], now: number): number {
  let n = 0;
  for (const v of Object.values(lib)) {
    if (v.deletedAt || !v.ai) continue;
    const next = refine(v.ai.tags, v.ai);
    if (next.join('\n') === v.ai.tags.join('\n')) continue;
    lib[v.id] = withAiSummary(v, { ...v.ai, tags: next }, now);
    n++;
  }
  return n;
}

/** 全動画のタグ（多い順）。要約時にGeminiへ「既存のタグ」として渡す。 */
export function allTags(lib: Library): string[] {
  // チャンネル名のタグはAIに渡さない（内容の分類ではないため、似た名前に引っ張られる原因になる）
  const channelNames = new Set(Object.values(lib).map((v) => v.channel.toLowerCase()).filter(Boolean));
  const count = new Map<string, number>();
  for (const v of Object.values(lib))
    if (!v.deletedAt && !v.inbox)
      for (const t of v.tags)
        if (!channelNames.has(t.toLowerCase()) && t !== FORMAT_TAGS.short && t !== FORMAT_TAGS.video) count.set(t, (count.get(t) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
}

/**
 * 削除の記録（同期で他の端末からも消すため）。YouTubeから取得した情報やAI要約は残さない。
 */
export function tombstone(v: Video, now: number): Video {
  return { ...newVideo(v.id, v.addedAt), updatedAt: now, deletedAt: now, channelId: v.channelId };
}

/** 古い版で作られた削除記録から、タイトルなどの情報を取り除く */
export function stripTombstones(lib: Library): number {
  let n = 0;
  for (const v of Object.values(lib)) {
    if (v.deletedAt && (v.title || v.channel || v.ai || v.memo || v.tags.length)) {
      lib[v.id] = { ...tombstone(v, v.deletedAt), updatedAt: v.updatedAt };
      n++;
    }
  }
  return n;
}

export interface UploadEntry {
  videoId: string;
  title: string;
  channelTitle: string;
  publishedAt: number;
}

export interface UploadImportResult {
  added: number;
  /** 登録済み（または以前に削除した）ため取り込まなかった数 */
  skipped: number;
}

/**
 * チャンネルの投稿動画を取り込む。チャンネル名をタグにする。
 * 登録済みの動画と、以前に削除した（いらないと選んだ）動画は取り込まない。
 * inbox: true なら「新着」箱に入れる。
 */
export function importUploads(
  lib: Library,
  items: UploadEntry[],
  o: { now: number; channelId: string; tag: string; inbox: boolean },
): UploadImportResult {
  const r: UploadImportResult = { added: 0, skipped: 0 };
  const tags = normalizeTags([o.tag]);
  for (const it of items) {
    if (lib[it.videoId]) {
      r.skipped++;
      continue;
    }
    lib[it.videoId] = newVideo(it.videoId, o.now, {
      title: it.title,
      channel: it.channelTitle,
      tags,
      // チャンネルから取り込んだ動画は、公開日の順に並ぶようにする
      addedAt: o.inbox ? o.now : it.publishedAt || o.now,
      publishedAt: it.publishedAt,
      channelId: o.channelId,
      status: 'ok',
      checkedAt: o.now,
      inbox: o.inbox || undefined,
    });
    r.added++;
  }
  return r;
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
