import { describe, it, expect, vi } from 'vitest';
import { runDaily } from '../src/lib/daily';
import { newVideo, type Channels, type Library } from '../src/lib/library';
import { mergeLibraries, mergeChannels } from '../src/lib/merge';
import { GeminiError, type AiSummary } from '../src/lib/gemini';

const ai = (s: string): AiSummary => ({ summary: s, points: [], keywords: [], tags: ['AI'], chapters: [], model: 'm', createdAt: 1 }) as AiSummary;

function fakeDrive(initial: Library) {
  let remote: Library = structuredClone(initial);
  let remoteCh: Channels = {};
  const sync = vi.fn(async (lib: Library, ch: Channels) => {
    remote = mergeLibraries(lib, remote).merged;
    remoteCh = mergeChannels(ch, remoteCh);
    return { library: structuredClone(remote), channels: remoteCh, stats: { fromRemote: 0, fromLocal: 0 }, uploaded: true };
  });
  return { sync, get: () => remote, edit: (f: (l: Library) => void) => f(remote) };
}

describe('runDaily', () => {
  it('新しい順に要約してドライブに書き戻す。途中で他端末が編集しても消えない', async () => {
    const drive = fakeDrive({
      a0000000001: newVideo('a0000000001', 1),
      a0000000002: newVideo('a0000000002', 2),
      a0000000003: newVideo('a0000000003', 3),
    });
    const order: string[] = [];
    const r = await runDaily({
      sync: drive.sync,
      summarize: async (id) => {
        order.push(id);
        // 実行中にスマホで別の動画にメモを書いた
        if (order.length === 1) drive.edit((l) => (l.a0000000001 = { ...l.a0000000001, memo: 'スマホで追記', updatedAt: 5 }));
        return ai(id);
      },
      saveEvery: 2,
      sleep: async () => {},
      now: () => 10,
    });
    expect(order).toEqual(['a0000000003', 'a0000000002', 'a0000000001']);
    expect(r).toMatchObject({ done: 3, pendingBefore: 3, pendingAfter: 0 });
    const final = drive.get();
    expect(final.a0000000003.ai?.summary).toBe('a0000000003');
    expect(final.a0000000003.tags).toEqual(['AI']);
    expect(final.a0000000001.ai?.summary).toBe('a0000000001');
    expect(final.a0000000001.memo).toBe('スマホで追記');
  });

  it('1日の上限で止まっても、それまでの分は保存する', async () => {
    const drive = fakeDrive({ a0000000001: newVideo('a0000000001', 1), a0000000002: newVideo('a0000000002', 2) });
    let n = 0;
    const r = await runDaily({
      sync: drive.sync,
      summarize: async (id) => {
        if (++n > 1) throw new GeminiError('quota', 'quota');
        return ai(id);
      },
      sleep: async () => {},
    });
    expect(r.stoppedBy).toBe('quota');
    expect(r.pendingAfter).toBe(1);
    expect(drive.get().a0000000002.ai).toBeTruthy();
  });

  it('上限本数を守る', async () => {
    const drive = fakeDrive({ a0000000001: newVideo('a0000000001', 1), a0000000002: newVideo('a0000000002', 2) });
    const summarize = vi.fn(async (id: string) => ai(id));
    await runDaily({ sync: drive.sync, summarize, maxVideos: 1, sleep: async () => {} });
    expect(summarize).toHaveBeenCalledTimes(1);
  });
});
