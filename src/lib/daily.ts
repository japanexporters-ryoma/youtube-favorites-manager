// 案B：アプリを閉じていても、毎日決まった時刻に未要約の動画を要約する処理（GitHub Actionsから実行）
// Googleドライブの library.json を読み、要約を足して書き戻す。書き戻すときは同期と同じ方法でまとめるので、
// 実行中にスマホやPCで編集した内容は消えない。

import { pendingAiVideos, allTags, withAiSummary, type Channels, type Library } from './library';
import { runQueue, type QueueResult } from './aiqueue';
import type { AiSummary } from './gemini';
import type { SyncResult } from './sync';

export interface DailyDeps {
  /** ドライブと同期する（読む→まとめる→書く）。初回は空のライブラリを渡して読み込みに使う。 */
  sync: (lib: Library, channels: Channels) => Promise<SyncResult>;
  summarize: (videoId: string, existingTags: string[]) => Promise<AiSummary>;
  /** 1回の実行で要約する上限 */
  maxVideos?: number;
  /** 何本ごとにドライブへ保存するか */
  saveEvery?: number;
  intervalMs?: number;
  retryAfterMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string) => void;
  now?: () => number;
}

export interface DailyResult extends QueueResult {
  pendingBefore: number;
  pendingAfter: number;
}

export async function runDaily(d: DailyDeps): Promise<DailyResult> {
  const log = d.log ?? (() => {});
  const now = d.now ?? Date.now;
  const first = await d.sync({}, {});
  let lib = first.library;
  let channels = first.channels;
  const pending = pendingAiVideos(lib);
  const targets = pending.slice(0, d.maxVideos ?? 500).map((v) => v.id);
  log(`未要約 ${pending.length} 本のうち、最大 ${targets.length} 本を要約します。`);
  let unsaved = 0;
  const save = async () => {
    if (unsaved === 0) return;
    const r = await d.sync(lib, channels);
    lib = r.library;
    channels = r.channels;
    unsaved = 0;
    log('ドライブに保存しました。');
  };
  const r = await runQueue(targets, {
    summarize: (id) => d.summarize(id, allTags(lib)),
    onSuccess: async (id, ai) => {
      if (lib[id]) lib[id] = withAiSummary(lib[id], ai, now());
      unsaved++;
      if (unsaved >= (d.saveEvery ?? 10)) await save();
    },
    onVideoError: async (id, e) => {
      if (lib[id]) lib[id] = { ...lib[id], aiError: e.message, updatedAt: now() };
      unsaved++;
      log(`要約できませんでした（${id}）：${e.message}`);
    },
    onProgress: (done, total) => log(`${done} / ${total}`),
    intervalMs: d.intervalMs,
    retryAfterMs: d.retryAfterMs,
    sleep: d.sleep,
  });
  await save();
  const pendingAfter = pendingAiVideos(lib).length;
  log(
    `要約 ${r.done} 本、失敗 ${r.failed} 本。残り ${pendingAfter} 本。` +
      (r.stoppedBy === 'quota' ? '今日の無料枠を使い切ったので、続きは明日です。' : r.stoppedBy === 'busy' || r.deferred ? 'Geminiが混み合っていた分は、次の回にやり直します。' : r.stoppedBy === 'auth' ? `APIキーを確認してください：${r.message}` : ''),
  );
  return { ...r, pendingBefore: pending.length, pendingAfter };
}
