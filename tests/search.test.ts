import { describe, it, expect } from 'vitest';
import { searchVideos, tagCounts } from '../src/lib/search';
import { newVideo } from '../src/lib/library';

const vids = [
  newVideo('aaaaaaaaaaa', 1, { title: 'カレーの作り方', tags: ['料理'], channel: 'クッキングch' }),
  newVideo('bbbbbbbbbbb', 2, { title: 'Pasta Recipe', tags: ['料理', '洋食'], memo: 'にんにく多め' }),
  newVideo('ccccccccccc', 3, { title: 'ギター練習', tags: ['音楽'] }),
];

describe('searchVideos', () => {
  it('ひらがなでカタカナにヒットする', () => {
    expect(searchVideos(vids, 'かれー').map((v) => v.id)).toEqual(['aaaaaaaaaaa']);
  });
  it('大文字小文字・全角を区別しない', () => {
    expect(searchVideos(vids, 'ＰＡＳＴＡ').map((v) => v.id)).toEqual(['bbbbbbbbbbb']);
  });
  it('メモ・チャンネル名も対象、AND検索、除外', () => {
    expect(searchVideos(vids, 'にんにく').map((v) => v.id)).toEqual(['bbbbbbbbbbb']);
    expect(searchVideos(vids, 'くっきんぐ').map((v) => v.id)).toEqual(['aaaaaaaaaaa']);
    expect(searchVideos(vids, '料理 -洋食').map((v) => v.id)).toEqual(['aaaaaaaaaaa']);
  });
  it('タグで絞り込む', () => {
    expect(searchVideos(vids, '', '音楽').map((v) => v.id)).toEqual(['ccccccccccc']);
  });
  it('tagCounts', () => {
    expect(tagCounts(vids)[0]).toEqual(['料理', 2]);
  });
});

describe('AI要約も検索対象', () => {
  it('要約・要点・キーワード・見どころでヒットする', () => {
    const v = newVideo('ddddddddddd', 1, {
      title: '無関係な題',
      ai: { summary: '圧力鍋で作る豚の角煮', points: ['醤油と砂糖は2:1'], keywords: ['ルクルーゼ'], tags: ['和食'], chapters: [{ t: 30, text: '下茹での方法' }], model: 'm', createdAt: 1 },
    });
    for (const q of ['角煮', '2:1', 'るくるーぜ', '和食', '下茹で']) expect(searchVideos([v], q)).toHaveLength(1);
  });
});

import { search, makeSnippet } from '../src/lib/search';

describe('search（関連度・ヒット箇所・並び替え）', () => {
  const ai = (summary: string, keywords: string[] = []) => ({ summary, points: [], keywords, tags: [], chapters: [{ t: 75, text: 'ニンニクを炒める' }], model: 'm', createdAt: 1 });
  const vids = [
    newVideo('aaaaaaaaaaa', 3, { title: '週末の料理', ai: ai('カレーを作る') }),
    newVideo('bbbbbbbbbbb', 1, { title: 'カレーの作り方' }),
    newVideo('ccccccccccc', 2, { title: 'ギター', memo: '昔のカレー屋の話も出てくる' }),
  ];

  it('タイトルに入っている方が上に来る', () => {
    expect(search(vids, 'カレー').map((h) => h.video.id)).toEqual(['bbbbbbbbbbb', 'ccccccccccc', 'aaaaaaaaaaa']);
  });

  it('本文でヒットした箇所を返す（元の表記のまま）', () => {
    const h = search(vids, 'にんにく')[0];
    expect(h.snippet).toEqual({ label: '見どころ 1:15', before: '', match: 'ニンニク', after: 'を炒める' });
  });

  it('並び替えとAI要約の有無で絞り込み', () => {
    expect(search(vids, '', { sort: 'oldest' }).map((h) => h.video.id)).toEqual(['bbbbbbbbbbb', 'ccccccccccc', 'aaaaaaaaaaa']);
    expect(search(vids, '', { ai: 'done' }).map((h) => h.video.id)).toEqual(['aaaaaaaaaaa']);
    expect(search(vids, '', { ai: 'pending' })).toHaveLength(2);
  });

  it('makeSnippet は全角英数も元の位置で切り出す', () => {
    expect(makeSnippet('メモ', 'これはＡＢＣの話', 'abc')).toEqual({ label: 'メモ', before: 'これは', match: 'ＡＢＣ', after: 'の話' });
  });
});

import { tagCounts as tc } from '../src/lib/search';
import { newVideo as nv } from '../src/lib/library';

describe('タグの並び順', () => {
  it('自分で決めた順を先に、残りは本数順', () => {
    const vids = [nv('aaaaaaaaaaa', 1, { tags: ['A', 'B', 'C'] }), nv('bbbbbbbbbbb', 1, { tags: ['B', 'C'] }), nv('ccccccccccc', 1, { tags: ['C', 'D'] })];
    expect(tc(vids).map(([t]) => t)).toEqual(['C', 'B', 'A', 'D']);
    expect(tc(vids, ['D', 'A', 'なし']).map(([t]) => t)).toEqual(['D', 'A', 'C', 'B']);
  });
});
