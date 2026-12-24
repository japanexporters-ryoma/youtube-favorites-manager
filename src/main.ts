import './style.css';
import { parseChromeBookmarks } from './lib/bookmarks';
import { loadChannels, loadFolders, loadLibrary, loadPrefs, saveChannels, saveFolders, saveLibrary, savePrefs } from './lib/db';
import { checkMany, checkVideo } from './lib/linkcheck';
import { activeChannels, activeVideos, importBookmarks, importUploads, inboxVideos, newVideo, parseTagInput, pendingAiVideos, allTags, cleanupAiTags, stripTombstones, withAiSummary, tombstone, withFormat, type Channel, type Channels, type Library, type Prefs, type Video, emptyPrefs, childFolders, folderAndDescendants, folderPath, folderTree, type Folder, type Folders } from './lib/library';
import { classifyFormats, fetchVideoInfo, listUploads, parseChannelInput, REFRESH_AFTER_MS, resolveChannel, YOUTUBE_API_KEY, type VideoInfo } from './lib/ytdata';
import { formatResetTime, nextQuotaReset } from './lib/quota';
import { search, tagCounts, type AiFilter, type SearchHit, type SortOrder, type Snippet } from './lib/search';
import { extractVideoId, thumbnailUrl } from './lib/youtube';
import { forgetToken, getAccessToken, isConfigured, rememberedEmail, signOut } from './lib/auth';
import { syncLibrary } from './lib/sync';
import { mergeChannels, mergeLibraries, mergePrefs } from './lib/merge';
import { describeMoment, formatTime, GeminiError, refineTags, getApiKey, getModel, listModels, pickModel, setApiKey, setModel, summarizeVideo, type AiSummary } from './lib/gemini';
import { runQueue } from './lib/aiqueue';
import { activeCheckpoints, addCheckpoint, needsMemo, parseTime, pendingMemos, removeCheckpoint, updateCheckpoint, type Checkpoint } from './lib/checkpoints';
import { createPlayer, type Player } from './lib/player';

// ---- 状態 ----
let lib: Library = {};
let channels: Channels = {};
let prefs: Prefs = emptyPrefs();
let folders: Folders = {};
/** 表示中のフォルダ（undefined: すべて、'none': 未分類） */
let activeFolder: string | undefined;
let viewInbox = false;
let channelBusy = false;
let query = '';
let activeTag: string | undefined;
let onlyDead = false;
let sortOrder: SortOrder | 'auto' = 'auto';
let aiFilter: AiFilter = 'all';
let checking = false;
let syncing = false;
let aiRun: { done: number; total: number; abort: AbortController } | null = null;
const aiBusy = new Set<string>();

// ---- DOM作成の小さな補助（innerHTMLを使わず、タイトル等に含まれる記号で壊れないようにする） ----
type Attrs = Record<string, string | boolean | ((e: Event) => void) | undefined>;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | string | null | false | undefined)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== false && c !== undefined) el.append(c);
  return el;
}

const app = document.querySelector<HTMLDivElement>('#app')!;

async function persist() {
  await saveLibrary(lib);
  await saveChannels(channels);
  await savePrefs(prefs);
  await saveFolders(folders);
}

const toasts = h('div', { class: 'toasts', 'aria-live': 'polite' });
document.body.append(toasts);
function toast(message: string, key?: string) {
  // 同じkeyの通知（進捗など）は置き換える
  const old = key ? toasts.querySelector(`[data-key="${key}"]`) : null;
  const el = h('div', { class: 'toast', 'data-key': key }, message);
  if (old) old.replaceWith(el);
  else toasts.append(el);
  setTimeout(() => el.remove(), 5000);
}

// ---- 画面 ----
function render() {
  if (activeFolder && activeFolder !== 'none' && (!folders[activeFolder] || folders[activeFolder].deletedAt)) activeFolder = undefined;
  const all = inFolder(activeVideos(lib), activeFolder);
  const inbox = inboxVideos(lib);
  if (viewInbox && inbox.length === 0) viewInbox = false;
  const base = viewInbox ? inbox : all;
  const dead = all.filter((v) => v.status === 'dead').length;
  const runSearch = () =>
    search(base, query, { tag: activeTag, onlyDead, ai: aiFilter, sort: sortOrder === 'auto' ? undefined : sortOrder });
  const shown = runSearch();

  const searchInput = h('input', {
    type: 'search',
    class: 'search',
    placeholder: 'タイトル・タグ・メモ・チェック・チャンネル名で検索（スペースでAND、-語で除外）',
    value: query,
    'aria-label': '検索',
    oninput: (e) => {
      query = (e.target as HTMLInputElement).value;
      renderList();
    },
  });

  const header = h(
    'header',
    { class: 'top' },
    h('h1', {}, 'お気に入り動画'),
    h('button', { class: 'settings-btn', onclick: openSettingsDialog }, '⚙ 設定'),
    syncArea(),
    searchInput,
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'primary', onclick: openAddDialog }, '＋ 追加'),
      h('button', { onclick: openImportDialog }, 'ブックマーク取り込み'),
      h('button', { onclick: runLinkCheck, disabled: checking }, checking ? '確認中…' : 'リンク切れ確認'),
      aiButton(),
      retryErrorsButton(),
      h('button', { onclick: exportBackup, title: '全データをJSONファイルで保存' }, 'バックアップ'),
    ),
  );

  const tags = tagCounts(all, prefs.tagOrder);
  const tagBar = h(
    'nav',
    { class: 'tags', 'aria-label': 'タグ' },
    inbox.length > 0 &&
      chip(`📥 新着 (${inbox.length})`, viewInbox, () => {
        viewInbox = !viewInbox;
        activeTag = undefined;
        onlyDead = false;
      }, 'inbox'),
    chip(`すべて (${all.length})`, !viewInbox && !activeTag && !onlyDead, () => {
      viewInbox = false;
      activeTag = undefined;
      onlyDead = false;
    }),
    dead > 0 && chip(`⚠ リンク切れ (${dead})`, onlyDead, () => (onlyDead = !onlyDead), 'dead'),
    ...tags.map(([t, n]) =>
      chip(
        `${t} (${n})`,
        activeTag === t,
        () => {
          viewInbox = false;
          activeTag = activeTag === t ? undefined : t;
        },
        '',
        t,
      ),
    ),
    tags.length > 1 && h('button', { class: 'chip reorder', onclick: () => openTagOrderDialog(tags), title: 'タグの並び順を変えます' }, '⇅ 並び替え'),
  );

  enableTagDrag(tagBar);
  const list = h('main', { id: 'list' });
  // 入力中に画面が更新されても、検索欄のカーソル位置と、開いている要約を保つ
  const prev = document.activeElement;
  const hadFocus = prev instanceof HTMLInputElement && prev.classList.contains('search');
  const caret = hadFocus ? prev.selectionStart : null;
  const openAi = new Set([...app.querySelectorAll<HTMLElement>('details[data-id][open]')].map((d) => `${d.className}:${d.dataset.id}`));
  app.replaceChildren(header, folderBar(), tagBar, list, footer());
  if (hadFocus) {
    searchInput.focus();
    if (caret !== null) searchInput.setSelectionRange(caret, caret);
  }
  renderList(shown);
  for (const d of app.querySelectorAll<HTMLDetailsElement>('details[data-id]')) if (openAi.has(`${d.className}:${d.dataset.id}`)) d.open = true;

  function renderList(precomputed?: SearchHit[]) {
    const items = precomputed ?? runSearch();
    if (base.length === 0) {
      list.replaceChildren(emptyState());
      return;
    }
    const toolbar = h(
      'div',
      { class: 'toolbar' },
      h('p', { class: 'count' }, viewInbox ? `新着 ${items.length} 件（☆で一覧に残す、✕で消す）` : `${items.length} 件`),
      viewInbox && h('button', { onclick: () => decideInbox(items.map((x) => x.video.id), true) }, '☆ 表示中をすべて残す'),
      viewInbox && h('button', { onclick: () => decideInbox(items.map((x) => x.video.id), false) }, '✕ 表示中をすべて消す'),
      !viewInbox && items.length > 0 && h('button', { onclick: () => openMoveDialog(items.map((x) => x.video.id)), title: '今表示している動画をまとめてフォルダに入れます' }, `📁 表示中の ${items.length} 件を移動`),
      select(
        '並び順',
        [
          ['auto', query.trim() ? '関連度順' : '新しい順'],
          ['relevance', '関連度順'],
          ['newest', '新しい順'],
          ['oldest', '古い順'],
          ['title', 'タイトル順'],
        ],
        sortOrder,
        (v) => (sortOrder = v as SortOrder | 'auto'),
      ),
      select(
        'AI要約',
        [
          ['all', 'AI要約：すべて'],
          ['done', 'AI要約あり'],
          ['pending', 'AI要約なし'],
        ],
        aiFilter,
        (v) => (aiFilter = v as AiFilter),
      ),
    );
    list.replaceChildren(toolbar, h('div', { class: 'grid' }, ...items.map((hit) => card(hit.video, hit.snippet))));
  }
}

function select(label: string, options: [string, string][], value: string, onChange: (v: string) => void) {
  const el = h(
    'select',
    {
      'aria-label': label,
      onchange: (e) => {
        onChange((e.target as HTMLSelectElement).value);
        render();
      },
    },
    ...options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)),
  );
  return el;
}

function snippetView(s: Snippet) {
  return h('p', { class: 'snippet' }, h('span', { class: 'snippet-label' }, s.label), ' ', s.before, h('mark', {}, s.match), s.after);
}

function chip(label: string, active: boolean, onClick: () => void, extra = '', tag?: string) {
  return h(
    'button',
    {
      class: `chip ${active ? 'active' : ''} ${extra}`,
      'aria-pressed': String(active),
      'data-tag': tag,
      onclick: () => {
        if (Date.now() < suppressClickUntil) return; // ドラッグの直後は押したことにしない
        onClick();
        render();
      },
    },
    label,
  );
}

function emptyState() {
  return h(
    'div',
    { class: 'empty' },
    h('p', {}, 'まだ動画がありません。'),
    h('p', {}, '「＋ 追加」で動画やYouTuberのURLを登録するか、「ブックマーク取り込み」でChromeのブックマークをまとめて読み込めます。'),
  );
}

function card(v: Video, snippet?: Snippet) {
  const statusBadge =
    v.status === 'dead'
      ? h('span', { class: 'badge dead', title: '削除・非公開などで再生できない可能性があります' }, 'リンク切れ')
      : v.status === 'unknown'
        ? h('span', { class: 'badge unknown', title: '確認に失敗しました。後でもう一度お試しください' }, '未確認')
        : null;
  return h(
    'article',
    { class: `card ${v.status === 'dead' ? 'is-dead' : ''}` },
    h(
      'a',
      { href: v.url, target: '_blank', rel: 'noopener noreferrer', class: 'thumb', title: 'ブラウザで開く' },
      h('img', { src: thumbnailUrl(v.id), alt: '', loading: 'lazy' }),
    ),
    h(
      'div',
      { class: 'body' },
      h('a', { href: v.url, target: '_blank', rel: 'noopener noreferrer', class: 'title' }, v.title || v.id),
      h('div', { class: 'meta' }, v.channel, statusBadge),
      v.folderId && folders[v.folderId] && !folders[v.folderId].deletedAt
        ? h(
            'button',
            {
              class: 'folder-label',
              onclick: () => {
                activeFolder = v.folderId;
                viewInbox = false;
                render();
              },
            },
            `📁 ${folderPath(folders, v.folderId)}`,
          )
        : null,
      v.tags.length > 0 &&
        h(
          'div',
          { class: 'card-tags' },
          ...v.tags.map((t) =>
            h(
              'button',
              {
                class: 'tag',
                onclick: () => {
                  activeTag = t;
                  render();
                },
              },
              `#${t}`,
            ),
          ),
        ),
      snippet ? snippetView(snippet) : null,
      v.memo && h('p', { class: 'memo' }, v.memo),
      checkpointSection(v),
      v.ai ? aiSection(v, v.ai) : v.aiError ? h('p', { class: 'ai-error' }, `⚠ AI要約できませんでした：${v.aiError}`) : null,
      h(
        'div',
        { class: 'card-actions' },
        v.inbox && h('button', { class: 'primary', onclick: () => decideInbox([v.id], true), title: '一覧に残す' }, '☆ 残す'),
        v.inbox && h('button', { onclick: () => decideInbox([v.id], false), title: '一覧に入れずに消す' }, '✕ いらない'),
        getApiKey() && v.status !== 'dead'
          ? h(
              'button',
              { onclick: () => summarizeOne(v.id), disabled: aiBusy.has(v.id) || !!aiRun },
              aiBusy.has(v.id) ? '要約中…' : v.ai ? '再要約' : 'AI要約',
            )
          : null,
        v.status !== 'dead' && h('button', { onclick: () => openWatch(v.id), title: 'アプリの中で再生し、大事な場面で「チェック」を押せます' }, '▶ 見ながらチェック'),
        !v.inbox && h('button', { onclick: () => openEditDialog(v) }, '編集'),
        !v.inbox && h('button', { class: 'danger', onclick: () => removeVideo(v) }, '削除'),
      ),
    ),
  );
}

function aiSection(v: Video, ai: AiSummary) {
  const suggestions = ai.tags.filter((t) => !v.tags.some((x) => x.toLowerCase() === t.toLowerCase()));
  return h(
    'details',
    { class: 'ai', 'data-id': v.id },
    h('summary', {}, h('span', { class: 'ai-label' }, 'AI要約'), h('span', { class: 'ai-preview' }, ai.summary)),
    h('p', { class: 'ai-full' }, ai.summary),
    ai.points.length > 0 && h('ul', { class: 'ai-points' }, ...ai.points.map((p) => h('li', {}, p))),
    ai.chapters.length > 0 &&
      h(
        'ol',
        { class: 'ai-chapters' },
        ...ai.chapters.map((c) =>
          h('li', {}, h('a', { href: `${v.url}&t=${c.t}s`, target: '_blank', rel: 'noopener noreferrer' }, formatTime(c.t)), ' ', c.text),
        ),
      ),
    ai.keywords.length > 0 && h('p', { class: 'ai-keywords' }, ai.keywords.join(' ・ ')),
    suggestions.length > 0 &&
      h(
        'div',
        { class: 'ai-suggest' },
        h('span', {}, 'タグ候補:'),
        ...suggestions.map((t) => h('button', { class: 'tag', onclick: () => addTag(v.id, t), title: 'タグに追加' }, `＋${t}`)),
      ),
  );
}

async function addTag(id: string, tag: string) {
  const cur = lib[id];
  lib[id] = { ...cur, tags: parseTagInput([...cur.tags, tag].join(',')), updatedAt: Date.now() };
  await persist();
  render();
}

async function decideInbox(ids: string[], keep: boolean) {
  const now = Date.now();
  for (const id of ids) {
    const cur = lib[id];
    if (!cur?.inbox) continue;
    lib[id] = keep ? { ...cur, inbox: undefined, addedAt: now, updatedAt: now } : tombstone(cur, now);
  }
  await persist();
  render();
  if (ids.length > 1) toast(keep ? `${ids.length} 件を一覧に残しました。` : `${ids.length} 件を消しました。`);
}

// ---- チェックポイント（見ながら「チェック」） ----

/** 開いている視聴画面。一覧の描き直しで再生が止まらないよう、#app の外に置く */
let watching: { refresh: () => void; say: (message: string) => void } | null = null;
let memoRunning = false;
let memoTimer: ReturnType<typeof setTimeout> | undefined;
/** 混雑・上限のとき、次に試すまでの時間。失敗が続くほど延ばす（1分あたりの上限なら1分強で回復する） */
const MEMO_RETRY_MS = 70_000;
let memoRetryMs = MEMO_RETRY_MS;

function checkpointsChanged() {
  watching?.refresh();
  render();
}

function memoView(c: Checkpoint) {
  const waiting = needsMemo(c);
  const text = c.memo || (c.error ? '' : waiting ? (getApiKey() ? 'メモを作成しています…' : '（メモなし）') : '（メモなし）');
  return h(
    'span',
    { class: 'cp-memo' },
    text,
    waiting && c.memo && getApiKey() ? h('small', {}, ' 仮のメモ・詳しいメモを作成中…') : null,
    c.error ? h('small', { class: 'cp-error' }, ` ⚠ 自動メモを作れませんでした：${c.error}`) : null,
  );
}

function checkpointSection(v: Video) {
  const list = activeCheckpoints(v);
  if (list.length === 0) return null;
  return h(
    'details',
    { class: 'cps', 'data-id': v.id },
    h('summary', {}, `✔ チェック ${list.length} か所`),
    h(
      'ol',
      {},
      ...list.map((c) =>
        h('li', {}, h('button', { class: 'cp-time', onclick: () => openWatch(v.id, c.t), title: 'この場面から見る' }, formatTime(c.t)), memoView(c)),
      ),
    ),
  );
}

function openWatch(id: string, start = 0) {
  if (watching) return;
  let player: Player | undefined;
  let ready = false;
  let closed = false;
  const video = () => lib[id];
  const url = (t: number) => `${lib[id].url}&t=${Math.floor(t)}s`;

  const host = h('div', {});
  const stage = h('div', { class: 'watch-stage' }, host);
  const status = h('p', { class: 'watch-status', 'aria-live': 'polite' }, 'プレーヤーを読み込んでいます…');
  const list = h('ol', { class: 'cp-list' });
  const checkBtn = h('button', { class: 'primary check-btn', disabled: true, onclick: () => player && void check(player.getCurrentTime(), player.getDuration()) }, '✔ チェック');

  // 埋め込み再生できない動画でも、時刻を入れてチェックできるようにする
  const timeInput = h('input', { inputmode: 'text', placeholder: '例 4:05', 'aria-label': 'チェックする時刻' });
  const manual = h(
    'form',
    {
      class: 'watch-manual',
      hidden: true,
      onsubmit: (e) => {
        e.preventDefault();
        const t = parseTime(timeInput.value);
        if (t === undefined) return void (status.textContent = '時刻は「4:05」のように入力してください。');
        timeInput.value = '';
        void check(t);
      },
    },
    h('a', { href: lib[id].url, target: '_blank', rel: 'noopener noreferrer' }, 'YouTubeで開く'),
    timeInput,
    h('button', { type: 'submit' }, 'この時刻をチェック'),
  );

  const dlg = h(
    'dialog',
    { class: 'watch', 'aria-label': '見ながらチェック' },
    h('div', { class: 'watch-head' }, h('strong', {}, lib[id].title || id), h('button', { onclick: () => dlg.close() }, '✕ 閉じる')),
    h('div', { class: 'watch-main' }, stage, h('div', { class: 'watch-side' }, checkBtn, status, manual, list)),
  );

  async function check(t: number, duration?: number) {
    const cur = video();
    if (!cur || cur.deletedAt) return;
    const next = addCheckpoint(cur, { id: newId(), t, duration, now: Date.now() });
    if (!next) {
      status.textContent = `${formatTime(Math.floor(t))} はチェック済みです。`;
      return;
    }
    lib[id] = next;
    status.textContent = `${formatTime(Math.floor(t))} をチェックしました。` + (getApiKey() ? '' : '「⚙ 設定」でGeminiのAPIキーを登録すると、メモが自動で付きます。');
    checkpointsChanged();
    await persist();
    void runMemoQueue();
  }

  const edit = async (c: Checkpoint) => {
    const memo = prompt(`${formatTime(c.t)} のメモ`, c.memo);
    if (memo === null) return;
    lib[id] = updateCheckpoint(video(), c.id, { memo: memo.trim(), source: 'user', error: undefined }, Date.now());
    checkpointsChanged();
    await persist();
  };
  const remove = async (c: Checkpoint) => {
    if (!confirm(`${formatTime(c.t)} のチェックを削除しますか？`)) return;
    lib[id] = removeCheckpoint(video(), c.id, Date.now());
    checkpointsChanged();
    await persist();
  };
  const retry = async (c: Checkpoint) => {
    lib[id] = updateCheckpoint(video(), c.id, { error: undefined }, Date.now());
    checkpointsChanged();
    await persist();
    void runMemoQueue();
  };

  function refresh() {
    if (!video() || video().deletedAt) return dlg.close();
    const cps = activeCheckpoints(video());
    list.replaceChildren(
      ...cps.map((c) =>
        h(
          'li',
          {},
          ready
            ? h('button', { class: 'cp-time', title: 'この場面へ移動', onclick: () => (player?.seekTo(c.t, true), player?.playVideo()) }, formatTime(c.t))
            : h('a', { class: 'cp-time', href: url(c.t), target: '_blank', rel: 'noopener noreferrer' }, formatTime(c.t)),
          memoView(c),
          h(
            'span',
            { class: 'cp-actions' },
            c.error && getApiKey() ? h('button', { class: 'linklike', onclick: () => void retry(c) }, '再試行') : null,
            h('button', { class: 'linklike', onclick: () => void edit(c) }, '編集'),
            h('button', { class: 'linklike', onclick: () => void remove(c) }, '削除'),
          ),
        ),
      ),
    );
  }

  const failed = (message: string) => {
    if (closed) return;
    ready = false;
    checkBtn.disabled = true;
    status.textContent = `${message} YouTubeで見ながら、時刻を入力してチェックできます。`;
    manual.hidden = false;
    refresh();
  };

  dlg.addEventListener('close', () => {
    closed = true;
    watching = null;
    player?.destroy();
    dlg.remove();
  });
  document.body.append(dlg);
  watching = { refresh, say: (m) => (status.textContent = m) };
  refresh();
  dlg.showModal();
  createPlayer(host, {
    videoId: id,
    start,
    onReady: () => {
      if (closed) return;
      ready = true;
      checkBtn.disabled = false;
      status.textContent = '大事だと思った場面で「チェック」を押してください。';
      refresh();
    },
    onError: failed,
  })
    .then((p) => {
      player = p;
      if (closed) p.destroy();
    })
    .catch((e) => failed(e instanceof Error ? e.message : String(e)));
}

/** 自動メモを1つずつ作る。混雑や無料枠の上限で止まった分は残しておき、次の機会に続ける */
async function runMemoQueue() {
  if (memoRunning || !getApiKey()) return;
  memoRunning = true;
  clearTimeout(memoTimer);
  try {
    for (let next = pendingMemos(lib)[0]; next; next = pendingMemos(lib)[0]) {
      const { videoId, id } = next;
      const c = lib[videoId].checkpoints!.find((x) => x.id === id)!;
      let patch: Partial<Checkpoint>;
      try {
        const model = await ensureModel();
        patch = { memo: await describeMoment(lib[videoId], c, getApiKey(), model), source: 'ai' };
        memoRetryMs = MEMO_RETRY_MS;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const permanent = e instanceof GeminiError && (e.kind === 'video' || e.kind === 'other');
        if (!permanent) {
          // 視聴画面の上には通知が出ないので、画面の中に表示する
          const notice = `チェックは保存済みです。メモはあとで自動で作ります（${msg}）`;
          if (watching) watching.say(notice);
          else toast(notice, 'memo');
          if (!(e instanceof GeminiError && e.kind === 'auth')) {
            memoTimer = setTimeout(() => void runMemoQueue(), memoRetryMs);
            memoRetryMs = Math.min(memoRetryMs * 2, 60 * 60 * 1000);
          }
          return;
        }
        patch = { error: msg };
      }
      // 待っている間に自分でメモを書いたり削除したりしていたら、そちらを優先する
      const cur = lib[videoId]?.checkpoints?.find((x) => x.id === id);
      if (cur && needsMemo(cur)) {
        lib[videoId] = updateCheckpoint(lib[videoId], id, patch, Date.now());
        await persist();
        checkpointsChanged();
      }
    }
  } finally {
    memoRunning = false;
  }
}

/** 前回作れなかったメモの続き。無料枠を使い切って休止中なら、再開時刻まで待つ */
function resumeMemos() {
  if (pausedUntil() <= Date.now()) void runMemoQueue();
}

// ---- AI要約 ----
function autoSummarize(): boolean {
  return localStorage.getItem('auto-summarize') !== 'off';
}

function pendingAi(): Video[] {
  return pendingAiVideos(lib);
}

/** 1日の上限で止まったときに、次に再開してよい時刻 */
function pausedUntil(): number {
  return Number(localStorage.getItem('ai-paused-until') ?? 0);
}

function aiButton() {
  if (aiRun) {
    return h('button', { onclick: () => aiRun?.abort.abort(), title: '要約を中止します' }, `要約中 ${aiRun.done}/${aiRun.total}・中止`);
  }
  if (!getApiKey()) return h('button', { onclick: openSettingsDialog }, 'AI要約を設定');
  const n = pendingAi().length;
  const until = pausedUntil();
  if (n > 0 && until > Date.now()) {
    return h(
      'button',
      { onclick: () => runAiQueue(true), title: '今日の無料枠を使い切ったため休止中です。押すと今すぐ試します。' },
      `AI要約 休止中（${formatResetTime(until)}以降に自動再開・残り ${n}）`,
    );
  }
  return h('button', { onclick: () => runAiQueue(true), disabled: n === 0, title: '未要約の動画を要約します' }, `AI要約（未処理 ${n}）`);
}

function retryErrorsButton() {
  const failed = Object.values(lib).filter((v) => !v.deletedAt && !v.ai && v.aiError);
  if (failed.length === 0 || !getApiKey()) return null;
  return h(
    'button',
    {
      title: '「AI要約できませんでした」の動画を、もう一度まとめて要約します',
      disabled: !!aiRun,
      onclick: async () => {
        const now = Date.now();
        for (const v of failed) lib[v.id] = { ...lib[v.id], aiError: undefined, updatedAt: now };
        await persist();
        void runAiQueue(true);
      },
    },
    `⚠ 要約できなかった ${failed.length} 件を再試行`,
  );
}

/** 以前の版では混雑（503など）も「要約できませんでした」として残していたので、要約待ちに戻す */
function requeueTransientErrors(): number {
  let n = 0;
  const now = Date.now();
  for (const v of Object.values(lib)) {
    if (!v.deletedAt && !v.ai && v.aiError && /（5\d\d|混み合って|Failed to fetch|NetworkError|Load failed/.test(v.aiError)) {
      lib[v.id] = { ...v, aiError: undefined, updatedAt: now };
      n++;
    }
  }
  return n;
}

let resumeTimer: ReturnType<typeof setTimeout> | undefined;
let autoStoppedByUser = false;

/**
 * 自動要約：アプリを開いている間、未要約の動画を少しずつ要約する。
 * 1日の上限で止まったら、太平洋時間0時（日本時間17時ごろ）以降に自動で再開する。
 */
function maybeAutoSummarize() {
  if (aiRun || autoStoppedByUser || !getApiKey() || !autoSummarize()) return;
  if (pendingAi().length === 0) return;
  const until = pausedUntil();
  if (until > Date.now()) {
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(maybeAutoSummarize, Math.min(until - Date.now() + 1000, 2 ** 31 - 1));
    return;
  }
  void runAiQueue(false);
}

async function ensureModel(): Promise<string> {
  const saved = getModel();
  if (saved) return saved;
  const picked = pickModel(await listModels(getApiKey()));
  if (!picked) throw new GeminiError('このAPIキーで使えるGeminiのモデルが見つかりませんでした。', 'auth');
  setModel(picked);
  return picked;
}

async function saveAi(id: string, ai: AiSummary) {
  const cur = lib[id];
  if (!cur) return;
  // AIのタグは自動で付ける（すでに付いているものとは重複させない）
  lib[id] = withAiSummary(cur, ai, Date.now());
  await persist();
}

function existingTags(): string[] {
  return allTags(lib);
}

async function summarizeOne(id: string) {
  if (aiBusy.has(id)) return;
  aiBusy.add(id);
  render();
  try {
    const model = await ensureModel();
    await saveAi(id, await summarizeVideo(id, getApiKey(), model, fetch, existingTags()));
    toast('要約しました。');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof GeminiError && e.kind === 'video') {
      lib[id] = { ...lib[id], aiError: msg, updatedAt: Date.now() };
      await persist();
    }
    toast(msg, 'ai');
  } finally {
    aiBusy.delete(id);
    render();
  }
}

async function runAiQueue(manual: boolean) {
  if (aiRun) return;
  if (manual) {
    autoStoppedByUser = false;
    localStorage.removeItem('ai-paused-until');
  }
  const targets = pendingAi().map((v) => v.id);
  if (targets.length === 0) return;
  let model: string;
  try {
    model = await ensureModel();
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'ai');
    return;
  }
  aiRun = { done: 0, total: targets.length, abort: new AbortController() };
  render();
  const r = await runQueue(targets, {
    summarize: (id) => summarizeVideo(id, getApiKey(), model, fetch, existingTags()),
    onSuccess: (id, ai) => saveAi(id, ai),
    onVideoError: async (id, e) => {
      lib[id] = { ...lib[id], aiError: e.message, updatedAt: Date.now() };
      await persist();
    },
    onProgress: (done) => {
      if (aiRun) aiRun.done = done;
      render();
    },
    signal: aiRun.abort.signal,
  });
  aiRun = null;
  render();
  const head = `要約 ${r.done} 件` + (r.failed ? `、要約できなかった動画 ${r.failed} 件` : '');
  if (r.stoppedBy === 'quota') {
    const until = nextQuotaReset(Date.now());
    localStorage.setItem('ai-paused-until', String(until));
    render();
    toast(`${head}。今日の無料枠を使い切りました。残り ${pendingAi().length} 件は ${formatResetTime(until)} 以降にアプリを開くと自動で続けます。`, 'ai');
    maybeAutoSummarize(); // 開いたままなら再開時刻にタイマーで続ける
  } else if (r.stoppedBy === 'busy' || (r.deferred ?? 0) > 0) {
    // Geminiの混雑。エラーにはせず、少し時間をおいて自動で続ける
    const until = Date.now() + 15 * 60 * 1000;
    localStorage.setItem('ai-paused-until', String(until));
    render();
    toast(`${head}。Geminiが混み合っているため、残りは ${formatResetTime(until)} ごろに自動で再開します。`, 'ai');
    maybeAutoSummarize();
  } else if (r.stoppedBy === 'auth') toast(`${head}。${r.message ?? ''}`, 'ai');
  else if (r.stoppedBy === 'aborted') {
    autoStoppedByUser = true; // 中止したら、この画面を開き直すまで自動では始めない
    toast(`${head}で中止しました。`, 'ai');
  } else {
    if (r.done + r.failed > 0 && (manual || r.done > 1)) toast(`${head}。`, 'ai');
    // 要約している間に増えた動画（新着・追加）があれば続ける
    if (pendingAi().length > 0) maybeAutoSummarize();
  }
}

function openSettingsDialog() {
  const key = h('input', { type: 'password', name: 'key', value: getApiKey(), autocomplete: 'off', placeholder: 'AIza…' });
  const model = h('input', { name: 'model', value: getModel(), placeholder: '空欄なら自動で選びます' });
  const status = h('p', { class: 'error' });
  const auto = h('input', { type: 'checkbox', name: 'auto', checked: autoSummarize() });
  dialog(
    '設定',
    h(
      'div',
      {},
      h('h3', { class: 'dlg-sub' }, 'AI要約（Gemini）'),
      h(
        'ol',
        { class: 'help' },
        h('li', {}, h('a', { href: 'https://aistudio.google.com/apikey', target: '_blank', rel: 'noopener noreferrer' }, 'Google AI Studio のAPIキーのページ'), ' を開き、「APIキーを作成」を押す（無料）'),
        h('li', {}, '表示されたキーをコピーして、下の欄に貼り付ける'),
      ),
      field('GeminiのAPIキー', key, 'キーはこの端末のブラウザにだけ保存され、同期やバックアップには含まれません。他の人に教えないでください。'),
      h('label', { class: 'check' }, auto, ' 動画を追加したら自動でAI要約する'),
      field('使うモデル', model, '無料枠では Flash-Lite 系が1日あたりの回数に余裕があります（目安: 1日500回）。'),
      h(
        'p',
        { class: 'note' },
        '注意: 無料枠で送った内容は、Googleの製品改善に使われたり人が確認したりする場合があります（Gemini API 利用規約）。送るのは公開動画のURLだけです。',
      ),
      h('h3', { class: 'dlg-sub' }, 'お気に入りチャンネル（新着を受け取る）'),
      activeChannels(channels).length === 0
        ? h('p', { class: 'note' }, 'まだありません。「＋ 追加」でYouTuberのURLを入れると登録されます。')
        : h(
            'ul',
            { class: 'channels' },
            ...activeChannels(channels).map((c) =>
              h(
                'li',
                {},
                h('a', { href: `https://www.youtube.com/channel/${c.id}`, target: '_blank', rel: 'noopener noreferrer' }, c.title),
                ' ',
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'linklike',
                    onclick: async (e) => {
                      await removeChannel(c);
                      if (channels[c.id]?.deletedAt) (e.target as HTMLElement).closest('li')?.remove();
                    },
                  },
                  '登録解除',
                ),
              ),
            ),
          ),
      h('h3', { class: 'dlg-sub' }, '動画をBraveで開くために'),
      h(
        'ul',
        { class: 'help' },
        h('li', {}, 'Android：Braveの「設定」→「メディア」にある「YouTubeのリンクをBraveで開く」（英語表示では Open YouTube links in Brave）をオンにしてください。オフのままだと、YouTubeアプリ（広告あり）が開くことがあります。'),
        h('li', {}, 'iPhone：このアプリをBraveで開き、Braveの共有メニューから「ホーム画面に追加」してください。Safariから追加した場合は、Braveの広告ブロックが効かないことがあります。'),
        h('li', {}, 'PC：Braveでこのアプリを開いていれば、動画もBraveで開きます。'),
      ),
      status,
    ),
    async () => {
      localStorage.setItem('auto-summarize', auto.checked ? 'on' : 'off');
      const k = key.value.trim();
      if (!k) {
        setApiKey('');
        setModel('');
        render();
        toast('APIキーを削除しました。');
        return;
      }
      status.textContent = '確認中…';
      try {
        const models = await listModels(k);
        const typed = model.value.trim().replace(/^models\//, '');
        const chosen = typed || pickModel(models);
        if (!chosen) throw new Error('このAPIキーで使えるGeminiのモデルが見つかりませんでした。');
        if (typed && !models.some((m) => m.name === `models/${typed}`)) throw new Error(`モデル「${typed}」は使えません。空欄にすると自動で選びます。`);
        setApiKey(k);
        setModel(chosen);
        render();
        toast(`保存しました（モデル: ${chosen}）。`);
      } catch (e) {
        status.textContent = e instanceof Error ? e.message : String(e);
        return true;
      }
    },
  );
}

// ---- フォルダ ----
const newId = () => crypto.randomUUID().slice(0, 12);

function validFolder(id: string | undefined): boolean {
  return !!id && !!folders[id] && !folders[id].deletedAt;
}

function inFolder(videos: Video[], folder: string | undefined): Video[] {
  if (!folder) return videos;
  if (folder === 'none') return videos.filter((v) => !validFolder(v.folderId));
  const ids = folderAndDescendants(folders, folder);
  return videos.filter((v) => v.folderId && ids.has(v.folderId));
}

function folderSelect(selected?: string) {
  return h(
    'select',
    { name: 'folder' },
    h('option', { value: '' }, '（未分類）'),
    ...folderTree(folders).map(({ folder, depth }) =>
      h('option', { value: folder.id, selected: folder.id === selected }, `${'　'.repeat(depth)}${depth ? '└ ' : ''}${folder.name}`),
    ),
  );
}

function folderBar() {
  const videos = activeVideos(lib);
  const count = (id: string) => inFolder(videos, id).length;
  const go = (id: string | undefined) => () => {
    activeFolder = id;
    activeTag = undefined;
    viewInbox = false;
    render();
  };
  const current = activeFolder && activeFolder !== 'none' ? activeFolder : undefined;
  const crumbs: Folder[] = [];
  for (let f = current ? folders[current] : undefined; f; f = f.parentId ? folders[f.parentId] : undefined) crumbs.unshift(f);
  const children = childFolders(folders, current);
  const fchip = (label: string, active: boolean, onclick: () => void, extra = '') =>
    h('button', { class: `chip folder ${active ? 'active' : ''} ${extra}`, 'aria-pressed': String(active), onclick }, label);
  const unfiled = inFolder(videos, 'none').length;
  return h(
    'nav',
    { class: 'tags folders', 'aria-label': 'フォルダ' },
    fchip(`📁 すべて`, !activeFolder, go(undefined)),
    ...crumbs.map((f) => fchip(`› ${f.name} (${count(f.id)})`, f.id === activeFolder, go(f.id))),
    ...(activeFolder === 'none' ? [] : children.map((f) => fchip(`📂 ${f.name} (${count(f.id)})`, false, go(f.id)))),
    !current && folderTree(folders).length > 0 && unfiled > 0 && fchip(`未分類 (${unfiled})`, activeFolder === 'none', go(activeFolder === 'none' ? undefined : 'none')),
    fchip(folderTree(folders).length ? '⚙ フォルダの管理' : '＋ フォルダを作る', false, openFolderDialog, 'reorder'),
  );
}

function openMoveDialog(ids: string[]) {
  const folder = folderSelect(activeFolder && activeFolder !== 'none' ? activeFolder : undefined);
  dialog(
    `${ids.length} 件をフォルダへ移動`,
    h('div', {}, field('移動先', folder, '「（未分類）」を選ぶと、フォルダから出します。'), h('button', { type: 'button', class: 'linklike', onclick: () => openFolderDialog() }, 'フォルダを作る・管理する')),
    async () => {
      const to = folder.value || undefined;
      const now = Date.now();
      for (const id of ids) if (lib[id]) lib[id] = { ...lib[id], folderId: to, updatedAt: now };
      await persist();
      render();
      toast(`${ids.length} 件を「${to ? folderPath(folders, to) : '未分類'}」に移動しました。`);
    },
    '移動',
  );
}

function openFolderDialog() {
  const box = h('div', { class: 'folder-admin' });
  const touch = async (f: Folder, patch: Partial<Folder>) => {
    folders[f.id] = { ...folders[f.id], ...patch, updatedAt: Date.now() };
    await persist();
    draw();
    render();
  };
  const create = async (parentId?: string) => {
    const name = prompt(parentId ? `「${folders[parentId].name}」の中に作るフォルダの名前` : '新しいフォルダの名前')?.trim();
    if (!name) return;
    const id = newId();
    folders[id] = { id, name, parentId, order: childFolders(folders, parentId).length, updatedAt: Date.now() };
    await persist();
    draw();
    render();
  };
  const swap = async (f: Folder, dir: -1 | 1) => {
    const sibs = childFolders(folders, f.parentId);
    const i = sibs.findIndex((x) => x.id === f.id);
    const other = sibs[i + dir];
    if (!other) return;
    const now = Date.now();
    sibs.forEach((x, k) => (folders[x.id] = { ...folders[x.id], order: k, updatedAt: now }));
    folders[f.id] = { ...folders[f.id], order: i + dir };
    folders[other.id] = { ...folders[other.id], order: i };
    await persist();
    draw();
    render();
  };
  const remove = async (f: Folder) => {
    const ids = folderAndDescendants(folders, f.id);
    const n = activeVideos(lib).filter((v) => v.folderId && ids.has(v.folderId)).length;
    if (!confirm(`フォルダ「${folderPath(folders, f.id)}」を削除しますか？` + (ids.size > 1 ? `中のフォルダ ${ids.size - 1} 個も削除されます。` : '') + (n ? `中の動画 ${n} 件は消えずに「未分類」になります。` : ''))) return;
    const now = Date.now();
    for (const id of ids) folders[id] = { ...folders[id], deletedAt: now, updatedAt: now };
    for (const v of Object.values(lib)) if (v.folderId && ids.has(v.folderId)) lib[v.id] = { ...v, folderId: undefined, updatedAt: now };
    await persist();
    draw();
    render();
  };
  const draw = () => {
    const tree = folderTree(folders);
    box.replaceChildren(
      h('button', { type: 'button', onclick: () => create() }, '＋ 新しいフォルダ'),
      tree.length === 0
        ? h('p', { class: 'note' }, 'まだフォルダはありません。Chromeのブックマークを取り込むと、ブックマークのフォルダがそのまま作られます。')
        : h(
            'ul',
            { class: 'tag-order' },
            ...tree.map(({ folder: f, depth }) =>
              h(
                'li',
                { style: `margin-left:${depth * 18}px` },
                h('span', { class: 'name' }, `📂 ${f.name}`),
                h('button', { type: 'button', title: '名前を変える', onclick: () => { const n = prompt('フォルダの名前', f.name)?.trim(); if (n) void touch(f, { name: n }); } }, '✎'),
                h('button', { type: 'button', title: '中にフォルダを作る', onclick: () => create(f.id) }, '＋'),
                h('button', { type: 'button', title: '上へ', onclick: () => swap(f, -1) }, '▲'),
                h('button', { type: 'button', title: '下へ', onclick: () => swap(f, 1) }, '▼'),
                h('button', { type: 'button', class: 'danger', title: '削除', onclick: () => remove(f) }, '🗑'),
              ),
            ),
          ),
    );
  };
  draw();
  dialog('フォルダの管理', box, async () => {}, '閉じる');
}

// ---- タグのドラッグ＆ドロップ ----
let suppressClickUntil = 0;

/**
 * タグ欄のタグを直接ドラッグして並べ替える。
 * PC: マウスで押したまま動かす。スマホ: 長押し（約0.4秒、軽く振動）してから指を動かす。普通に横へなぞればスクロール。
 */
function enableTagDrag(bar: HTMLElement) {
  let dragging: HTMLElement | null = null;
  let startX = 0;
  let startY = 0;
  let pressTimer: ReturnType<typeof setTimeout> | undefined;
  let scrollTimer: ReturnType<typeof setInterval> | undefined;
  let lastX = 0;
  const tagChips = () => [...bar.querySelectorAll<HTMLElement>('[data-tag]')];

  const begin = (el: HTMLElement) => {
    dragging = el;
    el.classList.add('dragging');
    bar.classList.add('drag-mode');
    navigator.vibrate?.(15);
    // 端に近づいたら自動で横スクロール
    scrollTimer = setInterval(() => {
      const r = bar.getBoundingClientRect();
      if (lastX < r.left + 40) bar.scrollLeft -= 12;
      else if (lastX > r.right - 40) bar.scrollLeft += 12;
      else return;
      moveTo(lastX);
    }, 16);
  };
  const moveTo = (x: number) => {
    lastX = x;
    if (!dragging) return;
    const others = tagChips().filter((c) => c !== dragging);
    const before = others.find((c) => {
      const r = c.getBoundingClientRect();
      return x < r.left + r.width / 2;
    });
    if (before) {
      if (dragging.nextElementSibling !== before) bar.insertBefore(dragging, before);
    } else {
      const last = others[others.length - 1];
      if (last && last.nextElementSibling !== dragging) last.after(dragging);
    }
  };
  const finish = async () => {
    clearTimeout(pressTimer);
    clearInterval(scrollTimer);
    if (!dragging) return;
    dragging.classList.remove('dragging');
    bar.classList.remove('drag-mode');
    dragging = null;
    suppressClickUntil = Date.now() + 400;
    const order = tagChips().map((c) => c.dataset.tag!);
    // 絞り込み中で見えていないタグの順番も保つ
    const rest = prefs.tagOrder.filter((t) => !order.includes(t));
    prefs = { ...prefs, tagOrder: [...order, ...rest], updatedAt: Date.now() };
    await persist();
    render();
  };

  // マウス
  bar.addEventListener('mousedown', (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-tag]');
    if (!el || e.button !== 0) return;
    startX = e.clientX;
    startY = e.clientY;
    const onMove = (m: MouseEvent) => {
      if (!dragging && Math.hypot(m.clientX - startX, m.clientY - startY) > 6) begin(el);
      if (dragging) {
        m.preventDefault();
        moveTo(m.clientX);
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      void finish();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  // タッチ（長押しで開始）
  bar.addEventListener(
    'touchstart',
    (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-tag]');
      if (!el || e.touches.length !== 1) return;
      startX = lastX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      pressTimer = setTimeout(() => begin(el), 400);
    },
    { passive: true },
  );
  bar.addEventListener(
    'touchmove',
    (e) => {
      const t = e.touches[0];
      if (dragging) {
        e.preventDefault(); // ドラッグ中は画面をスクロールさせない
        moveTo(t.clientX);
      } else if (Math.hypot(t.clientX - startX, t.clientY - startY) > 8) clearTimeout(pressTimer);
    },
    { passive: false },
  );
  bar.addEventListener('touchend', () => void finish());
  bar.addEventListener('touchcancel', () => void finish());
  // 長押しで出る文字選択やメニューを出さない
  bar.addEventListener('contextmenu', (e) => {
    if ((e.target as HTMLElement).closest('[data-tag]')) e.preventDefault();
  });
}

// ---- タグの並び替え ----
function openTagOrderDialog(current: [string, number][]) {
  let order = current.map(([t]) => t);
  const counts = new Map(current);
  const list = h('ol', { class: 'tag-order' });
  let dragFrom = -1;
  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length || from === to) return;
    const [t] = order.splice(from, 1);
    order.splice(to, 0, t);
    draw();
    (list.children[to] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' });
  };
  const draw = () =>
    list.replaceChildren(
      ...order.map((t, i) => {
        const li = h(
          'li',
          {
            draggable: 'true',
            ondragstart: () => (dragFrom = i),
            ondragover: (e) => e.preventDefault(),
            ondrop: (e) => {
              e.preventDefault();
              move(dragFrom, i);
            },
          },
          h('span', { class: 'grip', 'aria-hidden': 'true' }, '⋮⋮'),
          h('span', { class: 'name' }, `${t}`, h('small', {}, ` (${counts.get(t) ?? 0})`)),
          h('button', { type: 'button', title: '一番上へ', onclick: () => move(i, 0), disabled: i === 0 }, '⤒'),
          h('button', { type: 'button', title: '上へ', onclick: () => move(i, i - 1), disabled: i === 0 }, '▲'),
          h('button', { type: 'button', title: '下へ', onclick: () => move(i, i + 1), disabled: i === order.length - 1 }, '▼'),
        );
        return li;
      }),
    );
  draw();
  dialog(
    'タグの並び替え',
    h(
      'div',
      {},
      h('p', { class: 'note' }, 'PCはドラッグ、スマホは ⤒ ▲ ▼ で並べ替えます。新しく増えたタグは、本数の多い順で後ろに並びます。並び順は同期でほかの端末にも反映されます。'),
      h(
        'button',
        {
          type: 'button',
          class: 'linklike',
          onclick: () => {
            order = [...current].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja')).map(([t]) => t);
            draw();
          },
        },
        '本数の多い順に戻す',
      ),
      list,
    ),
    async () => {
      prefs = { ...prefs, tagOrder: order, updatedAt: Date.now() };
      await persist();
      render();
      toast('タグの並び順を保存しました。');
    },
  );
}

// ---- ダイアログ ----
function dialog(title: string, body: Node, onSubmit: (form: HTMLFormElement) => Promise<boolean | void>, submitLabel = '保存') {
  const dlg = h('dialog', { class: 'dlg' });
  const form = h(
    'form',
    { method: 'dialog' },
    h('h2', {}, title),
    body,
    h(
      'div',
      { class: 'dlg-actions' },
      h('button', { type: 'button', onclick: () => dlg.close() }, 'キャンセル'),
      h('button', { type: 'submit', class: 'primary' }, submitLabel),
    ),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const keepOpen = await onSubmit(form);
    if (keepOpen !== true) dlg.close();
  });
  dlg.append(form);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

function field(label: string, input: HTMLElement, hint?: string) {
  return h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', {}, hint) : null);
}

function openAddDialog() {
  const url = h('input', { name: 'url', placeholder: 'https://www.youtube.com/watch?v=…', autofocus: true });
  const channelUrl = h('input', { name: 'channel', placeholder: 'https://www.youtube.com/@…' });
  const tags = h('input', { name: 'tags', placeholder: '例: 料理, 和食' });
  const memo = h('textarea', { name: 'memo', rows: '3' });
  const folder = folderSelect(activeFolder && activeFolder !== 'none' ? activeFolder : undefined);
  const error = h('p', { class: 'error' });
  dialog(
    '動画を追加',
    h(
      'div',
      {},
      h('h3', { class: 'dlg-sub' }, '動画を1本追加'),
      field('YouTube動画のURL', url),
      folderTree(folders).length > 0 && field('フォルダ', folder),
      field('タグ', tags, 'カンマかスペースで区切ります'),
      field('メモ', memo),
      h('h3', { class: 'dlg-sub' }, 'YouTuberの動画をまとめて追加'),
      field(
        'YouTuber（チャンネル）のURL',
        channelUrl,
        '過去の動画とショートを全部取り込み、チャンネル名をタグにします。以後は「同期」のたびに新しい投稿が「📥 新着」に届きます。',
      ),
      error,
    ),
    async () => {
      if (!url.value.trim() && !channelUrl.value.trim()) {
        error.textContent = '動画のURLか、YouTuberのURLを入力してください。';
        return true;
      }
      if (channelUrl.value.trim()) {
        const ref = parseChannelInput(channelUrl.value);
        if (!ref) {
          error.textContent = 'YouTuberのURLとして読み取れませんでした（例: https://www.youtube.com/@mikimikiweb）。';
          return true;
        }
        if (!YOUTUBE_API_KEY) {
          error.textContent = 'この版のアプリではYouTuberの取り込みが設定されていません。';
          return true;
        }
        void importChannel(ref);
        if (!url.value.trim()) return;
      }
      return addVideoFromDialog();
    },
    '追加',
  );

  async function addVideoFromDialog(): Promise<boolean | void> {
      const id = extractVideoId(url.value);
      if (!id) {
        error.textContent = 'YouTube動画のURLとして読み取れませんでした。';
        return true;
      }
      const existing = lib[id];
      if (existing?.inbox && !existing.deletedAt) {
        await decideInbox([id], true);
        toast('「新着」にあった動画を一覧に残しました。');
        return;
      }
      if (existing && !existing.deletedAt) {
        error.textContent = `この動画は登録済みです：${existing.title || id}`;
        return true;
      }
      const now = Date.now();
      const v = newVideo(id, now, { tags: parseTagInput(tags.value), memo: memo.value.trim(), folderId: folder.value || undefined });
      lib[id] = v;
      await persist();
      render();
      // タイトルとチャンネル名を取得
      const r = await lookupVideo(id);
      lib[id] = { ...lib[id], status: r.status, checkedAt: Date.now(), title: r.title ?? lib[id].title, channel: r.channel ?? lib[id].channel };
      await persist();
      render();
      toast(r.status === 'dead' ? '追加しましたが、この動画は見られない可能性があります。' : '追加しました。');
      void classifyPending();
      // APIキーが登録済みなら、追加した動画をそのまま要約する（設定で止められる）
      if (r.status !== 'dead' && getApiKey() && autoSummarize()) {
        // まとめて要約している最中なら、その続きで要約される
        if (aiRun) return;
        if (pausedUntil() > Date.now()) toast(`今日のAI要約の無料枠を使い切っているため、${formatResetTime(pausedUntil())} 以降に自動で要約します。`, 'ai');
        else void summarizeOne(id);
      }
  }
}

// ---- お気に入りチャンネル ----
async function importChannel(ref: Parameters<typeof resolveChannel>[0]) {
  if (channelBusy) {
    toast('別のチャンネルを取り込み中です。終わってからもう一度お試しください。', 'channel');
    return;
  }
  channelBusy = true;
  toast('チャンネルを調べています…', 'channel');
  try {
    const info = await resolveChannel(ref);
    const items = await listUploads(info.uploads, { onPage: (n) => toast(`「${info.title}」の動画を取得中… ${n} 本`, 'channel') });
    const now = Date.now();
    const prev = channels[info.id];
    channels[info.id] = { ...info, addedAt: prev && !prev.deletedAt ? prev.addedAt : now, updatedAt: now };
    const r = importUploads(lib, items, { now, channelId: info.id, tag: info.title, inbox: false });
    await persist();
    render();
    toast(
      `「${info.title}」の動画 ${r.added} 本を取り込みました` +
        (r.skipped ? `（登録済み・以前に削除した ${r.skipped} 本は除外）` : '') +
        '。新しい投稿は「同期」のたびに「📥 新着」に届きます。' +
        (getApiKey() && autoSummarize() && r.added > 0 ? 'AI要約は新しい順に自動で進めます（無料枠の範囲で1日あたり数百本まで）。' : ''),
      'channel',
    );
    maybeAutoSummarize();
    void classifyPending();
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'channel');
  } finally {
    channelBusy = false;
  }
}

/** お気に入りチャンネルの新しい投稿を「新着」箱に入れる。戻り値は届いた本数。 */
async function fetchNewUploads(): Promise<number> {
  if (!YOUTUBE_API_KEY) return 0;
  let added = 0;
  for (const c of activeChannels(channels)) {
    const items = await listUploads(c.uploads, { stopAtKnown: (id) => !!lib[id], maxPages: 4 });
    added += importUploads(lib, items, { now: Date.now(), channelId: c.id, tag: c.title, inbox: true }).added;
  }
  return added;
}

async function removeChannel(c: Channel) {
  if (!confirm(`「${c.title}」の新着を受け取らないようにしますか？取り込み済みの動画は残ります。`)) return;
  channels[c.id] = { ...c, deletedAt: Date.now(), updatedAt: Date.now() };
  await persist();
  render();
}

function openEditDialog(v: Video) {
  const title = h('input', { name: 'title', value: v.title });
  const tags = h('input', { name: 'tags', value: v.tags.join(', ') });
  const memo = h('textarea', { name: 'memo', rows: '5' }, v.memo);
  const folder = folderSelect(v.folderId);
  dialog('動画を編集', h('div', {}, field('タイトル', title), field('フォルダ', folder), field('タグ', tags, 'カンマかスペースで区切ります'), field('メモ', memo)), async () => {
    const newTitle = title.value.trim();
    lib[v.id] = {
      ...lib[v.id],
      customTitle: lib[v.id].customTitle || newTitle !== v.title || undefined,
      title: newTitle,
      folderId: folder.value || undefined,
      tags: parseTagInput(tags.value),
      memo: memo.value.trim(),
      updatedAt: Date.now(),
    };
    await persist();
    render();
  });
}

function openImportDialog() {
  const file = h('input', { type: 'file', name: 'file', accept: '.html,.htm,text/html', required: true });
  const help = h(
    'ol',
    { class: 'help' },
    h('li', {}, 'Chromeで「ブックマーク マネージャ」を開く（Ctrl+Shift+O、Macは ⌘+Option+B）'),
    h('li', {}, '右上の「︙」→「ブックマークをエクスポート」でHTMLファイルを保存'),
    h('li', {}, 'そのファイルをここで選ぶ'),
  );
  dialog(
    'Chromeのブックマークを取り込む',
    h('div', {}, help, field('ブックマークのHTMLファイル', file, 'YouTube動画のリンクだけを取り込みます。ブックマークのフォルダは、アプリのフォルダとタグの両方になります。登録済みの動画は上書きせず、フォルダ未設定ならフォルダに入れます。')),
    async () => {
      const f = file.files?.[0];
      if (!f) return true;
      const parsed = parseChromeBookmarks(await f.text());
      const r = importBookmarks(lib, parsed.videos, Date.now(), undefined, { fs: folders, newId });
      await persist();
      render();
      toast(`新規 ${r.added} 件、登録済み ${r.merged} 件、ファイル内の重複 ${r.duplicatesInFile} 件。YouTube以外のリンク ${parsed.skipped} 件は除外しました。`);
      if (r.added > 0) void runLinkCheck({ onlyUnchecked: true }).then(classifyPending);
    },
    '取り込む',
  );
}

async function removeVideo(v: Video) {
  if (!confirm(`「${v.title || v.id}」を削除しますか？`)) return;
  lib[v.id] = tombstone(lib[v.id], Date.now());
  await persist();
  render();
}

// ---- リンク切れ確認とYouTube情報の更新 ----
/** 1本の動画のタイトル等を取得する。YouTube Data APIが使えればそれを、使えなければoEmbedを使う。 */
async function lookupVideo(id: string): Promise<{ status: Video['status']; title?: string; channel?: string }> {
  if (YOUTUBE_API_KEY) {
    try {
      const [info] = await fetchVideoInfo([id]);
      return { status: info.available ? 'ok' : 'dead', title: info.title, channel: info.channelTitle };
    } catch {
      // 上限超過などのときは下の方法で
    }
  }
  return checkVideo(id);
}

function applyInfo(info: VideoInfo, now: number) {
  const cur = lib[info.id];
  if (!cur || cur.deletedAt) return;
  lib[info.id] = {
    ...cur,
    status: info.available ? 'ok' : 'dead',
    checkedAt: now,
    title: info.title && !cur.customTitle ? info.title : cur.title,
    channel: info.channelTitle ?? cur.channel,
    publishedAt: info.publishedAt ?? cur.publishedAt,
  };
}

/**
 * YouTubeの規約（保存した情報は30日以内に取得し直す）に合わせ、古くなった情報を自動で更新する。
 * 50本で1ユニットなので、数千本でも1日の無料枠（1万ユニット）のごく一部で済む。
 */
async function refreshStale() {
  if (!YOUTUBE_API_KEY || checking) return;
  const limit = Date.now() - REFRESH_AFTER_MS;
  const ids = Object.values(lib)
    .filter((v) => !v.deletedAt && (v.checkedAt ?? 0) < limit && v.status !== 'unchecked')
    .map((v) => v.id);
  if (ids.length === 0) return;
  try {
    const infos = await fetchVideoInfo(ids);
    const now = Date.now();
    const deadBefore = infos.filter((i) => lib[i.id]?.status === 'dead').length;
    for (const info of infos) applyInfo(info, now);
    await persist();
    render();
    const deadNow = infos.filter((i) => !i.available).length;
    if (deadNow > deadBefore) toast(`動画情報を更新しました。新たに見られなくなった動画が ${deadNow - deadBefore} 件あります。`, 'refresh');
  } catch {
    // 次に開いたときにもう一度試す
  }
}

let classifying = false;

/** まだ判定していない動画に「Short」か「動画」のタグを付ける（YouTube Data APIを使い、Geminiの枠は使わない） */
async function classifyPending() {
  if (!YOUTUBE_API_KEY || classifying) return;
  const targets = Object.values(lib).filter((v) => !v.deletedAt && !v.format && v.status !== 'dead');
  if (targets.length === 0) return;
  classifying = true;
  const big = targets.length > 20;
  if (big) toast(`ショートと通常の動画を見分けています… ${targets.length} 本`, 'format');
  try {
    const result = await classifyFormats(
      targets.map((v) => ({ id: v.id, channelId: v.channelId, publishedAt: v.publishedAt })),
      { onProgress: (done, total) => big && toast(`ショートと通常の動画を見分けています… ${done} / ${total}`, 'format') },
    );
    const now = Date.now();
    let shorts = 0;
    for (const [id, format] of result) {
      if (!lib[id] || lib[id].deletedAt) continue;
      lib[id] = withFormat(lib[id], format, now);
      if (format === 'short') shorts++;
    }
    await persist();
    render();
    if (big) toast(`見分けました：ショート ${shorts} 本、通常の動画 ${result.size - shorts} 本。`, 'format');
  } catch (e) {
    if (big) toast(`ショートの判定に失敗しました：${e instanceof Error ? e.message : String(e)}`, 'format');
  } finally {
    classifying = false;
  }
}

async function runLinkCheck(opts: { onlyUnchecked?: boolean } | Event = {}) {
  if (checking) return;
  const onlyUnchecked = !(opts instanceof Event) && opts.onlyUnchecked;
  const targets = Object.values(lib).filter((v) => !v.deletedAt && (!onlyUnchecked || v.status === 'unchecked'));
  if (targets.length === 0) return;
  checking = true;
  render();
  let dead = 0;
  let unknown = 0;
  try {
    let viaApi = false;
    if (YOUTUBE_API_KEY) {
      try {
        toast(`リンク確認中… ${targets.length} 件`, 'linkcheck');
        const infos = await fetchVideoInfo(targets.map((v) => v.id));
        const now = Date.now();
        for (const info of infos) {
          applyInfo(info, now);
          if (!info.available) dead++;
        }
        viaApi = true;
      } catch {
        // 上限超過などのときは下の方法で確認する
      }
    }
    if (!viaApi) {
      let done = 0;
      await checkMany(
        targets.map((v) => v.id),
        (id, r) => {
          done++;
          if (r.status === 'dead') dead++;
          if (r.status === 'unknown') unknown++;
          const cur = lib[id];
          lib[id] = {
            ...cur,
            status: r.status,
            checkedAt: Date.now(),
            title: r.title && !cur.title ? r.title : cur.title,
            channel: r.channel ?? cur.channel,
          };
          if (done % 20 === 0) toast(`リンク確認中… ${done} / ${targets.length}`, 'linkcheck');
        },
      );
    }
  } finally {
    checking = false;
    await persist();
    render();
  }
  toast(
    `確認が終わりました（${targets.length} 件中、リンク切れ ${dead} 件` +
      (unknown > 0 ? `、通信エラーで確認できなかったもの ${unknown} 件）。` : '）。'),
    'linkcheck',
  );
}

// ---- Googleログインと同期 ----
function lastSyncLabel(): string {
  const t = Number(localStorage.getItem('last-sync') ?? 0);
  if (!t) return 'まだ同期していません';
  const d = new Date(t);
  return `最終同期 ${d.toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' })} ${d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`;
}

function syncArea() {
  const email = rememberedEmail();
  return h(
    'div',
    { class: 'sync' },
    h(
      'button',
      { class: 'sync-btn', onclick: runSync, disabled: syncing || !isConfigured(), title: isConfigured() ? 'Googleドライブとデータを同期します' : 'Googleログインの設定がまだです' },
      syncing ? '同期中…' : email ? '⟳ 同期' : 'Googleでログインして同期',
    ),
    h(
      'span',
      { class: 'sync-info' },
      email ? `${email}・${lastSyncLabel()}` : '',
      email ? h('button', { class: 'linklike', onclick: logout }, 'ログアウト') : null,
    ),
  );
}

async function runSync() {
  if (syncing) return;
  syncing = true;
  render();
  try {
    const before = activeVideos(lib).length;
    const deps = { getToken: () => getAccessToken(true), onAuthError: forgetToken };
    let result = await syncLibrary(lib, deps, channels, prefs, folders);
    // 同期中にこの端末で編集された分を失わないよう、最新の状態ともう一度まとめてから保存する
    lib = mergeLibraries(lib, result.library).merged;
    channels = mergeChannels(channels, result.channels);
    prefs = mergePrefs(prefs, result.prefs) ?? prefs;
    folders = mergeChannels(folders, result.folders);
    await persist();
    // お気に入りチャンネルの新着を確認し、届いたらもう一度ドライブに保存する
    let arrived = 0;
    try {
      arrived = await fetchNewUploads();
    } catch (e) {
      toast(`新着の確認に失敗しました：${e instanceof Error ? e.message : String(e)}`, 'newuploads');
    }
    if (arrived > 0) {
      await persist();
      result = await syncLibrary(lib, deps, channels, prefs, folders);
      lib = mergeLibraries(lib, result.library).merged;
      await persist();
      toast(`📥 お気に入りチャンネルの新着が ${arrived} 本届きました。`, 'newuploads');
    }
    localStorage.setItem('last-sync', String(Date.now()));
    const after = activeVideos(lib).length;
    const diff = after - before;
    toast(
      `同期しました。` +
        (result.stats.fromRemote > 0 ? `ドライブから ${result.stats.fromRemote} 件を反映` : 'ドライブからの変更はありません') +
        (diff !== 0 ? `（一覧は ${before} → ${after} 件）` : '') +
        (result.uploaded ? '。この端末の内容もドライブに保存しました。' : '。'),
      'sync',
    );
  } catch (e) {
    toast(e instanceof Error ? e.message : '同期に失敗しました。', 'sync');
  } finally {
    syncing = false;
    render();
  }
  maybeAutoSummarize();
  void refreshStale().then(classifyPending);
}

function logout() {
  if (!confirm('Googleからログアウトしますか？この端末のデータは消えません。')) return;
  signOut();
  render();
}

// ---- バックアップ ----
function exportBackup() {
  const blob = new Blob([JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), library: lib, channels, folders, prefs }, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `youtube-favorites-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---- 利用規約とプライバシーポリシーへの同意（YouTube API サービスの規約で必要） ----
const CONSENT_VERSION = '2026-12-12';

function ensureConsent(): Promise<void> {
  if (localStorage.getItem('consent') === CONSENT_VERSION) return Promise.resolve();
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dlg consent' });
    const agree = h('input', { type: 'checkbox' });
    const ok = h('button', { class: 'primary', disabled: true }, '同意して使う');
    agree.addEventListener('change', () => (ok.disabled = !agree.checked));
    ok.addEventListener('click', () => {
      localStorage.setItem('consent', CONSENT_VERSION);
      dlg.close();
      resolve();
    });
    // Escキーで閉じられないようにする
    dlg.addEventListener('cancel', (e) => e.preventDefault());
    dlg.append(
      h('h2', {}, 'ご利用の前に'),
      h(
        'ul',
        { class: 'help' },
        h('li', {}, '本アプリは YouTube API サービスを使っています。使うことで ', h('a', { href: 'https://www.youtube.com/t/terms', target: '_blank', rel: 'noopener noreferrer' }, 'YouTube 利用規約'), ' に同意したことになります。'),
        h('li', {}, 'データはあなたの端末と、あなた自身のGoogleドライブ（アプリ専用フォルダ）にだけ保存します。運営者はデータを受け取りません（', h('a', { href: 'https://policies.google.com/privacy', target: '_blank', rel: 'noopener noreferrer' }, 'Google プライバシーポリシー'), '）。'),
        h('li', {}, 'AI要約を使うと、動画のURLがあなたのAPIキーでGoogleのGeminiに送られます。'),
      ),
      h('p', {}, h('a', { href: './privacy.html', target: '_blank', rel: 'noopener' }, '利用規約とプライバシーポリシーの全文を読む')),
      h('label', { class: 'check' }, agree, ' 利用規約とプライバシーポリシーに同意します'),
      h('div', { class: 'dlg-actions' }, ok),
    );
    document.body.append(dlg);
    dlg.showModal();
  });
}

function footer() {
  return h(
    'footer',
    { class: 'foot' },
    h('a', { href: './privacy.html', target: '_blank', rel: 'noopener' }, '利用規約とプライバシーポリシー'),
    ' ・ YouTube API サービスを利用しています',
  );
}

// ---- 起動 ----
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
lib = await loadLibrary();
channels = await loadChannels();
prefs = await loadPrefs();
folders = await loadFolders();
if (stripTombstones(lib) + requeueTransientErrors() + cleanupAiTags(lib, refineTags, Date.now()) > 0) await persist();
await ensureConsent();
render();
resumeMemos();
maybeAutoSummarize();
void refreshStale().then(classifyPending);
// スマホでアプリに戻ってきたとき（再開時刻を過ぎていれば）続きを始める
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  resumeMemos();
  maybeAutoSummarize();
});
