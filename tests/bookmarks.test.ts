import { describe, it, expect } from 'vitest';
import { parseChromeBookmarks } from '../src/lib/bookmarks';

// Chromeが実際に書き出す形式（閉じタグのない<DT>と<p>を含む）
const SAMPLE = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file.
     It will be read and overwritten.
     DO NOT EDIT! -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000" LAST_MODIFIED="1700000001" PERSONAL_TOOLBAR_FOLDER="true">ブックマーク バー</H3>
    <DL><p>
        <DT><H3 ADD_DATE="1700000000">YouTube</H3>
        <DL><p>
            <DT><H3 ADD_DATE="1700000000">料理</H3>
            <DL><p>
                <DT><A HREF="https://www.youtube.com/watch?v=aaaaaaaaaaa" ADD_DATE="1700000100">(3) 簡単カレー - YouTube</A>
                <DT><A HREF="https://youtu.be/bbbbbbbbbbb" ADD_DATE="1700000200">時短パスタ</A>
            </DL><p>
            <DT><A HREF="https://www.youtube.com/watch?v=ccccccccccc">音楽ライブ - YouTube</A>
        </DL><p>
        <DT><A HREF="https://www.google.com/">Google</A>
    </DL><p>
    <DT><A HREF="https://www.youtube.com/shorts/ddddddddddd">直下のショート</A>
</DL><p>
`;

describe('parseChromeBookmarks', () => {
  const r = parseChromeBookmarks(SAMPLE);

  it('YouTube動画だけを取り出す', () => {
    expect(r.videos.map((v) => v.videoId)).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd']);
    expect(r.skipped).toBe(1);
  });

  it('フォルダ階層を拾う', () => {
    expect(r.videos[0].folders).toEqual(['ブックマーク バー', 'YouTube', '料理']);
    expect(r.videos[1].folders).toEqual(['ブックマーク バー', 'YouTube', '料理']);
    expect(r.videos[2].folders).toEqual(['ブックマーク バー', 'YouTube']);
    expect(r.videos[3].folders).toEqual([]);
  });

  it('追加日時を拾う', () => {
    expect(r.videos[0].addedAt).toBe(1700000100 * 1000);
    expect(r.videos[2].addedAt).toBeUndefined();
  });
});
