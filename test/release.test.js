import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL('../'+name,import.meta.url),'utf8');
const meta = read('x-timeline-filter.meta.js');
function field(name) {
  const values=meta.split('\n').filter(s=>s.startsWith('// @'+name+' '));
  assert.equal(values.length,1,name);
  return values[0].slice(name.length+4).trim();
}
test('release metadata matches the installable bundle, settings export and previous identity',()=>{
  assert.equal(meta,read('src/header.txt').trim()+'\n');
  assert.equal(meta,read('x-timeline-filter.user.js').slice(0,meta.length));
  assert.ok(meta.endsWith('// ==/UserScript==\n'));
  assert.ok(meta.trimEnd().split('\n').every(line=>line.startsWith('//')));
  assert.equal(field('name'),'X Timeline Filter - BlueV Edition');
  assert.equal(field('namespace'),'local.x.timeline.filter');
  const version=JSON.parse(read('package.json')).version;
  assert.equal(field('version'),version);
  assert.ok(read('src/core/config.js').includes("version:'"+version+"'"));
});
test('update and install links point to the published files on the same branch',()=>{
  const base='https://raw.githubusercontent.com/NoNameFaces/X-Sieve/main/';
  assert.equal(field('updateURL'),base+'x-timeline-filter.meta.js');
  assert.equal(field('downloadURL'),base+'x-timeline-filter.user.js');
  assert.ok(read('README.md').includes(']('+field('downloadURL')+')'));
});
