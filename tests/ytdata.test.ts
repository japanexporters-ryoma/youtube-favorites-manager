import { describe, it, expect, vi } from 'vitest';
import { listUploads, parseChannelInput, resolveChannel, YouTubeApiError } from '../src/lib/ytdata';
import { importUploads, inboxVideos, activeVideos, newVideo, type Library } from '../src/lib/library';

describe('parseChannelInput', () => {
  it('@ハンドルのURLを読み取る', () => {
    expect(parseChannelInput('https://www.youtube.com/@mikimikiweb')).toEqual({ kind: 'handle', value: '@mikimikiweb' });
    expect(parseChannelInput('https://m.youtube.com/@mikimikiweb/videos')).toEqual({ kind: 'handle', value: '@mikimikiweb' });
    expect(parseChannelInput('youtube.com/@abc.def?si=x')).toEqual({ kind: 'handle', value: '@abc.def' });
    expect(parseChannelInput('@mikimikiweb')).toEqual({ kind: 'handle', value: '@mikimikiweb' });
  });
  it('チャンネルIDのURLを読み取る', () => {
    const id = 'UC' + 'a'.repeat(22);
    expect(parseChannelInput(`https://www.youtube.com/channel/${id}`)).toEqual({ kind: 'id', value: id });
  });
  it('動画URLや他のサイトは null', () => {
    expect(parseChannelInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(parseChannelInput('https://example.com/@abc')).toBeNull();
    expect(parseChannelInput('')).toBeNull();
  });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('resolveChannel / listUploads', () => {
  it('ハンドルからチャンネルと投稿一覧のIDを得る', async () => {
    const fetcher = vi.fn(async (url: string) => {
      expect(url).toContain('forHandle=%40mikimikiweb');
      return json({ items: [{ id: 'UCx', snippet: { title: 'ミキ', customUrl: '@mikimikiweb' }, contentDetails: { relatedPlaylists: { uploads: 'UUx' } } }] });
    });
    const c = await resolveChannel({ kind: 'handle', value: '@mikimikiweb' }, 'k', fetcher as unknown as typeof fetch);
    expect(c).toEqual({ id: 'UCx', title: 'ミキ', handle: '@mikimikiweb', uploads: 'UUx' });
  });

  it('見つからなければ notfound', async () => {
    const fetcher = async () => json({ items: [] });
    await expect(resolveChannel({ kind: 'handle', value: '@none' }, 'k', fetcher as unknown as typeof fetch)).rejects.toMatchObject({ kind: 'notfound' });
  });

  it('上限超過は quota', async () => {
    const fetcher = async () => json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, 403);
    const e = await resolveChannel({ kind: 'id', value: 'UCx' }, 'k', fetcher as unknown as typeof fetch).catch((x) => x);
    expect(e).toBeInstanceOf(YouTubeApiError);
    expect(e.kind).toBe('quota');
  });

  const item = (id: string, privacy = 'public', date: string | undefined = '2026-01-01T00:00:00Z') => ({
    snippet: { title: `t${id}`, channelTitle: 'ミキ', resourceId: { videoId: id } },
    contentDetails: { videoId: id, videoPublishedAt: date },
    status: { privacyStatus: privacy },
  });

  it('ページをたどって全件取得し、非公開は除く', async () => {
    const pages = [
      { nextPageToken: 'p2', items: [item('v1'), item('v2', 'private', undefined)] },
      { items: [item('v3')] },
    ];
    let i = 0;
    const fetcher = vi.fn(async () => json(pages[i++]));
    const r = await listUploads('UUx', { key: 'k', fetcher: fetcher as unknown as typeof fetch });
    expect(r.map((x) => x.videoId)).toEqual(['v1', 'v3']);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('既知の動画に当たったら次のページは読まない', async () => {
    const fetcher = vi.fn(async () => json({ nextPageToken: 'p2', items: [item('new1'), item('old1')] }));
    const r = await listUploads('UUx', { key: 'k', fetcher: fetcher as unknown as typeof fetch, stopAtKnown: (id) => id === 'old1' });
    expect(r.map((x) => x.videoId)).toEqual(['new1']);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('importUploads', () => {
  const items = [
    { videoId: 'aaaaaaaaaaa', title: 'A', channelTitle: 'ミキ', publishedAt: 100 },
    { videoId: 'bbbbbbbbbbb', title: 'B', channelTitle: 'ミキ', publishedAt: 200 },
  ];
  it('チャンネル名をタグにして取り込み、登録済み・削除済みは飛ばす', () => {
    const lib: Library = { bbbbbbbbbbb: { ...newVideo('bbbbbbbbbbb', 1), deletedAt: 5 } };
    const r = importUploads(lib, items, { now: 1000, channelId: 'UCx', tag: 'ミキ', inbox: false });
    expect(r).toEqual({ added: 1, skipped: 1 });
    expect(lib.aaaaaaaaaaa).toMatchObject({ title: 'A', tags: ['ミキ'], addedAt: 100, status: 'ok', channelId: 'UCx' });
    expect(lib.bbbbbbbbbbb.deletedAt).toBe(5);
  });
  it('新着は受け取り箱に入り、通常の一覧には出ない', () => {
    const lib: Library = {};
    importUploads(lib, items, { now: 1000, channelId: 'UCx', tag: 'ミキ', inbox: true });
    expect(activeVideos(lib)).toHaveLength(0);
    expect(inboxVideos(lib).map((v) => v.id)).toEqual(['bbbbbbbbbbb', 'aaaaaaaaaaa']);
  });
});

import { fetchVideoInfo } from '../src/lib/ytdata';

describe('fetchVideoInfo', () => {
  it('50本ずつ問い合わせ、見つからない・非公開は見られない扱い', async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `id${String(i).padStart(9, '0')}`);
    const fetcher = vi.fn(async (url: string) => {
      const asked = new URL(url).searchParams.get('id')!.split(',');
      return json({
        items: asked
          .filter((id) => id !== ids[1])
          .map((id) => ({ id, snippet: { title: `T${id}`, channelTitle: 'C', publishedAt: '2026-01-01T00:00:00Z' }, status: { privacyStatus: id === ids[2] ? 'private' : 'public', uploadStatus: 'processed' } })),
      });
    });
    const r = await fetchVideoInfo(ids, 'k', fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(r).toHaveLength(51);
    expect(r[0]).toMatchObject({ available: true, title: `T${ids[0]}`, channelTitle: 'C' });
    expect(r[1].available).toBe(false);
    expect(r[2].available).toBe(false);
  });
});

import { classifyFormats } from '../src/lib/ytdata';
import { withFormat } from '../src/lib/library';

describe('classifyFormats', () => {
  it('チャンネルのショート一覧に入っていればショート、なければ通常の動画', async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (url: string) => {
      const u = new URL(url);
      calls.push(`${u.pathname.split('/').pop()} ${u.searchParams.get('playlistId') ?? u.searchParams.get('id')}`);
      if (u.pathname.endsWith('/videos'))
        return json({ items: [{ id: 'x0000000001', snippet: { title: 't', channelTitle: 'c', channelId: 'UCbbb', publishedAt: '2026-05-01T00:00:00Z' }, status: { privacyStatus: 'public' } }] });
      if (u.searchParams.get('playlistId') === 'UUSHaaa')
        return json({ items: [{ contentDetails: { videoId: 's0000000001', videoPublishedAt: '2026-06-01T00:00:00Z' } }, { contentDetails: { videoId: 'old', videoPublishedAt: '2020-01-01T00:00:00Z' } }], nextPageToken: 'more' });
      return json({ error: { errors: [{ reason: 'playlistNotFound' }] } }, 404);
    });
    const r = await classifyFormats(
      [
        { id: 's0000000001', channelId: 'UCaaa', publishedAt: Date.parse('2026-06-01T00:00:00Z') },
        { id: 'v0000000001', channelId: 'UCaaa', publishedAt: Date.parse('2026-03-01T00:00:00Z') },
        { id: 'x0000000001' },
      ],
      { key: 'k', fetcher: fetcher as unknown as typeof fetch },
    );
    expect(Object.fromEntries(r)).toEqual({ s0000000001: 'short', v0000000001: 'video', x0000000001: 'video' });
    // 古い動画まで来たので2ページ目は読まない
    expect(calls.filter((c) => c.includes('UUSHaaa'))).toHaveLength(1);
  });

  it('タグは「Short」か「動画」のどちらか一方', () => {
    const v = withFormat(newVideo('aaaaaaaaaaa', 1, { tags: ['料理', '動画'] }), 'short', 5);
    expect(v.tags).toEqual(['料理', 'Short']);
    expect(v.format).toBe('short');
  });
});
