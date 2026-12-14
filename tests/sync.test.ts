import { describe, it, expect, vi } from 'vitest';
import { syncLibrary } from '../src/lib/sync';
import { DriveAuthError } from '../src/lib/drive';
import { newVideo } from '../src/lib/library';

const A = 'aaaaaaaaaaa';
const B = 'bbbbbbbbbbb';

describe('syncLibrary', () => {
  it('初回はドライブにファイルを作る', async () => {
    const write = vi.fn(async () => 'new-id');
    const r = await syncLibrary({ [A]: newVideo(A, 1) }, { getToken: async () => 't', onAuthError: () => {}, read: async () => ({ fileId: null, library: {} }), write });
    expect(write).toHaveBeenCalledWith('t', null, expect.objectContaining({ [A]: expect.anything() }), {}, undefined, {});
    expect(r.uploaded).toBe(true);
  });

  it('変化がなければ書き込まない', async () => {
    const lib = { [A]: newVideo(A, 1) };
    const write = vi.fn();
    const r = await syncLibrary(lib, { getToken: async () => 't', onAuthError: () => {}, read: async () => ({ fileId: 'f', library: structuredClone(lib) }), write });
    expect(write).not.toHaveBeenCalled();
    expect(r.uploaded).toBe(false);
  });

  it('ドライブ側の動画を取り込み、まとめた結果を書き戻す', async () => {
    const write = vi.fn(async () => 'f');
    const r = await syncLibrary({ [A]: newVideo(A, 1) }, { getToken: async () => 't', onAuthError: () => {}, read: async () => ({ fileId: 'f', library: { [B]: newVideo(B, 1) } }), write });
    expect(Object.keys(r.library).sort()).toEqual([A, B]);
    expect(write).toHaveBeenCalledWith('t', 'f', r.library, {}, undefined, {});
  });

  it('ログイン切れなら一度だけ取り直して再試行する', async () => {
    const onAuthError = vi.fn();
    let calls = 0;
    const read = async () => {
      calls++;
      if (calls === 1) throw new DriveAuthError('expired');
      return { fileId: 'f', library: {} };
    };
    await syncLibrary({}, { getToken: async () => 't', onAuthError, read, write: async () => 'f' });
    expect(onAuthError).toHaveBeenCalledOnce();
    expect(calls).toBe(2);
  });
});
