// YouTubeのURLから動画IDを取り出すなどの小さな関数群

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** いろいろな形式のYouTube URLから11文字の動画IDを取り出す。動画でなければ null。 */
export function extractVideoId(input: string): string | null {
  const text = input.trim();
  if (ID_RE.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text.startsWith('http') ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, '');
  let candidate: string | null = null;
  if (host === 'youtu.be') {
    candidate = url.pathname.split('/')[1] ?? null;
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (url.pathname === '/watch') {
      candidate = url.searchParams.get('v');
    } else {
      const m = url.pathname.match(/^\/(shorts|live|embed|v|e)\/([^/?#]+)/);
      if (m) candidate = m[2];
    }
  }
  return candidate && ID_RE.test(candidate) ? candidate : null;
}

export function watchUrl(id: string): string {
  return `https://www.youtube.com/watch?v=${id}`;
}

export function thumbnailUrl(id: string): string {
  return `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
}
