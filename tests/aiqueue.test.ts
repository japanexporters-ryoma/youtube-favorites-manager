import { describe, it, expect, vi } from 'vitest';
import { runQueue } from '../src/lib/aiqueue';
import { GeminiError, type AiSummary } from '../src/lib/gemini';

const S: AiSummary = { summary: 's', points: [], keywords: [], tags: [], chapters: [], model: 'm', createdAt: 0 };
const base = { onSuccess: vi.fn(), onVideoError: vi.fn(), sleep: async () => {} };

describe('runQueue', () => {
  it('全部成功', async () => {
    const r = await runQueue(['a', 'b'], { ...base, summarize: async () => S });
    expect(r).toEqual({ done: 2, failed: 0, deferred: 0 });
  });

  it('動画ごとの失敗は記録して続ける', async () => {
    const onVideoError = vi.fn();
    const r = await runQueue(['a', 'b'], { ...base, onVideoError, summarize: async (id) => { if (id === 'a') throw new GeminiError('x', 'video'); return S; } });
    expect(r).toEqual({ done: 1, failed: 1, deferred: 0 });
    expect(onVideoError).toHaveBeenCalledOnce();
  });

  it('429は一度待って再試行し、回復すれば続ける', async () => {
    let n = 0;
    const sleep = vi.fn(async () => {});
    const r = await runQueue(['a'], { ...base, sleep, retryAfterMs: 123, summarize: async () => { if (n++ === 0) throw new GeminiError('q', 'quota'); return S; } });
    expect(r.done).toBe(1);
    expect(sleep).toHaveBeenCalledWith(123);
  });

  it('429が続けば止める', async () => {
    const r = await runQueue(['a', 'b'], { ...base, summarize: async () => { throw new GeminiError('q', 'quota'); } });
    expect(r).toMatchObject({ done: 0, stoppedBy: 'quota' });
  });

  it('APIキーの問題ならすぐ止める', async () => {
    const r = await runQueue(['a', 'b'], { ...base, summarize: async () => { throw new GeminiError('k', 'auth'); } });
    expect(r).toMatchObject({ done: 0, stoppedBy: 'auth' });
  });

  it('中止できる', async () => {
    const ac = new AbortController();
    const r = await runQueue(['a', 'b', 'c'], { ...base, signal: ac.signal, summarize: async () => { ac.abort(); return S; } });
    expect(r).toMatchObject({ done: 1, stoppedBy: 'aborted' });
  });
});

describe('runQueue 混雑（503）', () => {
  it('混雑は待ってやり直し、成功すればエラーにしない', async () => {
    let n = 0;
    const onVideoError = vi.fn();
    const r = await runQueue(['a'], {
      summarize: async () => {
        if (n++ < 2) throw new GeminiError('busy', 'busy');
        return {} as AiSummary;
      },
      onSuccess: () => {},
      onVideoError,
      sleep: async () => {},
    });
    expect(r).toMatchObject({ done: 1, failed: 0, deferred: 0 });
    expect(onVideoError).not.toHaveBeenCalled();
  });

  it('やり直してもだめなら後回し（エラーとして記録しない）、3本続けば止める', async () => {
    const onVideoError = vi.fn();
    const r = await runQueue(['a', 'b', 'c', 'd'], {
      summarize: async () => {
        throw new GeminiError('busy', 'busy');
      },
      onSuccess: () => {},
      onVideoError,
      sleep: async () => {},
    });
    expect(r).toMatchObject({ done: 0, failed: 0, deferred: 3, stoppedBy: 'busy' });
    expect(onVideoError).not.toHaveBeenCalled();
  });

  it('通信の途切れ（TypeError）も一時的なものとして扱う', async () => {
    const onVideoError = vi.fn();
    const r = await runQueue(['a'], {
      summarize: async () => {
        throw new TypeError('Failed to fetch');
      },
      onSuccess: () => {},
      onVideoError,
      sleep: async () => {},
    });
    expect(r.deferred).toBe(1);
    expect(onVideoError).not.toHaveBeenCalled();
  });
});
