import { describe, it, expect } from 'vitest';
import { importBookmarks, cleanTitle, parseTagInput, newVideo, activeVideos, type Library } from '../src/lib/library';

const entry = (videoId: string, folders: string[], title = 't') => ({ videoId, url: '', title, folders });

describe('importBookmarks', () => {
  it('新規追加し、フォルダ名をタグにする（既定フォルダ名は除く）', () => {
    const lib: Library = {};
    const r = importBookmarks(lib, [entry('aaaaaaaaaaa', ['ブックマーク バー', 'YouTube', '料理'], 'カレー - YouTube')], 1);
    expect(r).toEqual({ added: 1, merged: 0, duplicatesInFile: 0 });
    expect(lib.aaaaaaaaaaa.tags).toEqual(['YouTube', '料理']);
    expect(lib.aaaaaaaaaaa.title).toBe('カレー');
  });

  it('既存の動画は上書きせずタグだけ足す', () => {
    const lib: Library = { aaaaaaaaaaa: newVideo('aaaaaaaaaaa', 1, { title: '自分で付けた題', tags: ['お気に入り'], memo: 'メモ' }) };
    const r = importBookmarks(lib, [entry('aaaaaaaaaaa', ['料理'], '別の題')], 2);
    expect(r).toEqual({ added: 0, merged: 1, duplicatesInFile: 0 });
    expect(lib.aaaaaaaaaaa).toMatchObject({ title: '自分で付けた題', tags: ['お気に入り', '料理'], memo: 'メモ', updatedAt: 2 });
  });

  it('ファイル内の重複は1件にまとめ、タグは合わせる', () => {
    const lib: Library = {};
    const r = importBookmarks(lib, [entry('aaaaaaaaaaa', ['料理']), entry('aaaaaaaaaaa', ['和食'])], 1);
    expect(r).toEqual({ added: 1, merged: 0, duplicatesInFile: 1 });
    expect(lib.aaaaaaaaaaa.tags).toEqual(['料理', '和食']);
  });

  it('削除済みの動画は復活する', () => {
    const lib: Library = { aaaaaaaaaaa: newVideo('aaaaaaaaaaa', 1, { deletedAt: 5 }) };
    importBookmarks(lib, [entry('aaaaaaaaaaa', [])], 9);
    expect(activeVideos(lib)).toHaveLength(1);
  });
});

describe('補助関数', () => {
  it('cleanTitle', () => {
    expect(cleanTitle('(12) すごい動画 - YouTube')).toBe('すごい動画');
  });
  it('parseTagInput は区切り文字と重複、全角を吸収する', () => {
    expect(parseTagInput('料理, 和食、#時短 料理 ＡＢＣ abc')).toEqual(['料理', '和食', '時短', 'ABC']);
  });
});

import { tombstone, stripTombstones } from '../src/lib/library';
import { mergeLibraries } from '../src/lib/merge';

describe('削除記録', () => {
  it('YouTubeの情報やAI要約を残さない', () => {
    const v = { ...newVideo('aaaaaaaaaaa', 1, { title: 'T', channel: 'C', memo: 'm', tags: ['x'] }), checkedAt: 5 };
    const t = tombstone(v, 10);
    expect(t).toMatchObject({ id: 'aaaaaaaaaaa', title: '', channel: '', memo: '', tags: [], deletedAt: 10, updatedAt: 10 });
  });
  it('同期で他端末の情報が削除記録に戻らない', () => {
    const remote = { aaaaaaaaaaa: { ...newVideo('aaaaaaaaaaa', 1, { title: 'T' }), checkedAt: 50 } };
    const local = { aaaaaaaaaaa: tombstone(remote.aaaaaaaaaaa, 10) };
    expect(mergeLibraries(local, remote).merged.aaaaaaaaaaa.title).toBe('');
  });
  it('古い削除記録を掃除する', () => {
    const lib = { aaaaaaaaaaa: { ...newVideo('aaaaaaaaaaa', 1, { title: 'T' }), deletedAt: 3, updatedAt: 3 } };
    expect(stripTombstones(lib)).toBe(1);
    expect(lib.aaaaaaaaaaa).toMatchObject({ title: '', deletedAt: 3, updatedAt: 3 });
  });
});
