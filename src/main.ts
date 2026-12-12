import './style.css';
import { parseChromeBookmarks } from './lib/bookmarks';
import { loadLibrary, saveLibrary } from './lib/db';
import { checkMany, checkVideo } from './lib/linkcheck';
import { activeVideos, importBookmarks, newVideo, parseTagInput, type Library, type Video } from './lib/library';
import { searchVideos, tagCounts } from './lib/search';
import { extractVideoId, thumbnailUrl } from './lib/youtube';
import { forgetToken, getAccessToken, isConfigured, rememberedEmail, signOut } from './lib/auth';
import { syncLibrary } from './lib/sync';
import { mergeLibraries } from './lib/merge';

// ---- 状態 ----
let lib: Library = {};
let query = '';
let activeTag: string | undefined;
let onlyDead = false;
let checking = false;
let syncing = false;

// ---- DOM作成の小さな補助（innerHTMLを使わず、タイトル等に含まれる記号で壊れないようにする） ----
type Attrs = Record<string, string | boolean | ((e: Event) => void) | undefined>;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | string | null | false)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== false) el.append(c);
  return el;
}

const app = document.querySelector<HTMLDivElement>('#app')!;

async function persist() {
  await saveLibrary(lib);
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
  const all = activeVideos(lib);
  const dead = all.filter((v) => v.status === 'dead').length;
  let shown = searchVideos(all, query, activeTag);
  if (onlyDead) shown = shown.filter((v) => v.status === 'dead');

  const searchInput = h('input', {
    type: 'search',
    class: 'search',
    placeholder: 'タイトル・タグ・メモ・チャンネル名で検索（スペースでAND、-語で除外）',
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
    syncArea(),
    searchInput,
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'primary', onclick: openAddDialog }, '＋ 追加'),
      h('button', { onclick: openImportDialog }, 'ブックマーク取り込み'),
      h('button', { onclick: runLinkCheck, disabled: checking }, checking ? '確認中…' : 'リンク切れ確認'),
      h('button', { onclick: exportBackup, title: '全データをJSONファイルで保存' }, 'バックアップ'),
    ),
  );

  const tags = tagCounts(all);
  const tagBar = h(
    'nav',
    { class: 'tags', 'aria-label': 'タグ' },
    chip(`すべて (${all.length})`, !activeTag && !onlyDead, () => {
      activeTag = undefined;
      onlyDead = false;
    }),
    dead > 0 && chip(`⚠ リンク切れ (${dead})`, onlyDead, () => (onlyDead = !onlyDead), 'dead'),
    ...tags.map(([t, n]) => chip(`${t} (${n})`, activeTag === t, () => (activeTag = activeTag === t ? undefined : t))),
  );

  const list = h('main', { id: 'list' });
  app.replaceChildren(header, tagBar, list);
  renderList(shown);

  function renderList(precomputed?: Video[]) {
    let items = precomputed ?? searchVideos(all, query, activeTag);
    if (!precomputed && onlyDead) items = items.filter((v) => v.status === 'dead');
    const count = h('p', { class: 'count' }, `${items.length} 件`);
    if (all.length === 0) {
      list.replaceChildren(emptyState());
      return;
    }
    list.replaceChildren(count, h('div', { class: 'grid' }, ...items.map(card)));
  }
}

function chip(label: string, active: boolean, onClick: () => void, extra = '') {
  return h(
    'button',
    {
      class: `chip ${active ? 'active' : ''} ${extra}`,
      'aria-pressed': String(active),
      onclick: () => {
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
    h('p', {}, '「＋ 追加」でURLを登録するか、「ブックマーク取り込み」でChromeのブックマークをまとめて読み込めます。'),
  );
}

function card(v: Video) {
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
      v.memo && h('p', { class: 'memo' }, v.memo),
      h(
        'div',
        { class: 'card-actions' },
        h('button', { onclick: () => openEditDialog(v) }, '編集'),
        h('button', { class: 'danger', onclick: () => removeVideo(v) }, '削除'),
      ),
    ),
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
  const url = h('input', { name: 'url', required: true, placeholder: 'https://www.youtube.com/watch?v=…', autofocus: true });
  const tags = h('input', { name: 'tags', placeholder: '例: 料理, 和食' });
  const memo = h('textarea', { name: 'memo', rows: '3' });
  const error = h('p', { class: 'error' });
  dialog(
    '動画を追加',
    h('div', {}, field('YouTubeのURL', url), field('タグ', tags, 'カンマかスペースで区切ります'), field('メモ', memo), error),
    async () => {
      const id = extractVideoId(url.value);
      if (!id) {
        error.textContent = 'YouTube動画のURLとして読み取れませんでした。';
        return true;
      }
      const existing = lib[id];
      if (existing && !existing.deletedAt) {
        error.textContent = `この動画は登録済みです：${existing.title || id}`;
        return true;
      }
      const now = Date.now();
      const v = newVideo(id, now, { tags: parseTagInput(tags.value), memo: memo.value.trim() });
      lib[id] = v;
      await persist();
      render();
      // タイトルとチャンネル名を取得
      const r = await checkVideo(id);
      lib[id] = { ...lib[id], status: r.status, checkedAt: Date.now(), title: r.title ?? lib[id].title, channel: r.channel ?? lib[id].channel };
      await persist();
      render();
      toast(r.status === 'dead' ? '追加しましたが、この動画は見られない可能性があります。' : '追加しました。');
    },
    '追加',
  );
}

function openEditDialog(v: Video) {
  const title = h('input', { name: 'title', value: v.title });
  const tags = h('input', { name: 'tags', value: v.tags.join(', ') });
  const memo = h('textarea', { name: 'memo', rows: '5' }, v.memo);
  dialog('動画を編集', h('div', {}, field('タイトル', title), field('タグ', tags, 'カンマかスペースで区切ります'), field('メモ', memo)), async () => {
    lib[v.id] = { ...lib[v.id], title: title.value.trim(), tags: parseTagInput(tags.value), memo: memo.value.trim(), updatedAt: Date.now() };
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
    h('div', {}, help, field('ブックマークのHTMLファイル', file, 'YouTube動画のリンクだけを取り込み、フォルダ名はタグになります。登録済みの動画は上書きしません。')),
    async () => {
      const f = file.files?.[0];
      if (!f) return true;
      const parsed = parseChromeBookmarks(await f.text());
      const r = importBookmarks(lib, parsed.videos, Date.now());
      await persist();
      render();
      toast(`新規 ${r.added} 件、登録済み ${r.merged} 件、ファイル内の重複 ${r.duplicatesInFile} 件。YouTube以外のリンク ${parsed.skipped} 件は除外しました。`);
      if (r.added > 0) void runLinkCheck({ onlyUnchecked: true });
    },
    '取り込む',
  );
}

async function removeVideo(v: Video) {
  if (!confirm(`「${v.title || v.id}」を削除しますか？`)) return;
  lib[v.id] = { ...lib[v.id], deletedAt: Date.now(), updatedAt: Date.now() };
  await persist();
  render();
}

// ---- リンク切れ確認 ----
async function runLinkCheck(opts: { onlyUnchecked?: boolean } | Event = {}) {
  if (checking) return;
  const onlyUnchecked = !(opts instanceof Event) && opts.onlyUnchecked;
  const targets = activeVideos(lib).filter((v) => !onlyUnchecked || v.status === 'unchecked');
  if (targets.length === 0) return;
  checking = true;
  render();
  let done = 0;
  let dead = 0;
  let unknown = 0;
  try {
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
          // タイトルが空、またはブックマーク由来の場合はYouTube上の正式なタイトルに更新
          title: r.title && !cur.title ? r.title : cur.title,
          channel: r.channel ?? cur.channel,
        };
        if (done % 20 === 0) toast(`リンク確認中… ${done} / ${targets.length}`, 'linkcheck');
      },
    );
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
    const result = await syncLibrary(lib, { getToken: () => getAccessToken(true), onAuthError: forgetToken });
    // 同期中にこの端末で編集された分を失わないよう、最新の状態ともう一度まとめてから保存する
    lib = mergeLibraries(lib, result.library).merged;
    await persist();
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
}

function logout() {
  if (!confirm('Googleからログアウトしますか？この端末のデータは消えません。')) return;
  signOut();
  render();
}

// ---- バックアップ ----
function exportBackup() {
  const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), library: lib }, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `youtube-favorites-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---- 起動 ----
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
lib = await loadLibrary();
render();
