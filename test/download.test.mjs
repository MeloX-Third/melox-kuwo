import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const context = vm.createContext({});
vm.runInContext(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'), context);
const plugin = context.meloxPlugin;
test('download rejects partial items and never retries an authorization denial', async () => {
  let calls = 0;
  plugin.resolvePlayback = async (track, quality) => {
    calls++;
    assert.equal(quality, 'standard');
    return {type: track.outcome};
  };
  for (const availability of ['previewOnly', 'unavailable']) {
    assert.equal((await plugin.resolveDownload({availability}, 'standard', {})).type, 'unavailable');
  }
  assert.equal(calls, 0);
  for (const outcome of ['preview', 'loginRequired', 'subscriptionRequired', 'playable']) {
    const result = await plugin.resolveDownload({outcome}, 'standard', {});
    assert.equal(result.type, outcome === 'preview' ? 'unavailable' : outcome);
  }
  assert.equal(calls, 4);
});
