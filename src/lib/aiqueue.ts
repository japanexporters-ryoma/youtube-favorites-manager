// 未要約の動画を、無料枠の制限（1分あたりの回数・トークン数）に合わせて1本ずつ順に要約する

import { GeminiError, type AiSummary } from './gemini';

export interface QueueOptions {
  summarize: (id: string) => Promise<AiSummary>;
  onSuccess: (id: string, s: AiSummary) => void | Promise<void>;
  onVideoError: (id: string, e: Error) => void | Promise<void>;
  onProgress?: (done: number, total: number) => void;
  /** 1本ごとの間隔（ミリ秒）。Flash-Liteの無料枠は1分15回なので既定は4.5秒 */
  intervalMs?: number;
  /** 上限エラー（429）のあと、もう一度だけ試すまでの待ち時間 */
  retryAfterMs?: number;
  /** 混雑（503など）のとき、同じ動画をやり直すまでの待ち時間 */
  busyRetryMs?: number;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

export interface QueueResult {
  done: number;
  failed: number;
  /** 途中で止まった理由（全部終わった場合は undefined） */
  stoppedBy?: 'quota' | 'auth' | 'aborted' | 'busy';
  /** 混雑で後回しにした本数（エラー扱いにせず、次の機会にまた要約する） */
  deferred?: number;
  message?: string;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function runQueue(ids: string[], o: QueueOptions): Promise<QueueResult> {
  const sleep = o.sleep ?? defaultSleep;
  const interval = o.intervalMs ?? 4500;
  const retryAfter = o.retryAfterMs ?? 65_000;
  const busyRetry = o.busyRetryMs ?? 30_000;
  const result: QueueResult = { done: 0, failed: 0, deferred: 0 };
  let busyStreak = 0;
  for (let i = 0; i < ids.length; i++) {
    if (o.signal?.aborted) return { ...result, stoppedBy: 'aborted' };
    const id = ids[i];
    let retried = false;
    let busyTries = 0;
    for (;;) {
      try {
        const s = await o.summarize(id);
        await o.onSuccess(id, s);
        result.done++;
        busyStreak = 0;
        break;
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        // 混雑（503など）や通信の途切れは一時的なもの。少し待って2回までやり直し、だめなら後回しにする
        const transient = (err instanceof GeminiError && err.kind === 'busy') || err instanceof TypeError;
        if (transient) {
          if (busyTries < 2) {
            busyTries++;
            await sleep(busyRetry);
            if (o.signal?.aborted) return { ...result, stoppedBy: 'aborted' };
            continue;
          }
          result.deferred = (result.deferred ?? 0) + 1;
          busyStreak++;
          // 3本続けて混雑なら、いったん止めて時間をおく
          if (busyStreak >= 3) return { ...result, stoppedBy: 'busy', message: err.message };
          break;
        }
        if (err instanceof GeminiError && err.kind === 'quota') {
          // 1分あたりの上限なら少し待てば回復する。2回続けば1日の上限とみなして止める。
          if (!retried) {
            retried = true;
            await sleep(retryAfter);
            if (o.signal?.aborted) return { ...result, stoppedBy: 'aborted' };
            continue;
          }
          return { ...result, stoppedBy: 'quota', message: err.message };
        }
        if (err instanceof GeminiError && err.kind === 'auth') return { ...result, stoppedBy: 'auth', message: err.message };
        result.failed++;
        await o.onVideoError(id, err);
        break;
      }
    }
    o.onProgress?.(i + 1, ids.length);
    if (i < ids.length - 1) await sleep(interval);
  }
  return result;
}
