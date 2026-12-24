// YouTube公式の埋め込みプレーヤー（IFrame Player API）を読み込む

export interface Player {
  getCurrentTime(): number;
  getDuration(): number;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  playVideo(): void;
  destroy(): void;
}

interface YTApi {
  Player: new (el: HTMLElement, options: Record<string, unknown>) => Player;
}
declare global {
  interface Window {
    YT?: YTApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let loading: Promise<YTApi> | undefined;

function loadApi(): Promise<YTApi> {
  loading ??= new Promise<YTApi>((resolve, reject) => {
    if (window.YT?.Player) return resolve(window.YT);
    const fail = (script: HTMLScriptElement) => {
      script.remove();
      loading = undefined; // 次に開いたときにもう一度試せるようにする
      reject(new Error('YouTubeのプレーヤーを読み込めませんでした。通信状況を確認してください。'));
    };
    const s = document.createElement('script');
    const timer = setTimeout(() => fail(s), 15_000);
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      resolve(window.YT!);
    };
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => {
      clearTimeout(timer);
      fail(s);
    };
    document.head.append(s);
  });
  return loading;
}

/** プレーヤーのエラー番号を説明にする（番号は YouTube IFrame Player API の onError） */
export function playerErrorMessage(code: number): string {
  if (code === 101 || code === 150) return 'この動画は、投稿者がYouTube以外での再生を許可していません。';
  if (code === 100) return 'この動画は見つかりません（削除または非公開）。';
  return `この動画を再生できませんでした（エラー ${code}）。`;
}

export async function createPlayer(
  host: HTMLElement,
  o: { videoId: string; start?: number; onReady: () => void; onError: (message: string) => void },
): Promise<Player> {
  const api = await loadApi();
  return new api.Player(host, {
    videoId: o.videoId,
    width: '100%',
    height: '100%',
    playerVars: { autoplay: 1, playsinline: 1, rel: 0, start: Math.floor(o.start ?? 0), origin: location.origin },
    events: {
      onReady: () => o.onReady(),
      onError: (e: { data: number }) => o.onError(playerErrorMessage(e.data)),
    },
  });
}
