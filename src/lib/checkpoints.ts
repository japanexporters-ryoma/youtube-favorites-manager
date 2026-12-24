// チェックポイント：動画を見ている途中に「チェック」を押した時刻と、その場面のメモ

import type { Library, Video } from './library';

export interface Checkpoint {
  id: string;
  /** 押した時点の再生位置（秒） */
  t: number;
  /** 動画の長さ（秒）。AIに見せる範囲が動画の終わりを超えないようにするため */
  duration?: number;
  memo: string;
  /** メモの出どころ。chapter はAI要約の見どころを借りた仮のメモで、あとで ai に置き換わる */
  source?: 'chapter' | 'ai' | 'user';
  /** 自動メモを作れなかった理由（自動ではやり直さない） */
  error?: string;
  createdAt: number;
  updatedAt: number;
  /** 削除した時刻。同期で他の端末からも消すために記録だけ残す */
  deletedAt?: number;
}

/** 押した時点より前を長めに聞く（「お、重要だ」と感じるのは話を聞いた後なので） */
export const CLIP_BEFORE = 60;
export const CLIP_AFTER = 15;
/** 続けて押してしまったとみなす間隔（秒） */
const SAME_MOMENT = 2;

export function activeCheckpoints(v: Video): Checkpoint[] {
  return (v.checkpoints ?? []).filter((c) => !c.deletedAt).sort((a, b) => a.t - b.t);
}

/** その時刻を含む「見どころ」（AI要約がある場合のみ） */
export function chapterAt(v: Video, t: number): string | undefined {
  return v.ai?.chapters.filter((c) => c.t <= t).sort((a, b) => b.t - a.t)[0]?.text;
}

/**
 * チェックを1つ足した動画を返す。ほぼ同じ時刻にすでにあれば undefined。
 * 動画の updatedAt は変えない（チェックは mergeCheckpoints で別にまとめるため。
 * 変えると、他の端末で付いたAI要約などを古い内容で上書きしてしまう）。
 */
export function addCheckpoint(v: Video, o: { id: string; t: number; duration?: number; now: number }): Video | undefined {
  const t = Math.max(0, Math.floor(o.t));
  if (activeCheckpoints(v).some((c) => Math.abs(c.t - t) <= SAME_MOMENT)) return undefined;
  const chapter = chapterAt(v, t);
  const c: Checkpoint = {
    id: o.id,
    t,
    memo: chapter ?? '',
    createdAt: o.now,
    updatedAt: o.now,
    ...(chapter ? { source: 'chapter' as const } : {}),
    ...(o.duration && o.duration > 0 ? { duration: Math.floor(o.duration) } : {}),
  };
  return { ...v, checkpoints: [...(v.checkpoints ?? []), c] };
}

export function updateCheckpoint(v: Video, id: string, patch: Partial<Checkpoint>, now: number): Video {
  return { ...v, checkpoints: v.checkpoints?.map((c) => (c.id === id ? { ...c, ...patch, updatedAt: now } : c)) };
}

/** 削除の記録だけ残し、メモは消す */
export function removeCheckpoint(v: Video, id: string, now: number): Video {
  return updateCheckpoint(v, id, { memo: '', source: undefined, error: undefined, deletedAt: now }, now);
}

/** 自動メモがまだ付いていないか（自分で書いたメモは上書きしない） */
export function needsMemo(c: Checkpoint): boolean {
  return !c.deletedAt && !c.error && (c.source === undefined || c.source === 'chapter');
}

/** 自動メモ待ちのチェック（新しく押した順） */
export function pendingMemos(lib: Library): { videoId: string; id: string }[] {
  return Object.values(lib)
    .filter((v) => !v.deletedAt)
    .flatMap((v) => (v.checkpoints ?? []).filter(needsMemo).map((c) => ({ videoId: v.id, id: c.id, at: c.createdAt })))
    .sort((a, b) => b.at - a.at)
    .map(({ videoId, id }) => ({ videoId, id }));
}

/** AIに見せる範囲（秒） */
export function clipRange(c: Pick<Checkpoint, 't' | 'duration'>): { start: number; end: number } {
  const start = Math.max(0, c.t - CLIP_BEFORE);
  const end = c.t + CLIP_AFTER;
  return { start, end: c.duration ? Math.max(start + 1, Math.min(end, c.duration)) : end };
}

/** 2つの端末のチェックを合わせる。同じチェックは後から変えた方を採用する */
export function mergeCheckpoints(a: Checkpoint[] | undefined, b: Checkpoint[] | undefined): Checkpoint[] | undefined {
  if (!a?.length) return b;
  if (!b?.length) return a;
  const out = new Map(a.map((c) => [c.id, c]));
  for (const c of b) {
    const cur = out.get(c.id);
    if (!cur || c.updatedAt > cur.updatedAt) out.set(c.id, c);
  }
  return [...out.values()].sort((x, y) => x.createdAt - y.createdAt || (x.id < y.id ? -1 : 1));
}

/** 「1:02:03」「4:05」「245」を秒にする。読み取れなければ undefined */
export function parseTime(text: string): number | undefined {
  const s = text.normalize('NFKC').trim();
  if (!/^\d+(:[0-5]?\d){0,2}$/.test(s)) return undefined;
  return s.split(':').reduce((sum, n) => sum * 60 + Number(n), 0);
}
