import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'), context);
const plugin = context.meloxPlugin;
const mock = handler => ({ http: { request: async ({ url }) => ({ status: 200, body: handler(new URL(url)) }) } });

test('legacy search preserves identity, paging and punctuation', async () => {
  const host = mock(url => {
    assert.equal(url.searchParams.get('pn'), '1');
    assert.equal(url.searchParams.get('all'), '测试 & 歌曲');
    return `{'TOTAL':'6','abslist':[{'MUSICRID':'MUSIC_12','NAME':'A &apos; "B"','DURATION':'3','ARTIST':'甲、乙'}]}`;
  });
  const result = await plugin.search('测试 & 歌曲', 2, 2, host);
  assert.equal(result.items[0].id, '12');
  assert.equal(result.items[0].title, `A ' "B"`);
  assert.equal(result.items[0].durationMs, 3000);
  assert.equal(result.hasMore, true);
});

test('playback honors the media allowlist and reports standard quality', async () => {
  const host = mock(url => JSON.stringify({ code: 200, url: url.searchParams.get('format') === 'mp3' ? 'https://example.org/track.mp3' : 'http://sycdn.kuwo.cn/track.aac' }));
  const playback = await plugin.resolvePlayback({ id: '12' }, 'lossless', host);
  assert.equal(playback.url, 'https://sycdn.kuwo.cn/track.aac');
  assert.equal(playback.actualQuality, 'standard');
  assert.equal((await plugin.resolvePlayback({ id: '12', availability: 'unavailable' }, 'standard', host)).type, 'unavailable');
});

test('lyrics preserves timestamps and skips invalid rows', async () => {
  const host = mock(() => JSON.stringify({ data: { lrclist: [{ time: '2.5', lineLyric: '后' }, { time: '0', lineLyric: '前' }, { time: null, lineLyric: '坏数据' }] } }));
  const result = await plugin.lyrics({ id: '12' }, host);
  assert.deepEqual(Array.from(result.lines, line => line.timeMs), [0, 2500]);
});

test('duration metadata rejects a short stream before trying another format', async () => {
  const host = mock(url => JSON.stringify({ code: 200, url: `https://sycdn.kuwo.cn/track.${url.searchParams.get('format')}` }));
  host.media = { durationMs: async url => url.endsWith('.mp3') ? 30000 : 180000 };
  const track = { id: '12', durationMs: 180000 };
  assert.equal((await plugin.resolvePlayback(track, 'lossless', host)).format, 'aac');
  assert.equal((await plugin.resolvePlayback(track, 'standard', host)).type, 'unavailable');
});

test('search retains album identity and the best advertised bitrate', async () => {
  const result = await plugin.search('test', 1, 5, mock(() => JSON.stringify({ TOTAL: '2', abslist: [
    { MUSICRID: 'MUSIC_12', NAME: 'Song', ALBUM: 'Album', ALBUMID: '34', N_MINFO: 'bitrate:320,format:mp3;bitrate:1000,format:flac' },
    { MUSICRID: 'MUSIC_56', NAME: 'Second', FORMAT: 'mp3', BITRATE: 320000 },
  ] })));
  assert.equal(result.items[0].album.id, '34');
  assert.equal(result.items[0].bestQuality, 'lossless');
  assert.equal(result.items[0].bestBitrate, 1000000);
  assert.equal(result.items[1].bestQuality, 'high');
  assert.equal(result.items[1].bestBitrate, 320000);
});
