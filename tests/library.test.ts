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
