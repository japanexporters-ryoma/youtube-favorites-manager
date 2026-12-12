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
