import { describe, it, expect } from 'vitest';
import { pickModel, parseResponse, summarizeVideo, buildRequest, formatTime, GeminiError } from '../src/lib/gemini';

const gen = ['generateContent'];

describe('pickModel', () => {
  it('Flash-Liteの安定版で一番新しいものを選ぶ', () => {
    const models = [
      { name: 'models/gemini-3.8-flash', supportedGenerationMethods: gen },
      { name: 'models/gemini-3.1-flash-lite', supportedGenerationMethods: gen },
      { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: gen },
      { name: 'models/gemini-3.8-flash-lite-preview-11-2026', supportedGenerationMethods: gen },
      { name: 'models/gemini-3.8-flash-lite-tts', supportedGenerationMethods: gen },
      { name: 'models/gemini-embedding-2', supportedGenerationMethods: ['embedContent'] },
    ];
    expect(pickModel(models)).toBe('gemini-3.5-flash-lite');
  });
  it('Flash-Liteが無ければFlash', () => {
    expect(pickModel([{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: gen }, { name: 'models/gemma-4-31b', supportedGenerationMethods: gen }])).toBe('gemini-3.8-flash');
  });
  it('候補が無ければnull', () => {
    expect(pickModel([])).toBeNull();
  });
});

const ok = (obj: unknown) => JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] }, finishReason: 'STOP' }] });

describe('parseResponse', () => {
  it('JSONの要約を取り出し、形を整える', () => {
    const r = parseResponse(
      ok({ summary: ' 要約 ', points: ['a', '', 1], keywords: ['k'], tags: ['1', '2', '3', '4', '5', '6'], chapters: [{ t: 90.4, text: '後半' }, { t: 0, text: '冒頭' }, { t: 'x', text: 'bad' }] }),
      'm',
      5,
    );
    expect(r).toEqual({ summary: '要約', points: ['a'], keywords: ['k'], tags: ['1', '2', '3'], chapters: [{ t: 0, text: '冒頭' }, { t: 90, text: '後半' }], model: 'm', createdAt: 5 });
  });
  it('ブロックされた場合は動画のエラー', () => {
    expect(() => parseResponse(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), 'm')).toThrow(GeminiError);
  });
});

describe('summarizeVideo', () => {
  const fetcher = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch;
  it('429は無料枠のエラー', async () => {
    await expect(summarizeVideo('aaaaaaaaaaa', 'k', 'm', fetcher(429, '{}'))).rejects.toMatchObject({ kind: 'quota' });
  });
  it('キー不正は設定のエラー', async () => {
    await expect(summarizeVideo('aaaaaaaaaaa', 'k', 'm', fetcher(400, JSON.stringify({ error: { message: 'API key not valid.' } })))).rejects.toMatchObject({ kind: 'auth' });
  });
  it('その他の400は動画のエラー', async () => {
    await expect(summarizeVideo('aaaaaaaaaaa', 'k', 'm', fetcher(400, JSON.stringify({ error: { message: 'Video is private' } })))).rejects.toMatchObject({ kind: 'video' });
  });
  it('成功', async () => {
    const r = await summarizeVideo('aaaaaaaaaaa', 'k', 'm', fetcher(200, ok({ summary: 's', points: [], keywords: [], tags: [], chapters: [] })));
    expect(r.summary).toBe('s');
  });
});

describe('補助', () => {
  it('リクエストにYouTubeのURLを入れる', () => {
    expect(buildRequest('aaaaaaaaaaa').contents[0].parts[0]).toMatchObject({ file_data: { file_uri: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' } });
  });
  it('formatTime', () => {
    expect(formatTime(65)).toBe('1:05');
    expect(formatTime(3723)).toBe('1:02:03');
  });
});

describe('指定を受け付けないモデルへの送り直し', () => {
  it('video_metadata が拒否されたら指定なしで再送する', async () => {
    const bodies: string[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => {
      bodies.push(String(init.body));
      if (bodies.length === 1) return new Response(JSON.stringify({ error: { message: 'Invalid JSON payload received. Unknown name "video_metadata"' } }), { status: 400 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: 's', points: [], keywords: [], tags: [], chapters: [] }) }] } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await summarizeVideo('aaaaaaaaaaa', 'k', 'm', fetcher);
    expect(r.summary).toBe('s');
    expect(bodies[1]).not.toContain('video_metadata');
    expect(bodies[1]).not.toContain('mediaResolution');
  });
});

describe('既存タグの再利用', () => {
  it('既存のタグ一覧をプロンプトに入れる', () => {
    const text = (buildRequest('aaaaaaaaaaa', true, ['料理', '筋トレ']).contents[0].parts[1] as { text: string }).text;
    expect(text).toContain('既存のタグ: 料理, 筋トレ');
  });
});
