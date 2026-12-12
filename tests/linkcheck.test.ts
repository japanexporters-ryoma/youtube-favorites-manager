import { describe, it, expect } from 'vitest';
import { checkVideo } from '../src/lib/linkcheck';

const fake = (status: number, body: unknown = {}) => async () => ({ status, ok: status < 300, json: async () => body });

describe('checkVideo', () => {
  it('見られる動画はタイトルも返す', async () => {
    expect(await checkVideo('aaaaaaaaaaa', fake(200, { title: 'T', author_name: 'C' }))).toEqual({ status: 'ok', title: 'T', channel: 'C' });
  });
  it.each([400, 401, 403, 404])('%i はリンク切れ', async (s) => {
    expect((await checkVideo('aaaaaaaaaaa', fake(s))).status).toBe('dead');
  });
  it('429や通信エラーは判定不能', async () => {
    expect((await checkVideo('aaaaaaaaaaa', fake(429))).status).toBe('unknown');
    expect((await checkVideo('aaaaaaaaaaa', async () => { throw new Error('offline'); })).status).toBe('unknown');
  });
});
