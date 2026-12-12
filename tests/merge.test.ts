import { describe, it, expect } from 'vitest';
import { mergeLibraries, sameLibrary } from '../src/lib/merge';
import { newVideo, type Library } from '../src/lib/library';

const A = 'aaaaaaaaaaa';
const B = 'bbbbbbbbbbb';
const C = 'ccccccccccc';

describe('mergeLibraries', () => {
  it('片方にしかない動画は両方に入る', () => {
    const { merged, stats } = mergeLibraries({ [A]: newVideo(A, 1) }, { [B]: newVideo(B, 1) });
    expect(Object.keys(merged).sort()).toEqual([A, B]);
    expect(stats).toEqual({ fromLocal: 1, fromRemote: 1 });
  });

  it('後から編集された方が勝つ（端末ごとに別の動画を編集しても両方残る）', () => {
    const local: Library = { [A]: newVideo(A, 1, { memo: 'PCで編集', updatedAt: 10 }), [B]: newVideo(B, 1, { memo: '古い', updatedAt: 1 }) };
    const remote: Library = { [A]: newVideo(A, 1, { memo: '古い', updatedAt: 1 }), [B]: newVideo(B, 1, { memo: 'スマホで編集', updatedAt: 20 }) };
    const { merged } = mergeLibraries(local, remote);
    expect(merged[A].memo).toBe('PCで編集');
    expect(merged[B].memo).toBe('スマホで編集');
  });

  it('削除は相手側にも反映される', () => {
    const { merged } = mergeLibraries({ [A]: newVideo(A, 1, { updatedAt: 1 }) }, { [A]: newVideo(A, 1, { updatedAt: 5, deletedAt: 5 }) });
    expect(merged[A].deletedAt).toBe(5);
  });

  it('削除後に取り込み直した方が新しければ復活する', () => {
    const { merged } = mergeLibraries({ [A]: newVideo(A, 1, { updatedAt: 9 }) }, { [A]: newVideo(A, 1, { updatedAt: 5, deletedAt: 5 }) });
    expect(merged[A].deletedAt).toBeUndefined();
  });

  it('リンク確認の結果は確認日時が新しい方を使う', () => {
    const local: Library = { [C]: newVideo(C, 1, { updatedAt: 10, memo: 'm', status: 'ok', checkedAt: 3 }) };
    const remote: Library = { [C]: newVideo(C, 1, { updatedAt: 2, status: 'dead', checkedAt: 8, channel: 'ch' }) };
    const { merged } = mergeLibraries(local, remote);
    expect(merged[C]).toMatchObject({ memo: 'm', status: 'dead', checkedAt: 8, channel: 'ch' });
  });

  it('何度まとめても結果は変わらない', () => {
    const local: Library = { [A]: newVideo(A, 1, { updatedAt: 3 }), [B]: newVideo(B, 2) };
    const remote: Library = { [A]: newVideo(A, 1, { updatedAt: 4, tags: ['x'] }), [C]: newVideo(C, 3) };
    const once = mergeLibraries(local, remote).merged;
    const twice = mergeLibraries(once, remote).merged;
    expect(sameLibrary(once, twice)).toBe(true);
  });
});
