import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const source = readFileSync(new URL('../src/pages/DocumentPipeline.tsx', import.meta.url),'utf8')
test('all pipeline fetches carry bearer authorization',()=>{
  const calls = [...source.matchAll(/fetch\(\s*`[^\x60]*\/pipeline\/[^\x60]*`,\s*\{([\s\S]*?)\n\s*\}\s*[,)]/g)]
  assert.equal(calls.length,7)
  for(const call of calls) assert.match(call[1], /Authorization:\s*`Bearer \$\{(?:getToken\(\)|token)\}`/)
})
