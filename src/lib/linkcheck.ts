// YouTubeのoEmbed（APIキー不要の公開窓口）で、動画がまだ見られるかとタイトルを調べる

import { watchUrl } from './youtube';
import type { LinkStatus } from './library';

export interface LinkCheckResult {
  status: LinkStatus;
  title?: string;
  channel?: string;
}

type Fetcher = (url: string) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;

export async function checkVideo(id: string, fetcher: Fetcher = (u) => fetch(u)): Promise<LinkCheckResult> {
  const endpoint = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl(id))}`;
  let res;
  try {
    res = await fetcher(endpoint);
  } catch {
    // 通信エラー（オフラインなど）は判定不能
    return { status: 'unknown' };
  }
  if (res.ok) {
    const data = (await res.json()) as { title?: string; author_name?: string };
    return { status: 'ok', title: data.title, channel: data.author_name };
  }
  // 削除・非公開の動画は 400/401/403/404 が返る。それ以外（429や5xx）は一時的な失敗とみなす。
  if ([400, 401, 403, 404].includes(res.status)) return { status: 'dead' };
  return { status: 'unknown' };
}

/** 複数の動画を、同時に投げすぎないように順番に調べる */
export async function checkMany(
  ids: string[],
  onResult: (id: string, r: LinkCheckResult) => void,
  opts: { concurrency?: number; fetcher?: Fetcher; signal?: AbortSignal } = {},
): Promise<void> {
  const queue = [...ids];
  const workers = Array.from({ length: opts.concurrency ?? 4 }, async () => {
    while (queue.length && !opts.signal?.aborted) {
      const id = queue.shift()!;
      onResult(id, await checkVideo(id, opts.fetcher));
    }
  });
  await Promise.all(workers);
}
