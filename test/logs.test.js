import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validLogs, logKey, mergeLog } from '../src/timeline/logs.js';
import { openStore, KEY } from '../src/core/state.js';

const entry = (id,time=1000) => ({time,tweetId:String(id),username:'a',reasons:['local'],fingerprint:'a:foo'});

test('first hit survives identical tweets, delayed links and changes of reason',()=>{
  const rows=[];
  assert.ok(mergeLog(rows,entry('')));
  assert.ok(mergeLog(rows,entry(1,2000)));
  assert.equal(mergeLog(rows,entry(1,3000)),false);
  assert.ok(mergeLog(rows,{...entry(1,4000),reasons:['list']}));
  assert.deepEqual(rows,[{...entry(1),reasons:['local','list']}]);
  assert.ok(mergeLog(rows,entry(2,5000)));
  assert.deepEqual(rows.map(x=>x.tweetId),['2','1']);
  assert.ok(mergeLog(rows,entry('',400000)));
  assert.equal(rows.length,3);
});

test('bad rows are skipped, valid rows kept and both import and append bounded',()=>{
  const rows=validLogs([null,{}, {...entry(1),time:1e18}, {...entry(2),reasons:{}},
    {...entry(3),snippet:{}}, ...Array.from({length:510},(_,i)=>entry(i))]);
  assert.equal(rows.length,500);
  assert.equal(rows[0].tweetId,'0');
  assert.ok(mergeLog(rows,entry(999)));
  assert.equal(rows.length,500);
  assert.equal(rows.at(-1).tweetId,'498');
});

test('failure and profile checkpoints cannot undo another tab’s rules, switch or log clear',t=>{
  const data=new Map([[KEY,{rank041:true,accounts:{},settings:{enabled:false},filterLogs:[entry(1),null]}]]);
  globalThis.GM_getValue=(k,v)=>structuredClone(data.get(k)??v);
  globalThis.GM_setValue=(k,v)=>data.set(k,structuredClone(v));
  t.after(()=>{delete globalThis.GM_getValue;delete globalThis.GM_setValue;});
  const background=openStore();
  assert.deepEqual(data.get(logKey),[entry(1)]);
  assert.ok(!('filterLogs' in data.get(KEY)));
  const active=openStore();
  active.state.settings.enabled=true;
  active.state.followBaitTerms=['new'];
  assert.ok(active.save());
  data.set(logKey,[entry(2),entry(1)]);
  background.state.lastXbangdanResult='失败';
  assert.ok(background.save('boards'));
  assert.deepEqual(data.get(logKey),[entry(2),entry(1)]);
  assert.equal(data.get(KEY).lastXbangdanResult,'失败');
  assert.equal(data.get(KEY).settings.enabled,true);
  data.set(logKey,[]);
  assert.ok(background.save('profiles'));
  assert.deepEqual(data.get(KEY).followBaitTerms,['new']);
  assert.deepEqual(data.get(logKey),[]);
  // Even a still-running pre-upgrade tab cannot re-import cleared history.
  data.get(KEY).filterLogs=[entry(1)];
  openStore();
  assert.deepEqual(data.get(logKey),[]);
});
