import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
const plugin=vm.runInNewContext(readFileSync(new URL('../src/index.js',import.meta.url),'utf8')+'\nglobalThis.meloxPlugin');
test('Kuwo playlist requests are private, HTTPS, and preserve duplicate songs',async()=>{
  const song={rid:777,name:'Song',artist:'Artist',duration:60};
  const host={account:{id:'slot',accountId:'42'},http:{async request(req){
    assert.equal(req.credential,'active');assert.match(req.url,/^https:\/\/(?:nplserver|mobilist)\.kuwo\.cn\//);
    assert.match(req.url,/loginSid=\{\{var.sid\}\}/);
    return {status:200,body:JSON.stringify(req.url.includes('mobilist')?{total:2,musiclist:[song,song]}:{uid:42,playlist:[{id:5,name:'Set',songnum:2}]})};
  }}};
  assert.equal((await plugin.accountSummary(host)).id,'42');
  const detail=await plugin.playlistDetail('5',1,20,host);assert.deepEqual(Array.from(detail.tracks.items,x=>x.id),['777','777']);
  await assert.rejects(plugin.userPlaylists(1,20,{}),e=>e.code==='LOGIN_REQUIRED');
});
