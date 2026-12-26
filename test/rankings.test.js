import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRankings } from '../src/sources/rankings.js';
import { rankURL, parseReplyBoard } from '../src/sources/xbangdan.js';
import { pageJitter, intervalHours, nextStats, readBoardStats, schedule } from '../src/sources/schedule.js';
import { DEFAULTS, KEY, openStore } from '../src/core/state.js';
import { createMetrics } from '../src/core/metrics.js';

const hour = 3600000;
const blue = (n, start=0) => Array.from({length:n},(_,i)=>({
  rank:i+1+start, dailyPosts:9000-i, username:'u'+(start+i)
}));
const reply = rows => JSON.stringify({ cols:['h','reply_t','reply_d'],rows });
const both = { cumulativeListEnabled:true, xbangdanListEnabled:true };
function fixture(settings = {}, options = {}) {
  const state = { rank041:true, accounts:{}, settings:{ ...DEFAULTS.settings,...settings } };
  const requests = [], waits = [], saves = [], notices = [];
  let clock = 1000*hour, reapplied = 0;
  const app = {
    store:{state,revision:0,save(){ saves.push(structuredClone(state)); return true; }},
    metrics:createMetrics(), ui:{renderStats(){}}, timeline:{reprocessTimeline(){reapplied++;}}
  };
  const api = createRankings(app,{
    pause:async ms=>{waits.push(ms);}, now:()=>clock, random:()=>0.5, parseBlue:x=>x,
    notify:(where,e)=>notices.push([where,e.message || e]),
    ...options,
    request:async(url,kind,config)=>{
      requests.push(url);
      return options.request ? options.request(url,kind,config) : url===rankURL ? reply([['U0',4,75]]) : blue(50);
    }
  });
  return {app,api,state,requests,waits,saves,notices, advance(ms){clock+=ms;},get renders(){return reapplied;}};
}

test('silent X榜单 uses only named yesterday fields and matches table ordering',()=>{
  const raw = {cols:['reply_t','h','views_d','reply_d','views_t'],rows:[
    [900,'Few',1,'2',1],[0,'More',99,45,2],[2,'@Equal',10,45,3],
    [1,'mORE',98,11,2],[1,'unknown',4,null,6],[1,'Zero',2,0,4],
    [8,'missing',7,'',1],[6,'space',4,'   ',1],[9,'bad name',1,999,1],
    [8,'bool',1,true,2],[0,'nan',0,'NaN',0],[4,'neg',5,-1,1],null
  ]};
  assert.deepEqual(parseReplyBoard('\uFEFF'+JSON.stringify(raw)),[['More',45],['Equal',45],['Few',2],['Zero',0]]);
  assert.deepEqual(parseReplyBoard(raw,1),[['More',45]]);
  assert.throws(()=>parseReplyBoard('<html>wait</html>'),/JSON/);
  assert.throws(()=>parseReplyBoard({cols:['reply_t','h'],rows:raw.rows}),/昨日/);
  assert.throws(()=>parseReplyBoard({cols:['reply_d','reply_d','h'],rows:raw.rows}),/昨日/);
  assert.throws(()=>parseReplyBoard(raw,0),/上限/);
});

test('one dataset replaces all reply UI pages and no rank tab is registered',async()=>{
  const data = reply(Array.from({length:1300},(_,i)=>['u'+i,1300-i,i]));
  const ctx = fixture({cumulativeListEnabled:false},{request:()=>data});
  await ctx.api.refresh();
  assert.deepEqual(ctx.requests,['https://xbangdan.com/accounts/data.json']);
  assert.equal(ctx.app.metrics.totals.replyRequests,1);
  assert.equal(ctx.state.accounts.u1299.xbangdan.rank,1);
  assert.equal(ctx.state.accounts.u300.xbangdan.rank,1000);
  assert.equal(Object.keys(ctx.state.accounts).length,1000);
  const bundle=readFileSync(new URL('../x-timeline-filter.user.js',import.meta.url),'utf8');
  assert.doesNotMatch(bundle,/@match\s+https:\/\/xbangdan|xtf_rank_job|runRankWorker|GM_openInTab\(['"]https:\/\/xbangdan/);
  assert.match(bundle,/GM_openInTab\('https:\/\/x.com\//);
});

test('one inclusive jitter per HTTP request, plus the saved blue page floor',async()=>{
  assert.equal(pageJitter(()=>0),0);
  assert.equal(pageJitter(()=>1-Number.EPSILON),10000);
  const draws = [0,.5,.999999,.123];
  const ctx = fixture({topN:125,scrapeDelayMs:850},{
    random:()=>draws.shift(),
    request:url=>url===rankURL ? reply([['U0',4,3]]) :
      blue(50,(Number(new URL(url).searchParams.get('page')||1)-1)*50)
  });
  await ctx.api.refresh();
  assert.deepEqual(ctx.waits,[0,5000,10850,2080]);
  assert.equal(ctx.requests.length,4);
  assert.equal(ctx.app.metrics.totals.boardRequests,3);
  assert.equal(ctx.state.boardStats.xbluev.count,125);
  assert.equal(ctx.state.boardStats.xbluev.added,124);
  assert.equal(ctx.state.boardStats.xbluev.runs,1);
  assert.equal(ctx.state.boardStats.xbangdan.added,1);
  assert.equal(ctx.state.accounts.u0.xbangdan.replies,3);
  assert.equal(ctx.state.accounts.u0.xbluev.rank,1);
  assert.equal(ctx.state.accounts.u125,undefined);
  assert.deepEqual(ctx.saves.map(s=>s.boardStats.xbluev?.count),[undefined,50,100,125]);
});

test('short JSON, malformed rows, duplicate page and previously known handles still count as success',async()=>{
  const ctx = fixture(both,{request:url=>url===rankURL ? reply([['U1',9,8],['u1',9,1],['empty',1,null]]) :
      [...blue(2),{username:'bad!',rank:3,dailyPosts:10}]});
  await ctx.api.refresh();
  assert.equal(ctx.state.boardStats.xbangdan.count,1);
  assert.equal(ctx.state.boardStats.xbluev.count,2);
  assert.equal(ctx.requests.length,3);
  assert.equal(Object.keys(ctx.state.accounts).length,2);
  assert.match(ctx.state.lastUpdateResult,/部分成功/);
  assert.match(ctx.state.lastXbangdanResult,/部分成功/);
  assert.ok(ctx.state.lastSuccessfulUpdate && ctx.state.lastXbangdanUpdate);
  const addedAt = ctx.state.accounts.u1.xbangdan.addedAt;
  ctx.advance(hour);
  await ctx.api.refresh(true);
  assert.equal(ctx.state.boardStats.xbluev.added,0);
  assert.equal(ctx.state.boardStats.xbangdan.added,0);
  assert.equal(ctx.state.accounts.u1.xbangdan.addedAt,addedAt);
  assert.ok(ctx.state.accounts.u1.xbangdan.lastSeenAt>addedAt);
  assert.equal(ctx.notices.length,0);
});

test('a later page timeout retains the first page, saved before the second request',async()=>{
  const ctx = fixture({xbangdanListEnabled:false},{request:url=>{
    if (url.includes('page=2')) {
      assert.equal(ctx.saves[0].boardStats.xbluev.count,50);
      throw Error('超时');
    }
    return blue(50);
  }});
  await ctx.api.refresh();
  assert.equal(Object.keys(ctx.state.accounts).length,50);
  assert.equal(ctx.state.boardStats.xbluev.runs,1);
  assert.match(ctx.state.lastUpdateResult,/部分成功.*50\/1000.*超时/);
  assert.equal(ctx.renders,1);
  assert.equal(ctx.api.running,false);
});

test('zero valid rows preserve the list, last successful stamp and learned schedule',async()=>{
  let fail = false;
  const ctx = fixture({}, {request:url=>url===rankURL ? (fail?reply([]):reply([['Old',0,1]])) : fail?[]:blue(1)});
  await ctx.api.refresh();
  const {boardStats,lastSuccessfulUpdate,lastXbangdanUpdate,accounts} = structuredClone(ctx.state);
  fail = true;
  ctx.advance(12*hour);
  await ctx.api.refresh();
  assert.equal(ctx.notices.length,2);
  assert.equal(ctx.state.lastSuccessfulUpdate,lastSuccessfulUpdate);
  assert.equal(ctx.state.lastXbangdanUpdate,lastXbangdanUpdate);
  assert.deepEqual(ctx.state.boardStats,boardStats);
  assert.deepEqual({...ctx.state.accounts},accounts);
  assert.match(ctx.state.lastXbangdanResult,/失败/);
});

test('adaptive history uses actual valid rows and independent success counts, with hysteresis and cap',()=>{
  let s = nextStats(undefined,20,0,1000,12);
  assert.equal(s.step,0);
  for (const hours of [24,48,96,168,168]) {
    s = nextStats(s,20,0,1000,12);
    assert.equal(intervalHours(12,s),hours);
  }
  assert.equal(s.runs,6);
  s = nextStats(s,20,1,1000,12);
  assert.equal(intervalHours(12,s),168); // exactly 5%, steady
  s = nextStats(s,20,2,1000,12);
  assert.equal(intervalHours(12,s),96); // exactly 10%, one step down
  assert.equal(intervalHours(12,nextStats(s,100,9,1000,12)),96);
  assert.equal(intervalHours(168,s),168);
  assert.throws(()=>nextStats(s,0,0,1000,12));
  assert.deepEqual(readBoardStats({xbluev:s}),{xbluev:s});
  assert.throws(()=>readBoardStats({xbluev:{...s,added:101}}));
  assert.throws(()=>readBoardStats({xbluev:{...s,step:-1}}));
});

test('manual run bypasses a learned interval, other source keeps its own due date',async()=>{
  let n = 0;
  const ctx=fixture({topN:50},{request:url=>url===rankURL ? reply([['repeat',0,3]]) : blue(50,++n*50)});
  await ctx.api.refresh();
  await ctx.api.refresh();
  assert.equal(ctx.requests.length,2);
  ctx.advance(hour);
  await ctx.api.refresh(true);
  assert.equal(schedule(ctx.state,'xbangdan').hours,24);
  assert.equal(schedule(ctx.state,'xbluev').hours,12);
  ctx.advance(12*hour);
  await ctx.api.refresh();
  assert.equal(ctx.state.boardStats.xbluev.runs,3);
  assert.equal(ctx.state.boardStats.xbangdan.runs,2);
  ctx.advance(12*hour);
  await ctx.api.refresh();
  assert.equal(ctx.state.boardStats.xbangdan.runs,3);
  assert.equal(schedule(ctx.state,'xbangdan').hours,48);
});

test('HTTP 429 stops pagination and Retry-After also blocks manual requests',async()=>{
  const ctx = fixture({xbangdanListEnabled:false},{request:url=>{
    if (url.includes('page=2')) throw Object.assign(Error('HTTP 429'),{status:429,retryAfter:7200});
    return blue(50);
  }});
  await ctx.api.refresh();
  assert.equal(ctx.state.boardStats.xbluev.count,50);
  assert.match(ctx.state.lastUpdateResult,/429/);
  ctx.advance(hour);
  await ctx.api.refresh(true);
  assert.equal(ctx.requests.length,2);
  ctx.advance(hour);
  await ctx.api.refresh(true);
  assert.equal(ctx.requests.length,4);
});

test('a configuration replacement cancels delayed and in-flight work',async()=>{
  const a=fixture({}, {pause:async()=>{a.app.store.revision++;}});
  await a.api.refresh();
  assert.equal(a.requests.length,0);
  const b=fixture({}, {request:()=>{b.app.store.revision++;return reply([['old',0,3]]);}});
  await b.api.refresh();
  assert.equal(b.saves.length,0);
  assert.deepEqual(Object.keys(b.state.accounts),[]);
  const c=fixture({xbangdanListEnabled:false,cumulativeListEnabled:false});
  await c.api.refresh(true);
  assert.equal(c.requests.length,0);
});

test('another tab saving a log cannot undo the durable page or reset its interval',async t=>{
  const data=new Map([[KEY,{settings:{...DEFAULTS.settings,topN:50},rank041:true}]]);
  globalThis.GM_getValue=(key,value)=>structuredClone(data.get(key)??value);
  globalThis.GM_setValue=(key,value)=>data.set(key,structuredClone(value));
  t.after(()=>{delete globalThis.GM_getValue;delete globalThis.GM_setValue;});
  const a=openStore(), b=openStore();
  const run = store => createRankings({
    store,metrics:createMetrics(),ui:{renderStats(){}},timeline:{reprocessTimeline(){}}
  },{pause:async()=>{},parseBlue:x=>x,request:async url=>url===rankURL ? reply([['a',3,7]]) : blue(50)});
  const first=run(a), second=run(b);
  await Promise.all([first.refresh(),first.refresh()]);
  b.state.filterLogs.push({test:true});
  assert.equal(b.save(),true);
  assert.equal(Object.keys(data.get(KEY).accounts).length,51);
  assert.deepEqual(b.state.boardStats,a.state.boardStats);
  await second.refresh();
  assert.equal(b.state.boardStats.xbluev.runs,1);
  const reopened = openStore();
  assert.equal(reopened.state.boardStats.xbangdan.runs,1);
});

test('an HTML verification page or a 403 never becomes a successful list',async()=>{
  for (const request of [
    ()=>'<html><head><title>Just a moment...</title></head></html>',
    ()=>{throw Object.assign(Error('HTTP 403'),{status:403});}
  ]) {
    const ctx=fixture({cumulativeListEnabled:false},{request});
    ctx.state.accounts.old={username:'old',manual:{}};
    await ctx.api.refresh();
    assert.equal(ctx.requests.length,1);
    assert.equal(ctx.state.boardStats.xbangdan,undefined);
    assert.match(ctx.state.lastXbangdanResult,/验证/);
    assert.deepEqual(Object.keys(ctx.state.accounts),['old']);
  }
});

test('a batch with only 1 new handle out of 10 valid rows shortens the interval regardless of target',async()=>{
  const ctx=fixture({cumulativeListEnabled:false},{request:()=>reply(blue(10).map(r=>[r.username,99,20]))});
  ctx.state.boardStats.xbangdan={runs:8,step:3,count:1000,added:0,limit:1000};
  ctx.api.mergeRows('manual',blue(9),1);
  await ctx.api.refresh();
  assert.deepEqual(ctx.state.boardStats.xbangdan,{runs:9,step:2,count:10,added:1,limit:1000});
  assert.equal(schedule(ctx.state,'xbangdan').hours,48);
});

test('a new tab with a fresh saved schedule makes no requests until due',async()=>{
  const ctx=fixture({topN:50});
  const persisted = {runs:5,step:4,count:20,added:0,limit:50};
  const earlier=1000*hour-24*hour;
  Object.assign(ctx.state,{lastSuccessfulUpdate:earlier,lastXbangdanUpdate:earlier,
    boardStats:{xbangdan:persisted,xbluev:persisted}});
  await ctx.api.refresh();
  assert.equal(ctx.requests.length,0);
  assert.equal(ctx.notices.length,0);
  ctx.advance(144*hour);
  await ctx.api.refresh();
  assert.equal(ctx.requests.length,2);
});
