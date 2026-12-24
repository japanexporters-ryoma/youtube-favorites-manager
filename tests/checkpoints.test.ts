import { describe, it, expect } from 'vitest';
import { activeCheckpoints, addCheckpoint, clipRange, needsMemo, parseTime, pendingMemos, removeCheckpoint, updateCheckpoint } from '../src/lib/checkpoints';
import { buildMomentRequest, describeMoment, GeminiError, type AiSummary } from '../src/lib/gemini';
import { newVideo, tombstone, withAiSummary, type Video } from '../src/lib/library';
import { mergeLibraries } from '../src/lib/merge';
import { search } from '../src/lib/search';

const A = 'aaaaaaaaaaa';
const ai: AiSummary = {
  summary: 's', points: [], keywords: [], tags: [], model: 'm', createdAt: 1,
  chapters: [{ t: 0, text: '自己紹介' }, { t: 120, text: '料金の比較' }],
};
const check = (v: Video, id: string, t: number, now = 1) => addCheckpoint(v, { id, t, now })!;

describe('チェックの追加', () => {
  it('秒を切り捨てて記録し、動画の updatedAt は変えない', () => {
    const v = check(newVideo(A, 5), 'x', 65.9, 100);
    expect(v.checkpoints).toEqual([{ id: 'x', t: 65, memo: '', createdAt: 100, updatedAt: 100 }]);
    expect(v.updatedAt).toBe(5);
  });

  it('続けて押しても同じ場面は1つだけ。削除した場面はもう一度押せる', () => {
    const v = check(newVideo(A, 1), 'x', 65);
    expect(addCheckpoint(v, { id: 'y', t: 67, now: 2 })).toBeUndefined();
    expect(addCheckpoint(v, { id: 'y', t: 68, now: 2 })).toBeDefined();
    expect(addCheckpoint(removeCheckpoint(v, 'x', 2), { id: 'y', t: 65, now: 3 })).toBeDefined();
  });

  it('AI要約済みなら見どころを仮のメモにし、まだ自動メモ待ちとして扱う', () => {
    const c = check(newVideo(A, 1, { ai }), 'x', 130).checkpoints![0];
    expect(c).toMatchObject({ memo: '料金の比較', source: 'chapter' });
    expect(needsMemo(c)).toBe(true);
  });

  it('自分で書いたメモ・失敗・削除は自動メモの対象にしない', () => {
    let v = check(check(check(check(newVideo(A, 1), 'a', 10, 1), 'b', 20, 2), 'c', 30, 3), 'd', 40, 4);
    v = updateCheckpoint(v, 'a', { memo: '', source: 'user' }, 9);
    v = updateCheckpoint(v, 'b', { error: 'だめ' }, 9);
    v = removeCheckpoint(v, 'c', 9);
    expect(pendingMemos({ [A]: v })).toEqual([{ videoId: A, id: 'd' }]);
    expect(pendingMemos({ [A]: tombstone(v, 10) })).toEqual([]);
  });

  it('AI要約が後から付いてもチェックは残る', () => {
    expect(withAiSummary(check(newVideo(A, 1), 'x', 5), ai, 9).checkpoints).toHaveLength(1);
  });
});

describe('チェックの同期', () => {
  const base = newVideo(A, 1);
  it('別々の端末で押した分がどちらも残り、新しいAI要約も失われない', () => {
    const local = { [A]: check(base, 'pc', 10, 50) };
    const remote = { [A]: withAiSummary(check(base, 'sp', 99, 40), ai, 30) };
    for (const m of [mergeLibraries(local, remote).merged, mergeLibraries(remote, local).merged]) {
      expect(m[A].checkpoints!.map((c) => c.id)).toEqual(['sp', 'pc']);
      expect(m[A].ai).toBeDefined();
    }
  });

  it('後から付いたメモと削除が反映される', () => {
    const v = check(check(base, 'x', 10), 'y', 50);
    const edited = removeCheckpoint(updateCheckpoint(v, 'x', { memo: '要点', source: 'ai' }, 5), 'y', 6);
    const got = activeCheckpoints(mergeLibraries({ [A]: v }, { [A]: edited }).merged[A]);
    expect(got).toHaveLength(1);
    expect(got[0].memo).toBe('要点');
  });

  it('動画を削除したらチェックも残さない', () => {
    const v = check(base, 'x', 10);
    expect(mergeLibraries({ [A]: v }, { [A]: tombstone(base, 99) }).merged[A].checkpoints).toBeUndefined();
  });
});

it('チェックのメモで検索でき、時刻が表示される', () => {
  const v = updateCheckpoint(check(newVideo(A, 1), 'x', 245), 'x', { memo: '複利の効果を説明', source: 'ai' }, 2);
  expect(search([v], '複利')[0].snippet).toMatchObject({ label: 'チェック 4:05', match: '複利' });
  expect(search([removeCheckpoint(v, 'x', 3)], '複利')).toEqual([]);
});

it('AIに見せる範囲は動画の始まりと終わりを超えない', () => {
  expect(clipRange({ t: 300 })).toEqual({ start: 240, end: 315 });
  expect(clipRange({ t: 20, duration: 25 })).toEqual({ start: 0, end: 25 });
});

it('時刻の入力を秒にする', () => {
  expect(['4:05', '1:02:03', '２４５', 'abc', '1:99', ''].map(parseTime)).toEqual([245, 3723, 245, undefined, undefined, undefined]);
});

describe('describeMoment', () => {
  const ok = { candidates: [{ content: { parts: [{ text: ' 複利の話。\n' }] } }] };
  it('場面だけを切り出して送る。軽量指定を断られても切り出しは保つ', async () => {
    const bodies: ReturnType<typeof buildMomentRequest>[] = [];
    const fetcher = (async (_u: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      return bodies.length === 1 ? new Response('{"error":{"message":"fps not supported"}}', { status: 400 }) : new Response(JSON.stringify(ok));
    }) as unknown as typeof fetch;
    expect(await describeMoment({ id: A, title: 'T' }, { t: 300 }, 'k', 'm', fetcher)).toBe('複利の話。');
    expect(bodies.map((b) => b.contents[0].parts[0].video_metadata)).toEqual([
      { start_offset: '240s', end_offset: '315s', fps: 0.2 },
      { start_offset: '240s', end_offset: '315s' },
    ]);
  });

  it('空の応答はエラーにする', async () => {
    const fetcher = (async () => new Response('{"candidates":[{"content":{"parts":[{"text":" "}]}}]}')) as unknown as typeof fetch;
    await expect(describeMoment({ id: A, title: 'T' }, { t: 1 }, 'k', 'm', fetcher)).rejects.toThrow(GeminiError);
  });
});
