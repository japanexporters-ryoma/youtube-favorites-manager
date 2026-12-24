// 2つのライブラリ（この端末とGoogleドライブ）を1つにまとめる

import type { Library, Prefs, Video } from './library';
import { mergeCheckpoints } from './checkpoints';

export interface MergeStats {
  /** ドライブ側から新しく来た／更新された動画の数 */
  fromRemote: number;
  /** この端末側の変更がドライブに送られる動画の数 */
  fromLocal: number;
}

/**
 * 動画ごとに「最後に編集された方（updatedAt が新しい方）」を採用する。
 * 削除も「deletedAt 付きの編集」として扱うので、どちらかで消した動画は両方で消える。
 * チェックポイントは、別々の端末で押した分がどちらも残るように1つずつまとめる。
 * リンク確認の結果だけは編集とは別に、確認日時が新しい方を採用する。
 */
export function mergeLibraries(local: Library, remote: Library): { merged: Library; stats: MergeStats } {
  const merged: Library = {};
  const stats: MergeStats = { fromRemote: 0, fromLocal: 0 };
  const ids = new Set([...Object.keys(local), ...Object.keys(remote)]);
  for (const id of ids) {
    const l = local[id];
    const r = remote[id];
    if (!r) {
      merged[id] = l;
      stats.fromLocal++;
      continue;
    }
    if (!l) {
      merged[id] = r;
      stats.fromRemote++;
      continue;
    }
    let winner: Video;
    let loser: Video;
    if (r.updatedAt > l.updatedAt) {
      winner = r;
      loser = l;
      stats.fromRemote++;
    } else {
      winner = l;
      loser = r;
      if (l.updatedAt > r.updatedAt) stats.fromLocal++;
    }
    merged[id] = withAllCheckpoints(withNewerCheck(winner, loser), loser);
  }
  return { merged, stats };
}

function withAllCheckpoints(winner: Video, other: Video): Video {
  if (winner.deletedAt) return winner;
  const checkpoints = mergeCheckpoints(winner.checkpoints, other.checkpoints);
  return checkpoints === winner.checkpoints ? winner : { ...winner, checkpoints };
}

function withNewerCheck(winner: Video, other: Video): Video {
  if (winner.deletedAt || (other.checkedAt ?? 0) <= (winner.checkedAt ?? 0)) return winner;
  return {
    ...winner,
    status: other.status,
    checkedAt: other.checkedAt,
    channel: winner.channel || other.channel,
    title: winner.title || other.title,
  };
}

/** 中身が同じかどうか（同じならドライブへの書き込みを省く） */
export function sameLibrary(a: Library, b: Library): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => b[k] && JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/** 設定は、最後に変更した方を採用する */
export function mergePrefs(local: Prefs | undefined, remote: Prefs | undefined): Prefs | undefined {
  if (!local) return remote;
  if (!remote) return local;
  return local.updatedAt >= remote.updatedAt ? local : remote;
}

/** チャンネルやフォルダは「最後に編集された方」を採用するだけ */
export function mergeChannels<T extends { updatedAt: number }>(local: Record<string, T>, remote: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = { ...remote };
  for (const [id, c] of Object.entries(local)) {
    const r = remote[id];
    if (!r || c.updatedAt >= r.updatedAt) out[id] = c;
  }
  return out;
}

export function sameRecords<T>(a: Record<string, T>, b: Record<string, T>): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => b[k] && JSON.stringify(a[k]) === JSON.stringify(b[k]));
}
