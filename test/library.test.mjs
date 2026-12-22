import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
const plugin=vm.runInNewContext(readFileSync(new URL('../src/index.js',import.meta.url),'utf8')+'\nglobalThis.meloxPlugin');
test('Kuwo playlist requests are private, HTTPS, and preserve duplicate songs',async()=>{
  const song={rid:777,name:'Song',artist:'Artist',duration:60};
  const host={account:{id:'slot',accountId:'42'},async catalogRead(operation,args){
    assert.ok(['playlist.collections','playlist.tracks'].includes(operation));
    assert.deepEqual({...args},operation==='playlist.tracks'?{id:'5',page:1,pageSize:20}:{});
    return {status:200,data:(operation==='playlist.tracks'?{total:2,musiclist:[song,song]}:{uid:42,playlist:[{id:5,name:'Set',songnum:2}]})};
  }};
  assert.equal((await plugin.accountSummary(host)).id,'42');
  const detail=await plugin.playlistDetail('5',1,20,host);assert.deepEqual(Array.from(detail.tracks.items,x=>x.id),['777','777']);
  await assert.rejects(plugin.userPlaylists(1,20,{}),e=>e.code==='LOGIN_REQUIRED');
});

test('Kuwo rejects mismatched playlist IDs and sparse filtered results', async () => {
  let upstream = {playlistid:6,musiclist:[]};
  const host = {account:{id:'slot',accountId:'42'}, async catalogRead(operation,args) {
    return {status:200,data:(operation==='playlist.tracks' ? upstream : {uid:42,playlist:[{id:5,name:'Saved'}]})};
  }};
  await assert.rejects(plugin.playlistDetail('5',1,20,host), e => e.code==='CONFLICT');
  upstream = {playlistid:5,musiclist:[{rid:'invalid',name:'Song'}]};
  await assert.rejects(plugin.playlistDetail('5',1,20,host), e => e.code==='CONFLICT');
});

test('Kuwo keeps library metadata and explicitly declared account identity', async () => {
  let owner = 42;
  const host = {account:{id:'slot',accountId:'42'},async catalogRead(operation,args) {
    return {status:200,data:(operation==='playlist.tracks' ? {data:{pid:5,total:2,musiclist:[
      {rid:'MUSIC_777',name:'歌曲',artist:'歌手',album:'专辑',albumpic:'300/song.jpg'},
      {rid:'MUSIC_777',name:'歌曲',pic:'https://outside.invalid/no.jpg'},
    ]}} : {uid:owner,playlist:[{id:5,name:'Set',pic:'http://img1.kuwo.cn/cover.jpg',
      nickname:'创建者',description:'简介',playnum:'123',songnum:2}]})};
  }};
  const result=await plugin.playlistDetail('5',1,2,host);
  assert.equal(result.summary.artworkUrl,'https://img1.kuwo.cn/cover.jpg');
  assert.equal(result.summary.creatorName,'创建者');
  assert.equal(result.summary.description,'简介');
  assert.equal(result.summary.playCount,123);
  assert.deepEqual(Array.from(result.tracks.items,row=>row.id),['777','777']);
  assert.equal(result.tracks.items[0].album.artworkUrl,'https://img1.kuwo.cn/star/albumcover/300/song.jpg');
  assert.equal(result.tracks.items[1].artworkUrl,undefined);
  owner=43;
  await assert.rejects(plugin.userPlaylists(1,20,host),{code:'LOGIN_REQUIRED'});
});

test('Kuwo does not report a sparse private window as an empty terminal page', async () => {
  const host = {account:{id:'slot',accountId:'42'},async catalogRead(operation,args) {
    return {status:200,data:(operation==='playlist.tracks' ? {pid:5,total:9,musiclist:[]} :
      {uid:42,playlist:[{id:5,name:'Saved',songnum:9}]})};
  }};
  await assert.rejects(plugin.playlistDetail('5',2,4,host),{code:'CONFLICT'});
  const pastEnd=await plugin.playlistDetail('5',4,4,host);
  assert.equal(pastEnd.tracks.hasMore,false);
  assert.equal(pastEnd.tracks.total,9);
});

test('missing account identity or scoped read never falls back to generic HTTP', async()=>{
  const http={request(){assert.fail('unexpected unscoped request');}};
  await assert.rejects(plugin.userPlaylists(1,20,{account:{id:'slot'},http}),{code:'LOGIN_REQUIRED'});
  await assert.rejects(plugin.userPlaylists(1,20,{account:{id:'slot',accountId:'42'},http}),{code:'PERMISSION_DENIED'});
});
