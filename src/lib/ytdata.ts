// YouTube Data API v3 でチャンネルの情報と投稿動画の一覧を取得する
// 使う機能: channels.list（1回1ユニット）と playlistItems.list（50本ごとに1ユニット）。1日の無料枠は1万ユニット。

export const YOUTUBE_API_KEY: string = import.meta.env.VITE_YOUTUBE_API_KEY ?? '';
const API = 'https://www.googleapis.com/youtube/v3';

export type ChannelRef = { kind: 'handle'; value: string } | { kind: 'id'; value: string };

/** 「https://www.youtube.com/@mikimikiweb」「@mikimikiweb」「…/channel/UCxxxx」などを読み取る */
export function parseChannelInput(input: string): ChannelRef | null {
  const s = input.trim();
  if (!s) return null;
  const bare = /^@([\w.\-·]+)$/u.exec(s);
  if (bare) return { kind: 'handle', value: `@${bare[1]}` };
  if (/^UC[\w-]{22}$/.test(s)) return { kind: 'id', value: s };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  if (!/(^|\.)youtube\.com$/i.test(url.hostname)) return null;
  const parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  if (parts[0]?.startsWith('@') && parts[0].length > 1) return { kind: 'handle', value: parts[0] };
  if (parts[0] === 'channel' && /^UC[\w-]{22}$/.test(parts[1] ?? '')) return { kind: 'id', value: parts[1] };
  return null;
}

export interface ChannelInfo {
  id: string;
  title: string;
  handle?: string;
  /** 投稿動画（ショート・ライブを含む）の再生リストID */
  uploads: string;
}

export interface UploadItem {
  videoId: string;
  title: string;
  channelTitle: string;
  publishedAt: number;
}

export class YouTubeApiError extends Error {
  readonly kind: 'quota' | 'notfound' | 'config' | 'other';
  constructor(message: string, kind: 'quota' | 'notfound' | 'config' | 'other') {
    super(message);
    this.kind = kind;
  }
}

async function get<T>(path: string, params: Record<string, string>, key: string, fetcher: typeof fetch): Promise<T> {
  if (!key) throw new YouTubeApiError('YouTubeの読み込み用のキーが設定されていません（アプリの管理者が設定します）。', 'config');
  const q = new URLSearchParams({ ...params, key });
  const res = await fetcher(`${API}/${path}?${q}`);
  if (res.ok) return (await res.json()) as T;
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[] } };
  const reason = body.error?.errors?.[0]?.reason ?? '';
  if (res.status === 403 && /quota/i.test(reason)) {
    throw new YouTubeApiError('YouTubeの1日の利用上限に達しました。日本時間の夕方（太平洋時間の0時）以降にもう一度お試しください。', 'quota');
  }
  if (res.status === 404) throw new YouTubeApiError('見つかりませんでした。', 'notfound');
  throw new YouTubeApiError(`YouTubeとの通信に失敗しました（${res.status}${reason ? ` ${reason}` : ''}）`, 'other');
}

interface ChannelsResponse {
  items?: { id: string; snippet: { title: string; customUrl?: string }; contentDetails: { relatedPlaylists: { uploads: string } } }[];
}

export async function resolveChannel(ref: ChannelRef, key = YOUTUBE_API_KEY, fetcher: typeof fetch = fetch): Promise<ChannelInfo> {
  const params: Record<string, string> = { part: 'snippet,contentDetails' };
  if (ref.kind === 'handle') params.forHandle = ref.value;
  else params.id = ref.value;
  const r = await get<ChannelsResponse>('channels', params, key, fetcher);
  const c = r.items?.[0];
  if (!c) throw new YouTubeApiError('そのチャンネルが見つかりませんでした。URLをご確認ください。', 'notfound');
  return { id: c.id, title: c.snippet.title, handle: c.snippet.customUrl, uploads: c.contentDetails.relatedPlaylists.uploads };
}

interface PlaylistItemsResponse {
  nextPageToken?: string;
  items?: {
    snippet: { title: string; channelTitle?: string; videoOwnerChannelTitle?: string; resourceId: { videoId: string } };
    contentDetails: { videoId: string; videoPublishedAt?: string };
    status?: { privacyStatus?: string };
  }[];
}

export interface ListUploadsOptions {
  key?: string;
  fetcher?: typeof fetch;
  /** 既に知っている動画に当たったページで打ち切る（新着の確認用） */
  stopAtKnown?: (videoId: string) => boolean;
  maxPages?: number;
  onPage?: (count: number) => void;
}

/** 投稿動画を新しい順に取得する。非公開・削除済みの動画は除く。 */
export async function listUploads(uploadsId: string, o: ListUploadsOptions = {}): Promise<UploadItem[]> {
  const key = o.key ?? YOUTUBE_API_KEY;
  const fetcher = o.fetcher ?? fetch;
  const maxPages = o.maxPages ?? 200; // 50本×200 = 1万本まで
  const out: UploadItem[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const params: Record<string, string> = { part: 'snippet,contentDetails,status', playlistId: uploadsId, maxResults: '50' };
    if (pageToken) params.pageToken = pageToken;
    const r = await get<PlaylistItemsResponse>('playlistItems', params, key, fetcher);
    let hitKnown = false;
    for (const it of r.items ?? []) {
      const videoId = it.contentDetails.videoId || it.snippet.resourceId.videoId;
      if (o.stopAtKnown?.(videoId)) {
        hitKnown = true;
        continue;
      }
      const privacy = it.status?.privacyStatus;
      if (privacy === 'private' || privacy === 'privacyStatusUnspecified' || !it.contentDetails.videoPublishedAt) continue;
      out.push({
        videoId,
        title: it.snippet.title,
        channelTitle: it.snippet.videoOwnerChannelTitle ?? it.snippet.channelTitle ?? '',
        publishedAt: Date.parse(it.contentDetails.videoPublishedAt),
      });
    }
    o.onPage?.(out.length);
    pageToken = r.nextPageToken;
    if (!pageToken || hitKnown) break;
  }
  return out;
}

export interface VideoInfo {
  id: string;
  /** 見られる（公開・限定公開）なら true。削除・非公開・見つからない場合は false */
  available: boolean;
  title?: string;
  channelTitle?: string;
  channelId?: string;
  publishedAt?: number;
}

interface VideosResponse {
  items?: { id: string; snippet?: { title: string; channelTitle: string; channelId?: string; publishedAt: string }; status?: { privacyStatus?: string; uploadStatus?: string } }[];
}

/**
 * 動画の最新情報をまとめて取得する（50本ごとに1ユニット）。
 * YouTubeの規約で、保存したAPIの情報は30日以内に取得し直す必要があるため、その更新にも使う。
 */
export async function fetchVideoInfo(ids: string[], key = YOUTUBE_API_KEY, fetcher: typeof fetch = fetch): Promise<VideoInfo[]> {
  const out: VideoInfo[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const r = await get<VideosResponse>('videos', { part: 'snippet,status', id: chunk.join(','), maxResults: '50' }, key, fetcher);
    const found = new Map((r.items ?? []).map((it) => [it.id, it]));
    for (const id of chunk) {
      const it = found.get(id);
      if (!it?.snippet) {
        out.push({ id, available: false });
        continue;
      }
      const bad = it.status?.privacyStatus === 'private' || ['deleted', 'failed', 'rejected'].includes(it.status?.uploadStatus ?? '');
      out.push({
        id,
        available: !bad,
        title: it.snippet.title,
        channelTitle: it.snippet.channelTitle,
        channelId: it.snippet.channelId,
        publishedAt: Date.parse(it.snippet.publishedAt) || undefined,
      });
    }
  }
  return out;
}

/** 30日の期限より余裕を持って、25日を過ぎた情報は取得し直す */
export const REFRESH_AFTER_MS = 25 * 24 * 3600 * 1000;

export type VideoFormat = 'short' | 'video';

export interface FormatTarget {
  id: string;
  channelId?: string;
  publishedAt?: number;
}

/**
 * ショートかどうかを判定する。YouTubeはチャンネルごとに「ショートだけの再生リスト」（ID: UUSH + チャンネルIDの3文字目以降）を
 * 持っているので、そこに含まれていればショート、含まれていなければ通常の動画とする。
 * （この再生リストは公式ドキュメントには載っていない仕組みのため、YouTube側の変更で使えなくなる可能性がある）
 * 情報が取れなかった動画（削除済みなど）は結果に含めない。
 */
export async function classifyFormats(
  targets: FormatTarget[],
  o: { key?: string; fetcher?: typeof fetch; onProgress?: (done: number, total: number) => void } = {},
): Promise<Map<string, VideoFormat>> {
  const key = o.key ?? YOUTUBE_API_KEY;
  const fetcher = o.fetcher ?? fetch;
  const result = new Map<string, VideoFormat>();
  // チャンネルIDや公開日が分からない動画は、まとめて問い合わせる
  const known: Required<FormatTarget>[] = [];
  const missing = targets.filter((t) => !t.channelId || !t.publishedAt);
  for (const t of targets) if (t.channelId && t.publishedAt) known.push(t as Required<FormatTarget>);
  if (missing.length) {
    for (const info of await fetchVideoInfo(missing.map((t) => t.id), key, fetcher)) {
      if (info.channelId && info.publishedAt) known.push({ id: info.id, channelId: info.channelId, publishedAt: info.publishedAt });
    }
  }
  const byChannel = new Map<string, Required<FormatTarget>[]>();
  for (const t of known) byChannel.set(t.channelId, [...(byChannel.get(t.channelId) ?? []), t]);
  let done = 0;
  for (const [channelId, vids] of byChannel) {
    const wanted = new Set(vids.map((v) => v.id));
    const oldest = Math.min(...vids.map((v) => v.publishedAt));
    const shorts = new Set<string>();
    let pageToken: string | undefined;
    try {
      for (let page = 0; page < 200; page++) {
        const params: Record<string, string> = { part: 'contentDetails', playlistId: `UUSH${channelId.slice(2)}`, maxResults: '50' };
        if (pageToken) params.pageToken = pageToken;
        const r = await get<PlaylistItemsResponse>('playlistItems', params, key, fetcher);
        let reachedOlder = false;
        for (const it of r.items ?? []) {
          const vid = it.contentDetails.videoId;
          if (wanted.has(vid)) shorts.add(vid);
          const at = Date.parse(it.contentDetails.videoPublishedAt ?? '');
          if (at && at < oldest) reachedOlder = true;
        }
        pageToken = r.nextPageToken;
        // 新しい順に並んでいるので、目的の動画より古いところまで来たら打ち切る
        if (!pageToken || reachedOlder || shorts.size === wanted.size) break;
      }
    } catch (e) {
      // ショートが1本もないチャンネルには、この再生リストが存在しない（404）
      if (!(e instanceof YouTubeApiError && e.kind === 'notfound')) throw e;
    }
    for (const v of vids) result.set(v.id, shorts.has(v.id) ? 'short' : 'video');
    done += vids.length;
    o.onProgress?.(done, known.length);
  }
  return result;
}
