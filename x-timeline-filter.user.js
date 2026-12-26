// ==UserScript==
// @name         X Timeline Filter - BlueV Edition
// @namespace    local.x.timeline.filter
// @version      2.4.3
// @homepageURL  https://github.com/NoNameFaces/X-Sieve
// @supportURL   https://github.com/NoNameFaces/X-Sieve/issues
// @updateURL    https://raw.githubusercontent.com/NoNameFaces/X-Sieve/main/x-timeline-filter.meta.js
// @downloadURL  https://raw.githubusercontent.com/NoNameFaces/X-Sieve/main/x-timeline-filter.user.js
// @description  复用 X 时间线资料，按关键词、双榜单、注册时间和日均发帖量过滤，自动放行已关注作者。
// @match        https://x.com/*
// @match        https://twitter.com/*
// @grant        unsafeWindow
// @grant        GM_openInTab
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @connect      xbluev.com
// @connect      xbangdan.com
// @connect      x.com
// @connect      api.x.com
// @connect      twitter.com
// ==/UserScript==

(() => {
"use strict";

// src/core/util.js
const _m3 = (() => {
const delay = ms => new Promise(r=>setTimeout(r,ms));
const norm = s => String(s || '').normalize('NFKC').toLowerCase();
const accountKey = handle => norm(handle).replace(/^@/, '');
function parseTerms(value) {
  return [...new Set(String(value || '').split(/[\r\n,，;；]+/).map(x => x.trim()).filter(Boolean))];
}
const $ = id=>document.getElementById('xtf-'+id);

function download(name, value) {
  const csv=name.endsWith('.csv');
  const data=csv ? '\ufeff'+value.map(row=>row.map(cell=>{
    let s=String(cell??'');
    if(/^\s*[=+@-]/.test(s)) s="'"+s;
    return '"'+s.replace(/"/g,'""')+'"';
  }).join(',')).join('\r\n') : JSON.stringify(value,null,2);
  const blob=new Blob([data],{type:(csv?'text/csv':'application/json')+';charset=utf-8'});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(blob);
  link.download=name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}


return { delay, norm, accountKey, parseTerms, $, download };
})();

// src/core/alerts.js
const _m4 = (() => {
const { delay } = _m3;

const warnings=new Map();
const errorKey='xtf_error_log_v5';
const errors=[];
function readErrors() {
  try {
    const saved = GM_getValue(errorKey,[]);
    if (Array.isArray(saved)) errors.push(...saved.slice(0,500));
  } catch (e) { console.error('[XTF]',e); }
}
const soundKey='xtf_chime_time_09';
let audio=null, alertPrefs=null, lastChime=-Infinity;
function primeAudio(){
  try{
    if(!audio||audio.state==='closed')audio=new AudioContext();
    if(audio.state==='suspended')audio.resume().catch(()=>{});
  }catch{audio=null}
}
function listenAudio(){
  const activate=()=>{
    if(alertPrefs?.errorSound && alertPrefs.soundVolume>0 && audio?.state!=='running')primeAudio();
  };
  for(const event of ['click','keydown','pointerup'])document.addEventListener(event,activate,true);
}
// A short sine chime with a smooth attack and a fading overtone. Never queue stale errors.
async function chime(volume,preview=false){
  try{
    if(!volume)return '音量为 0';
    if(preview)primeAudio();
    if(audio?.state==='suspended'&&preview)await Promise.race([audio.resume(),delay(350)]);
    if(audio?.state!=='running')return '请先点击网页允许播放';
    const play=()=>{
      const now=Date.now();
      const previous=Math.max(lastChime,Number(GM_getValue(soundKey,0))||0);
      if(now-previous<10000)return '请在 '+Math.ceil((10000-now+previous)/1000)+' 秒后再试听';
      if(!preview&&!alertPrefs?.errorSound)return '';
      lastChime=now;
      GM_setValue(soundKey,now);
      const t=audio.currentTime+0.01;
      for(const [hz,strength] of [[523.25,1],[784,0.28]]){
        const osc=audio.createOscillator(),gain=audio.createGain();
        osc.type='sine';osc.frequency.value=hz;
        gain.gain.setValueAtTime(0,t);
        gain.gain.linearRampToValueAtTime(0.14*strength*volume/100,t+0.035);
        gain.gain.exponentialRampToValueAtTime(0.00001,t+0.53);
        osc.connect(gain);gain.connect(audio.destination);
        osc.onended=()=>{osc.disconnect();gain.disconnect()};
        osc.start(t);osc.stop(t+0.55);
      }
      return '已试听';
    };
    return navigator.locks?.request?await navigator.locks.request(soundKey,play):play();
  }catch{return '浏览器未允许播放'}
}
function warn(where,e){
  const msg=where+' · '+(e?.message||String(e));

  if(!document.body){document.addEventListener('DOMContentLoaded',()=>warn(where,e),{once:true});return}
  if(warnings.has(msg)&&Date.now()-warnings.get(msg)<60000)return;
  warnings.set(msg,Date.now());
  if(alertPrefs?.errorSound)void chime(alertPrefs.soundVolume);
  if(warnings.size>500)warnings.delete(warnings.keys().next().value);
  errors.unshift({time:new Date().toISOString(),where,message:String(e?.message||e).slice(0,1500)});
  errors.length=Math.min(errors.length,500);
  try{GM_setValue(errorKey,errors)}catch(err){console.error('[XTF]',err)}
  document.getElementById('xtf-alert')?.remove();
  const box=document.createElement('div');
  box.style.cssText='position:fixed;right:16px;top:18px;z-index:2147483647;max-width:330px;padding:14px;background:#29171b;color:white;border:1px solid #f4212e;border-radius:14px;cursor:pointer';
  box.id='xtf-alert';box.role='alert';box.textContent='X 过滤器 · '+msg+'  ×';
  box.onclick=()=>box.remove();document.body.append(box);setTimeout(()=>box.remove(),9000);
}
function setAlertPrefs(settings) { alertPrefs = settings; }

return { readErrors, warn, chime, errors, primeAudio, listenAudio, setAlertPrefs };
})();

// src/core/request.js
const _m5 = (() => {
function retrySecondsFrom(headers){
  const raw=headers?.match(/^retry-after:[ \t]*([^\r\n]+)/im)?.[1]?.trim();
  if(!raw)return 0;
  if(/^\d+$/.test(raw))return Number(raw);
  const when=Date.parse(raw);
  return Number.isFinite(when)?Math.max(0,Math.ceil((when-Date.now())/1000)):0;
}
function gmRequest(url, responseType = 'text', { nocache = false, timeout = 25000 } = {}) {
  return new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      method: 'GET', url, responseType, timeout, nocache,
      headers: { 'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' },
      onload: r => r.status >= 200 && r.status < 300 ? resolve(r.response || r.responseText) : reject(Object.assign(new Error(`HTTP ${r.status}`), { status: r.status, retryAfter: retrySecondsFrom(r.responseHeaders) })),
      onabort:()=>reject(new Error('请求中断')),
      onerror: () => reject(new Error('网络请求失败')),
      ontimeout: () => reject(new Error('请求超时'))
    });
  });
}

return { gmRequest };
})();

// src/sources/xbangdan.js
const _m6 = (() => {
const { accountKey } = _m3;

// The public account board downloads one table and paginates it in memory.
// Resolve columns by name. Never fall back to today's replies or the default board.
const rankURL = 'https://xbangdan.com/accounts/data.json';
const validRankLimit = n => Number.isInteger(n) && n >= 1 && n <= 5000;
function amount(value) {
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function parseReplyBoard(raw, limit = 1000) {
  if (!validRankLimit(limit)) throw Error('X榜单抓取上限应为 1 至 5000');
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw.replace(/^\uFEFF/, '')); }
    catch { throw Error('未取得 X榜单 JSON 数据'); }
  }
  if (!Array.isArray(data?.cols) || !Array.isArray(data.rows)) throw Error('X榜单数据格式变化');
  const { cols, rows } = data;
  const handle = cols.indexOf('h'), replies = cols.indexOf('reply_d');
  if (handle < 0 || replies < 0 || handle !== cols.lastIndexOf('h') || replies !== cols.lastIndexOf('reply_d')) {
    throw Error('无法确认账号和昨日评论列');
  }

  // Clicking 昨日 and then 评论 keeps the previous views order for tied counts.
  const views = cols.indexOf('views_d'), today = cols.indexOf('views_t');
  const unique = new Map();
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[handle] !== 'string') continue;
    const username = row[handle].trim().replace(/^@/, '');
    const count = amount(row[replies]);
    if (!/^\w{1,15}$/.test(username) || count === null) continue;
    const key = accountKey(username);
    if (unique.has(key) && unique.get(key).count >= count) continue;
    unique.set(key, { username, count, views:amount(row[views]) ?? -1, today:amount(row[today]) ?? -1 });
  }
  return [...unique.values()]
    .sort((a,b) => b.count - a.count || b.views - a.views || b.today - a.today)
    .slice(0,limit).map(({username,count}) => [username,count]);
}

return { rankURL, validRankLimit, parseReplyBoard };
})();

// src/sources/xbluev.js
const _m7 = (() => {
const parseCount = s => {
  const n = String(s || '').replace(/,/g, '').match(/\d+/);
  return n ? Number(n[0]) : null;
};

// BlueV page rows contain a rank, @handle, total-post count and daily delta.
function parseBoardPage(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const text = (doc.body?.innerText || doc.body?.textContent || '').replace(/\s+/g, ' ');
  const found = new Map();
  // Prefer the dedicated rank, handle and delta fields. Names may contain
  // another @handle, and the fan change on the same row also starts with +.
  for (const row of doc.querySelectorAll('li.bp-row')) {
    const handle = row.querySelector('.bp-id small')?.textContent.trim().match(/^@(\w{1,15})$/)?.[1];
    const rank = Number(row.querySelector('.bp-rank')?.textContent.trim().replace(/,/g,''));
    const delta = row.querySelector('.bp-val')?.textContent.replace(/[\s,]/g,'').match(/^\+?(\d+)条$/);
    if (!handle || !Number.isSafeInteger(rank) || rank < 1 || !delta) continue;
    const key = handle.toLowerCase();
    if (!found.has(key)) found.set(key, { username:handle, rank, dailyPosts:Number(delta[1]), source:'xbluev' });
  }
  if (found.size) return [...found.values()];
  const re = /(?:^|\s)(\d{1,5})\s+\d{1,5}\s+(.{1,100}?)\s+@([A-Za-z0-9_]{1,15})\s+总帖数.{0,100}?\+([\d,]+)\s*条/g;
  let m;
  while ((m = re.exec(text))) {
    const handle = m[3];
    if (!found.has(handle.toLowerCase())) {
      found.set(handle.toLowerCase(), {
        username: handle,
        rank: Number(m[1]),
        dailyPosts: parseCount(m[4]),
        source: 'xbluev',
        addedAt: Date.now()
      });
    }
  }
  // Fallback: identify row-like containers if the flattened-text layout changes.
  if (!found.size) {
    const candidates = [...doc.querySelectorAll('tr, li, article, [class*="row"], [class*="item"], div')];
    for (const el of candidates) {
      const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 1200 || !t.includes('总帖数')) continue;
      const h = t.match(/@([A-Za-z0-9_]{1,15})/);
      const p = t.match(/\+([\d,]+)\s*条/);
      const r = t.match(/^\s*(\d{1,5})\b/);
      if (h && p && r && !found.has(h[1].toLowerCase())) {
        found.set(h[1].toLowerCase(), {
          username: h[1], rank: Number(r[1]), dailyPosts: parseCount(p[1]),
          source: 'xbluev', addedAt: Date.now()
        });
      }
    }
  }
  return [...found.values()];
}

return { parseBoardPage };
})();

// src/sources/schedule.js
const _m8 = (() => {
// The sources have independent schedules. Only a nonempty, deduplicated
// batch is a sample. A saved page replaces this run's provisional sample.
const boards = {
  xbangdan: { name:'X榜单', enabled:'xbangdanListEnabled', limit:'xbangdanTopN',
    stamp:'lastXbangdanUpdate', result:'lastXbangdanResult', metric:'replyRequests' },
  xbluev: { name:'xbluev', enabled:'cumulativeListEnabled', limit:'topN',
    stamp:'lastSuccessfulUpdate', result:'lastUpdateResult', metric:'boardRequests' }
};
const hour = 3600000;
const maxHours = 168;
const baseHours = n => Number.isInteger(n) && n >= 1 && n <= maxHours ? n : 12;
const maxStep = base => Math.ceil(Math.log2(maxHours / baseHours(base)));
const pageJitter = (random = Math.random) => Math.floor(random() * 10001);

function intervalHours(base, stats) {
  return Math.min(maxHours, baseHours(base) * 2 ** (stats?.step || 0));
}
function nextStats(previous, count, added, limit, base) {
  if (!Number.isInteger(count) || count < 1 || count > limit ||
      !Number.isInteger(added) || added < 0 || added > count) throw Error('无效的榜单统计');
  const runs = (previous?.runs || 0) + 1;
  let step = Math.min(previous?.step || 0, maxStep(base));
  if (runs > 1 && added / count < 0.05) step++;
  else if (added / count >= 0.10) step--;
  step = Math.max(0, Math.min(step, maxStep(base), runs - 1));
  return { runs, step, count, added, limit };
}
function schedule(state, source) {
  const hours = intervalHours(state.settings.updateHours, state.boardStats?.[source]);
  const last = state[boards[source].stamp] || 0;
  const hold = state.boardHold?.[source] || 0;
  return { hours, hold, next:Math.max(last ? last + hours * hour : 0, hold) };
}
// Only copy known numerical fields from a backup. Cooldowns stay local.
function readBoardStats(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('榜单统计格式无效');
  const result = {};
  for (const name of Object.keys(boards)) {
    if (!Object.hasOwn(input,name)) continue;
    const { runs, step, count, added, limit } = input[name] || {};
    if (![runs,step,count,added,limit].every(Number.isSafeInteger) ||
        runs < 1 || step < 0 || step > Math.min(runs - 1, maxStep(1)) ||
        count < 1 || count > limit || limit > 5000 || added < 0 || added > count) {
      throw Error('榜单统计格式无效');
    }
    result[name] = { runs, step, count, added, limit };
  }
  return result;
}

return { boards, pageJitter, intervalHours, nextStats, schedule, readBoardStats };
})();

// src/ui/base.js
const _m9 = (() => {
const { $ } = _m3;
const { warn } = _m4;

let noteTimer;
function note(message){
  clearTimeout(noteTimer);
  $('note').textContent=message;
  noteTimer=setTimeout(()=>$('note').textContent='',4300);
}
function bind(el,type,where,fn){
  el.addEventListener(type,async event=>{
    try{await fn(event)}catch(e){warn(where,e)}
  });
}
function clearNote() { clearTimeout(noteTimer); }

return { note, bind, clearNote };
})();

// src/sources/rankings.js
const _m2 = (() => {
const { accountKey, delay, parseTerms } = _m3;
const { warn } = _m4;
const { gmRequest } = _m5;
const { rankURL, parseReplyBoard, validRankLimit } = _m6;
const { parseBoardPage } = _m7;
const { boards, nextStats, schedule, pageJitter } = _m8;
const { note } = _m9;

function validateRank(rows, limit = 1000) {
  const seen = new Set();
  if (!validRankLimit(limit) || !rows.length || rows.length > limit) throw Error('昨日评论榜无有效数据或超出上限');
  return rows.map(([username,replies],i) => {
    const key = accountKey(username);
    if (typeof username !== 'string' || !/^\w{1,15}$/.test(username) || seen.has(key) ||
        !Number.isSafeInteger(replies) || replies < 0 || (i && replies > rows[i-1][1])) {
      throw Error('第 '+(i+1)+' 名重复、无效或未降序');
    }
    seen.add(key);
    return { username, replies, rank:i+1, source:'xbangdan' };
  });
}

function createRankings(app, { request = gmRequest, pause = delay, random = Math.random,
    parseBlue = parseBoardPage, notify = warn, now = Date.now } = {}) {
  const { state, save, syncBoards } = app.store;
  const renderStats = () => app.ui.renderStats();
  const reprocessTimeline = () => app.timeline.reprocessTimeline();
  state.accounts = Object.assign(Object.create(null),state.accounts);
  state.boardStats ??= {};
  state.boardHold ??= {};
  if (!state.rank041) {
    mergeRows('xbluev',Object.values(state.cumulativeAccounts || {}),state.lastSuccessfulUpdate || now());
    state.legacyXbangdan = state.xbangdanAccounts;
    state.lastXbangdanUpdate = 0;
    state.lastXbangdanResult = '';
    state.rank041 = true;
  }
  delete state.cumulativeAccounts;
  delete state.xbangdanAccounts;

  function mergeRows(source, rows, time) {
    let added = 0;
    for (const item of rows) {
      const key = accountKey(item.username);
      const current = state.accounts[key];
      if (!current) added++;
      state.accounts[key] = { ...current, username:item.username,
        [source]:{ ...item, addedAt:current?.[source]?.addedAt ?? time, lastSeenAt:time } };
    }
    return added;
  }

  let running = false;
  const progress = {};
  async function update(source, force) {
    const spec = boards[source], options = state.settings;
    const limit = options[spec.limit];
    const { next, hold } = schedule(state,source);
    if (!options[spec.enabled] || (!force && (!options.enabled || now() < next)) || now() < hold) return;
    if (!validRankLimit(limit)) throw Error('无效的榜单抓取上限');
    const revision = app.store.revision;
    let token = state.boardToken;
    const current = () => revision === app.store.revision && !syncBoards?.() && token === state.boardToken &&
      options[spec.limit] === limit && options[spec.enabled] && (force || options.enabled);
    const previous = state.boardStats[source];
    const reply = source === 'xbangdan';
    const pages = reply ? 1 : Math.ceil(limit / 50);
    const seen = new Set();
    let added = 0;
    function checkpoint(reason = '') {
      const count = seen.size;
      if (count) {
        state.boardStats[source] = nextStats(previous,count,added,limit,options.updateHours);
        state[spec.stamp] = now();
        if (!reply) state.lastUpdateAdded = added;
        state[spec.result] = (count < limit ? '部分成功' : '成功')+' · '+count+'/'+limit+' 人 · 新增 '+added+
          (reason ? ' · '+reason : '');
      } else {
        state[spec.result] = '失败 · '+reason+'，保留旧名单';
      }
      const ok = save('boards');
      app.debug?.event('榜单',spec.name+' · '+(ok===false ? '保存失败' :
        count ? '已收 '+count+' · 新增 '+added : '更新失败，保留旧名单'));
      token = state.boardToken;
      return ok !== false;
    }
    try {
      for (let page = 1; page <= pages && seen.size < limit; page++) {
        if (!current()) return;
        const label = reply ? '昨日评论榜' : '第 '+page+' / '+pages+' 页';
        const saved = seen.size ? ' · 已收 '+seen.size+' 人' : '';
        const fixed = page === 1 ? 0 : Math.max(250,Number(options.scrapeDelayMs) || 650);
        const wait = fixed + pageJitter(random);
        progress[source] = label+saved+' · 等待 '+(wait/1000).toFixed(1)+' 秒';
        renderStats();
        await pause(wait);
        if (!current()) return;
        progress[source] = label+saved+' · 读取中';
        renderStats();
        const url = reply ? rankURL :
          'https://xbluev.com/zh/boards?board=posts&view=full'+(page > 1 ? '&page='+page : '');
        let batch;
        try {
          app.metrics.count(spec.metric);
          const raw = await request(url,'text',{ nocache:true, timeout:60000 });
          if (!current()) return;
          if (typeof raw === 'string' && /<(?:!doctype\s+html|html)\b/i.test(raw.slice(0,400)) &&
              /(?:cf-chl-|\/cdn-cgi\/challenge-platform|正在进行安全验证|Just a moment\.\.\.)/i.test(raw.slice(0,12000))) {
            throw Error('站点要求验证，可自行访问该站后重试');
          }
          const rows = reply ? validateRank(parseReplyBoard(raw,limit),limit)
            : parseBlue(raw).sort((a,b) => a.rank - b.rank);
          batch = [];
          for (const row of rows) {
            if (!row || typeof row.username !== 'string' || !/^\w{1,15}$/.test(row.username) ||
                !Number.isSafeInteger(row.rank) || row.rank < 1 ||
                (!reply && (!Number.isSafeInteger(row.dailyPosts) || row.dailyPosts < 0))) continue;
            const key = accountKey(row.username);
            if (seen.has(key)) continue;
            seen.add(key);
            batch.push(row);
            if (seen.size === limit) break;
          }
          if (!batch.length) throw Error(rows.length ? '没有新的有效行' : '未解析到账号');
        } catch (error) {
          if (!current()) return;
          const retry = Number(error.retryAfter) || (error.status === 429 ? 1800 : 0);
          if (retry > 0 && Number.isFinite(retry)) state.boardHold[source] = now() + retry * 1000;
          const problem = error.status === 403 ? Error('HTTP 403，访问受限，请检查站点验证') : error;
          checkpoint(label+' · '+problem.message);
          if (!seen.size) notify(spec.name,problem);
          return;
        }
        added += mergeRows(source,batch,now());
        delete state.boardHold[source];
        // If the tab closes between pages the valid prefix is already durable.
        if (!checkpoint()) return;
      }
    } finally {
      delete progress[source];
      renderStats();
      if (seen.size && revision === app.store.revision) reprocessTimeline();
    }
  }

  async function refresh(force = false) {
    if (running) return;
    running = true;
    async function run() {
      if (syncBoards?.()) reprocessTimeline();
      const revision = app.store.revision;
      // Fixed order gives a shared new handle to exactly one source per run.
      for (const [source,spec] of Object.entries(boards)) {
        if (revision !== app.store.revision) break;
        try { await update(source,force); }
        catch (e) { notify(spec.name,e); }
        const { hours } = schedule(state,source);
        const last = state[spec.stamp];
        if (state.settings[spec.enabled] && last && now()-last > hours*7200000) {
          notify(spec.name,'累计名单已超过两个更新周期未更新');
        }
      }
    }
    try {
      renderStats();
      const locks = globalThis.navigator?.locks;
      if (locks?.request) {
        await locks.request('xtf-board-refresh',{ifAvailable:true},lock => {
          if (lock) return run();
          if (force) note('其他标签页正在更新榜单');
        });
      } else await run();
    } catch (e) { notify('名单更新',e); }
    finally { running = false; renderStats(); }
  }
  function importAccounts(text) {
    syncBoards?.();
    const next=Object.assign(Object.create(null),state.accounts);
    const now=Date.now();
    const touched=new Set();
    let skippedLegacy=false;
    const add=(handle,source,meta={})=>{
      if(typeof handle!=='string'||!/^@?\w{1,15}$/.test(handle)) throw Error('账号格式有误，未合并');
      const key=accountKey(handle);
      if(!next[key]?.[source]){
        next[key]={...next[key],username:next[key]?.username||handle.replace(/^@/,''),
          [source]:{...meta,username:handle.replace(/^@/,''),addedAt:Number(meta.addedAt)||now}};
      }
      touched.add(key);
    };
    const list=(input,source)=>{
      if(!input||typeof input!=='object') throw Error('名单内容无效');
      for(const [k,v] of Object.entries(input)) {
        if(typeof v==='string') add(v,source);
        else if(v&&typeof v==='object') add(v.username||k,source,v);
        else throw Error('账号记录无效');
      }
    };
    if(/^[{\[]/.test(text)){
      const data=JSON.parse(text);
      if(data.accounts && typeof data.accounts==='object'){
        for(const [key,row] of Object.entries(data.accounts)) {
          if(!row || !['xbluev','xbangdan','manual'].some(s=>row[s])) throw Error('缺少名单来源');
          for(const source of ['xbluev','xbangdan','manual']){
            if(row[source])add(row.username||key,source,row[source]);
          }
        }
      }else if(data.xbluev||data.xbangdan) {
        if(data.xbluev)list(data.xbluev,'xbluev');
        skippedLegacy=!!data.xbangdan;
        // Version 0.4.0 stored the unfiltered default board. Keep it out of active rules.
        if(!data.xbluev)throw Error('旧版默认榜不属于昨日评论榜，未导入');
      }else list(data,'manual');
    }else list(parseTerms(text),'manual');
    if(!touched.size)throw Error('没有可导入的账号');
    const newCount=Object.keys(next).length-Object.keys(state.accounts).length;
    if(!confirm('合并 '+touched.size+' 个账号，新增 '+newCount+' 个？已有记录会保留。'+
      (skippedLegacy?'旧版 X榜单默认榜将跳过。':'')))return;
    state.accounts=next;
    const saved=save('boards');
    renderStats();
    reprocessTimeline();
    if(saved)note('已合并，新增 '+newCount+' 个账号');
  }
  return { refresh, importAccounts, get running(){return running}, progress, mergeRows };
}

return { createRankings, validateRank };
})();

// src/following/identity.js
const _m11 = (() => {
// Only use controls for the signed-in account. A profile URL, post author,
// suggestion or the first account in a menu is not evidence of who is signed in.
const ignored = 'main,article,[role="article"],[data-testid="tweet"],aside,[role="menu"],[role="dialog"],#xtf-panel,[hidden],[aria-hidden="true"]';
const profileLabel = /^(?:profile|my profile|个人资料|個人資料|个人主页|個人主頁|个人档案|個人檔案|我的主页|我的主頁|プロフィール)$/i;
const menuLabel = /^(?:account menu|switch accounts|账号菜单|帳號選單|账户菜单|帐户菜单|切换账号|切換帳號|アカウントメニュー)$/i;
const clean = s => (s || '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,'').trim();

function profileKey(link) {
  try {
    const url = new URL(link.getAttribute('href'),location.origin);
    if (!/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.origin)) return '';
    const key = url.pathname.match(/^\/@?(\w{1,15})\/?$/)?.[1].toLowerCase();
    if (key && !/^(?:i|home|explore|compose|messages|notifications|settings|search|bookmarks|profile|login|logout)$/.test(key)) return key;
  } catch { /* Partially rendered or malformed link. */ }
  return '';
}

function loginIdentity() {
  const names = new Set();
  const add = key => { if (key) names.add(key.toLowerCase()); };
  function switcher(el) {
    // A compact sidebar can show only the avatar. A display name can itself
    // look like a handle, so require agreement if both are present.
    for (const avatar of el.querySelectorAll('[data-testid^="UserAvatar-Container-"]')) {
      const key=avatar.dataset.testid.match(/^UserAvatar-Container-(\w{1,15})$/i)?.[1];
      if (key && !/^(undefined|null|unknown)$/i.test(key)) add(key);
    }
    for (const node of [el,...el.querySelectorAll('span,bdi,[dir="ltr"]')]) {
      add(clean(node.textContent).match(/^@(\w{1,15})$/)?.[1]);
    }
    for (const label of [el.getAttribute('aria-label'),el.title]) {
      add(clean(label).match(/(?:^|[\s,，:：])@(\w{1,15})(?=$|[\s,，])/i)?.[1]);
    }
  }
  for (const node of document.querySelectorAll('[data-testid="AppTabBar_Profile_Link"],[data-testid="SideNav_AccountSwitcher_Button"]')) {
    if (node.closest(ignored)) continue;
    if (node.dataset.testid==='SideNav_AccountSwitcher_Button') switcher(node);
    else {
      const a = node.closest('a[href]') || node.querySelector('a[href]');
      if (a) add(profileKey(a));
    }
  }
  if (!names.size) {
    // Alternate layouts may remove both testing ids, while retaining accessible
    // navigation labels. Do not infer identity from an arbitrary profile link.
    for (const nav of document.querySelectorAll('[role="banner"],header,nav,[role="navigation"]')) {
      if (nav.closest(ignored)) continue;
      for (const el of nav.querySelectorAll('a[href],button[aria-label],[role="button"][aria-label]')) {
        if (el.closest(ignored)) continue;
        const label=clean(el.getAttribute('aria-label'));
        if (el.matches('a[href]')) {
          if ([label,clean(el.title),clean(el.textContent)].some(s=>profileLabel.test(s))) add(profileKey(el));
        } else if (menuLabel.test(label.split(/[，,:：]/)[0].trim())) switcher(el);
      }
    }
  }
  return { user:names.size===1 ? names.values().next().value : '', conflict:names.size>1 };
}
function currentUser() { return loginIdentity().user; }

return { currentUser, loginIdentity };
})();

// src/metadata/extract.js
const _m13 = (() => {
// Accept explicit user fields only. A tweet has its own created_at, and an
// author's following count is not a relationship with the current viewer.
function parseDate(value) {
  if (typeof value === 'string' && /^\d{12,13}$/.test(value)) value = Number(value);
  const t = typeof value === 'number' ? value :
    typeof value === 'string' && value.length <= 80 ? Date.parse(value) : NaN;
  if (Number.isFinite(t) && t >= Date.UTC(2006,0,1) && t <= Date.now() + 60000) {
    return new Date(t).toISOString();
  }
}
function userFields(user) {
  if (!user || typeof user !== 'object') return null;
  if (user.__typename && user.__typename !== 'User') return null;
  const legacy = user.legacy || user;
  const core = user.core || {};
  const name = core.screen_name ?? legacy.screen_name ?? user.screen_name ??
    (user.public_metrics || user.__typename === 'User' ? user.username : undefined);
  if (typeof name !== 'string' || !/^\w{1,15}$/.test(name)) return null;
  const out = { key: name.toLowerCase() };
  const id = user.rest_id ?? user.id_str ?? legacy.id_str;
  if (typeof id === 'string' && /^\d{1,24}$/.test(id)) out.id = id;
  const bio = user.profile_bio?.description ?? legacy.description;
  if (typeof bio === 'string') out.bio = bio.slice(0,2048);
  // Only exact lifetime counters on this user. A missing/invalid modern
  // field must not mask an exact count or date in another representation.
  for (const number of [user.tweet_counts?.tweets,legacy.statuses_count,user.statuses_count,
    user.public_metrics?.tweet_count,user.tweet_counts?.statuses_count]) {
    if ((typeof number === 'number' || typeof number === 'string' && /^\d+$/.test(number))
        && Number.isSafeInteger(+number) && +number >= 0) {
      out.statusesCount = +number;
      break;
    }
  }
  const created = parseDate(core.created_at_ms) || parseDate(core.created_at) ||
    parseDate(legacy.created_at) || parseDate(user.created_at_ms) || parseDate(user.created_at);
  if (created) out.createdAt = created;
  const blue = user.verification?.is_blue_verified ?? user.is_blue_verified ?? legacy.is_blue_verified;
  if (typeof blue === 'boolean') out.blueVerified = blue;
  const following = user.relationship_perspectives?.following ?? legacy.following ?? user.following;
  if (typeof following === 'boolean') out.following = following;
  return out;
}

// Bounded traversal handles instructions, modules, quotes, reposts and REST
// globalObjects.users. Never combine fields from two different user nodes.
function extractUsers(root, action = '', keyById = () => undefined, onTweet) {
  if (!root || typeof root !== 'object') return [];
  const rows = new Map();
  if (action && !root.errors?.length) {
    const target = root.data?.create_friendship?.user_results?.result ??
                   root.data?.destroy_friendship?.user_results?.result ?? root.user ?? root;
    const id = target?.rest_id ?? target?.id_str;
    const known = typeof id === 'string' && keyById(id);
    const row = userFields(target) || (known ? { key:known, id } : null);
    if (!row) return [];
    if (row.following === undefined && !target.follow_request_sent && !target.legacy?.follow_request_sent &&
        !target.relationship_perspectives?.follow_request_sent) {
      row.following = action === 'follow';
    }
    return [row];
  }
  if (action) return [];
  const stack = [root];
  let visited = 0;
  while (stack.length && ++visited <= 60000 && rows.size < 1500) {
    const node = stack.pop();
    if (onTweet && node.core?.user_results) onTweet(node);
    const row = userFields(node);
    if (row && Object.keys(row).length > 1) {
      const existing = rows.get(row.key);
      if (!existing || !existing.id || !row.id || existing.id === row.id) {
        rows.set(row.key, { ...existing, ...row });
      }
      continue; // Do not reinterpret nested core/legacy as independent authors.
    }
    for (const [k,v] of Object.entries(node)) {
      if (k === 'entities' || k === 'extended_entities' || k === 'binding_values') continue;
      if (v && typeof v === 'object' && stack.length < 60000) stack.push(v);
    }
  }
  return [...rows.values()];
}

return { extractUsers, userFields, parseDate };
})();

// src/metadata/network.js
const _m14 = (() => {
// Passive, read-only JSON tap shared by the timeline and the one-off import tab.
// Each caller selects only the operations it needs, before any body is copied.
const maxSize = 6 * 1024 * 1024;

async function boundedText(response) {
  if (Number(response.headers.get('content-length')) > maxSize) return null;
  const reader = response.clone().body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let size = 0, text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      if ((size += value.byteLength) > maxSize) return null;
      text += decoder.decode(value,{stream:true});
    }
  } finally {
    if (size > maxSize) reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function observeJSON(page, { beginRead, matches, consume, skipped = () => {}, failed = () => {} }) {
  const installed = [];
  const read = (value,ticket) => {
    if (value == null || (typeof value === 'string' && value.length > maxSize)) return skipped();
    try { consume(value,ticket); } catch { skipped(); }
  };
  function expose(fn) {
    return typeof exportFunction === 'function' && page !== window ? exportFunction(fn,page) : fn;
  }
  function attach(obj, key, wrapper, label) {
    const proxied = expose(wrapper);
    obj[key] = proxied;
    if (obj[key] === proxied) installed.push({ obj, key, proxied, label });
  }

  // Never await extraction on the critical path. Return the original promise,
  // response, XHR instance, status, events and errors unchanged.
  try {
    const original = page.fetch;
    if (typeof original === 'function') {
      attach(page,'fetch',function fetch(input) {
        const promise = Reflect.apply(original,this,arguments);
        try {
          const url = typeof input === 'string' ? input : input?.url ?? input?.href;
          const ticket = beginRead(url);
          if (ticket) promise.then(res => {
            if (res.url && !matches(res.url,ticket)) return;
            if (!res.ok) return failed(ticket,res.status);
            return boundedText(res).then(text => read(text,ticket));
          }, () => {}).catch(skipped);
        } catch { skipped(); }
        return promise;
      },'Fetch');
    }
  } catch { /* A locked-down page can still use the DOM and profile fallback. */ }

  try {
    const proto = page.XMLHttpRequest.prototype;
    const original = proto.open;
    const listeners = new WeakMap();
    attach(proto,'open',function open(method, url) {
      const result = Reflect.apply(original,this,arguments);
      try {
        const old = listeners.get(this);
        if (old) this.removeEventListener('load',old);
        const ticket = beginRead(url);
        if (ticket) {
          const onLoad = expose(() => {
            try {
              if (this.responseURL && !matches(this.responseURL,ticket)) return;
              if (this.status < 200 || this.status >= 300) return failed(ticket,this.status);
              if (Number(this.getResponseHeader('content-length')) > maxSize) return skipped();
              if (this.responseType === 'json') read(this.response,ticket);
              else if (!this.responseType || this.responseType === 'text') read(this.responseText,ticket);
            } catch { skipped(); }
          });
          listeners.set(this,onLoad);
          this.addEventListener('load',onLoad,{once:true});
        }
      } catch { skipped(); }
      return result;
    },'XHR');
  } catch { /* Fetch and XHR are independent. */ }

  return () => installed.filter(({obj,key,proxied}) => {
    try { return obj[key] === proxied; } catch { return false; }
  }).map(x => x.label);
}

return { observeJSON };
})();

// src/following/web.js
const _m12 = (() => {
const { userFields } = _m13;
const { observeJSON } = _m14;

const userId = value => typeof value === 'string' && /^\d{1,24}$/.test(value) ? value : '';

// Match only the exact operation for the current step. The optional numeric
// target helps reject an unrelated prefetch. Never retain the request URL.
function followOperation(url,origin,job) {
  try {
    const u = new URL(url,origin);
    if (!/^https:\/\/(?:api\.)?(?:x|twitter)\.com$/.test(u.origin)) return;
    const op = u.pathname.match(/^\/(?:i\/api\/)?graphql\/(?:[\w-]+\/)?(\w+)\/?$/)?.[1];
    if (job.stage === 'count') {
      if (op==='UserByScreenName' || op==='UserByRestId') return {op};
      return;
    }
    if (job.stage!=='list' || op!=='Following') return;
    const raw = u.searchParams.get('variables');
    let target = '';
    if (raw) {
      if (raw.length>16384) return;
      const vars = JSON.parse(raw);
      if (vars.userId != null && !(target=userId(vars.userId))) return;
    }
    if (job.ownerId && target && job.ownerId!==target) return;
    return {op,target};
  } catch { return; }
}

function profileSummary(body,owner) {
  const node=body?.data?.user?.result;
  const user=userFields(node);
  if (body?.errors?.length || !user || user.key!==owner) return;
  const count=node.legacy?.friends_count ?? node.relationship_counts?.following ?? node.public_metrics?.following_count;
  return { id:user.id, count:Number.isSafeInteger(count) && count>=0 ? count : null };
}

// Read only top-level list items, never the full response user graph.
// A recommendation, bio mention, ad, follower or a pending request is not a row.
function webFollowing(body, job, target='') {
  const owner=body?.data?.user?.result;
  if (!owner || body?.errors?.length) return [];
  const key=userFields(owner)?.key;
  const id=userId(owner.rest_id);
  if (key && key!==job.owner) return [];
  if (new Set([job.ownerId,target,id].filter(Boolean)).size>1) return [];
  const verified = key===job.owner || !!(job.ownerId && (id===job.ownerId || target===job.ownerId));
  const timeline=owner.timeline ?? owner.timeline_v2;
  const instructions=timeline?.timeline?.instructions ?? timeline?.instructions;
  if (!Array.isArray(instructions)) return [];
  const names=new Set();
  for (const instruction of instructions) {
    if (!instruction || instruction.type && !['TimelineAddEntries','TimelinePinEntry','TimelineReplaceEntry'].includes(instruction.type)) continue;
    const entries=Array.isArray(instruction.entries)?instruction.entries:[instruction.entry];
    for (const entry of entries) {
      const match=entry?.entryId?.match?.(/^user-(\d+)$/);
      const item=entry?.content?.itemContent;
      if (!match || !item || (item.itemType && item.itemType!=='TimelineUser') ||
          (item.userDisplayType && item.userDisplayType!=='User') ||
          item.promotedMetadata || entry.content.promotedMetadata) continue;
      const node=item.user_results?.result;
      const user=userFields(node);
      if (!user || user.key===job.owner || (user.id && user.id!==match[1]) ||
          user.following===false || node.legacy?.follow_request_sent || node.relationship_perspectives?.follow_request_sent) continue;
      if (user.following===true || (verified && user.id===match[1])) names.add(user.key);
    }
  }
  return [...names];
}

function listenFollowing(page,job) {
  const result={jobId:job.id, profile:null, names:new Set(), error:''};
  const expected='/'+job.owner+(job.stage==='list'?'/following':'');
  const active=()=>['https://x.com','https://twitter.com'].includes(location.origin) &&
    location.pathname.toLowerCase().replace(/\/$/,'')===expected &&
    location.hash==='#xtf-follow-'+job.id;
  const select=url=>active() && followOperation(url,location.origin,job);
  observeJSON(page,{
    beginRead:select,
    matches(url,ticket) {
      const final=select(url);
      return final?.op===ticket.op && (!ticket.target || !final.target || ticket.target===final.target);
    },
    consume(value,ticket) {
      if(!active())return;
      const body=typeof value==='string'?JSON.parse(value):value;
      if(job.stage==='count') {
        const info=profileSummary(body,job.owner);
        if(info)result.profile=info;
      } else {
        for(const name of webFollowing(body,job,ticket.target))result.names.add(name);
      }
    },
    failed(ticket,status) {
      if(!active() || ticket.op!=='Following')return;
      if(status===429)result.error='关注列表触发 HTTP 429 限流，请稍后再试';
      if(status===401 || status===403)result.error='无法读取关注列表，请检查登录状态（HTTP '+status+'）';
    }
  });
  return result;
}

return { followOperation, profileSummary, webFollowing, listenFollowing };
})();

// src/following/worker.js
const _m10 = (() => {
const { currentUser } = _m11;
const { delay } = _m3;
const { warn } = _m4;
const { listenFollowing } = _m12;

// Read only the logged-in user's profile and Following tab. No cookies or API tokens.
const followJobKey='xtf_follow_job_08';
const followExpiry=45*60000;
function readFollowingCount(owner){
  const root=document.querySelector('[data-testid="primaryColumn"]')||document.querySelector('main');
  const a=[...root?.querySelectorAll('a[href]')||[]].find(el=>!el.closest('article') &&
    el.pathname.toLowerCase().replace(/\/$/,'')==='/'+owner+'/following');
  if(!a)return null;
  // For a compact count, prefer the exact accessible label / native tooltip, never round.
  const labels=[a.title,a.getAttribute('aria-label'),...[...a.querySelectorAll('[title],[aria-label]')].flatMap(el=>[el.title,el.getAttribute('aria-label')]),a.textContent];
  if(/\d[.,\d]*\s*([kmb]|万|萬|亿|億|千)/i.test(a.textContent)){
    if(!a.dataset.xtfHover){
      a.dataset.xtfHover='1';
      const child=a.querySelector('span')||a;
      child.dispatchEvent(new MouseEvent('mouseover',{bubbles:true,view:window}));
    }
    const tip=document.getElementById(a.getAttribute('aria-describedby')||'');
    if(tip)labels.push(tip.textContent);
  }
  for(const label of labels){
    if(!label)continue;
    const s=label.normalize('NFKC').replace(/[\s\u200e\u200f]/g,'');
    if(/\d(?:[.,]\d+)?(?:[kmb]|万|萬|亿|億|千|百)/i.test(s))continue;
    const m=s.match(/^[^\d]*?(\d{1,3}(?:[,.'’]\d{3})+|\d+)[^\d]*$/);
    if(m)return Number(m[1].replace(/\D/g,''));
  }
  return null;
}
function followingHandles(){
  const root=document.querySelector('[data-testid="primaryColumn"]')||document.querySelector('main');
  const names=[];
  for(const cell of root?.querySelectorAll('[data-testid="UserCell"]')||[]){
    if(cell.closest('article,aside,[data-testid="sidebarColumn"]'))continue;
    // Require a positive following marker. Never use all profile links in the list:
    // unconfirmed entries, suggested users and accounts mentioned in bios may also be present.
    const button=cell.querySelector('[data-testid$="-unfollow"],[data-testid="unfollow"]') ||
      [...cell.querySelectorAll('button,[role="button"]')].find(btn=>
        [btn.getAttribute('aria-label'),btn.textContent].some(s=>
          /^(following|unfollow|已关注|正在关注|取消关注|已關注|正在關注|取消關注|正在跟随|正在跟隨|フォロー中|フォロー解除)(?:$|[\s@：:])/i.test((s||'').trim())));
    if(!button)continue;
    const marked=button.getAttribute('aria-label')?.match(/(?:^|[^\w@])@(\w{1,15})(?!\w)/)?.[1]?.toLowerCase();
    const links=new Set(),labels=new Set();
    for(const a of cell.querySelectorAll('a[href]')){
      if(a.closest('[data-testid="UserDescription"]')||!/^(?:www\.)?(?:x|twitter)\.com$/i.test(a.hostname))continue;
      const user=a.pathname.match(/^\/(\w{1,15})\/?$/)?.[1]?.toLowerCase();
      if(!user||['home','i','explore','search','messages','notifications'].includes(user))continue;
      links.add(user);
      if(a.textContent.trim().toLowerCase()==='@'+user)labels.add(user);
    }
    if(marked&&(!links.size||links.has(marked)))names.push(marked);
    else if(labels.size===1)names.push([...labels][0]);
    else if(links.size===1)names.push([...links][0]);
  }
  return names;
}
async function followWorker(job,reader){
  const {id,owner}=job;
  const valid=()=>{
    const active=GM_getValue(followJobKey,null);
    return active?.id===id&&!active.done&&!active.cancelled&&Date.now()-job.time<followExpiry;
  };
  const send=patch=>{if(valid())GM_setValue(followJobKey,{...job,...patch})};
  const line=document.createElement('div'),status=document.createElement('span'),cancel=document.createElement('button');
  line.style.cssText='position:fixed;top:8px;right:8px;z-index:2147483646;background:#10171e;color:#fff;padding:12px;border:1px solid #536471;border-radius:14px;font:14px system-ui';
  cancel.textContent='取消';cancel.style.cssText='margin-left:10px;border:0;color:#60baff;background:none;cursor:pointer';
  line.append(status,cancel);
  cancel.onclick=()=>{send({done:true,cancelled:true});line.remove()};
  const expectedPath='/'+owner+(job.stage==='list'?'/following':'');
  const guard=()=>{
    if(location.pathname.toLowerCase().replace(/\/$/,'')!==expectedPath)throw Error('关注同步页面发生跳转');
    const who=currentUser();
    if(who&&who!==owner)throw Error('登录账号发生变化');
    return who===owner;
  };
  try{
    while(!document.body)await delay(100);
    if(!valid())return;
    send({started:true});
    document.body.append(line);
    status.textContent='正在读取 @'+owner+' 的关注列表…';
    let ready=false;
    for(let i=0;i<45&&valid();i++){
      if(guard()){ready=true;break}
      await delay(600);
    }
    if(!valid())return;
    if(!ready)throw Error('未能确认登录账号');
    if(job.stage==='count'){
      let expected=null,stable=0;
      for(let i=0;i<36&&valid();i++){
        if(guard()){
          const visible=readFollowingCount(owner);
          const fromAPI=reader?.profile?.count;
          if(visible!=null && fromAPI!=null && visible!==fromAPI) {
            stable=0;expected=null;
            await delay(600);continue;
          }
          const n=fromAPI??visible;
          stable=n!==null&&n===expected?stable+1:0;
          expected=n;
          if(stable>=2 && (n>0||i>=7))break;
        }
        await delay(600);
      }
      if(!valid())return;
      if(expected===null||stable<2)throw Error('未读到精确关注数，无法核对完整性');
      if(!expected){send({expected:0,done:true,rows:[],source:reader?.profile?.count===0?'web':'dom'});return}
      send({stage:'list',expected,ownerId:reader?.profile?.id,count:0,started:false,opened:Date.now()});
      location.replace('/'+owner+'/following#xtf-follow-'+id);
      return;
    }
    const seen=new Set();
    let apiCount=0,apiIssue='';
    let lastGrowth=Date.now(),lastMove=lastGrowth,lastY=window.scrollY,lastHeight=0;
    let reverseAt=0,topAt=0,lastReport='',finishEarly=false,completed=false;
    const merge=document.createElement('button');
    merge.textContent='只合并已读';
    merge.style.cssText=cancel.style.cssText;
    merge.hidden=true;
    merge.onclick=()=>{
      if(completeOrStopped()||!seen.size)return;
      finishEarly=true;
      merge.disabled=true;
    };
    const completeOrStopped=()=>completed||!valid();
    line.insertBefore(merge,cancel);
    line.style.maxWidth='calc(100vw - 32px)';
    const sample=()=>{
      if(completed||location.pathname.toLowerCase().replace(/\/$/,'')!==expectedPath || currentUser()!==owner)return;
      const n=seen.size;
      if(reader?.names.size && apiCount!==reader.names.size){
        for(const name of reader.names)seen.add(name);
        apiCount=reader.names.size;
      }
      if(apiCount<job.expected)for(const name of followingHandles())if(name!==owner)seen.add(name);
      if(n!==seen.size)lastGrowth=Date.now();
    };
    // Observe cells between scroll steps, including delayed follow buttons and recycled rows.
    const watch=new MutationObserver(changes=>{
      if(changes.some(m=>!line.contains(m.target))) sample();
    });
    watch.observe(document.querySelector('[data-testid="primaryColumn"]')||document.querySelector('main')||document.body,
      {childList:true,subtree:true,attributes:true,attributeFilter:['aria-label','data-testid','href']});
    const publish=phase=>{
      const msg=phase+' · '+seen.size+' / '+job.expected+(apiCount?' · API '+apiCount:'');
      if(msg===lastReport)return;
      lastReport=msg;
      status.textContent='@'+owner+' · '+msg;
      merge.hidden=!seen.size||seen.size>=job.expected;
      send({started:true,count:seen.size,phase,apiCount});
    };
    const finish=partial=>{
      completed=true;
      const count=seen.size;
      if(count>job.expected)throw Error('关注人数已变化，请重新同步');
      if(!count)throw Error('未读到已关注账号，原名单保留');
      if(!guard())throw Error('登录账号发生变化');
      const incomplete=partial&&count<job.expected;
      const source=apiCount?(apiCount===count?'web':'mixed'):'dom';
      send({started:true,count,rows:[...seen],done:true,source,issue:apiIssue,partial:incomplete,mergeNow:incomplete&&finishEarly});
      merge.remove();cancel.remove();
      status.textContent=incomplete?'已读 '+count+' / '+job.expected+' 人，返回原标签页查看白名单':'同步完成，正在返回原标签页';
    };
    try{
      while(!completeOrStopped()){
        if(!guard())throw Error('无法继续确认登录账号');
        sample();
        if(seen.size>=job.expected){finish(false);return}
        if(reader?.error){
          apiIssue=reader.error;
          if(seen.size){finish(true);return}
          throw Error(apiIssue);
        }
        if(finishEarly){finish(true);return}
        const now=Date.now(),page=document.scrollingElement||document.documentElement;
        const y=Math.max(0,window.scrollY),height=page.scrollHeight;
        const bottom=height-y-innerHeight<=8;
        const loading=!!document.querySelector('[data-testid="primaryColumn"] [role="progressbar"],main [aria-busy="true"]');
        if(Math.abs(y-lastY)>2||height!==lastHeight){
          lastMove=now;lastY=y;lastHeight=height;
        }
        const stable=now-Math.max(lastGrowth,lastMove);
        if(!seen.size && now-lastGrowth>18000)throw Error('没有读到有效关注条目，请检查页面登录状态或加载提示');
        if(!reverseAt && seen.size && ((bottom&&stable>=(loading?9000:3500))||stable>=11000||now-lastGrowth>22000)){
          reverseAt=now;
        }
        if(reverseAt){
          // One bounded reverse pass. Do not interpret the missing handles as unfollows.
          if(y<=4){if(!topAt)topAt=now}else topAt=0;
          if((topAt&&now-topAt>=1300)||now-reverseAt>=18000||now-Math.max(lastMove,reverseAt)>3600){
            finish(true);return;
          }
          publish('回扫补漏，最多 '+Math.ceil((18000-now+reverseAt)/1000)+' 秒');
          if(y>4)window.scrollBy({top:-Math.max(100,Math.floor(innerHeight*0.74)),behavior:'instant'});
          await delay(240);
        }else{
          publish(!seen.size?'等待关注列表':bottom?'已到底，核对中':apiCount?'等待下一页':'读取关注列表');
          if(seen.size)window.scrollBy({top:Math.max(100,Math.floor(innerHeight*0.60)),behavior:'instant'});
          await delay(540);
        }
      }
    }finally{completed=true;watch.disconnect()}
  }catch(e){send({error:e.message,done:true});status.textContent=e.message}
}
function currentJob(pending=false){
  if(!pending && !location.hash.startsWith('#xtf-follow-'))return;
  const job=GM_getValue(followJobKey,null);
  if(job && !job.done && ['count','list'].includes(job.stage) && (pending || location.hash==='#xtf-follow-'+job.id) &&
      /^\w{1,15}$/.test(job.owner)&&Date.now()-job.time<followExpiry)return job;
}
function prepareFollowWorker(){
  try{
    const job=currentJob(location.protocol==='about:' && !!window.opener);
    if(!job?.readWeb)return;
    return listenFollowing(typeof unsafeWindow==='undefined'?window:unsafeWindow,job);
  }
  catch{ /* The DOM fallback can still read the list. */ }
}
function launchFollowWorker(reader){
  const job=currentJob();
  if(job){
    followWorker(job,reader?.jobId===job.id?reader:null).catch(e=>warn('读取关注名单',e));
    return true;
  }
}

return { currentUser, followJobKey, followExpiry, prepareFollowWorker, launchFollowWorker };
})();

// src/following/official.js
const _m16 = (() => {
// Optional, explicitly invoked X API v2 client. The default importer never
// uses this client. Never put the user's OAuth token in the page, GM storage,
// URLs, progress reports, exported configuration or error messages.
const root='https://api.x.com/2/users/';
const handle=value=>typeof value==='string' && /^\w{1,15}$/.test(value) ? value.toLowerCase() : '';
const id=value=>typeof value==='string' && /^\d{1,19}$/.test(value) ? value : '';

function chooseTokenFile() {
  // Keep the picker detached. Its file and change event do not enter the
  // website's document, including form listeners and configuration trackers.
  const picker=document.createElement('input');
  picker.type='file';
  picker.accept='.txt,text/plain';
  return new Promise(resolve=>{
    picker.oncancel=()=>resolve(null);
    picker.onchange=()=>{
      const file=picker.files?.[0];
      picker.value='';
      resolve(file||null);
    };
    picker.click();
  });
}
async function readToken(file){
  if(!file || !file.size || file.size>8192)throw Error('请选择只含 OAuth 2.0 用户访问令牌的 TXT 文件');
  let value;
  try{value=(await file.text()).trim().replace(/^Bearer[ \t]+/i,'')}
  catch{throw Error('无法读取令牌文件')}
  if(!/^[A-Za-z0-9._~+/%=-]{10,8192}$/.test(value))throw Error('令牌格式有误，请使用仅含一行用户访问令牌的 TXT 文件');
  return value;
}

function statusError(status) {
  const hint={
    401:'令牌已失效或不是 OAuth 2.0 用户访问令牌',
    402:'请检查开发者账户的 API 额度',
    403:'请检查用户授权和 follows.read、users.read、tweet.read 权限',
    429:'请求受限，已停止同步，请稍后再试'
  };
  const code=Number.isInteger(status)&&status>=100&&status<600?status:0;
  return 'X 官方 API'+(code?' HTTP '+code:'')+' · '+(hint[code]||'读取失败，原名单保留');
}

// Return only parsed JSON or a fixed error. Never log a transport exception,
// request headers, an error body, a URL with a cursor, or any token material.
function readJSON(path,token,signal) {
  if(!/^(?:me|\d{1,19}\/following)\?/.test(path))throw Error('关注 API 路径无效');
  const url=root+path;
  return new Promise((resolve,reject)=>{
    let req,done=false;
    function settle(error,value) {
      if(done)return;
      done=true;
      clearTimeout(timer);
      signal.removeEventListener('abort',stop);
      if(error)reject(Error(error));else resolve(value);
    }
    function stop(){
      settle(signal.aborted?'同步已取消':'X 官方 API 请求超时，原名单保留');
      try{req?.abort?.()}catch{ /* The callback is already detached. */ }
    }
    const timer=setTimeout(stop,30000);
    if(signal.aborted){stop();return}
    signal.addEventListener('abort',stop,{once:true});
    try{
      req=GM_xmlhttpRequest({
        method:'GET',url,anonymous:true,redirect:'error',timeout:25000,responseType:'text',
        headers:{Accept:'application/json',Authorization:'Bearer '+token},
        onload:r=>{
          if(done)return;
          if(r.status!==200){settle(statusError(r.status));return}
          if(r.finalUrl && r.finalUrl!==url){settle('X 官方 API 地址发生变化，已停止同步');return}
          try{
            const raw=r.responseText??r.response;
            if(typeof raw!=='string' || raw.length>6*1024*1024)throw Error();
            const response=JSON.parse(raw);
            if(!response || typeof response!=='object' || Array.isArray(response))throw Error();
            settle(null,response);
          }catch{settle('X 官方 API 返回格式异常，原名单保留')}
        },
        onerror:()=>settle('无法连接 X 官方 API，请检查网络和油猴权限'),
        onabort:()=>settle('X 官方 API 请求中断'),
        ontimeout:()=>settle('X 官方 API 请求超时')
      });
    }catch{settle('X 官方 API 请求未能启动，请检查油猴权限')}
  });
}

async function readFollowingV2(owner,get,progress=()=>{}) {
  const me=await get('me?user.fields=public_metrics');
  const actor=me?.data,expected=actor?.public_metrics?.following_count;
  const account=id(actor?.id);
  if(me?.errors?.length || !account || !Number.isSafeInteger(expected) || expected<0)
    throw Error('未能从 X 官方 API 核对账号与关注数，未覆盖原名单');
  if(handle(actor.username)!==owner)
    throw Error('授权账号与当前登录的 X 账号不一致，已停止同步');
  const names=new Map(),accounts=new Map(),cursors=new Set();
  let cursor='',pages=0;
  while(expected>0){
    if(++pages>expected+1)throw Error('关注分页超出预期，原名单保留');
    progress(pages,names.size,expected);
    const page=await get(account+'/following?max_results=1000&user.fields=username'+
      (cursor?'&pagination_token='+encodeURIComponent(cursor):''));
    const rows=page?.data??[],meta=page?.meta;
    if(!Array.isArray(rows)||!meta||meta.result_count!==rows.length||rows.length>1000||page.errors?.length)
      throw Error('关注分页返回异常，原名单保留');
    const before=names.size;
    for(const row of rows){
      const key=handle(row?.username),uid=id(row?.id);
      if(!key || !uid || key===owner || uid===account ||
         (names.has(key) && names.get(key)!==uid) || (accounts.has(uid) && accounts.get(uid)!==key))
        throw Error('关注列表中有无法确认的账号，原名单保留');
      names.set(key,uid);accounts.set(uid,key);
    }
    if(names.size>expected)throw Error('关注人数已变化，原名单保留');
    const next=meta.next_token;
    if(next==null || next==='')break;
    if(typeof next!=='string' || next.length>4096 || cursors.has(next) || before===names.size)
      throw Error('关注分页没有进展，已停止请求，原名单保留');
    cursors.add(next);
    cursor=next;
  }
  if(expected && !names.size)throw Error('未读到已关注账号，原名单保留');
  return {source:'official',rows:[...names.keys()],expected,partial:names.size<expected};
}

async function syncViaAPI(file,owner,signal,guard,progress,metrics) {
  const token=await readToken(file);
  return readFollowingV2(owner,async path=>{
    guard();
    metrics.count('followApiRequests');
    const data=await readJSON(path,token,signal);
    guard();
    return data;
  },progress);
}

return { chooseTokenFile, readFollowingV2, syncViaAPI };
})();

// src/following/snapshot.js
const _m15 = (() => {
const { chooseTokenFile, syncViaAPI } = _m16;
const { delay, $, accountKey } = _m3;
const { warn } = _m4;
const { note } = _m9;
const { currentUser, followJobKey, followExpiry } = _m10;
const { loginIdentity } = _m11;

const followKey=owner=>'xtf_following_08_'+owner;
function validSnapshot(data){
  return data && typeof data.owner==='string' && /^\w{1,15}$/.test(data.owner) && data.owner===accountKey(data.owner) &&
    Number.isSafeInteger(data.time)&&data.time>0&&data.time<8640000000000000&&
    Array.isArray(data.rows)&&data.rows.every(x=>typeof x==='string'&&/^\w{1,15}$/.test(x)) &&
    new Set(data.rows.map(accountKey)).size===data.rows.length;
}
// Pending imports are separate from the live whitelist, scoped to the signed-in account.
const pendingKey=owner=>'xtf_follow_review_091_'+owner;
function createFollowing(app) {
  const { state } = app.store;
  const reprocessTimeline = () => app.timeline.reprocessTimeline();
  let actor='',followed=new Set(),snapshot=null,followBusy=false,followCancel=null;
  let manual=new Set(state.whitelist.map(accountKey));
  function readPending(owner){
    if(!owner)return null;
    const p=GM_getValue(pendingKey(owner),null);
    return validSnapshot(p)&&p.owner===owner&&Number.isSafeInteger(p.expected)&&
      p.rows.length>0&&p.rows.length<p.expected&&Date.now()-p.time<86400000&&
      (!snapshot||snapshot.owner!==owner||p.time>snapshot.time)?p:null;
  }
  function reviewPartial(){
    const p=readPending(actor);
    $('follow-review').hidden=followBusy||!p;
    $('follow-diff').textContent=p?'已读 '+p.rows.length+' / '+p.expected+' 人，差 '+(p.expected-p.rows.length)+' 人。暂存 24 小时。合并仅新增，不会删除旧账号。':'';
    $('follow-merge').textContent=p?'只合并已读 '+p.rows.length+' 人':'只合并已读';
  }
  function mergePartial(owner,p){
    if(actor!==owner||currentUser()!==owner||!p||p.owner!==owner)throw Error('账号已切换或暂存已失效，请重新同步');
    const previous=GM_getValue(followKey(owner),null);
    if(previous && (!validSnapshot(previous)||previous.owner!==owner||previous.time>=p.time))
      throw Error('现有关注名单已更新，请重新同步');
    const old=new Set((previous?.rows||[]).map(accountKey)),before=old.size;
    for(const user of p.rows)old.add(accountKey(user));
    const data={owner,time:Date.now(),rows:[...old],partial:true,source:p.source,read:p.rows.length,expected:p.expected};
    GM_setValue(followKey(owner),data);
    snapshot=data;followed=old;
    GM_setValue(pendingKey(owner),null);
    whiteStats();reprocessTimeline();
    note('已合并，新增 '+(old.size-before)+' 人');
  }
  function readActor(force=false){
    const user=currentUser();
    if(actor===user&&!force)return false;
    const stored=user?GM_getValue(followKey(user),null):null;
    const next=validSnapshot(stored)&&stored.owner===user?stored:null;
    if(actor===user&&snapshot?.time===next?.time)return false;
    if (actor !== user) app.onActor(user);
    actor=user;snapshot=next;
    followed=new Set((snapshot?.rows||[]).map(accountKey));
    return true;
  }
  function whiteStats(){
    manual=new Set(state.whitelist.map(accountKey));
    $('white-count').textContent=new Set([...manual,...followed]).size+' 人';
    $('follow-count').textContent=actor?'@'+actor+' · '+(snapshot?followed.size+' 人 · '+new Date(snapshot.time).toLocaleString('zh-CN'):'未同步'):'等待识别登录账号';
    const sources={official:'官方 API',web:'网页 API',mixed:'网页 API + 页面补全',dom:'页面读取'};
    if(snapshot && Object.hasOwn(sources,snapshot.source))$('follow-count').textContent+=' · '+sources[snapshot.source];
    $('follow-api').disabled=followBusy;
    $('follow-web-hint').textContent=state.settings.reuseTimeline?
      '默认打开关注页，优先读取网页 API。需要时滚动加载和补漏，无需开发者令牌。':
      '时间线复用已关闭，默认从关注页滚动读取。';
    if(snapshot?.partial)$('follow-count').textContent+=' · 部分合并 '+snapshot.read+'/'+snapshot.expected;
    reviewPartial();
    $('follow-list').value=[...followed].map(h=>'@'+h).join('\n');
    $('follow-view').hidden=!snapshot;
    $('follow-clear').hidden=!snapshot||followBusy;
    $('follow-sync').textContent=followBusy?'取消同步':'导入我关注的账号';
  }
  function refreshActor(force=false){
    try{
      if(readActor(force)){whiteStats();reprocessTimeline()}
    }catch(e){warn('读取关注白名单',e)}
  }
  async function syncFollowing(){
    if (followBusy) return runImport(null);
    if (!currentUser()) {
      const progress=$('follow-progress');
      const button=$('follow-sync');
      button.disabled=true;
      progress.textContent='正在等待 X 的账号菜单或个人资料链接…';
      try {
        for (let i=0; i<16 && !currentUser(); i++) await delay(250);
        const {user,conflict}=loginIdentity();
        if (!user) throw Error(conflict
          ? '侧栏显示的账号不一致，请确认账号切换完成后重试。原名单保留'
          : '读不到登录账号。请展开 X 的侧栏，确认「个人资料」或账号菜单已显示后重试。原名单保留');
      } finally {
        progress.textContent='';
        button.disabled=false;
      }
      if (followBusy) return;
    }
    return runImport(null);
  }
  async function syncOfficial(event){
    if(!event.isTrusted || followBusy)return;
    const owner=currentUser();
    if(!owner)throw Error('请先登录 X 并等待侧栏加载');
    const file=await chooseTokenFile();
    if(!file||followBusy)return;
    if(currentUser()!==owner)throw Error('账号已切换，请重新选择');
    if(!confirm('为 @'+owner+' 调用 X 官方 API？\n将先核对授权账号，再按页读取全部关注。X 可能按返回的人数收费。令牌仅用于本次请求。'))return;
    return runImport(file);
  }

  function commitImport(owner,result,guard) {
    const {expected,source}=result;
    const data={owner,time:Date.now(),rows:result.rows,source};
    const partial=result.partial===true;
    if(!validSnapshot(data) || !Number.isSafeInteger(expected) || expected<0 ||
       data.rows.some(row=>accountKey(row)===owner) ||
       (partial?(!data.rows.length||data.rows.length>=expected):data.rows.length!==expected))
      throw Error('关注数据校验未通过，已保留原名单');
    if(partial){
      const pending={...data,expected};
      GM_setValue(pendingKey(owner),pending);
      if(result.mergeNow)mergePartial(owner,pending);
      else{
        $('trusted').open=true;
        note('人数未核齐，可合并已读');
      }
      if(result.issue)warn('关注名单同步',Error(result.issue));
      return;
    }
    const incoming=new Set(result.rows.map(accountKey));
    const removed=[...followed].filter(x=>!incoming.has(x)).length;
    const added=[...incoming].filter(x=>!followed.has(x)).length;
    if(removed && !confirm('@'+owner+' 的完整关注名单共 '+incoming.size+' 人，新增 '+added+' 人、移除 '+removed+' 人。确认全量替换？手填白名单保留。'))return;
    guard();
    GM_setValue(followKey(owner),data);
    snapshot=data;followed=incoming;
    GM_setValue(pendingKey(owner),null);
    reprocessTimeline();
    note('已同步 '+incoming.size+' 人');
  }

  async function runImport(file){
    if(followBusy){followCancel?.();return}
    refreshActor(true);
    const owner=currentUser();
    if(!owner || owner!==actor)throw Error('无法确认当前账号，请先登录 X 并等待侧栏加载');
    const old=GM_getValue(followJobKey,null);
    if(old&&!old.done&&Date.now()-old.time<followExpiry &&
       !confirm('已有同步任务。是否停止旧任务并重新读取？现有白名单会保留到同步完成。'))return;
    const id=crypto.randomUUID(),time=Date.now(),revision=app.store.revision;
    const original=GM_getValue(followKey(owner),null)?.time;
    const job={id,owner,time,stage:file?'official':'count',readWeb:!file && state.settings.reuseTimeline};
    const abort=new AbortController();
    const guard=()=>{
      const active=GM_getValue(followJobKey,null);
      if(abort.signal.aborted || active?.id!==id || active.owner!==owner || currentUser()!==owner ||
         actor!==owner || revision!==app.store.revision || GM_getValue(followKey(owner),null)?.time!==original)
        throw Error('账号、名单、配置或同步任务已改变，未覆盖原名单');
      if(Date.now()-time>=followExpiry)throw Error('同步超时，原名单保留');
    };
    let tab;
    followBusy=true;
    followCancel=()=>abort.abort();
    whiteStats();
    const display=$('follow-progress');
    display.textContent=file?'官方 API · 正在核对授权账号…':'正在核对关注人数…';
    try{
      GM_setValue(followJobKey,job);
      let result;
      if(file){
        const progress=(page,n,total)=>{display.textContent='官方 API · 第 '+page+' 页 · 已读 '+n+' / '+total+' 人'};
        result=await syncViaAPI(file,owner,abort.signal,guard,progress,app.metrics);
      }else{
        tab=GM_openInTab('https://x.com/'+owner+'#xtf-follow-'+id,{active:true,insert:true});
        for(;;){
          await delay(800);
          guard();
          result=GM_getValue(followJobKey,null);
          if(result.cancelled){note('已取消，原名单保留');return}
          if(result.error)throw Error(result.error);
          if(result.done)break;
          if(!result.started&&Date.now()-(result.opened||time)>60000)
            throw Error('同步页面未启动，请检查 X 登录状态和油猴权限');
          if(tab?.closed)throw Error('同步页已关闭，原名单保留');
          if(result.stage==='list')display.textContent=(result.phase||'已读取')+' · '+result.count+' / '+result.expected+' 人'+(result.apiCount?' · API '+result.apiCount:'');
        }
        tab?.close?.();
        tab=null;
      }
      guard();
      commitImport(owner,result,guard);
    }catch(e){
      if(abort.signal.aborted)note('已取消，原名单保留');
      else throw e;
    }finally{
      followBusy=false;followCancel=null;
      display.textContent='';
      whiteStats();
      if(!$('follow-review').hidden && !$('panel').hidden)$('follow-review').scrollIntoView({block:'nearest'});
      tab?.close?.();
      if(GM_getValue(followJobKey,null)?.id===id)GM_setValue(followJobKey,null);
    }
  }

  function replaceSnapshot(data) {
    snapshot = data;
    followed = new Set(data.rows.map(accountKey));
    GM_setValue(pendingKey(actor), null);
  }
  return { whiteStats, readActor, refreshActor, syncFollowing, syncOfficial, mergePartial, readPending, reviewPartial,
    replaceSnapshot, get actor(){return actor}, get snapshot(){return snapshot},
    get busy(){return followBusy}, get followed(){return followed}, get manual(){return manual} };
}

return { createFollowing, followKey, validSnapshot, pendingKey };
})();

// src/rules/keywords.js
const _m18 = (() => {
const { norm } = _m3;

const fieldNames={name:'名称',post:'正文',bio:'简介'};
const legacyTargets={post:['post'],profile:['name','bio'],both:['name','post','bio']};
const validTargets=a=>Array.isArray(a)&&a.every(v=>typeof v==='string'&&Object.hasOwn(fieldNames,v));
function readTargets(input,fallback) {
  const a=input===undefined?fallback:input;
  if(!validTargets(a))throw Error('屏蔽词的匹配范围无效');
  return Object.keys(fieldNames).filter(k=>a.includes(k));
}
const groupTargets=g=>readTargets(g.targets,legacyTargets[g.scope]);
const defaultCrypto=['name','bio'],defaultFollow=['name','post'];
const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Build one index per field. A keyword shared by multiple groups is tested once per field.
function compileRules(state) {
  const index={name:new Map(),post:new Map(),bio:new Map()};
  const groups=[
    {name:'加密货币',terms:state.cryptoTerms,targets:state.cryptoTargets,enabled:state.settings.cryptoEnabled},
    {name:'互关 / 引流',terms:state.followBaitTerms,targets:state.followBaitTargets,enabled:state.settings.followBaitEnabled},
    ...state.groups
  ];
  for(const g of groups){
    if(!g.enabled)continue;
    for(const key of g.targets){
      const map=index[key];
      for(const rawTerm of g.terms){
        const term=norm(rawTerm).trim();
        if(!term)continue;
        if(!map.has(term)){
          const pattern=/^[a-z0-9 ._-]+$/.test(term)?
            new RegExp('(^|[^a-z0-9])'+escapeRegExp(term)+'($|[^a-z0-9])'):null;
          map.set(term,{pattern,owners:new Map()});
        }
        map.get(term).owners.set(g,String(rawTerm));
      }
    }
  }
  return index;
}
function checkField(rules,field,value,reasons) {
  if(!value || !rules[field].size)return;
  const text=norm(value),hits=new Map();
  for(const [term,entry] of rules[field]){
    if(!(entry.pattern ? entry.pattern.test(text) : text.includes(term)))continue;
    for(const [g,rawTerm] of entry.owners){
      if(!hits.has(g))hits.set(g,[]);
      const list=hits.get(g);
      if(list.length<8)list.push(rawTerm);
    }
  }
  for(const [g,list] of hits)reasons.push(g.name+' · '+fieldNames[field]+'：'+list.join('、'));
}

return { compileRules, checkField, fieldNames, legacyTargets, validTargets, readTargets, groupTargets, defaultCrypto, defaultFollow };
})();

// src/rules/registration.js
const _m19 = (() => {
// Account creation only. The metadata layer normalizes author timestamps to ISO.
const registrationDefaults = {
  registrationEnabled: false, registrationMode: 'thisMonth',
  registrationMonths: 1, registrationYears: 1, registrationDate: '', registrationTime: ''
};
const registrationModes = {
  thisMonth: '本月注册', months: '近 N 个月注册', years: '近 N 年注册',
  before: '自定义时间之前', after: '自定义时间之后'
};
const pad = n => String(n).padStart(2, '0');
function localDate(d) {
  return String(d.getFullYear()).padStart(4, '0') + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate());
}
function localTime(d) {
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function validRegistration(opts) {
  const {registrationEnabled: enabled, registrationMode: mode, registrationDate: date, registrationTime: time} = opts;
  if (typeof enabled !== 'boolean' || typeof mode !== 'string' || !Object.hasOwn(registrationModes, mode)) return false;
  if (![opts.registrationMonths, opts.registrationYears].every(n => Number.isSafeInteger(n) && n > 0)) return false;
  if (typeof time !== 'string' || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) return false;
  if (date === '') return !enabled || (mode !== 'before' && mode !== 'after');
  if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) || date.startsWith('0000')) return false;
  // Parse as local time. A bare YYYY-MM-DD would be parsed as UTC.
  const d = new Date(date + 'T' + (time || '00:00'));
  return localDate(d) === date && (!time || localTime(d) === time);
}
function registrationLabel(opts) {
  if (!opts.registrationEnabled) return '关闭';
  switch (opts.registrationMode) {
    case 'months': return '近 ' + opts.registrationMonths + ' 个月';
    case 'years': return '近 ' + opts.registrationYears + ' 年';
    case 'before': case 'after':
      return opts.registrationDate + (opts.registrationTime ? ' ' + opts.registrationTime : '') +
        (opts.registrationMode === 'before' ? ' 之前' : ' 之后');
    default: return registrationModes.thisMonth;
  }
}

// Count back in calendar months, clamping Mar 31 to Feb 28/29, not Mar 2/3.
function monthsAgo(now, count) {
  const start = new Date(now);
  if (count > start.getFullYear() * 12) return -Infinity;
  const month = start.getMonth() - count;
  const last = new Date(start.getFullYear(), month+1, 0).getDate();
  start.setMonth(month, Math.min(start.getDate(), last));
  return start.getTime();
}
function checkRegistration(opts, createdAt, reasons, now) {
  if (!opts.registrationEnabled || !createdAt) return;
  const stamp = Date.parse(createdAt);
  if (!Number.isFinite(stamp) || stamp > now) return;
  const created = new Date(stamp);
  const {registrationMode: mode, registrationDate: date, registrationTime: time} = opts;
  let match = false;
  if (mode === 'thisMonth') {
    const today = new Date(now);
    match = created.getFullYear() === today.getFullYear() && created.getMonth() === today.getMonth();
  } else if (mode === 'months' || mode === 'years') {
    match = stamp >= monthsAgo(now, mode === 'months' ? opts.registrationMonths : opts.registrationYears * 12);
  } else if ((mode === 'before' || mode === 'after') && date) {
    // No time means compare calendar dates, excluding the whole selected day.
    const value = time ? stamp : localDate(created);
    const cutoff = time ? Date.parse(date + 'T' + time) : date;
    match = mode === 'before' ? value < cutoff : value > cutoff;
  }
  if (match) {
    const seconds = (mode === 'before' || mode === 'after') && time ? ':' + pad(created.getSeconds()) : '';
    reasons.push('注册于 ' + localDate(created) + ' ' + localTime(created) + seconds + '（' + registrationLabel(opts) + '）');
  }
}

return { registrationDefaults, registrationModes, validRegistration, registrationLabel, checkRegistration };
})();

// src/timeline/logs.js
const _m20 = (() => {
const { warn } = _m4;

// Only the log writer touches this key. A board checkpoint in another tab
// (even a failed request) must never save a stale snapshot of the history.
const logKey = 'xtf_filter_logs_v1';
function validLogs(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.filter(x => x && Number.isFinite(x.time) && Math.abs(x.time) < 8640000000000000 &&
    typeof x.username === 'string' && Array.isArray(x.reasons) && x.reasons.every(r => typeof r === 'string') &&
    ['snippet','displayName','fingerprint','tweetId'].every(k => x[k] == null || typeof x[k] === 'string')).slice(0,500);
}
function mergeLog(rows,entry,stamp) {
  const {tweetId,fingerprint,time,reasons} = entry;
  const old = rows.find(x => tweetId && x.tweetId ? tweetId === x.tweetId :
    fingerprint && x.fingerprint === fingerprint && (stamp || Math.abs(time-x.time) < 300000));
  if (old) {
    const merged = [...new Set([...old.reasons,...reasons])];
    if (merged.length === old.reasons.length && (old.tweetId || !tweetId)) return false;
    old.tweetId ||= tweetId;
    old.reasons = merged;
  } else {
    rows.unshift(entry);
    if (rows.length > 500) rows.length = 500;
  }
  return true;
}
function createLogs(legacy) {
  let rows = validLogs(legacy);
  let pending = [];
  const read = () => validLogs(GM_getValue(logKey,legacy || []));
  function refresh() {
    try { rows = read(); }
    catch (e) { warn('读取屏蔽日志',e); }
    renderLogs(rows);
    return rows;
  }
  // Serialize the short read/merge/write only. Never wait for a ranking fetch.
  function locked(fn) {
    const locks = globalThis.navigator?.locks;
    return locks?.request ? locks.request(logKey,fn) : Promise.resolve().then(fn);
  }
  async function flush() {
    const batch = pending;
    pending = [];
    let latest, failed = false;
    try {
      await locked(() => {
        latest = read();
        let changed = false;
        for (const item of batch) {
          const updated = mergeLog(latest,item.entry,item.stamp);
          if (updated) changed = true;
          if (item.report) item.status = !updated ? '重复' : latest[0]===item.entry ? '新增' : '合并';
        }
        if (changed) GM_setValue(logKey,latest);
        rows = latest;
      });
    } catch (e) {
      failed = true;
      for (const {entry,stamp} of batch) mergeLog(rows,entry,stamp);
      warn('保存屏蔽日志失败，本页仍继续过滤',e);
    }
    for (const item of batch) item.report?.(failed ? '保存失败' : item.status);
    renderLogs(rows);
  }
  function add(author,reasons,article,info,report) {
    const {tweetId,body,fingerprint,stamp} = info;
    const entry = {time:Date.now(),tweetId,fingerprint,username:author.handle,displayName:author.displayName||'',
      reasons:[...new Set(reasons)],snippet:(body||article.innerText||'').replace(/\s+/g,' ').trim().slice(0,240)};
    if (!pending.length) queueMicrotask(flush);
    pending.push({entry,stamp,report});
  }
  async function clear() {
    await locked(() => {
      GM_setValue(logKey,[]);
      rows = [];
    });
    renderLogs(rows);
  }
  return { add, refresh, clear };
}

function renderLogs(rows) {
  const host = document.getElementById('xtf-logs');
  const count = document.getElementById('xtf-log-count');
  if (!host || !count) return;
  count.textContent = rows.length+' 条';
  host.replaceChildren();
  for (const item of rows.slice(0,5)) {
    const row = document.createElement('div'); row.className = 'xtf-log';
    const time = document.createElement('time'); time.textContent = new Date(item.time).toLocaleString();
    const who = document.createElement('b'); who.textContent = ` @${item.username}`;
    const why = document.createElement('div'); why.textContent = `命中：${item.reasons.join('；')}`;
    const snippet = document.createElement('div'); snippet.className = 'xtf-muted'; snippet.textContent = item.snippet || '';
    row.append(time,who,why,snippet); host.appendChild(row);
  }
  if (!rows.length) host.textContent = '暂无过滤记录';
}

return { logKey, validLogs, mergeLog, createLogs };
})();

// src/core/state.js
const _m17 = (() => {
const { warn, setAlertPrefs } = _m4;
const { validTargets, defaultCrypto, defaultFollow, legacyTargets, groupTargets } = _m18;
const { registrationDefaults, validRegistration } = _m19;
const { readBoardStats } = _m8;
const { logKey, validLogs, createLogs } = _m20;

const KEY = 'xtf_v1_state';
const boardTokenKey = 'xtf_boards_revision';
const boardKeys = ['accounts','boardStats','boardHold','lastSuccessfulUpdate','lastXbangdanUpdate',
  'lastUpdateAdded','lastUpdateResult','lastXbangdanResult','boardToken','rank041','legacyXbangdan'];
const profileKeys = ['profileCache','profileFailCache','profilePauseUntil'];

// Background work owns only these fields. In particular a slow or failed
// board refresh must not undo a change to the master switch in another tab.
function patchLatest(state,keys) {
  const latest = GM_getValue(KEY,null);
  if (latest == null) return { ...state };
  if (typeof latest !== 'object' || Array.isArray(latest)) throw Error('数据格式异常，未写入');
  const next = { ...latest };
  for (const key of keys) next[key] = state[key];
  return next;
}
function writeBoardState(data) {
  data.boardToken = crypto.randomUUID();
  GM_setValue(KEY,data);
  GM_setValue(boardTokenKey,data.boardToken);
}
const advanced={
  queueDepth:25,windowMinutes:30,windowLimit:50,minGapSeconds:12,
  profileCacheHours:72,cooldownMinutes:60,pauseProfiles:false
};
const advancedNumbers=[
  ['queue-depth','queueDepth','等待队列上限（人）',1,300],
  ['window-min','windowMinutes','滚动窗口（分钟）',1,1440],
  ['window-limit','windowLimit','窗口内最多请求（次）',1,1000],
  ['min-gap','minGapSeconds','最短间隔（秒）',5,3600],
  ['cache-hours','profileCacheHours','主页缓存（小时）',1,8760],
  ['cooldown','cooldownMinutes','429 冷却（分钟）',1,1440]
];
const prefs09={theme:'auto',errorSound:false,soundVolume:25,xbangdanTopN:1000};
const DEFAULTS = {
  settings: {
    enabled: true,
    earlyFilter: true,
    reuseTimeline: true,
    liveFollowing: true,
    updateHours: 12,
    ...prefs09,
    topN: 1000,
    scrapeDelayMs: 650,
    cryptoEnabled: true,
    followBaitEnabled: true,
    blueOnlyProfiles: true,
    blueVRateEnabled: false,
    rateScope: 'zhBlue',
    blueVRateLimit: 30,
    ...registrationDefaults,
    manualEnabled: true,
    cumulativeListEnabled: true,
    xbangdanListEnabled: true,
    collapseInsteadOfRemove: true,
    ...advanced,
    showPanel: true,
    dockPosition: 'bottom-right'
  },
  cryptoTerms: [
    'bitcoin','btc','ethereum','eth','solana','sol','bnb','xrp','ripple',
    'dogecoin','doge','ada','cardano','trx','tron','toncoin','ton',
    'usdt','usdc','币安','binance','okx','欧易','bybit','coinbase',
    'gate.io','gateio','kucoin','火币','htx','bitget','mexc',
    '合约','永续','链上','web3','defi','nft','memecoin','meme币',
    '空投','打新','土狗','发币','加密货币','数字货币','crypto'
  ],
  followBaitTerms: [
    '互fo','互关','互粉','互follow','互关互粉','互粉互关',
    '浇朋友','交朋友','扩列','求fo','求关','回关','关注必回',
    'follow back','followback','follow for follow','f4f','lfl'
  ],
  whitelist: [],
  cumulativeAccounts: {},
  xbangdanAccounts: {},
  lastXbangdanUpdate: 0,
  profileCache: {},
  lastSuccessfulUpdate: 0,
  lastUpdateResult: '尚未更新',
  lastUpdateAdded: 0,
  profilePauseUntil: 0,
  profileFailCache: {}
};
function openStore() {
  let raw;
  try{raw=GM_getValue(KEY,{});if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('数据格式异常')}
  catch(e){warn('读取设置失败，停止运行以保护数据',e);return}
  // Copy first. A present, empty log is an intentional clear, not a request
  // to restore an older tab's history.
  if (Object.hasOwn(raw,'filterLogs')) {
    try {
      if (GM_getValue(logKey,null) === null) GM_setValue(logKey,validLogs(raw.filterLogs));
      const { filterLogs, ...rest } = raw;
      GM_setValue(KEY,rest);
      raw = rest;
    } catch (e) { warn('迁移屏蔽日志失败，本页仍继续过滤',e); }
  }
  const logs = createLogs(raw.filterLogs);
  const state = Object.assign({}, DEFAULTS, raw);
  delete state._updating;delete state._xbangdanUpdating;
  state.settings = Object.assign({}, DEFAULTS.settings, state.settings || {});
  if (!validRegistration(state.settings)) {
    Object.assign(state.settings, registrationDefaults);
    warn('注册时间过滤', Error('设置无效，已关闭该规则'));
  }
  setAlertPrefs(state.settings);
  if(!['zhBlue','blue','all'].includes(raw.settings?.rateScope)){
    state.settings.rateScope=state.settings.blueVRateEnabled?'blue':'zhBlue';
  }
  state.cryptoTerms = Array.isArray(state.cryptoTerms) ? state.cryptoTerms : DEFAULTS.cryptoTerms;
  state.followBaitTerms = Array.isArray(state.followBaitTerms) ? state.followBaitTerms : DEFAULTS.followBaitTerms;
  state.cryptoTargets=validTargets(state.cryptoTargets)?state.cryptoTargets:[...defaultCrypto];
  state.followBaitTargets=validTargets(state.followBaitTargets)?state.followBaitTargets:[...defaultFollow];
  state.groups = Array.isArray(state.groups)?state.groups.filter(g=>g && typeof g.name==='string' &&
    Array.isArray(g.terms) && (validTargets(g.targets)||(g.targets===undefined&&Object.hasOwn(legacyTargets,g.scope))))
    .map(g=>({name:g.name,enabled:g.enabled!==false,terms:g.terms,targets:groupTargets(g)})):[];
  state.whitelist = Array.isArray(state.whitelist) ? state.whitelist : [];
  state.cumulativeAccounts = state.cumulativeAccounts || {};
  state.xbangdanAccounts = state.xbangdanAccounts || {};
  state.lastXbangdanUpdate = Number(state.lastXbangdanUpdate) || 0;
  state.profileCache = state.profileCache || {};
  state.profilePauseUntil = Number(state.profilePauseUntil) || 0;
  state.profileFailCache = Object.assign(Object.create(null), state.profileFailCache);
  for (const [key, until] of Object.entries(state.profileFailCache)) {
    if (!(until > Date.now())) delete state.profileFailCache[key];
  }

  try { state.boardStats = readBoardStats(state.boardStats); }
  catch { state.boardStats = {}; }
  state.boardHold = { ...state.boardHold };
  function syncBoards() {
    const token = GM_getValue(boardTokenKey,null);
    if (!token || token === state.boardToken) return false;
    const latest = GM_getValue(KEY,null);
    if (!latest?.accounts || latest.boardToken !== token) return false;
    for (const key of boardKeys) state[key] = latest[key];
    state.accounts = Object.assign(Object.create(null),latest.accounts);
    return true;
  }
  function save(scope = 'settings') {
    try {
      if (scope === 'boards') {
        const next = patchLatest(state,boardKeys);
        delete next.cumulativeAccounts;
        delete next.xbangdanAccounts;
        writeBoardState(next);
        state.boardToken = next.boardToken;
      } else if (scope === 'profiles') {
        GM_setValue(KEY,patchLatest(state,profileKeys));
      } else {
        syncBoards();
        GM_setValue(KEY,state);
      }
      return true;
    } catch (e) {
      warn('写入失败，当前修改仅在本页生效',e);
      return false;
    }
  }
  return { state, logs, save, syncBoards, revision: 0 };
}

return { KEY, writeBoardState, advanced, advancedNumbers, prefs09, DEFAULTS, openStore };
})();

// src/core/metrics.js
const _m21 = (() => {
// Local to a tab, no tweet text, handle list or GM writes. Use a bounded
// deduplication window so periodic DOM rescans do not inflate the totals.
function createMetrics() {
  const seen = new Map();
  const totals = {};
  function count(name, n = 1) { totals[name] = (totals[name] || 0) + n; }
  function once(name, key) {
    if (!key) return;
    if (!seen.has(name)) seen.set(name,new Set());
    const keys = seen.get(name);
    if (keys.has(key)) return;
    if (keys.size >= 20000) keys.delete(keys.values().next().value);
    keys.add(key);
    count(name);
    return true;
  }
  function reset() {
    seen.clear();
    for (const k of Object.keys(totals)) delete totals[k];
  }
  return { count, once, reset, totals };
}

return { createMetrics };
})();

// src/timeline/early.js
const _m23 = (() => {
// Only the tweet's own author and text may be paired. A nested quote can
// get its own plan, but must never supply text to the outer card.
function projectTweet(node) {
  if (!node?.core?.user_results || (node.__typename && node.__typename !== 'Tweet')) return null;
  const user = node.core.user_results.result;
  const legacy = node.legacy;
  const id = node.rest_id ?? legacy?.id_str;
  const handle = user?.core?.screen_name ?? user?.legacy?.screen_name ?? user?.screen_name;
  if (typeof id !== 'string' || !/^\d{1,24}$/.test(id) ||
      typeof handle !== 'string' || !/^\w{1,15}$/.test(handle)) return null;
  if (legacy?.user_id_str && user.rest_id && legacy.user_id_str !== user.rest_id) return null;
  if (legacy?.retweeted_status_result || node.retweeted_status_result || legacy?.retweeted_status_id_str) return null;
  const display = user.core?.name ?? user.legacy?.name ?? user.name;
  const text = node.note_tweet?.note_tweet_results?.result?.text ?? legacy?.full_text ?? legacy?.text;
  return {
    id, key: handle.toLowerCase(),
    name: (typeof display === 'string' ? display.slice(0,128) : '') + ' @' + handle,
    // Extremely long notes and unknown formats use the normal DOM path.
    body: typeof text === 'string' && text.length <= 4096 ? text : ''
  };
}

// Short-lived rule matches, never a persistent copy of the feed. No queries,
// statistics, logs or DOM changes occur for posts that were only prefetched.
function createEarlyFilter(limit = 256, ttl = 30000) {
  const plans = new Map();
  let timer = 0;
  function expire() {
    timer = 0;
    const now = Date.now();
    for (const [id,plan] of plans) {
      if (now >= plan.until) plans.delete(id);
    }
    if (plans.size) schedule();
  }
  function schedule() {
    if (timer || !plans.size) return;
    const first = plans.values().next().value;
    timer = setTimeout(expire,Math.max(1,first.until - Date.now()));
  }
  function clear() {
    clearTimeout(timer);
    timer = 0;
    plans.clear();
  }
  function prepare(post, seq, decide) {
    const old = plans.get(post.id);
    if (old && old.seq > seq) return false;
    const hits = decide.prepare(post);
    plans.delete(post.id);
    if (!hits) return !!old;
    if (plans.size >= limit) plans.delete(plans.keys().next().value);
    plans.set(post.id,{ key:post.key, hits, seq, until:Date.now()+ttl });
    schedule();
    return true;
  }
  function lookup(info) {
    const plan = plans.get(info.tweetId);
    if (plan && plan.key === info.handle && Date.now() < plan.until) return plan.hits;
  }
  return { clear, prepare, lookup };
}

return { createEarlyFilter, projectTweet };
})();

// src/metadata/observe.js
const _m22 = (() => {
const { observeJSON } = _m14;
const { projectTweet } = _m23;
const { extractUsers } = _m13;

const reads = new Set([
  'TweetDetail','TweetResultByRestId','TweetResultsByRestIds',
  'SearchTimeline','UserTweets','UserTweetsAndReplies','UserMedia','UserHighlightsTweets',
  'UserByScreenName','UserByRestId','UsersByRestIds','ListLatestTweetsTimeline','ListTimeline',
  'CommunityTweetsTimeline','CommunityMediaTimeline','CommunitiesExploreTimeline',
  'Likes','Bookmarks','BookmarkFolderTimeline','Followers','Following','BlueVerifiedFollowers',
  'FollowersYouKnow','Favoriters','Retweeters','TweetQuotes','ExplorePage','ExploreSidebar'
]);

// Exact origin/path allowlist. No request headers, variables, body or
// credentials are needed. Do not inspect messages, login or settings.
function classifyURL(url, origin) {
  try {
    const u = new URL(url,origin);
    if (u.protocol !== 'https:' || u.port || !/^(?:api\.)?(?:x|twitter)\.com$/.test(u.hostname)) return '';
    const path = u.pathname;
    const op = path.match(/^\/(?:i\/api\/)?graphql\/(?:[\w-]+\/)?(\w+)\/?$/)?.[1];
    if (op === 'HomeTimeline' || op === 'HomeLatestTimeline') return 'home';
    if (reads.has(op)) return 'read';
    if (op === 'CreateFriendship') return 'follow';
    if (op === 'DestroyFriendship') return 'unfollow';
    const friendship = path.match(/^\/(?:i\/api\/)?1\.1\/friendships\/(create|destroy)\.json$/);
    if (friendship) return friendship[1] === 'create' ? 'follow' : 'unfollow';
    if (/^\/(?:i\/api\/)?(?:2\/timeline\/home(?:_latest)?(?:\/\d+)?|1\.1\/statuses\/home_timeline)\.json$/.test(path)) return 'home';
    if (/^\/(?:i\/api\/)?(?:2\/timeline\/(?:profile|conversation|list|search)(?:\/\d+)?|1\.1\/statuses\/user_timeline)\.json$/.test(path)) return 'read';
  } catch { /* An unparseable URL is outside this adapter. */ }
  return '';
}

function route(url,origin) {
  const kind = classifyURL(url,origin);
  return kind === 'home' ? 'read' : kind;
}

function observeResponses(page, { metrics, begin, accept, keyById, diagnose }) {
  const skipped = () => {
    metrics.count('apiSkipped');
    diagnose?.('跳过响应，正文不可读、过大或解析失败');
  };
  const read = (value, ticket) => {
    const start = performance.now();
    try {
      const body = typeof value === 'string' ? JSON.parse(value) : value;
      const posts = [];
      const collect = ticket.action === 'read' ? node => {
        if (posts.length >= 256) return;
        const post = projectTweet(node);
        if (post) posts.push(ticket.early ? post : {id:post.id,key:post.key});
      } : undefined;
      const rows = extractUsers(body, ticket.action === 'read' ? '' : ticket.action, keyById, collect);
      if (accept(ticket,rows,posts)) {
        metrics.count('responses');
        if (ticket.home) metrics.count('homeResponses');
        metrics.count('rows', rows.length);
      }
    } catch { skipped(); }
    finally { metrics.count('parseMs', performance.now() - start); }
  };
  function beginRead(url) {
    const kind = classifyURL(url,location.origin);
    if (!kind) return null;
    const ticket = begin(kind === 'home' ? 'read' : kind);
    if (ticket) ticket.home = kind === 'home';
    return ticket;
  }
  return observeJSON(page,{ beginRead, consume:read, skipped,
    failed:(_,status)=>diagnose?.('请求失败 · HTTP '+Number(status)),
    matches:(url,ticket)=>route(url,location.origin)===ticket.action });
}

return { observeResponses, route, classifyURL };
})();

// src/metadata/cache.js
const _m24 = (() => {
const { parseDate } = _m13;

const profileKeys = ['bio', 'statusesCount', 'createdAt'];
const apiKeys = [...profileKeys, 'following', 'blueVerified'];
const relationTTL = 15 * 60 * 1000;

// Per-field times prevent a new relationship-only response from rejuvenating
// stale bios or counters. API rows (especially relationships) never go to GM.
function createCache(state, capacity = 2500) {
  const entries = new Map();
  const ids = new Map();
  const tweetAuthors = new Map();
  let serial = 0;
  let epoch = 0;
  const ticket = () => ({ epoch, seq: ++serial });
  const valid = t => t?.epoch === epoch;
  const ttl = () => state.settings.profileCacheHours * 3600000;

  // A generic /i/status/ID URL contains no handle. Join on this exact ID
  // only. No text, profile data or prefetch counters are persisted here.
  function rememberTweet(post,seq) {
    const old = tweetAuthors.get(post.id);
    if (old && old.seq > seq) return false;
    tweetAuthors.delete(post.id);
    if (tweetAuthors.size >= 1000) tweetAuthors.delete(tweetAuthors.keys().next().value);
    tweetAuthors.set(post.id,{key:post.key,seq,until:Date.now()+15*60000});
    return old?.key !== post.key;
  }
  function tweetAuthor(id) {
    const row=tweetAuthors.get(id);
    if (state.settings.reuseTimeline && row && row.until>Date.now()) return row.key;
  }

  function remove(key) {
    const old = entries.get(key);
    if (old?.id && ids.get(old.id) === key) ids.delete(old.id);
    entries.delete(key);
  }

  function merge(row, source, stamp, time = Date.now()) {
    if (!valid(stamp) || !row || !/^\w{1,15}$/.test(row.key)) return false;
    const { key, id } = row;
    let entry = entries.get(key);
    let changed = false;
    if (id && entry?.id && entry.id !== id) {
      if (stamp.seq < entry.seq) return false;
      remove(key);
      delete state.profileCache[key];
      delete state.profileFailCache[key];
      entry = undefined;
      changed = true;
    }
    if (id) {
      const oldName = ids.get(id);
      if (oldName && oldName !== key) {
        if (stamp.seq < entries.get(oldName).seq) return false;
        remove(oldName);
        delete state.profileCache[oldName];
      }
      ids.set(id,key);
    }
    entry ??= { seq: 0, fields: {} };
    if (id) entry.id = id;
    entry.seq = Math.max(entry.seq,stamp.seq);
    for (const k of source === 'api' ? apiKeys : profileKeys) {
      if (row[k] == null) continue;
      const prev = entry.fields[k];
      if (prev && (prev.seq > stamp.seq ||
          (source === 'profile' && prev.source === 'api' && time - prev.time < ttl()))) continue;
      const maxAge = k === 'following' ? relationTTL : ttl();
      if (prev?.value !== row[k] || time - prev.time >= maxAge) changed = true;
      entry.fields[k] = { value: row[k], source, seq: stamp.seq, time };
    }
    entries.delete(key);
    entries.set(key,entry);
    while (entries.size > capacity) remove(entries.keys().next().value);
    return changed;
  }

  function get(key, now = Date.now()) {
    const result = { sources: {} };
    const entry = entries.get(key);
    if (!entry) return result;
    for (const [k,field] of Object.entries(entry.fields)) {
      const age = now - field.time;
      if (age < 0 || age >= (k === 'following' ? relationTTL : ttl())) continue;
      if (field.source === 'api' && !state.settings.reuseTimeline) continue;
      result[k] = field.value;
      result.sources[k] = field.source;
    }
    return result;
  }

  // Preserve only validated fields from the old bounded-by-age profile cache.
  // Its old blueVerified=false default meant "unknown"; do not trust it.
  function loadProfiles() {
    const old = state.profileCache;
    const now = Date.now();
    state.profileCache = Object.create(null);
    const rows = Object.entries(old || {}).filter(([key,p]) =>
      /^\w{1,15}$/.test(key) && p && Number.isFinite(p.checkedAt) &&
      now >= p.checkedAt && now - p.checkedAt < ttl())
      .sort((a,b) => a[1].checkedAt - b[1].checkedAt).slice(-Math.min(600,capacity));
    for (const [key,p] of rows) {
      const row = { key: key.toLowerCase(), checkedAt: p.checkedAt };
      if (typeof p.bio === 'string') row.bio = p.bio.slice(0,2048);
      if (Number.isSafeInteger(p.statusesCount) && p.statusesCount >= 0) row.statusesCount = p.statusesCount;
      if (parseDate(p.createdAt)) row.createdAt = parseDate(p.createdAt);
      if (typeof p.id === 'string' && /^\d{1,24}$/.test(p.id)) row.id = p.id;
      if (!profileKeys.some(k => row[k] != null)) continue;
      state.profileCache[row.key] = row;
      merge(row,'profile',ticket(),p.checkedAt);
    }
  }

  function writeProfile(row, stamp) {
    if (!valid(stamp) || !profileKeys.some(k => row[k] != null)) return false;
    const current = entries.get(row.key);
    if (current && current.seq > stamp.seq && row.id && current.id && current.id !== row.id) return false;
    const checkedAt = Date.now();
    const saved = { key: row.key, checkedAt };
    // Persist only fields actually supplied by this profile (never renew
    // an older field with a newer timestamp just because another field arrived).
    const changed = merge(row,'profile',stamp,checkedAt);
    const updated = entries.get(row.key);
    if (row.id || current?.id) saved.id = row.id || current.id;
    for (const k of profileKeys) {
      const cell = updated?.fields[k];
      if (cell?.source === 'profile' && cell.seq === stamp.seq) saved[k] = cell.value;
    }
    if (profileKeys.some(k => saved[k] != null)) {
      delete state.profileCache[row.key];
      state.profileCache[row.key] = saved;
      const keys = Object.keys(state.profileCache);
      if (keys.length > 600) {
        const first = keys.reduce((a,b) => state.profileCache[a].checkedAt < state.profileCache[b].checkedAt ? a : b);
        delete state.profileCache[first];
      }
    }
    return changed;
  }

  function reset() {
    epoch++;
    entries.clear();
    ids.clear();
    tweetAuthors.clear();
    loadProfiles();
  }
  loadProfiles();
  return { get, ticket, valid, reset, writeProfile, rememberTweet, tweetAuthor,
    hasAuthor:key=>entries.has(key), get size(){ return entries.size; },
    put: (row,stamp) => merge(row,'api',stamp), keyById: id => ids.get(id) };
}

return { createCache, relationTTL };
})();

// src/metadata/profile.js
const _m26 = (() => {
const { extractUsers } = _m13;

// The fallback page can contain suggested accounts. Never pick the first
// status counter / description in the whole HTML or mistake it for the owner.
function parseProfileHtml(html, key) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = { key };
  const url = doc.querySelector('meta[property="og:url"], link[rel="canonical"]');
  const link = url?.content || url?.getAttribute('href');
  if (link) {
    const match = new URL(link, 'https://x.com').pathname.match(/^\/(\w{1,15})\/?$/);
    if (!match || match[1].toLowerCase() !== key) return out;
  }
  const meta = doc.querySelector('meta[property="og:description"],meta[name="og:description"]');
  if (meta) out.bio = meta.content.slice(0,2048);
  for (const tag of doc.scripts) {
    const text = tag.textContent.trim();
    if (!text.includes('screen_name')) continue;
    try {
      const json = text.replace(/^window\.__INITIAL_STATE__\s*=\s*/, '').replace(/;$/, '');
      const match = extractUsers(JSON.parse(json)).find(row => row.key === key);
      if (match) Object.assign(out,match);
    } catch { /* Ignore executable JS; never evaluate page scripts. */ }
  }
  return out;
}

return { parseProfileHtml };
})();

// src/metadata/queue.js
const _m25 = (() => {
const { $ } = _m3;
const { warn } = _m4;
const { advanced, advancedNumbers } = _m17;
const { gmRequest } = _m5;
const { parseProfileHtml } = _m26;

function createQueue(app) {
  const { state, save } = app.store;
  const { cache, metrics } = app;
  const profileQueue = [];
  const profileInFlight = new Map();
  let profileWorker = false;
  // One entry per attempted automatic profile request, not per post or cache hit.
  // Keep a day's timestamps so widening a window does not reset its history.
  const budgetKey='xtf_profile_budget_08';
  let queueTimer=0;
  function getBudget(now=Date.now(),override=null){
    const saved=GM_getValue(budgetKey,{times:[],pause:0});
    if(!saved||!Array.isArray(saved.times)||saved.times.some(t=>!Number.isFinite(t)))
      throw Error('限流记录无法读取，已停止自动请求');
    const policy=override||saved.policy||state.settings;
    if(advancedNumbers.some(([,k,,min,max])=>!Number.isSafeInteger(policy[k])||policy[k]<min||policy[k]>max))
      throw Error('限流配置异常，请恢复高级设置');
    const windowMs=policy.windowMinutes*60000,limit=policy.windowLimit;
    const times=saved.times.filter(t=>t>now-86400000);
    const recent=times.filter(t=>t>now-windowMs);
    const gap=Math.max(policy.minGapSeconds*1000,Math.ceil(windowMs/limit));
    const pause=Math.max(state.profilePauseUntil,Number(saved.pause)||0);
    const due=Math.max(pause,times.length?times.at(-1)+gap:0,
      recent.length>=limit?recent[recent.length-limit]+windowMs:0);
    return {times,pause,due,gap,count:recent.length,policy};
  }
  function locked(fn){
    return navigator.locks?.request ? navigator.locks.request(budgetKey,fn):Promise.resolve().then(fn);
  }
  function writeBudget(b){
    const policy=Object.fromEntries(Object.keys(advanced).map(k=>[k,b.policy[k]]));
    GM_setValue(budgetKey,{times:b.times,pause:b.pause,policy});
  }
  function commitLimits(){
    const policy={...state.settings};
    locked(()=>writeBudget(getBudget(Date.now(),policy))).then(()=>{
      showBudget();pump();
    }).catch(e=>warn('应用限流设置',e));
  }
  function showBudget(){
    if(!$('budget'))return;
    try{
      const b=getBudget(),now=Date.now(),p=b.policy;
      const status=p.pauseProfiles?'已暂停':b.pause>now?'冷却至 '+new Date(b.pause).toLocaleTimeString():
        profileWorker?'正在查询':profileQueue.length&&b.due>now?'下次请求约 '+Math.ceil((b.due-now)/1000)+' 秒后':
        profileQueue.length?'等待查询':'空闲';
      const summary=b.count+' / '+p.windowLimit+' 次';
      if($('advanced-stat').textContent!==summary)$('advanced-stat').textContent=summary;
      const msg='排队 '+profileQueue.length+' / '+p.queueDepth+' 人 · '+status+'\n最近 '+p.windowMinutes+' 分钟 '+summary;
      if($('budget').textContent!==msg)$('budget').textContent=msg;
    }catch(e){warn('读取限流状态',e)}
  }

  function discard(job) {
    profileInFlight.delete(job.key);
    job.posts.clear();
  }
  function dropWaiting(){
    clearTimeout(queueTimer);
    queueTimer = 0;
    for (const job of profileQueue.splice(0)) discard(job);
  }

  function queueStatus(key,now=Date.now()) {
    if (profileInFlight.has(key)) return '已排队或查询中';
    if (now < state.profilePauseUntil) return '主页冷却中';
    if (now < state.profileFailCache[key]) return '上次查询失败或资料不全，暂缓重试';
    const { policy, pause } = getBudget(now);
    if (policy.pauseProfiles) return '主页查询已暂停';
    if (pause > now) return '主页冷却中';
    if (profileQueue.length >= policy.queueDepth) return '队列已满';
  }
  function enqueue(key,article) {
    const existing = profileInFlight.get(key);
    if (existing) existing.posts.add(article);
    const now = Date.now();
    const status = queueStatus(key,now);
    if (status) return status;
    // Allow for a fetch clone still being decoded when the DOM first appears.
    const ready = now + (state.settings.reuseTimeline && app.hooks().length ? 150 : 0);
    const job = { key, ready, posts:new Set([article]) };
    profileInFlight.set(key,job);
    profileQueue.push(job);
    if (!queueTimer && !profileWorker) pump();
    return '已排队或查询中';
  }

  function relevant(job) {
    for (const article of job.posts) {
      if (app.timeline.stillNeeds(article,job.key)) return true;
      job.posts.delete(article);
    }
    return false;
  }

  function prune(keys) {
    for (let i = profileQueue.length - 1; i >= 0; i--) {
      const job = profileQueue[i];
      if ((!keys || keys.has(job.key)) && !relevant(job)) {
        profileQueue.splice(i,1);
        discard(job);
        metrics.count('cancelled');
      }
    }
    if (!profileQueue.length) {
      clearTimeout(queueTimer);
      queueTimer = 0;
    }
  }

  async function pump() {
    if (profileWorker) return;
    clearTimeout(queueTimer);
    queueTimer = 0;
    if (!profileQueue.length) return;
    profileWorker = true;
    let wait = 0, job, stamp;
    try {
      await locked(() => {
        const now = Date.now(), b = getBudget(now);
        if (b.pause > now || b.policy.pauseProfiles) return dropWaiting();
        while (profileQueue.length && !relevant(profileQueue[0])) {
          discard(profileQueue.shift());
          metrics.count('cancelled');
        }
        if (!profileQueue.length) return;
        const due = Math.max(b.due,profileQueue[0].ready);
        if (due > now) { wait = due-now; return; }
        b.times.push(now);
        writeBudget(b);
        job = profileQueue.shift();
        stamp = cache.ticket();
      });
      if (!job) return;
      metrics.count('requests');
      const html = await gmRequest('https://x.com/'+encodeURIComponent(job.key));
      metrics.count('profileBytes',new TextEncoder().encode(html).byteLength);
      if (!cache.valid(stamp)) return;
      const profile = parseProfileHtml(html,job.key);
      cache.writeProfile(profile,stamp);
      if (relevant(job)) {
        // A successful HTTP status can still be a login shell or partial profile.
        state.profileFailCache[job.key] = Date.now() + 6*3600000;
        metrics.count('partial');
        app.debug?.event('主页','返回资料不全');
      } else delete state.profileFailCache[job.key];
      save('profiles');
    } catch (e) {
      if (!job) { dropWaiting(); warn('主页队列',e); return; }
      metrics.count('failed');
      if (cache.valid(stamp)) state.profileFailCache[job.key] = Date.now()+6*3600000;
      if (e.status === 429 || /HTTP 429/.test(e.message)) {
        app.debug?.event('主页','HTTP 429，暂停主页查询');
        metrics.count('limited');
        const cooldown = Math.max(state.settings.cooldownMinutes*60000,(Number(e.retryAfter)||0)*1000);
        state.profilePauseUntil = Date.now()+cooldown;
        dropWaiting();
        try {
          await locked(()=>{const b=getBudget();b.pause=Math.max(b.pause,state.profilePauseUntil);writeBudget(b)});
        } catch (err) { warn('记录冷却',err); }
        warn('主页查询','HTTP 429，已暂停主页查询至 '+new Date(state.profilePauseUntil).toLocaleTimeString());
      } else {
        app.debug?.event('主页','查询失败');
        warn('主页查询',e);
      }
      save('profiles');
    } finally {
      if (job) {
        discard(job);
        if (cache.valid(stamp)) app.timeline.changed(job.key);
      }
      profileWorker = false;
      if (profileQueue.length) queueTimer=setTimeout(pump,Math.min(wait,30000));
      showBudget();
    }
  }
  return { showBudget, commitLimits, getBudget, enqueue, queueStatus, pump, dropWaiting, profileQueue, prune, profileInFlight };
}

return { createQueue };
})();

// src/rules/allowlist.js
const _m29 = (() => {
// Unknown is distinct from false. An explicit unfollow may supersede a snapshot,
// but can never remove a user's manual exception.
function exemption(key, lists, liveFollowing, useLive) {
  if (lists.manual.has(key)) return 'manual';
  if (lists.actor === key) return 'self';
  if (useLive && typeof liveFollowing === 'boolean') return liveFollowing ? 'live' : null;
  return lists.followed.has(key) ? 'snapshot' : null;
}

return { exemption };
})();

// src/rules/lists.js
const _m30 = (() => {
function checkLists(opts, account, reasons) {
  if(opts.manualEnabled && account?.manual) reasons.push('手动导入名单');
  if (opts.cumulativeListEnabled && account?.xbluev) reasons.push('xbluev 累计名单');
  if (opts.xbangdanListEnabled && account?.xbangdan) reasons.push('X榜单昨日评论累计名单');
}

return { checkLists };
})();

// src/rules/rate.js
const _m31 = (() => {
function withinScope(mode,blue,han) {
  return mode==='all' || (blue && (mode==='blue' || (mode==='zhBlue' && han)));
}
function dailyRate(p,now=Date.now()) {
  if (!p.createdAt || p.statusesCount == null) return;
  const age = (now-Date.parse(p.createdAt))/86400000;
  if (Number.isFinite(age) && age>=0) return p.statusesCount/Math.max(1,age);
}
function checkRate(opts, p, reasons, now) {
  if (!opts.blueVRateEnabled) return;
  const rate=dailyRate(p,now);
  if (rate>opts.blueVRateLimit) {
    const label=rate.toFixed(2);
    reasons.push(+label>opts.blueVRateLimit ? '日均发帖 '+label+' > '+opts.blueVRateLimit :
      '日均发帖略高于 '+opts.blueVRateLimit);
  }
}

return { withinScope, dailyRate, checkRate };
})();

// src/rules/engine.js
const _m28 = (() => {
const { exemption } = _m29;
const { checkLists } = _m30;
const { compileRules, checkField } = _m18;
const { withinScope, checkRate } = _m31;
const { checkRegistration } = _m19;

// A pure decision. Only the queue may perform IO. All enabled bio groups share
// one field; even an incomplete record may already justify a local match.
function createEngine(state, lists) {
  const index = compileRules(state);
  // Precompute local matches only. Viewer exemptions and profile/rate
  // checks always use current data at display time, even for a prepared hit.
  function prepare(post) {
    const list = [], name = [], body = [];
    checkLists(state.settings, state.accounts[post.key], list);
    checkField(index, 'name', post.name, name);
    checkField(index, 'post', post.body, body);
    if (list.length || name.length || body.length) {
      return { list, name, body, nameText: name.length ? post.name : '', bodyText: body.length ? post.body : '' };
    }
  }

  function decide(post, data, now = Date.now(), plan, trace) {
    const opts = state.settings;
    const reasons = [];
    const skip = exemption(post.key, lists, data.following, opts.liveFollowing);
    if (!opts.enabled || skip) return { reasons, skip };
    if (plan) reasons.push(...plan.list);
    else checkLists(opts, state.accounts[post.key], reasons);
    if (trace) trace.list = reasons.length;
    if (plan?.name.length && (plan.nameText === post.name || !post.name.trim().split('@')[0])) {
      reasons.push(...plan.name);
    } else checkField(index, 'name', post.name, reasons);
    if (trace) trace.name = reasons.length - trace.list;
    if (plan?.body.length && (!post.body || plan.bodyText === post.body)) reasons.push(...plan.body);
    else checkField(index, 'post', post.body, reasons);
    if (trace) trace.body = reasons.length - trace.list - trace.name;
    if (reasons.length) return { reasons };

    const blue = data.blueVerified ?? post.blue;
    const rate = opts.blueVRateEnabled;
    // Scan scope gates bio and volume, but registration applies independently.
    const inScope = rate ? withinScope(opts.rateScope, blue, post.han) : (!opts.blueOnlyProfiles || blue);
    const bio = inScope && index.bio.size;
    const volume = inScope && rate;
    if (trace) Object.assign(trace,{inScope,volume});
    if (!bio && !volume && !opts.registrationEnabled) return { reasons };

    const required = [];
    if (bio) {
      required.push('bio');
      checkField(index, 'bio', data.bio, reasons);
    }
    if (trace) trace.bio = reasons.length;
    if (volume || opts.registrationEnabled) required.push('createdAt');
    if (opts.registrationEnabled) checkRegistration(opts, data.createdAt, reasons, now);
    if (trace) trace.registration = reasons.length - trace.bio;
    if (volume) {
      required.push('statusesCount');
      checkRate(opts, data, reasons, now);
    }
    if (trace) {
      trace.rate = reasons.length - trace.bio - trace.registration;
      trace.required = required;
    }
    const missing = required.filter(k => data[k] == null);
    const needsRequest = !reasons.length && missing.length > 0;
    const hasApi = required.some(k => data.sources?.[k] === 'api');
    const hasProfile = required.some(k => data.sources?.[k] === 'profile');
    const source = hasApi ? (hasProfile ? 'mixed' : 'api') : 'profile';
    return { reasons, needsRequest, missing, source };
  }
  decide.prepare = prepare;
  return decide;
}

return { createEngine };
})();

// src/timeline/dom.js
const _m32 = (() => {
const { accountKey } = _m3;

const primary = 'article,[role="article"],[data-testid="tweet"]';
const cards = primary+',[data-testid="cellInnerDiv"]';
function isCard(node) {
  return node.matches(primary) || (!node.querySelector(primary) && !!node.querySelector('a[href*="/status/"] time'));
}
const headers = '[data-testid="User-Name"],[data-testid="UserName"]';
const textBlocks = '[data-testid="tweetText"],div[lang][dir="auto"]';
const excluded = '[data-testid="quoteTweet"],blockquote,[data-testid="card.wrapper"],[data-testid="socialContext"]';
const clickable = '[role="link"]:not(a)';
const badge = '[data-testid="icon-verified"],[aria-label*="Verified account" i],svg[aria-label="Verified" i],[aria-label="已认证账号"],[aria-label="已认证帐户"],[aria-label="已認證帳戶"]';
const clean = s => (s||'').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,'').trim();
// A clickable container can be the entire post. Require a complete outer
// author line and its own actions. A nested quote or a clickable preview
// without these signals is never sufficient, even with a cached author.
function wrapsPost(article,el) {
  if (!article.matches(primary)) return false;
  for (let part=el; part!==article; part=part.parentElement) {
    if (part.parentElement.childElementCount!==1) return false;
  }
  const own = n => n.closest(primary)===article && !n.closest(excluded) && n.closest(clickable)===el;
  const action = el.querySelector('[data-testid="reply"],[data-testid="retweet"],[data-testid="like"],[data-testid="unlike"]');
  const head = el.querySelector(headers);
  if (!action || !head || !own(action) || !own(head)) return false;
  const name=profileHandle(head);
  const link=head.querySelector('a[href*="/status/"] time')?.closest('a');
  return !!name && !!link && own(link) &&
    localPath(link).match(/^\/(\w{1,15})\/status\/\d{1,24}\/?$/)?.[1].toLowerCase()===name.toLowerCase();
}
function belongsTo(article,node,header=false) {
  if (node.closest(primary) !== (article.matches(primary) ? article : null) || node.closest(excluded)) return false;
  // Individual handles/timestamps can themselves be clickable divs. An
  // embedded card with its own content must never supply an outer author.
  for (let el=node.closest(clickable); el && el!==article && article.contains(el); el=el.parentElement?.closest(clickable)) {
    if ((!header || el.querySelector(textBlocks)) && !wrapsPost(article,el)) return false;
  }
  return true;
}
function ownTextNode(article) {
  for (const text of article.querySelectorAll('[data-testid="tweetText"]')) {
    if (belongsTo(article,text)) return text;
  }
  for (const text of article.querySelectorAll('div[lang][dir="auto"]')) {
    if (belongsTo(article,text) && !text.closest(headers+',a')) return text;
  }
  return null;
}
function localPath(link) {
  try {
    const u = new URL(link.getAttribute('href'),location.origin);
    if (/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/i.test(u.origin)) return u.pathname;
  } catch { /* Ignore malformed links in partially rendered cards. */ }
  return '';
}
function profileHandle(root,cache) {
  if (!root) return '';
  for (const link of root.querySelectorAll('a[href]')) {
    const path = localPath(link);
    const h = path.match(/^\/@?(\w{1,15})\/?$/)?.[1];
    if (h && !/^(i|search|home|explore|notifications|messages)$/i.test(h)) return h;
    const id = path.match(/^\/i\/user\/(\d{1,24})\/?$/)?.[1];
    if (id && cache?.keyById(id)) return cache.keyById(id);
  }
  return '';
}
function permalink(article,header,cache) {
  let result;
  for (const a of article.querySelectorAll('a[href*="/status/"]')) {
    if (!belongsTo(article,a,true) || a.closest(textBlocks)) continue;
    const time = a.querySelector('time');
    if (!time && !header?.contains(a)) continue;
    const match = localPath(a).match(/^\/(\w{1,15}|i\/web)\/status\/(\d{1,24})\/?$/i);
    if (!match) continue;
    if (result && result.tweetId !== match[2]) return null;
    const handle = /^i(?:\/web)?$/i.test(match[1]) ? cache?.tweetAuthor(match[2]) : match[1];
    result = { handle, tweetId:match[2], stamp:time?.dateTime || '' };
  }
  return result;
}
function before(el,end) {
  return !!end && !!(el.compareDocumentPosition(end) & 4);
}
function visibleHeader(article,header,cache) {
  const body = ownTextNode(article);
  const time = [...article.querySelectorAll('time')].find(t => belongsTo(article,t,true));
  const candidates = new Map();
  const root = header || article;
  // Read only isolated @handles in the author line. Body mentions, quoted
  // users, repost labels and arbitrary links to a profile are never authors.
  for (const el of root.querySelectorAll('span,bdi,[dir="ltr"],[role="link"],a[href]')) {
    if (el.childElementCount > 3 || el.closest(textBlocks) || !belongsTo(article,el,true)) continue;
    if (!header && ((time && !before(el,time)) || (body && !before(el,body)))) continue;
    const handle = clean(el.textContent).match(/^@(\w{1,15})(?:\s*[·•].*)?$/)?.[1];
    if (!handle) continue;
    const key=accountKey(handle);
    const a=el.closest('a[href]');
    if (a && !localPath(a)) continue;
    const direct = a && localPath(a).toLowerCase().replace(/\/$/,'')==='/'+key;
    if (!header && !time && !body && !direct && !(cache?.hasAuthor(key) && el.closest('[dir="ltr"],[role="link"]'))) continue;
    candidates.set(key,{handle,el});
  }
  if (candidates.size===1) return candidates.values().next().value;
  if (candidates.size || !cache || !article.matches(primary)) return;
  // A translated page may flatten the username into plain text. Examine
  // only the first header, before any post text/time or nested quote. An
  // exact author already present in this tab's response is required.
  const walker=document.createTreeWalker(root,4);
  let prefix='';
  for (let node=walker.nextNode(); node && prefix.length<160; node=walker.nextNode()) {
    const el=node.parentElement;
    if (el.closest('time,'+textBlocks+','+excluded) || el.closest(primary)!==article) break;
    const wrapper=el.closest(clickable);
    if (wrapper && wrapper!==article && article.contains(wrapper) && wrapper.querySelector(textBlocks)) {
      if (!wrapsPost(article,wrapper)) break;
    }
    prefix+=node.textContent;
    const h=clean(prefix).match(/@(\w{1,15})(?=$|[\s·•])/);
    if (h && cache.hasAuthor(accountKey(h[1])) && (time || body || header || /[·•]/.test(prefix))) {
      return {handle:h[1],el};
    }
  }
}
function authorClues(article) {
  if (article.closest(excluded) || (article.parentElement?.closest(primary) && article.closest(clickable))) return '引用或嵌套';
  const head=article.querySelector(headers);
  return [head && '作者栏',article.querySelector('time') && '时间',article.querySelector('a[href*="/status/"]') && '帖链',
    /@\w/.test(article.textContent) && '@', article.querySelector(textBlocks) && '正文',
    head && !belongsTo(article,head,true) && '作者栏被排除'].filter(Boolean).join(' / ') || '无作者线索';
}
function getAuthor(article,cache) {
  if (article.parentElement?.closest(primary) && article.closest(clickable)) return null;
  if (article.closest(excluded)) return null;
  const userName = [...article.querySelectorAll(headers)].find(n => belongsTo(article,n,true));
  const link = permalink(article,userName,cache);
  if (!link && !article.matches(primary)) return null;
  let handle = profileHandle(userName,cache) || link?.handle;
  if (!handle) {
    const avatar = [...article.querySelectorAll('[data-testid="Tweet-User-Avatar"],[data-testid^="UserAvatar-Container-"]')].find(n => belongsTo(article,n,true));
    handle = profileHandle(avatar,cache);
  }
  const visible = !handle ? visibleHeader(article,userName,cache) : null;
  handle ||= visible?.handle;
  if (!handle) return null;
  const displayName = clean((userName?.textContent || '').split('@')[0]);
  const blue = !!userName?.querySelector(badge) || (!userName && [...article.querySelectorAll(badge)].some(n =>
    belongsTo(article,n,true) && !n.closest(textBlocks) && (!visible || before(n,visible.el))));
  const matched = link && (!link.handle || accountKey(link.handle)===accountKey(handle));
  return {handle,displayName,blue,link:matched ? link : null};
}
function postInfo(article,author) {
  const handle = accountKey(author.handle);
  const tweetId = author.link?.tweetId || '';
  const node = ownTextNode(article);
  const body = node?.textContent || node?.innerText || '';
  const stamp = author.link?.stamp || [...article.querySelectorAll('time')].find(t => belongsTo(article,t,true))?.dateTime || '';
  const text = body.normalize('NFKC').replace(/(显示更多|Show more)\s*$/i,'').replace(/[\s\u200b-\u200d]/g,'');
  const fingerprint = text||stamp ? JSON.stringify([handle,stamp,text]) : '';
  const id = tweetId ? 'id:'+tweetId : stamp ? handle+'@'+stamp : fingerprint;
  return {id,tweetId,fingerprint,body,handle,stamp};
}

return { cards, isCard, ownTextNode, getAuthor, postInfo, authorClues };
})();

// src/timeline/controller.js
const _m27 = (() => {
const { createEarlyFilter } = _m23;
const { accountKey } = _m3;
const { warn } = _m4;
const { note } = _m9;
const { createEngine } = _m28;
const { cards, isCard, getAuthor, postInfo } = _m32;

function createTimeline(app) {
  const { state } = app.store;
  const { cache, metrics } = app;
  let tempId = 0;
  // A revealed post remains visible through rescans, virtual scrolling and setting changes.
  // No permanent account exception is created. Reloading the page clears these overrides.
  const revealed = new Set();
  const articles = new WeakMap();
  function restore(article, record) {
    if (!record) return;
    record.placeholder?.remove();
    record.placeholder = null;
    if (record.hidden) article.style.display = record.display;
    record.hidden = false;
    record.checked = 0;
  }
  function revealOne(article,record){
    if(!record?.hidden||articles.get(article)!==record||!article.isConnected)return false;
    const current=getAuthor(article,cache);
    if(!current)return false;
    const fresh=postInfo(article,current);
    if(fresh.handle!==record.handle || (record.tweetId && fresh.tweetId!==record.tweetId))return false;
    if(fresh.id)revealed.add(fresh.id);
    if(record.id)revealed.add(record.id);
    record.open=true;
    restore(article,record);
    return true;
  }
  function revealLoaded(){
    let count=0;
    for(const article of document.querySelectorAll(cards)){
      if(revealOne(article,articles.get(article)))count++;
    }
    note(count?'已展开 '+count+' 条':'暂无可展开的帖子');
  }
  function restoreRules(){
    revealed.clear();
    for(const article of document.querySelectorAll(cards)){
      const rec=articles.get(article);
      if(rec)rec.open=false;
    }
    reprocessTimeline();
    note('已恢复按规则屏蔽');
  }
  function hide(article, record, reasons) {
    if (!article.parentElement || record.hidden) return;
    record.display = article.style.display;
    record.hidden = true;
    if (state.settings.collapseInsteadOfRemove) {
      const bar = document.createElement('div');
      bar.className = 'xtf-placeholder';
      const head = document.createElement('div');
      head.className = 'xtf-placeholder-head';
      const label = document.createElement('b');
      label.textContent = '已过滤一条帖子';
      const why = document.createElement('span');
      why.className = 'xtf-reasons';
      why.textContent = reasons.join('、');
      head.append(label,why);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'xtf-expand';
      button.textContent = '展开查看';
      bar.append(head,button);
      button.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        // The original card is still mounted. Opening it needs no timeline scan.
        revealOne(article,record);
      };
      record.placeholder=bar;
      article.before(bar);
    }
    article.style.display='none';
  }
  let decide = createEngine(state,app.following);
  const pending = new Set();
  let batchScheduled = false;
  const early = createEarlyFilter();
  const immediate = () => state.settings.enabled && state.settings.earlyFilter;

  function prepare(posts,seq) {
    if (!state.settings.enabled || !state.settings.reuseTimeline) return;
    let hits = 0;
    for (const post of posts) {
      const learned = cache.rememberTweet(post,seq);
      const planned = immediate() && post.body !== undefined && early.prepare(post,seq,decide);
      if (app.debug && planned && early.lookup({tweetId:post.id,handle:post.key})) hits++;
      if (learned || planned) changed(post.key);
    }
    return hits;
  }

  function decision(article,author,info,trace) {
    const post = {
      key: info.handle, name: author.displayName+' @'+author.handle,
      blue: author.blue, body: info.body, han: /\p{Script=Han}/u.test(info.body)
    };
    const plan = immediate() && state.settings.reuseTimeline ? early.lookup(info) : undefined;
    const data = cache.get(post.key), now = Date.now();
    if (trace) Object.assign(trace,{data,now,plan:!!plan,blue:author.blue,hasBody:!!info.body});
    return decide(post,data,now,plan,trace);
  }

  // Opening diagnostics is read-only. Use the live engine but never schedule
  // a lookup, mutate the post, refresh its scan timer or write a filter log.
  function inspect(debug) {
    if (!state.settings.enabled) return;
    for (const article of document.querySelectorAll(cards)) {
      try {
        if (!isCard(article)) continue;
        const author=getAuthor(article,cache);
        if (!author?.handle) { debug.unknown(article,true); continue; }
        const info=postInfo(article,author);
        const record=articles.get(article);
        if ((record?.id===info.id && record.open) || revealed.has(info.id)) {
          debug.opened(article,record,true);
          continue;
        }
        const trace={};
        const result=decision(article,author,info,trace);
        const queue=result.needsRequest ? app.queue.queueStatus(info.handle) : '';
        debug.decision(article,record,trace,result,queue,true);
      } catch { debug.event('异常','读取卡片快照失败'); }
    }
  }

  // Revalidate inside the rate-limit lock. The virtualized element may now
  // belong to someone else, have just been expanded, or have gained metadata.
  function stillNeeds(article,key) {
    if (!article.isConnected || !state.settings.enabled) return false;
    const record = articles.get(article);
    if (!record || record.open || record.hidden || revealed.has(record.id)) return false;
    const author = getAuthor(article,cache);
    if (!author || accountKey(author.handle) !== key) return false;
    const info = postInfo(article,author);
    return info.id === record.id && !!decision(article,author,info).needsRequest;
  }

  // Coalesce a whole timeline response into one pass over currently loaded posts.
  function changed(key) {
    pending.add(key);
    if (batchScheduled) return;
    batchScheduled = true;
    const flush = () => {
      batchScheduled = false;
      try {
        app.queue.prune(pending);
        for (const article of document.querySelectorAll(cards)) {
          const rec = articles.get(article);
          if (rec ? pending.has(rec.handle) : isCard(article)) evaluateArticle(article,true);
        }
      } catch (e) { warn('刷新作者资料',e); }
      finally { pending.clear(); }
    };
    if (immediate()) queueMicrotask(flush);
    else setTimeout(flush,20);
  }

  function evaluateArticle(article,force = false,localOnly = false,sample) {
    try { return checkArticle(article,force,localOnly,sample); } catch (e) {
      app.debug?.event('异常','卡片判定失败');
      warn('过滤推文',e);
    }
  }
  function checkArticle(article,force,localOnly,sample) {
    if (article.nodeType !== 1 || !article.isConnected) return;
    let record=articles.get(article);
    if (!state.settings.enabled) {restore(article,record); return}
    if (!isCard(article)) {restore(article,record); return}
    if (sample) sample.total++;
    const author=getAuthor(article,cache);
    if (!author?.handle) {restore(article,record); app.debug?.unknown(article); return}
    const info=postInfo(article,author);
    if (sample) sample.recognized++;
    // A partially rendered tweet may receive its permalink after the user opens it.
    let previousMetric;
    if(record && !record.tweetId && info.tweetId && record.handle===info.handle &&
       ((record.stamp && record.stamp===info.stamp) || (!record.stamp && record.body && record.body===info.body))){
      previousMetric = record.metricId;
      if (record.open) revealed.add(info.id);
    }
    if (!record || record.id!==info.id || record.handle!==info.handle) {
      restore(article,record);
      record={...info,checked:0,hidden:false,metricId:previousMetric};
      articles.set(article,record);
    }
    // Keep a temporary card's counter stable when X adds the permalink later.
    record.metricId ??= info.tweetId || info.stamp ? info.id : 'temp:' + (++tempId);
    metrics.once('posts',record.metricId);
    metrics.once('authors',info.handle);
    if (record.open || revealed.has(info.id)) {
      if (record.hidden) restore(article,record);
      app.debug?.opened(article,record);
      return;
    }
    const broken = record.hidden && (article.style.display !== 'none' ||
      (state.settings.collapseInsteadOfRemove &&
       (!record.placeholder?.isConnected || record.placeholder.nextElementSibling!==article)));
    if (!force && !broken && Date.now()-record.checked < 5000) return;
    record.checked = Date.now();
    const trace = app.debug ? {} : undefined;
    const result = decision(article,author,info,trace);
    if (result.skip === 'live') metrics.once('live',record.metricId);
    if (result.source) {
      const first = metrics.once('eligible',record.metricId);
      if (!result.needsRequest && metrics.once('resolved',record.metricId)) {
        if (first) metrics.count('ready');
        metrics.count({ api:'viaApi', mixed:'viaMixed', profile:'viaProfile' }[result.source]);
      }
    }

    const reasons = [...new Set(result.reasons)];
    const label = reasons.join('、');
    if (!result.needsRequest) app.debug?.decision(article,record,trace,result);
    if (record.hidden && (broken || !reasons.length || record.label !== label)) restore(article,record);
    if (reasons.length) {
      if (!record.hidden) {
        record.label = label;
        hide(article,record,reasons);
        if (!record.hidden) return;
        if (localOnly) metrics.once('early',record.metricId);
        if (metrics.once('filtered',record.metricId)) status.lastHit = Date.now();
        const report=app.debug?.logReporter(article);
        try { app.store.logs.add(author,reasons,article,info,report); }
        catch (e) { report?.('保存失败'); warn('记录屏蔽日志',e); }
      } else {
        metrics.once('filtered',record.metricId);
      }
    } else if (result.needsRequest) {
      // A partly constructed card must never create extra profile traffic.
      // Re-check it after the normal batching interval before starting any I/O.
      if (localOnly) {
        app.debug?.decision(article,record,trace,result,'等待复查');
        return true;
      }
      const queue=app.queue.enqueue(info.handle,article);
      app.debug?.decision(article,record,trace,result,queue);
    }
  }
  function reprocessTimeline() {
    early.clear();
    decide = createEngine(state,app.following);
    app.queue.dropWaiting();
    for(const article of document.querySelectorAll(cards)){
      const record=articles.get(article);
      restore(article,record);
      if(!record?.open) articles.delete(article);
    }
    scan();
  }
  const status = { time:0, total:0, recognized:0, lastHit:0 };
  function scan() {
    const loaded = document.querySelectorAll(cards);
    Object.assign(status,{ time:Date.now(), total:0, recognized:0 });
    for (const article of loaded) evaluateArticle(article,false,false,status);
  }
  function watch() {
    // Keep the periodic pass independent of the DOM observer and the settings UI.
    const revisit = () => { if (state.settings.enabled) scan(); };
    setInterval(revisit,2500);
    window.addEventListener('pageshow',event => { if (event.persisted) revisit(); });
    document.addEventListener('visibilitychange',() => { if (!document.hidden) revisit(); });
    // Scan appended or recycled cards; the safety scan also handles TTL expiry.
    // X may append a child inside an existing article, or recycle an existing
    // article node while virtualizing the timeline. Scan both added subtrees
    // and the closest article containing each mutation target.
    const later = new Set();
    let timer = 0;
    const observer = new MutationObserver(mutations => {
      const dirtyArticles = new Set();
      for (const m of mutations) {
        const target = m.target && (m.target.nodeType === 1 ? m.target : m.target.parentElement);
        if (target?.closest?.('#xtf-panel,#xtf-debug')) continue;
        const ownerArticle = target?.closest?.(cards);
        if (ownerArticle) {
          const record=articles.get(ownerArticle);
          if(record)record.checked=0;
          dirtyArticles.add(ownerArticle);
        }
        // Inspect the removed cards only. An expansion removes a placeholder,
        // so it never has to traverse the remaining siblings in this feed.
        for (const node of m.removedNodes) {
          const bar = articles.get(node)?.placeholder;
          if (bar && bar.parentElement === target && node.parentElement !== target) bar.remove();
        }
        for (const n of m.addedNodes || []) {
          if (n.nodeType !== 1) continue;
          if (n.matches?.(cards)) dirtyArticles.add(n);
          n.querySelectorAll?.(cards).forEach(a => dirtyArticles.add(a));
        }
      }
      if (!dirtyArticles.size || !state.settings.enabled) return;
      if (immediate()) {
        // Run in the mutation callback, before the browser's next normal
        // painting opportunity. Reused nodes and late text are checked too.
        app.following.refreshActor();
        for (const article of dirtyArticles) {
          if (evaluateArticle(article,true,true)) later.add(article);
          else later.delete(article);
        }
      } else {
        for (const article of dirtyArticles) later.add(article);
      }
      if (!timer && later.size) {
        timer = setTimeout(() => {
          timer = 0;
          for (const article of later) evaluateArticle(article,true);
          later.clear();
        },120);
      }
    });
    observer.observe(document, { childList: true, subtree: true, characterData: true, attributes:true, attributeFilter:["href","data-testid","role"] });
  }
  return { scan, watch, status, prepare, changed, stillNeeds, reprocessTimeline, revealLoaded, restoreRules, inspect };
}

return { createTimeline };
})();

// src/core/config.js
const _m34 = (() => {
const { norm, accountKey, download } = _m3;
const { DEFAULTS, prefs09, advanced, advancedNumbers } = _m17;
const { validTargets, groupTargets, readTargets, defaultCrypto, defaultFollow, legacyTargets } = _m18;
const { validSnapshot } = _m15;
const { registrationDefaults, validRegistration } = _m19;
const { readBoardStats } = _m8;

const configType='x-timeline-filter';
const scopeNames={zhBlue:'中文正文 · 蓝V',blue:'全部蓝V',all:'全部账号'};
const rateWarning='可能会产生大量请求导致HTTP 429限流！';
const configKeys=Object.keys(DEFAULTS.settings);
function exportConfig(dock, state, snapshot) {
  const settings=Object.fromEntries(configKeys.map(k=>[k,state.settings[k]]));
  const day=new Date().toISOString().slice(0,10);
  download('x-timeline-filter-config-'+day+'.json',{
    type:configType,format:4,version:'2.4.3',exportedAt:new Date().toISOString(),
    settings,dock,cryptoTargets:state.cryptoTargets,followBaitTargets:state.followBaitTargets,
    cryptoTerms:state.cryptoTerms,followBaitTerms:state.followBaitTerms,
    groups:state.groups,whitelist:state.whitelist,following:snapshot,accounts:state.accounts,
    boardStats:state.boardStats,
    lastSuccessfulUpdate:state.lastSuccessfulUpdate,lastXbangdanUpdate:state.lastXbangdanUpdate
  });
}
function parseConfig(text) {
  let data;
  try{data=JSON.parse(text.replace(/^\uFEFF/,''))}catch{throw Error('配置不是有效的 JSON 文件')}
  const object=x=>x!==null && typeof x==='object' && !Array.isArray(x);
  const requireValid=(ok,part)=>{if(!ok)throw Error('配置无效（'+part+'），未更改现有设置')};
  requireValid(object(data)&&data.type===configType&&[1,2,3,4].includes(data.format),'请使用整套配置备份');
  requireValid(object(data.settings),'设置项');
  const settings={};
  const hasRegistration=Object.keys(registrationDefaults).some(k=>Object.hasOwn(data.settings,k));
  for(const key of configKeys){
    if(!hasRegistration && Object.hasOwn(registrationDefaults,key)){
      settings[key]=registrationDefaults[key];
      continue;
    }
    const v=['liveFollowing','reuseTimeline','earlyFilter'].includes(key) && !Object.hasOwn(data.settings,key)
      ? DEFAULTS.settings[key] : data.format<4 && Object.hasOwn(prefs09,key) ? prefs09[key] : data.format<3 && Object.hasOwn(advanced,key) && !Object.hasOwn(data.settings,key)
      ?advanced[key]:data.settings[key];
    requireValid(typeof v===typeof DEFAULTS.settings[key],key);
    settings[key]=v;
  }
  requireValid(['auto','light','dark'].includes(settings.theme),'主题');
  requireValid(Object.hasOwn(scopeNames,settings.rateScope),'扫描范围');
  requireValid(validRegistration(settings),'注册时间过滤');
  for(const [key,min,max] of [['xbangdanTopN',1,5000],['soundVolume',0,100],['topN',50,5000],['updateHours',1,168],['blueVRateLimit',1,1000000],
    ...advancedNumbers.map(([,key,,min,max])=>[key,min,max]),['scrapeDelayMs',250,60000]]){
    const v=settings[key];
    requireValid(Number.isSafeInteger(v)&&v>=min&&v<=max,key);
  }
  const d=data.dock;
  requireValid(object(d)&&['left','right','top','bottom'].includes(d.side)&&
    Number.isFinite(d.offset)&&d.offset>=0&&d.offset<=1&&typeof d.closed==='boolean','停靠位置');
  const dock={side:d.side,offset:d.offset,closed:d.closed};
  const terms=list=>{
    requireValid(Array.isArray(list)&&list.every(s=>typeof s==='string'&&s.trim().length),'屏蔽词');
    return [...new Set(list.map(s=>s.trim()))];
  };
  const names=new Set();
  requireValid(Array.isArray(data.groups),'分组');
  const groups=data.groups.map(g=>{
    requireValid(object(g)&&typeof g.name==='string'&&g.name.trim()&&g.name.length<=40&&
      !names.has(norm(g.name.trim()))&&(data.format===1?Object.hasOwn(legacyTargets,g.scope):validTargets(g.targets))&&typeof g.enabled==='boolean','自定义分组');
    names.add(norm(g.name.trim()));
    return {name:g.name.trim(),targets:groupTargets(g),enabled:g.enabled,terms:terms(g.terms)};
  });
  const handle=s=>typeof s==='string'&&/^@?\w{1,15}$/.test(s);
  requireValid(Array.isArray(data.whitelist)&&data.whitelist.every(handle),'白名单');
  const whitelist=data.whitelist.map(s=>s.replace(/^@/,''));
  requireValid(object(data.accounts),'账号名单');
  const accounts=Object.create(null);
  for(const [k,row] of Object.entries(data.accounts)){
    requireValid(object(row)&&handle(row.username)&&accountKey(row.username)===k,'账号名');
    const out={username:row.username.replace(/^@/,'')};
    for(const source of ['xbluev','xbangdan','manual']){
      if(!Object.hasOwn(row,source))continue;
      const meta=row[source];
      requireValid(object(meta),'名单来源');
      const copy={username:out.username};
      for(const field of ['addedAt','lastSeenAt','rank','lastRank','dailyPosts','replies']){
        if(meta[field]!=null){
          requireValid(Number.isFinite(meta[field])&&meta[field]>=0,'账号统计');
          copy[field]=meta[field];
        }
      }
      if(source!=='manual')copy.source=source;
      out[source]=copy;
    }
    requireValid(!!(out.xbluev||out.xbangdan||out.manual),'账号来源');
    accounts[k]=out;
  }
  const stamp=v=>{
    requireValid(Number.isSafeInteger(v)&&v>=0&&v<8640000000000000,'更新时间');
    return Math.min(Date.now(),v);
  };
  const cryptoTargets=readTargets(data.cryptoTargets,data.format===1?defaultCrypto:undefined);
  const followBaitTargets=readTargets(data.followBaitTargets,data.format===1?defaultFollow:undefined);
  const following=data.format>=3?data.following:null;
  if(following!==null)requireValid(validSnapshot(following),'关注名单');
  return {dock,following,values:{settings,groups,whitelist,accounts,cryptoTargets,followBaitTargets,cryptoTerms:terms(data.cryptoTerms),
    followBaitTerms:terms(data.followBaitTerms),lastSuccessfulUpdate:stamp(data.lastSuccessfulUpdate),
    lastXbangdanUpdate:stamp(data.lastXbangdanUpdate),rank041:true,
    boardStats:readBoardStats(data.boardStats),lastUpdateResult:'',lastXbangdanResult:'',
    lastUpdateAdded:data.boardStats?.xbluev?.added || 0}};
}

return { exportConfig, parseConfig, scopeNames, rateWarning };
})();

// src/ui/theme.js
const _m35 = (() => {
function createTheme(state) {
  // Prefer X's rendered canvas (including its dim palette), then the browser preference.
  function pageTheme(){
    for(const el of [document.body,document.documentElement,document.querySelector('main')]){
      if(!el)continue;
      const c=getComputedStyle(el).backgroundColor;
      if(!c.startsWith('rgb'))continue;
      const [r,g,b,a=1]=c.match(/[\d.]+/g).map(Number);
      if(a<0.5)continue;
      return 0.2126*r+0.7152*g+0.0722*b>145?'light':'dark';
    }
    const scheme=getComputedStyle(document.documentElement).colorScheme;
    if(scheme==='light'||scheme==='dark')return scheme;
    return matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';
  }
  function syncTheme(){
    const mode=document.querySelector('#xtf-panel input[name="xtf-theme"]:checked')?.value||state.settings.theme;
    const resolved=mode==='auto'?pageTheme():mode;
    if(document.documentElement.dataset.xtfTheme!==resolved)document.documentElement.dataset.xtfTheme=resolved;
  }
  function trackTheme(){
    const observer=new MutationObserver(syncTheme);
    for(const el of [document.documentElement,document.body]){
      observer.observe(el,{attributes:true,attributeFilter:['class','style','data-theme','data-color-mode']});
    }
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change',syncTheme);
    syncTheme();
  }
  return { syncTheme, trackTheme };
}

return { createTheme };
})();

// src/ui/keywords.js
const _m36 = (() => {
const { $, norm, parseTerms, download } = _m3;
const { bind } = _m9;
const { fieldNames, groupTargets, readTargets } = _m18;

function createEditor(mark) {
  const fieldsOf=card=>[...card.querySelectorAll('[data-field]:checked')].map(el=>el.value);
  const builtinFields=()=>({
    cryptoTargets:fieldsOf($('crypto').closest('.xtf-group')),
    followBaitTargets:fieldsOf($('follow').closest('.xtf-group'))
  });
  function editor(g,kind='',open=false) {
    const card=document.createElement('details');
    card.className='xtf-group';
    card.dataset.kind=kind;
    card.open=open;
    card.innerHTML=`<summary><span></span><small></small></summary>
      <div class="xtf-edit">
      <label class="xtf-line">启用此组<input aria-label="启用此组" role="switch" class="group-enabled" type="checkbox"></label>
      ${kind?'':'<input class="group-name" type="text" aria-label="分组名称" maxlength="40" placeholder="分组名称，如 NSFW">'}
      <small>检测范围 · 可多选</small>
      <div class="xtf-targets" role="group" aria-label="检测范围">
        ${Object.entries(fieldNames).map(([key,label])=>`<label><input type="checkbox" value="${key}" data-field="${key}">${label}</label>`).join('')}
      </div>
      <textarea aria-label="屏蔽词" class="xtf-terms" placeholder="输入关键词，每行一个"></textarea>
      <div class="xtf-row"><button class="xtf-single">导入本组</button>${kind?'':'<button class="xtf-delete">删除分组</button>'}</div>
      </div>`;
    const q=selector=>card.querySelector(selector);
    const name=q('.group-name'),box=q('textarea'),flag=q('.group-enabled');
    flag.checked=g.enabled;
    box.value=g.terms.join('\n');
    if(kind){
      flag.id='xtf-'+kind;box.id=flag.id+'-terms';
    }else{
      name.value=g.name;
    }
    for(const input of card.querySelectorAll('[data-field]'))input.checked=g.targets.includes(input.value);
    q('[data-field=name]').parentElement.title='昵称和 @用户名';
    const sync=()=>{
      q('summary span').textContent=kind?g.name:name.value.trim()||'新分组';
      q('summary small').textContent=!flag.checked?'已停用':!fieldsOf(card).length?'未选范围':parseTerms(box.value).length+' 词';
    };
    card.addEventListener('input',sync);
    sync();
    bind(q('.xtf-single'),'click','导入本组',()=>pick(card));
    if(!kind)bind(q('.xtf-delete'),'click','删除分组',()=>{
      if((!box.value.trim()&&!name.value.trim())||confirm('删除此分组？保存后生效。')){
        card.remove();mark();
      }
    });
    $('groups').append(card);
    return card;
  }
  function showGroups(data){
    $('groups').replaceChildren();
    editor({name:'加密货币',targets:data.cryptoTargets,terms:data.cryptoTerms,enabled:data.settings.cryptoEnabled},'crypto');
    editor({name:'互关 / 引流',targets:data.followBaitTargets,terms:data.followBaitTerms,enabled:data.settings.followBaitEnabled},'follow');
    data.groups.forEach(g=>editor(g));
  }
  function readGroups(){
    const names=new Set();
    const groups=[...$('groups').children].filter(c=>!c.dataset.kind).map(card=>{
      const name=card.querySelector('.group-name').value.trim();
      if(!name||names.has(norm(name))){
        $('rules').open=card.open=true;
        card.querySelector('.group-name').focus();
        throw Error('分组名不能为空或重复');
      }
      names.add(norm(name));
      return {name,targets:fieldsOf(card),enabled:card.querySelector('.group-enabled').checked,
        terms:parseTerms(card.querySelector('textarea').value)};
    });
    return {groups,...builtinFields(),cryptoTerms:parseTerms($('crypto-terms').value),followBaitTerms:parseTerms($('follow-terms').value),
      settings:{cryptoEnabled:$('crypto').checked,followBaitEnabled:$('follow').checked}};
  }
  bind($('add'),'click','新增分组',()=>{
    const card=editor({name:'',targets:['post'],terms:[],enabled:true},'',true);
    card.querySelector('.group-name').focus({preventScroll:true});
    card.scrollIntoView({block:'nearest'});mark();
  });
  let target=null;
  function pick(card){
    target=card;
    const file=$('terms-file');file.value='';file.accept=card?'.txt,.csv,.json':'.json';file.click();
  }
  const termsFrom=arr=>{
    if(!Array.isArray(arr)||arr.some(t=>typeof t!=='string'))throw Error('关键词需要是文本列表');
    return parseTerms(arr.join('\n'));
  };
  bind($('import-terms'),'click','导入词库',()=>pick(null));
  bind($('terms-file'),'change','导入关键词',async e=>{
    const file=e.target.files[0];if(!file)return;
    const card=target;
    const text=(await file.text()).trim();
    if(card){
      const box=card.querySelector('textarea');
      const incoming=/\.json$/i.test(file.name)?termsFrom(JSON.parse(text)):parseTerms(text);
      if(!incoming.length)throw Error('未找到关键词');
      box.value=parseTerms([box.value,...incoming].join('\n')).join('\n');
      box.dispatchEvent(new Event('input',{bubbles:true}));
    }else{
      const data=JSON.parse(text);
      if(!data||(!data.cryptoTerms&&!data.followBaitTerms&&!data.groups)) throw Error('请选择导出的词库 JSON');
      const current={...builtinFields(),cryptoTerms:parseTerms($('crypto-terms').value),followBaitTerms:parseTerms($('follow-terms').value),
        settings:{cryptoEnabled:$('crypto').checked,followBaitEnabled:$('follow').checked}};
      if(data.groups===undefined)current.groups=readGroups().groups;
      const groups=data.groups===undefined?current.groups:data.groups.map(g=>{
        if(typeof g.name!=='string'||!g.name.trim()||g.name.length>40) throw Error('分组名或范围无效');
        return {name:g.name.trim(),enabled:g.enabled!==false,targets:groupTargets(g),terms:termsFrom(g.terms)};
      });
      const incoming={groups,settings:{...current.settings},
        cryptoTargets:readTargets(data.cryptoTargets,current.cryptoTargets),
        followBaitTargets:readTargets(data.followBaitTargets,current.followBaitTargets),
        cryptoTerms:termsFrom(data.cryptoTerms??current.cryptoTerms),
        followBaitTerms:termsFrom(data.followBaitTerms??current.followBaitTerms)};
      for(const k of Object.keys(incoming.settings))if(typeof data.settings?.[k]==='boolean')incoming.settings[k]=data.settings[k];
      if(!confirm('用文件中的分组替换对应词库？保存前不会生效。'))return;
      showGroups(incoming);mark();
    }
  });
  bind($('export-terms'),'click','导出词库',()=>download('x-timeline-filter-keywords.json',{...readGroups(),exportedAt:new Date().toISOString()}));
  return { showGroups, readGroups };
}

return { createEditor };
})();

// src/ui/dock.js
const _m37 = (() => {
const { $ } = _m3;
const { warn } = _m4;

const dockKey='xtf_dock_v5';
function wireDock(button,panel,state){
  const key=dockKey;
  const legacy=String(state.settings.dockPosition||'bottom-right');
  const dock={side:legacy.endsWith('left')?'left':'right',offset:legacy.startsWith('top')?0:1,closed:false};
  try{
    const d=GM_getValue(key,null);
    if(d&&['left','right','top','bottom'].includes(d.side)&&d.offset>=0&&d.offset<=1){
      dock.side=d.side;dock.offset=Number(d.offset);dock.closed=!!d.closed;
    }
  }catch(e){warn('读取停靠位置',e)}
  const persist=()=>{try{GM_setValue(key,{...dock})}catch(e){warn('保存停靠位置',e)}};
  const clamp=(n,limit)=>Math.max(0,Math.min(limit,n));
  const pad=10,gap=10;
  let drag=null,blockClick=false;
  const limits=()=>({x:Math.max(0,innerWidth-button.offsetWidth-2*pad),y:Math.max(0,innerHeight-button.offsetHeight-2*pad)});
  function position(el,x,y){
    el.style.left=Math.round(x)+'px';
    el.style.top=Math.round(y)+'px';
  }
  function layout(){
    if(drag)return;
    const {x,y}=limits();
    const vertical=dock.side==='left'||dock.side==='right';
    const bx=pad+(vertical?(dock.side==='left'?0:x):dock.offset*x);
    const by=pad+(vertical?dock.offset*y:(dock.side==='top'?0:y));
    position(button,bx,by);
    if(panel.hidden)return;
    const bw=button.offsetWidth,bh=button.offsetHeight;
    const narrow=vertical&&innerWidth<380+bw+gap+2*pad;
    panel.style.maxWidth=(innerWidth-2*pad-(narrow&&innerWidth>=375?bw+gap:0))+'px';
    const stack=!vertical||(narrow&&innerWidth<375);
    const above=by-pad-gap,below=innerHeight-by-bh-gap-pad;
    const onTop=above>below;
    const available=stack?Math.max(above,below):innerHeight-2*pad;
    panel.style.maxHeight=Math.min(760,Math.max(150,available))+'px';
    const pw=panel.offsetWidth,ph=panel.offsetHeight;
    const px=stack?bx+bw/2-pw/2:(dock.side==='left'?bx+bw+gap:bx-gap-pw);
    const py=stack?(onTop?by-gap-ph:by+bh+gap):by+bh/2-ph/2;
    position(panel,pad+clamp(px-pad,innerWidth-pw-2*pad),pad+clamp(py-pad,innerHeight-ph-2*pad));
  }
  function display(closed){
    panel.hidden=dock.closed=closed;
    button.setAttribute('aria-expanded',String(!closed));layout();
  }
  button.title='点击开关面板 · 拖动后自动贴边';
  button.setAttribute('aria-controls',panel.id);
  display(dock.closed);
  button.addEventListener('click',e=>{
    if(e.detail&&blockClick){blockClick=false;return}
    display(!panel.hidden);persist();
  });
  $('min').onclick=()=>{display(true);persist();button.focus({preventScroll:true})};
  for(const handle of [button,$('drag')]){
    handle.addEventListener('pointerdown',e=>{
      if(!e.isPrimary||e.button!==0||drag)return;
      // Moving the handle can expose a link underneath the starting point.
      // Keep native mouse dragging from taking over the captured pointer.
      if(e.pointerType==='mouse' && e.cancelable)e.preventDefault();
      blockClick=false;
      drag={id:e.pointerId,startX:e.clientX,startY:e.clientY,btn:button.getBoundingClientRect(),box:panel.getBoundingClientRect(),moved:false};
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointermove',e=>{
      if(!drag||e.pointerId!==drag.id)return;
      const dx=e.clientX-drag.startX,dy=e.clientY-drag.startY;
      if(!drag.moved&&Math.hypot(dx,dy)<5)return;
      drag.moved=true;
      const {btn,box}=drag,{x,y}=limits();
      position(button,pad+clamp(btn.left+dx-pad,x),pad+clamp(btn.top+dy-pad,y));
      if(!panel.hidden)position(panel,clamp(box.left+dx,innerWidth-box.width),clamp(box.top+dy,innerHeight-box.height));
    });
    const end=e=>{
      if(!drag||drag.id!==e.pointerId)return;
      const moved=drag.moved;
      drag=null;
      if(!moved)return;
      blockClick=true;
      if(e.type==='pointerup'){
        const {x,y}=limits();
        const left=clamp((handle===button?button.offsetLeft:e.clientX-button.offsetWidth/2)-pad,x);
        const top=clamp((handle===button?button.offsetTop:e.clientY-button.offsetHeight/2)-pad,y);
        const distances={left,right:x-left,top,bottom:y-top};
        dock.side=Object.keys(distances).sort((a,b)=>distances[a]-distances[b])[0];
        dock.offset=['left','right'].includes(dock.side)?top/(y||1):left/(x||1);
        persist();
      }
      layout();
    };
    for(const type of ['pointerup','pointercancel','lostpointercapture'])handle.addEventListener(type,end);
  }
  window.addEventListener('resize',layout);
  new ResizeObserver(layout).observe(panel);
  return {read:()=>({...dock}),restore:value=>{Object.assign(dock,value);display(dock.closed)}};
}

return { dockKey, wireDock };
})();

// src/ui/debug.js
const _m39 = (() => {
const { $, download } = _m3;
const { scopeNames } = _m34;
const { cards, isCard, authorClues } = _m32;
const { dailyRate } = _m31;
const { bind } = _m9;

const exemptions = { manual:'手填白名单', self:'本人', live:'实时已关注', snapshot:'关注快照' };
const fields = { bio:'简介', createdAt:'注册时间', statusesCount:'总帖数' };
const categories = { name:'名称', body:'正文', bio:'简介', registration:'注册时间' };
const listLabels = new Map([['手动导入名单','手动名单'],['xbluev 累计名单','xbluev 名单'],['X榜单昨日评论累计名单','X榜单评论榜']]);
const threshold = opts => Number(opts.blueVRateLimit);

// Emit only fixed labels and numbers. In particular, reasons can contain
// custom terms, group names and registration dates. Never copy them here.
function explain(opts,trace,result,queue) {
  if (result.skip) return ['放行',exemptions[result.skip]];
  const { data, now } = trace;
  const parts = [];
  const kind = result.reasons.length ? '命中' : result.needsRequest ? '待补' : '放行';
  for (let i=0; i<trace.list; i++) parts.push(listLabels.get(result.reasons[i]) || '账号名单');
  for (const [k,label] of Object.entries(categories)) if (trace[k]) parts.push(label);
  if (trace.plan) parts.push('有预判');
  if (trace.inScope!==undefined) {
    if (trace.volume) {
      const avg=dailyRate(data,now);
      if (avg!=null) {
        const limit=threshold(opts);
        parts.push(trace.rate && +avg.toFixed(2)<=limit ? '日均略高于 '+limit :
          '日均 '+avg.toFixed(2)+(trace.rate?' > ':' ≤ ')+limit);
      } else if (!result.missing?.length) parts.push('日均不可计算');
    } else if (!trace.inScope) {
      parts.push(data.blueVerified===false ? 'API 非蓝V' :
        !(data.blueVerified ?? trace.blue) ? '未识别为蓝V' : '未识别到中文正文');
    }
    if (result.needsRequest) parts.push('缺'+result.missing.map(k=>fields[k]).join('、'),queue);
    if (!parts.length) parts.push('规则未命中');
    const sources = new Set(trace.required?.map(k=>data.sources[k]));
    if (sources.has('api')) parts.push(sources.has('profile')?'API + 主页缓存':'API 资料');
    else if (sources.has('profile')) parts.push('主页缓存');
  }
  if (!trace.hasBody && !trace.plan && !trace.list) parts.push('未读到正文');
  return [kind,parts.filter(Boolean).join(' · ')];
}

function openDebug(app) {
  if (app.debug) { app.debug.close(); return; }
  const box=document.createElement('aside');
  box.id='xtf-debug';
  box.setAttribute('aria-label','X-Sieve 调试日志');
  box.innerHTML=`
    <div class="xtf-debug-head"><strong>X-Sieve · 调试日志</strong>
      <button id="xtf-debug-pause" type="button">暂停显示</button>
      <button id="xtf-debug-close" type="button" aria-label="关闭调试日志">×</button></div>
    <div id="xtf-debug-mode"></div>
    <b id="xtf-debug-count"></b>
    <div id="xtf-debug-info"></div>
    <div id="xtf-debug-writes"></div>
    <div id="xtf-debug-events"></div>
    <div class="xtf-debug-foot"><span>仅本页 · 最近 200 条</span>
      <button id="xtf-debug-clear" type="button">清空</button>
      <button id="xtf-debug-export" type="button">导出脱敏 JSON</button></div>`;
  document.body.append(box);
  $('debug-open').textContent='关闭调试日志';
  let events=[], latest, paused=false, timer=0, serial=0, generation=0;
  const writes={'新增':0,'合并':0,'重复':0,'保存失败':0};
  // Weak keys follow virtualized DOM nodes. The exported number is local to
  // this debug session and does not include a handle, URL, post ID or text.
  const states=new WeakMap(), numbers=new WeakMap();
  function event(kind,detail,number=0,snapshot=false) {
    events.push({time:Date.now(),kind,detail,number,snapshot});
    if (events.length>200) events.shift();
    if (!timer && !paused) timer=setTimeout(render,180);
  }
  function card(article,record,snapshot,kind,detail) {
    const old=states.get(article);
    let number=record && numbers.get(record);
    if (!number) {
      number=old && (!record || old.kind==='未识别') ? old.number : ++serial;
      if (record) numbers.set(record,number);
    }
    if (old?.number===number && old.kind===kind &&
      (old.detail===detail || (kind==='待补' && detail.includes('等待复查')))) return;
    states.set(article,{number,kind,detail});
    event(kind,detail,number,snapshot);
  }
  function summary() {
    const opts=app.store.state.settings, totals=app.metrics.totals;
    const counts={total:0,recognized:0,hit:0,pass:0,waiting:0};
    if (opts.enabled) {
      for (const el of document.querySelectorAll(cards)) {
        if (!isCard(el)) continue;
        counts.total++;
        const kind=states.get(el)?.kind;
        if (!kind || kind==='未识别') continue;
        counts.recognized++;
        if (kind==='命中') counts.hit++;
        if (kind==='放行') counts.pass++;
        if (kind==='待补') counts.waiting++;
      }
    }
    const mode=!opts.enabled?'过滤已关闭':(opts.blueVRateEnabled?
      scopeNames[opts.rateScope]+' · 日均 > '+threshold(opts):'发帖量规则已关闭')+
      ' · '+(opts.collapseInsteadOfRemove?'折叠':'隐藏');
    const api=!opts.reuseTimeline?'API 复用已关':!app.hooks().length?'API 未接入':
      '响应 '+(totals.responses||0)+' · 资料 '+(totals.rows||0)+' · 跳过 '+(totals.apiSkipped||0);
    return {mode,api,counts,writes,loginRecognized:!!app.following.actor,
      queued:app.queue.profileQueue.length,requests:totals.requests||0};
  }
  function render() {
    clearTimeout(timer);
    timer=0;
    if (paused || !box.isConnected) return;
    const {mode,api,counts:c,queued,requests}=summary();
    const show=(key,value)=>{
      const el=$('debug-'+key);
      if (el.textContent!==value) el.textContent=value;
    };
    show('mode',mode);
    show('count',!c.total?'当前没有可扫描的帖子':
      '当前作者 '+c.recognized+'/'+c.total+'　命中 '+c.hit+'　放行 '+c.pass+'　待补 '+c.waiting);
    show('info',api+' · 主页 '+requests+' · 排队 '+queued);
    show('writes','调试期间 · 日志新增 '+writes.新增+' · 合并 '+writes.合并+' · 重复 '+writes.重复+' · 失败 '+writes.保存失败);
    const host=$('debug-events');
    if (!events.length) { show('events','等待新卡片或判定变化…'); return; }
    if (latest===events.at(-1)) return;
    const rows=events.slice(-6).reverse().map(item=>{
      const row=document.createElement('div');
      const time=document.createElement('time'), tag=document.createElement('b'), text=document.createElement('span');
      time.textContent=new Date(item.time).toTimeString().slice(0,8);
      tag.textContent=item.kind;
      tag.dataset.kind=item.kind;
      text.textContent=(item.snapshot?'快照 ':'')+(item.number?'#'+item.number+' ':'')+item.detail;
      row.append(time,tag,text);
      return row;
    });
    host.replaceChildren(...rows);
    latest=events.at(-1);
  }
  function close() {
    app.debug=null;
    clearTimeout(timer);
    clearInterval(tick);
    events=[]; latest=null;
    box.remove();
    $('debug-open').textContent='打开调试日志';
  }
  // A diagnostic failure must never suppress normal filtering or storage.
  function safe(fn) {
    return (...args)=>{
      try { return fn(...args); }
      catch { event('异常','调试信息不可用'); }
    };
  }
  const debug={
    event, close,
    unknown:safe((el,snap)=>card(el,null,snap,'未识别',authorClues(el))),
    opened:safe((el,rec,snap)=>card(el,rec,snap,'放行','已手动展开')),
    decision:safe((el,rec,trace,result,queue,snap)=>
      card(el,rec,snap,...explain(app.store.state.settings,trace,result,queue))),
    logReporter(el) {
      const number=states.get(el)?.number, start=generation;
      return status=>{
        if (app.debug!==debug || start!==generation) return;
        writes[status]++;
        event('日志',status,number);
      };
    }
  };
  app.debug=debug;
  const tick=setInterval(render,1500);
  bind($('debug-pause'),'click','暂停调试显示',()=>{
    paused=!paused;
    $('debug-pause').textContent=paused?'继续显示':'暂停显示';
    render();
  });
  bind($('debug-close'),'click','关闭调试',close);
  bind($('debug-clear'),'click','清空调试',()=>{
    generation++;
    for (const k of Object.keys(writes)) writes[k]=0;
    events=[]; latest=null;
    $('debug-events').textContent='已清空调试记录';
    render();
  });
  bind($('debug-export'),'click','导出调试',()=>download('x-sieve-debug.json',{
    version:typeof GM_info==='object' ? GM_info?.script?.version : undefined,...summary(),events
  }));
  app.timeline.inspect(debug);
  render();
}

return { openDebug };
})();

// src/ui/resources.js
const _m38 = (() => {
const { openDebug } = _m39;
const { $ } = _m3;
const { bind, note } = _m9;
const { cards, isCard } = _m32;
const { loginIdentity } = _m11;

// A screenshot of this summary contains counts only, never account names,
// links, response bodies, user ids or the contents of a post.
function structureReport() {
  const nodes=[...document.querySelectorAll(cards)].filter(isCard);
  const count=selector=>nodes.filter(n=>n.querySelector(selector)).length;
  const identity=loginIdentity();
  return [
    '登录账号'+(identity.conflict?'线索冲突':identity.user?'已识别':'未识别'),
    '卡片 '+nodes.length,
    '作者栏 '+count('[data-testid="User-Name"],[data-testid="UserName"]'),
    '时间 '+count('time'),
    '帖子链接 '+count('a[href*="/status/"]'),
    '含 @ '+nodes.filter(n=>/@\w/.test(n.textContent)).length,
    '正文 '+count('[data-testid="tweetText"],div[dir="auto"][lang]')
  ].join(' · ');
}

function resourcesMarkup() {
  const tile = (id,label) => '<div><strong id="xtf-m-'+id+'">0</strong><small>'+label+'</small></div>';
  const line = (id,label) => '<div class="xtf-row"><span>'+label+'</span><b id="xtf-m-'+id+'">0</b></div>';
  return `
    <div class="xtf-row xtf-route"><span id="xtf-m-mode"></span><small>本标签页</small></div>
    <div class="xtf-actions"><button type="button" id="xtf-debug-open">打开调试日志</button></div>
    <div class="xtf-tiles">
      ${tile('posts','扫描帖子')}${tile('viaApi','仅用响应')}${tile('requests','作者主页请求')}
    </div>
    <div class="xtf-measures">
      ${line('scan','最近扫描 / 最近屏蔽')}
      ${line('visible','已识别作者 / 当前卡片')}
      ${line('authors','扫描作者 / 当前缓存')}
      ${line('matches','曾屏蔽 / 关注放行')}
      ${line('early','新增或更新时直接屏蔽')}
      ${line('responses','已读响应 / 资料条目')}
      ${line('homeResponses','X 首页时间线响应')}
      ${line('parse','解析耗时 / 跳过响应')}
      ${line('ready','资料首次命中率')}
      ${line('viaProfile','仅用主页 / 两者合用')}
      ${line('pending','正在排队 / 已撤销')}
      ${line('traffic','主页正文量（估算）')}
      ${line('errors','主页失败 / 其中 429')}
      ${line('partial','主页资料不足')}
      ${line('boards','发帖榜请求 / 评论榜请求')}
      ${line('followApiRequests','官方关注 API 请求')}
    </div>
    <small id="xtf-m-hint"></small>
    <small>首页只统计成功读取的响应，含刷新、预加载和翻页。作者主页请求单独计数。</small>
    <small>按帖去重。直接屏蔽数不代表 X 少算的浏览量。首次命中率只统计需要检查作者资料的帖子，表示初次检查时资料已够用的比例。主页正文量不含 X 原有流量。</small>
    <div class="xtf-actions"><button id="xtf-structure">检查页面结构</button><button id="xtf-reset-metrics">重置本页统计</button></div>
    <small id="xtf-m-structure" role="status"></small>`;
}

function createResources(app) {
  const { totals } = app.metrics;
  const set = (name,text) => {
    const e = $('m-'+name);
    if (e && e.textContent !== String(text)) e.textContent = text;
  };
  const n = name => totals[name] || 0;
  function renderResources() {
    if (!$('resources')) return;
    const opts = app.store.state.settings;
    const active = app.hooks().length;
    const mode = !opts.enabled ? '已停用' : !opts.reuseTimeline || !active ? 'DOM 兼容'
      : n('rows') ? '已读取响应' : '等待资料';
    const title = mode + ' · 主页 ' + n('requests') + ' 次';
    if ($('resources-stat').textContent !== title) $('resources-stat').textContent = title;
    if (!$('resources').open) return;
    set('mode',mode);
    for (const k of ['posts','viaApi','requests','partial','early']) set(k,n(k));
    set('viaProfile',n('viaProfile')+' / '+n('viaMixed'));
    const pct = n('eligible') ? (n('ready') * 100 / n('eligible')).toFixed(1)+'%' : '—';
    set('ready',pct+'  ('+n('ready')+'/'+n('eligible')+')');
    set('authors',n('authors')+' / '+app.cache.size);
    set('matches',n('filtered')+' / '+n('live'));
    set('responses',n('responses')+' / '+n('rows'));
    set('homeResponses',opts.enabled && opts.reuseTimeline && active ? n('homeResponses') : '—');
    set('parse',n('parseMs').toFixed(1)+' ms / '+n('apiSkipped'));
    set('pending',app.queue.profileQueue.length+' / '+n('cancelled'));
    set('traffic',(n('profileBytes')/1024).toFixed(1)+' KiB');
    set('errors',n('failed')+' / '+n('limited'));
    set('boards',n('boardRequests')+' / '+n('replyRequests'));
    set('followApiRequests',n('followApiRequests'));
    $('m-followApiRequests').parentElement.hidden=!n('followApiRequests');
    const { time, total, recognized, lastHit } = app.timeline.status;
    const clock = stamp => stamp ? new Date(stamp).toLocaleTimeString('zh-CN',{hour12:false}) : '—';
    set('scan',(opts.enabled ? clock(time) : '已停用')+' / '+clock(lastHit));
    set('visible',opts.enabled ? recognized+' / '+total : '—');
    set('hint',!opts.enabled ? '过滤已关闭。' : time && !total ? '当前页面未检测到帖子卡片。'
      : total && !recognized ? '已找到卡片，但未识别到作者。可点击下方「检查页面结构」。'
      : !opts.reuseTimeline ? '复用已关闭，可在高级设置中开启。'
      : !active ? '页面响应不可用，已回退到网页和主页缓存。'
      : (n('rows') ? '正在监听 '+app.hooks().join('、')+'。' : '暂未读到账号资料，仍按网页过滤。可尝试向下滚动。'));
  }
  function bindResources() {
    bind($('debug-open'),'click','调试日志',()=>openDebug(app));
    bind($('structure'),'click','检查页面结构',()=>set('structure',structureReport()));
    bind($('resources'),'toggle','资源统计',renderResources);
    bind($('reset-metrics'),'click','重置统计',() => {
      app.metrics.reset();
      app.timeline.status.lastHit = 0;
      renderResources();
      note('统计已重置，缓存与限流保留');
    });
  }
  return { bindResources, renderResources };
}

return { resourcesMarkup, createResources };
})();

// src/ui/rate-check.js
const _m40 = (() => {
const { $, accountKey } = _m3;
const { bind } = _m9;
const { cards, isCard, getAuthor, postInfo } = _m32;
const { dailyRate } = _m31;
const { exemption } = _m29;

// Inspect saved rules against this tab's actual user data. No lookup, post
// mutation, new log or request budget is involved.
function explainRate(app,key) {
  const opts = app.store.state.settings;
  const data = app.cache.get(key);
  const posts = [];
  for (const el of document.querySelectorAll(cards)) {
    if (!isCard(el)) continue;
    const author = getAuthor(el,app.cache);
    if (!author || accountKey(author.handle)!==key) continue;
    const info = postInfo(el,author);
    posts.push({blue:data.blueVerified ?? author.blue,han:/\p{Script=Han}/u.test(info.body)});
  }
  const rate = dailyRate(data);
  const lines = ['@'+key+' · 本页识别到 '+posts.length+' 条帖子'];
  if (rate!=null) {
    lines.push(data.statusesCount+' 帖 · '+new Date(data.createdAt).toLocaleDateString('zh-CN')+' 注册');
    lines.push('日均 '+rate.toFixed(2)+' 条 · 阈值 > '+opts.blueVRateLimit);
  }
  const skip=exemption(key,app.following,data.following,opts.liveFollowing);
  const why={self:'当前登录账号',manual:'手填白名单',live:'已关注',snapshot:'已导入的关注名单'};
  if (!opts.enabled || !opts.blueVRateEnabled) lines.push(!opts.enabled?'过滤已停用':'发帖量屏蔽未开启');
  else if (skip) lines.push(why[skip]+'，优先放行');
  else if (opts.rateScope!=='all' && (data.blueVerified===false || (posts.length && !posts.some(p=>p.blue)))) {
    lines.push('未识别为蓝V，不在扫描范围内');
  } else if (opts.rateScope==='zhBlue' && posts.length && !posts.some(p=>p.blue && p.han)) {
    lines.push('本页未识别到该作者的中文蓝V帖子');
  } else if (rate==null) {
    const missing = [!data.createdAt && '注册时间',data.statusesCount==null && '总帖数'].filter(Boolean).join('、');
    lines.push('缺少'+missing+'，暂时无法计算日均');
  } else if (rate<=opts.blueVRateLimit) lines.push('未超过阈值，发帖量规则不屏蔽');
  else if (!posts.length) lines.push('超过阈值，尚未识别到可检查的帖子');
  else lines.push('符合发帖量屏蔽条件');
  return lines.join('\n');
}
function bindRateCheck(app,isDirty) {
  const input=$('check-handle'), output=$('rate-result');
  input.addEventListener('input',()=>{output.textContent='';});
  const run=()=>{
    const profile=location.pathname.match(/^\/(\w{1,15})(?:\/(?:with_replies|media|status\/\d+))?\/?$/)?.[1];
    const fallback=profile && !/^(?:home|i|explore|settings|search|messages|notifications|compose)$/i.test(profile) ? profile : '';
    const key=accountKey(input.value.trim() || fallback);
    output.textContent=/^\w{1,15}$/.test(key) ?
      (isDirty()?'按已保存的规则检查。\n':'')+explainRate(app,key) : '请输入 @用户名，或在作者主页直接检查';
  };
  bind($('check-rate'),'click','检查发帖量',run);
  bind(input,'keydown','检查发帖量',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();run();}});
}

return { bindRateCheck };
})();

// src/ui/registration.js
const _m41 = (() => {
const { $ } = _m3;
const { note } = _m9;
const { registrationModes, validRegistration } = _m19;

function registrationMarkup(toggle) {
  const options = Object.entries(registrationModes).map(([value,label]) =>
    '<option value="' + value + '">' + label + '</option>').join('');
  return toggle('reg-enabled','启用注册时间过滤') + `
    <div id="xtf-reg-options" hidden>
      <label for="xtf-reg-mode">要屏蔽的注册时间范围</label>
      <select id="xtf-reg-mode">${options}</select>
      <label class="xtf-line" hidden><span>最近几个月</span>
        <input id="xtf-reg-months" type="number" min="1" step="1" required></label>
      <label class="xtf-line" hidden><span>最近几年</span>
        <input id="xtf-reg-years" type="number" min="1" step="1" required></label>
      <div id="xtf-reg-custom" hidden>
        <label>日期<input id="xtf-reg-date" type="date" required></label>
        <label>时间（可选）<input id="xtf-reg-time" type="time" step="60"></label>
      </div>
      <small id="xtf-reg-hint"></small>
      <small>适用于蓝V和普通账号，白名单优先。注册时间缺失时按高级设置的限额补查，查不到就跳过此规则。</small>
    </div>`;
}

function syncRegistration() {
  const enabled = $('reg-enabled').checked;
  const mode = $('reg-mode').value;
  const custom = mode === 'before' || mode === 'after';
  $('reg-options').hidden = !enabled;
  $('reg-mode').disabled = !enabled;
  for (const unit of ['months','years']) {
    const field = $('reg-'+unit);
    field.disabled = field.parentElement.hidden = !enabled || mode !== unit;
  }
  $('reg-custom').hidden = $('reg-date').disabled = $('reg-time').disabled = !enabled || !custom;
  $('reg-hint').textContent = custom
    ? '按本地时间比较。只填日期时不含当天，填写时间后不含指定时刻。'
    : mode === 'thisMonth' ? '从本地时间本月 1 日零点算到现在。'
    : '从现在往前推算，包含起点。遇到没有对应日期的月份，按当月最后一天算。';
}
function fillRegistration(opts) {
  $('reg-enabled').checked = opts.registrationEnabled;
  $('reg-mode').value = opts.registrationMode;
  $('reg-months').value = opts.registrationMonths;
  $('reg-years').value = opts.registrationYears;
  $('reg-date').value = opts.registrationDate;
  $('reg-time').value = opts.registrationTime;
}
function readRegistration(previous) {
  function invalid(field, message) {
    $('registration').open = true;
    field.focus();
    note(message);
    throw Error(message);
  }
  function count(unit, fallback) {
    const field = $('reg-'+unit);
    if (Number.isSafeInteger(field.valueAsNumber) && field.valueAsNumber > 0) return field.valueAsNumber;
    if (!field.disabled) invalid(field, (unit === 'months' ? '月数' : '年数') + '请填写正整数');
    field.value = fallback;
    return fallback;
  }
  const date = $('reg-date'), time = $('reg-time');
  if (!date.disabled && !date.validity.valid) invalid(date, '请选择有效的注册日期');
  if (!time.disabled && !time.validity.valid) invalid(time, '请填写完整的时和分，或清空时间');
  const values = {
    registrationEnabled: $('reg-enabled').checked, registrationMode: $('reg-mode').value,
    registrationMonths: count('months', previous.registrationMonths),
    registrationYears: count('years', previous.registrationYears),
    registrationDate: date.value, registrationTime: time.value
  };
  if (!validRegistration(values)) {
    if (!date.disabled) invalid(date, '请选择有效的本地日期和时间');
    values.registrationDate = date.value = previous.registrationDate;
    values.registrationTime = time.value = previous.registrationTime;
  }
  return values;
}

return { registrationMarkup, syncRegistration, fillRegistration, readRegistration };
})();

// src/ui/panel.js
const _m33 = (() => {
const { $, parseTerms, download } = _m3;
const { setAlertPrefs, primeAudio, chime, listenAudio, errors } = _m4;
const { writeBoardState, advanced, advancedNumbers, prefs09 } = _m17;
const { scopeNames, rateWarning, exportConfig, parseConfig } = _m34;
const { note, bind, clearNote } = _m9;
const { createTheme } = _m35;
const { createEditor } = _m36;
const { dockKey, wireDock } = _m37;
const { currentUser } = _m10;
const { followKey, pendingKey } = _m15;
const { createResources, resourcesMarkup } = _m38;
const { bindRateCheck } = _m40;
const { registrationLabel } = _m19;
const { registrationMarkup, syncRegistration, fillRegistration, readRegistration } = _m41;
const { boards, schedule } = _m8;

function createUI(app) {
  const { state, save } = app.store;
  const { whiteStats, refreshActor, syncFollowing, mergePartial, readPending, reviewPartial } = app.following;
  const { commitLimits, showBudget } = app.queue;
  const { refresh, importAccounts } = app.boards;
  const { revealLoaded, restoreRules, reprocessTimeline } = app.timeline;
  const { syncTheme, trackTheme } = createTheme(state);
  const { renderResources, bindResources } = createResources(app);
  function renderStats(){
    if(!$('count'))return;
    $('count').textContent=Object.keys(state.accounts).length+' 人';
    const fmt=t=>t?new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'尚未更新';
    for (const [source,spec] of Object.entries(boards)) {
      const { hours, next, hold } = schedule(state,source);
      const stats = state.boardStats[source];
      const active = state.settings[spec.enabled];
      const last = state[spec.stamp];
      const pending = app.boards.progress[source];
      const when = !active ? '已关闭' : hold>Date.now() ? '暂停至 '+fmt(hold)
        : next>Date.now() ? '下次 '+fmt(next) : '等待更新';
      const result = state[spec.result] || (stats ? (stats.count < stats.limit ? '部分成功' : '成功')+
        ' · '+stats.count+'/'+stats.limit+' 人 · 新增 '+stats.added : '');
      $(source+'-result').textContent = pending || result || (last ? '已更新' : '尚未更新');
      const rate = stats ? '新增率 '+Number((100*stats.added/stats.count).toFixed(2))+'% · ' : '';
      $(source+'-plan').textContent = '累计 '+(stats?.runs || 0)+' 次 · '+rate+hours+' 小时'+'\n'+when;
      $(source==='xbluev' ? 'last' : 'last-x').textContent = last ? '上次成功 '+fmt(last) : '';
    }
    whiteStats();showBudget();renderResources();
    $('group-count').textContent=(state.groups.length+2)+' 组';
    $('profile-stat').textContent=state.settings.blueVRateEnabled?scopeNames[state.settings.rateScope]:'关闭';
    $('registration-stat').textContent=registrationLabel(state.settings);
    $('display-stat').textContent=state.settings.collapseInsteadOfRemove?'折叠':'隐藏';
    $('config-stat').textContent='JSON';
    $('update').disabled=app.boards.running;
    $('update').textContent=app.boards.running?'更新中…':'立即更新';
  }
  function createPanel() {
    if ($('panel') || !document.body) return;
    const panel=document.createElement('section');
    panel.id='xtf-panel';
    panel.setAttribute('aria-label','X 时间线过滤');
    const section=(id,label,stat,path,content)=>`
      <details id="xtf-${id}">
        <summary><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>${label}<small id="xtf-${stat}"></small></summary>
        <div class="xtf-body">${content}</div>
      </details>`;
    const toggle=(key,text)=>`<label class="xtf-line"><span>${text}</span><input type="checkbox" role="switch" id="xtf-${key}"></label>`;
    const number=(key,text,min,max)=>`<label class="xtf-line"><span>${text}</span><input id="xtf-${key}" type="number" min="${min}" max="${max}" step="1"></label>`;
    const boardInfo=(source,id)=>`
      <div class="xtf-board">
        <div class="xtf-row"><b>${boards[source].name}</b><small id="xtf-${id}"></small></div>
        <small id="xtf-${source}-result"></small><small id="xtf-${source}-plan"></small>
      </div>`;
    const radio=(name,value,text)=>`<label class="xtf-radio"><input type="radio" name="xtf-${name}" value="${value}">${text}</label>`;
    panel.innerHTML=`
      <header id="xtf-header"><div id="xtf-drag" title="拖动标题或图标，松手贴边"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M6 12h12M10 18h4"/></svg>时间线过滤</div>
        <button id="xtf-min" type="button" aria-label="收起面板" title="收起"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg></button></header>
      <div id="xtf-content">
        ${toggle('enabled','启用过滤')}
        ${section('rules','屏蔽词','group-count','M4 4h10l7 7-10 10-7-7z M9 9h.1',`
          <div class="xtf-row"><small>每行一个词，也可用逗号分隔</small><button id="xtf-add" title="新增分组" aria-label="新增分组"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16M4 12h16"/></svg></button></div>
          <div id="xtf-groups"></div>
          <div id="xtf-bio-policy">
            <div id="xtf-bio-options">${toggle('blue-only','仅查询蓝V用户简介')}</div>
            <small id="xtf-bio-hint"></small>
          </div>
          <div class="xtf-actions"><button id="xtf-import-terms">导入词库</button><button id="xtf-export-terms">导出词库</button></div>
          <small>整库用 JSON，单组可在组内导入 TXT / CSV。</small>
          <input type="file" hidden id="xtf-terms-file" accept=".json,.txt,.csv">
        `)}
        ${section('accounts','高频账号','count','M3 19h18M6 15v-4M12 15V5M18 15V8',`
          ${toggle('list','xbluev · 发帖榜')}
          ${toggle('xbangdan','X榜单 · 昨日评论榜')}
          ${toggle('manual','手动导入的账号')}
          ${number('topn','xbluev 抓取上限',50,5000)}
          ${number('xbangdan-topn','X榜单抓取上限',1,5000)}
          ${number('hours','基础间隔（小时）',1,168)}
          <small>两榜静默更新，每次请求随机多等 0～10 秒。有效账号按页保存，未满上限也保留。</small>
          <small>首轮后，新增率低于 5% 就延长一档，达到 10% 就缩短一档。每档翻倍，最长 7 天。</small>
          <div class="xtf-actions"><button id="xtf-update">立即更新</button><button id="xtf-import">导入名单</button><button id="xtf-export">导出名单</button></div>
          <input hidden id="xtf-file" type="file" accept=".json,.txt">
          <small>JSON 按来源合并，TXT 每行一个 @用户名。</small>
          ${boardInfo('xbluev','last')}${boardInfo('xbangdan','last-x')}
        `)}
        ${section('profile','发帖量屏蔽','profile-stat','M12 3l8 3v6q0 5-8 9-8-4-8-9V6z M8 12l3 3 5-6',`
          ${toggle('rate','启用发帖量屏蔽')}
          <div id="xtf-rate-options" hidden>
            ${number('rate-limit','日均发帖超过（条）',1,1000000)}
            <fieldset><legend>扫描范围 · 单选</legend>
              ${radio('scope','zhBlue','仅正文含中文的蓝V')}
              ${radio('scope','blue','全部蓝V')}
              ${radio('scope','all','全量扫描（含非蓝V）')}
            </fieldset>
            <div role="alert" id="xtf-rate-warning" hidden>⚠ ${rateWarning}</div>
            <small>日均按总帖数除以注册至今天数计算，注册不足一天按一天算。简介查询也遵循所选范围。</small>
          </div>
          <div class="xtf-row" id="xtf-rate-check">
            <input type="text" id="xtf-check-handle" autocomplete="off" spellcheck="false" placeholder="@用户名或留空查当前主页" aria-label="检查发帖量的账号">
            <button type="button" id="xtf-check-rate">检查发帖量</button>
          </div>
          <small id="xtf-rate-result" role="status"></small>
          <small>仅使用本页资料，不发起额外请求。检查结果只针对发帖量规则。</small>
        `)}
        ${section('registration','注册时间过滤','registration-stat','M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16 M8 15h3',registrationMarkup(toggle))}
        ${section('display','屏蔽方式','display-stat','M2 12Q12 -3 22 12Q12 27 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',`
          <fieldset aria-label="屏蔽方式">
            ${radio('display','fold','折叠，可展开查看')}
            ${radio('display','hide','直接隐藏')}
          </fieldset>
          <small id="xtf-display-hint"></small>
          <div class="xtf-actions"><button id="xtf-reveal-all">展开本页屏蔽帖</button><button id="xtf-refilter">恢复屏蔽</button></div>
          <small>仅展开当前已加载的帖子。</small>
        `)}
        ${section('trusted','白名单','white-count','M15 21v-2a6 6 0 0 0-12 0v2 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M16 11l2 2 4-5',`
          ${toggle('live','自动放行已关注的作者')}
            <small id="xtf-live-hint"></small>
            <small>手填白名单 · 每行一个用户名，优先于所有过滤规则。</small>
          <textarea id="xtf-whitelist" aria-label="白名单" placeholder="@trusted_user"></textarea>
          <small id="xtf-follow-count"></small>
          <div class="xtf-actions"><button id="xtf-follow-sync">导入我关注的账号</button><button id="xtf-follow-clear">清除关注名单</button></div>
          <small id="xtf-follow-progress" role="status"></small>
          <div id="xtf-follow-review" hidden>
            <small id="xtf-follow-diff" role="status"></small>
            <div class="xtf-actions"><button id="xtf-follow-merge">只合并已读</button><button id="xtf-follow-discard">丢弃暂存</button></div>
          </div>
          <small id="xtf-follow-web-hint"></small>
          <small>人数核齐后全量同步。未核齐可只合并已读账号。手填条目始终保留。</small>
          <details id="xtf-follow-direct"><summary>官方 API 直连 · 可能收费</summary>
            <small>无需滚动或打开新页面。需 X 开发者应用及本人的 OAuth 2.0 用户访问令牌，权限为 tweet.read、users.read、follows.read。</small>
            <small>选择仅含一行令牌的 TXT 文件。确认后仅向 api.x.com 发起只读请求，令牌不写入配置或日志。请勿分享令牌文件。</small>
            <div class="xtf-actions"><button type="button" id="xtf-follow-api">选择令牌文件并导入</button></div>
          </details>
          <details id="xtf-follow-view"><summary>查看已导入的关注账号</summary><textarea id="xtf-follow-list" readonly aria-label="关注白名单"></textarea></details>
        `)}
        ${section('history','屏蔽日志','log-count','M4 4v6h6 M4 10a9 9 0 1 1 1 7 M12 7v5l3 2',`
          <small>同一帖子只记首次屏蔽时间。显示最近 5 条，最多导出 500 条。本页最近屏蔽时间见「资源统计」。</small>
          <div id="xtf-logs" tabindex="0"></div>
          <div class="xtf-actions"><button id="xtf-export-logs">导出全部</button><button id="xtf-clear-logs">清空屏蔽日志</button></div>

        `)}
        ${section('resources','资源统计','resources-stat','M3 12h4l3-8 4 16 3-8h4',resourcesMarkup())}
        ${section('advanced','高级设置','advanced-stat','M3 6h6m4 0h8M3 18h10m4 0h4M3 12h2m4 0h12M9 4h4v4H9z M5 10h4v4H5z M13 16h4v4h-4z',`
          <small>外观</small>
          <div class="xtf-theme" role="radiogroup" aria-label="外观">
            ${radio('theme','auto','跟随网页')}
            ${radio('theme','light','日间')}
            ${radio('theme','dark','夜间')}
          </div>
          ${toggle('sound','报错提示音')}
          <div class="xtf-sound-controls" id="xtf-sound-controls" hidden>
            <div class="xtf-row"><label for="xtf-volume">音量</label>
            <input type="range" min="0" max="100" step="1" id="xtf-volume">
            <output id="xtf-volume-text" for="xtf-volume"></output><button id="xtf-listen">试听</button></div>
            <small>提示音与试听共用 10 秒间隔。浏览器可能需要先点击页面才能播放。</small>
          </div>
          ${toggle('early','提前过滤')}
          <small id="xtf-early-hint">提前过滤会减少帖子浏览曝光。这里指本机屏幕上的展示机会，无法保证 X 不计入浏览量或减少推荐。折叠后仍可展开。</small>
          ${toggle('reuse','复用 X 时间线资料')}
            <small>优先读取网页已有响应，缺字段时才按下方限额查询主页。关闭后回到 DOM 模式，实时关注识别也将暂停。</small>
            <div id="xtf-budget"></div>
          ${toggle('pause','暂停自动主页查询，仍使用缓存')}
          ${advancedNumbers.map(([id,,label,min,max])=>number(id,label,min,max)).join('')}
          <small id="xtf-pace"></small>
          <small>仅统计自动查询作者主页的请求，失败也计入。队列满后，仍在页面中的帖子稍后重试。429 冷却优先遵守更长的服务器等待时间。</small>
          <div class="xtf-actions"><button id="xtf-reset-advanced">恢复默认</button><button id="xtf-export-errors">导出报错日志</button></div>
        `)}
        ${section('config','配置备份','config-stat','M4 6h16v15H4z M3 3h18v4H3z M9 11h6',`
          <small>包含规则、词库、名单、当前账号的关注快照、停靠位置和高级设置。日志、缓存与限流记录保留在本机。</small>
          <div class="xtf-actions"><button id="xtf-config-export">导出完整配置</button><button id="xtf-config-import">导入完整配置</button></div>
          <input hidden type="file" id="xtf-config-file" accept=".json,application/json">
          <small>导入会覆盖现有配置和名单，确认前可查看摘要。</small>
        `)}
      </div>
      <footer class="xtf-row"><span id="xtf-note" role="status"></span><button id="xtf-save">保存并生效</button></footer>`;
    document.body.appendChild(panel);
    const logoButton = document.createElement('button');
    logoButton.id = 'xtf-logo-button';
    logoButton.type = 'button';
    logoButton.title = 'X Timeline Filter';
    logoButton.setAttribute('aria-label', '展开或收起 X Timeline Filter');
    // Restore the original monochrome Grok-inspired orbital mark and black tile.
    logoButton.innerHTML = `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <path d="M8.5 31.5C11.2 18.4 23.1 8.7 38.4 8.5C36.5 13.1 33.4 17.1 29.2 20.1" stroke="#F4F6F8" stroke-width="3" stroke-linecap="round"/>
      <path d="M39 16.4C39.3 28.1 30.8 37.3 19.4 38.1C15.1 38.4 11.2 37.1 8.3 34.7" stroke="#F4F6F8" stroke-width="3" stroke-linecap="round"/>
      <path d="M7.5 40.5L29.2 18.7" stroke="#F4F6F8" stroke-width="3.4" stroke-linecap="round"/>
      <path d="M17.7 30.4L24.7 23.4" stroke="#000" stroke-width="5" stroke-linecap="round"/>
      <path d="M17.7 30.4L24.7 23.4" stroke="#F4F6F8" stroke-width="2.4" stroke-linecap="round"/>
    </svg>`;
    document.body.appendChild(logoButton);

    const docking=wireDock(logoButton,panel,state);
    let dirty=false;
    const mark=()=>{
      dirty=true;clearNote();$('note').textContent='有未保存的更改';
    };
    panel.addEventListener('input',e=>{if(e.target.type!=='file' && e.target!==$('check-handle'))mark()});
    bindRateCheck(app,()=>dirty);
    const { readGroups, showGroups } = createEditor(mark);
    $('early').setAttribute('aria-describedby','xtf-early-hint');
    const toggles={'early':'earlyFilter','reuse':'reuseTimeline','live':'liveFollowing','sound':'errorSound','pause':'pauseProfiles','enabled':'enabled','list':'cumulativeListEnabled','xbangdan':'xbangdanListEnabled',
      'manual':'manualEnabled','blue-only':'blueOnlyProfiles','rate':'blueVRateEnabled'};
    const numbers={...Object.fromEntries(advancedNumbers.map(([id,k])=>[id,k])),'topn':'topN','xbangdan-topn':'xbangdanTopN','hours':'updateHours','rate-limit':'blueVRateLimit'};
    const choice=group=>panel.querySelector('input[name="xtf-'+group+'"]:checked').value;
    const choose=(group,v)=>{panel.querySelector('input[name="xtf-'+group+'"][value="'+v+'"]').checked=true};
    function updateVolume(){
      $('volume-text').textContent=$('volume').value+'%';
    }
    $('volume').addEventListener('input',updateVolume);
    $('sound').addEventListener('change',()=>{if($('sound').checked)primeAudio()});
    bind($('listen'),'click','试听',async()=>note(await chime($('volume').valueAsNumber,true)));
    bind($('reveal-all'),'click','展开本页屏蔽帖',revealLoaded);
    bind($('refilter'),'click','恢复屏蔽',restoreRules);
    function syncOptions(){
      syncTheme();
      syncRegistration();
      $('live-hint').textContent = !$('reuse').checked
        ? '时间线复用已关闭，使用手填名单和手动同步的快照。'
        : $('live').checked ? '当前账号的明确关注状态优先于导入快照，未知时使用快照。下方人数只统计本地名单。'
        : '仅使用手填名单和手动同步的快照。';
      $('sound-controls').hidden=!$('sound').checked;
      updateVolume();
      const rate=$('rate').checked;
      $('rate-options').hidden=!rate;
      $('rate-limit').disabled=!rate;
      for(const item of panel.querySelectorAll('input[name="xtf-scope"]'))item.disabled=!rate;
      $('bio-options').hidden=rate;
      $('bio-hint').textContent=rate?'简介与发帖量共用作者资料，范围为「'+scopeNames[choice('scope')]+'」。':
        '简介优先复用已有资料，缺失时多组共用一次查询。名称包含昵称和 @用户名。';
      $('rate-warning').hidden=!rate || choice('scope')==='zhBlue';
      $('display-hint').textContent=choice('display')==='fold'
        ?'保留命中原因。点击「展开查看」可在原位恢复帖子，无需重新请求推文。':'不留提示条，仍会记录屏蔽日志。隐藏较多时，X 可能更早加载下一批帖子。';
    }
    panel.addEventListener('change',syncOptions);
    function pace(){
      const gap=Math.max($('min-gap').valueAsNumber,Math.ceil($('window-min').valueAsNumber*60000/$('window-limit').valueAsNumber)/1000);
      $('pace').textContent=Number.isFinite(gap)?'按当前设置，两次请求至少间隔 '+gap+' 秒。':'';
    }
    $('advanced').addEventListener('input',pace);
    bind($('reset-advanced'),'click','恢复默认',()=>{
      for(const [id,k] of advancedNumbers)$(id).value=advanced[k];
      $('pause').checked=false;$('early').checked=true;$('reuse').checked=true;
      $('sound').checked=false;$('volume').value=prefs09.soundVolume;
      choose('theme','auto');syncOptions();pace();mark();
    });
    bind($('follow-sync'),'click','关注名单同步',syncFollowing);
    bind($('follow-api'),'click','官方 API 导入',app.following.syncOfficial);
    bind($('follow-merge'),'click','合并已读账号',()=>{
      const {busy,actor}=app.following;
      if(!busy)mergePartial(actor,readPending(actor));
    });
    bind($('follow-discard'),'click','丢弃暂存',()=>{
      const {busy,actor}=app.following;
      if(busy||!actor||currentUser()!==actor)return;
      GM_setValue(pendingKey(actor),null);reviewPartial();note('已丢弃暂存');
    });
    bind($('follow-clear'),'click','清除关注名单',()=>{
      refreshActor(true);
      const {busy,actor,snapshot}=app.following;
      if(!snapshot||!actor||busy)return;
      if(!confirm('移除 @'+actor+' 的本地关注白名单？不会在 X 上取关，也不会改动手填名单。'))return;
      GM_setValue(followKey(actor),null);GM_setValue(pendingKey(actor),null);
      refreshActor(true);
    });
    function fillSettings(){
      fillRegistration(state.settings);
      for (const [id,k] of Object.entries(toggles)) $(id).checked=state.settings[k];
      for (const [id,k] of Object.entries(numbers)) $(id).value=state.settings[k];
      $('whitelist').value=state.whitelist.join('\n');
      setAlertPrefs(state.settings);
      choose('theme',state.settings.theme);
      $('volume').value=state.settings.soundVolume;
      choose('scope',state.settings.rateScope);
      choose('display',state.settings.collapseInsteadOfRemove?'fold':'hide');
      syncOptions();pace();showGroups(state);renderStats();app.store.logs.refresh();
    }
    fillSettings();trackTheme();listenAudio();bindResources();
    bind($('config-export'),'click','导出配置',()=>{
      if(dirty && (!confirm('先保存当前更改，再导出整套配置？') || !apply()))return;
      refreshActor(true);exportConfig(docking.read(),state,app.following.snapshot);
    });
    bind($('config-import'),'click','导入配置',()=>{
      $('config-file').value='';$('config-file').click();
    });
    bind($('config-file'),'change','导入配置',async e=>{
      const file=e.target.files[0];
      if(!file)return;
      const {dock,values,following}=parseConfig(await file.text());
      refreshActor(true);
      const {actor,snapshot}=app.following;
      const importFollow=following && following.owner===actor;
      const followHint=following?(importFollow?'同步覆盖 @'+actor+' 的关注白名单（'+following.rows.length+' 人）。':'账号不匹配，跳过关注白名单。'):'本机关注白名单保持不变。';
      const opts=values.settings;
      const warning=opts.blueVRateEnabled&&opts.rateScope!=='zhBlue'?'\n⚠ '+rateWarning:'';
      const message='用备份替换当前配置和全部名单？未保存的更改也会被替换。\n'+
        '屏蔽词 '+(values.groups.length+2)+' 组，白名单 '+values.whitelist.length+' 人，高频账号 '+Object.keys(values.accounts).length+' 人。\n'+
        '发帖量屏蔽：'+(opts.blueVRateEnabled?scopeNames[opts.rateScope]:'关闭')+'，'+
        '注册时间过滤为「'+registrationLabel(opts)+'」，'+
        (opts.collapseInsteadOfRemove?'折叠可展开':'直接隐藏')+'。'+warning;
      if(!confirm(message+'\n'+followHint))return;
      // Write before switching the active rules. Preserve local history and rate-limit cooldowns.
      const next={...state,...values};
      delete next._updating;
      const previousDock=docking.read();
      GM_setValue(dockKey,dock);
      try{
        if(importFollow)GM_setValue(followKey(actor),following);
        writeBoardState(next);
      }catch(err){
        GM_setValue(dockKey,previousDock);
        if(importFollow)GM_setValue(followKey(actor),snapshot);
        throw err;
      }
      if(importFollow)app.following.replaceSnapshot(following);
      app.store.revision++;
      Object.assign(state,values,{boardToken:next.boardToken});app.syncCapture();commitLimits();
      dirty=false;
      fillSettings();
      docking.restore(dock);
      reprocessTimeline();
      note('配置已恢复');
    });
    function apply(){
      const {settings,...terms}=readGroups();
      Object.assign(settings,readRegistration(state.settings));
      settings.theme=choice('theme');
      settings.soundVolume=$('volume').valueAsNumber;
      settings.rateScope=choice('scope');
      settings.collapseInsteadOfRemove=choice('display')==='fold';
      for(const [id,k] of Object.entries(toggles))settings[k]=$(id).checked;
      for(const [id,k] of Object.entries(numbers)){
        const field=$(id);
        if(id==='rate-limit'&&!settings.blueVRateEnabled){
          if(!Number.isInteger(field.valueAsNumber)||field.valueAsNumber<1||field.valueAsNumber>1000000)field.value=state.settings.blueVRateLimit;
        }
        if(!field.value||!field.validity.valid){
          field.closest('details').open=true;field.focus();throw Error('请填写 '+field.min+' 到 '+field.max+' 的整数');
        }
        settings[k]=field.valueAsNumber;
      }
      const whitelist=parseTerms($('whitelist').value).map(v=>v.replace(/^@/,''));
      if(whitelist.some(h=>!/^\w{1,15}$/.test(h)))throw Error('白名单请填写 @用户名');
      Object.assign(state.settings,settings);
      Object.assign(state,terms,{whitelist});
      app.syncCapture();
      const ok=save();if(ok)commitLimits();
      renderStats();reprocessTimeline();
      if(ok){dirty=false;note('已保存并生效')}
      return ok;
    }
    bind($('save'),'click','保存设置',apply);
    bind($('update'),'click','更新名单',async()=>{
      if(dirty && (!confirm('先保存当前更改，再更新名单？')||!apply()))return;
      await refresh(true);
    });
    bind($('import'),'click','导入名单',()=>{$('file').value='';$('file').click()});
    bind($('file'),'change','导入名单',async e=>{
      const file=e.target.files[0];if(file)importAccounts((await file.text()).trim());
    });
    bind($('export'),'click','导出名单',()=>download('x-timeline-filter-account-lists.json',{
      accounts:state.accounts,legacyXbangdan:state.legacyXbangdan,exportedAt:new Date().toISOString()}));
    const syncLogs = () => { if ($('history')?.open && !document.hidden) app.store.logs.refresh(); };
    bind($('history'),'toggle','读取屏蔽日志',syncLogs);
    document.addEventListener('visibilitychange',syncLogs);
    window.addEventListener('focus',syncLogs);
    bind($('export-logs'),'click','导出屏蔽日志',()=>download('x-timeline-filter-logs.csv',[
      ['time','username','displayName','reasons','snippet','tweetId'],
      ...app.store.logs.refresh().map(x=>[new Date(x.time).toISOString(),x.username,x.displayName,(x.reasons||[]).join('; '),x.snippet,x.tweetId?'id:'+x.tweetId:''])]));
    bind($('export-errors'),'click','导出报错日志',()=>download('x-timeline-filter-errors.csv',[
      ['time','source','message'],...errors.map(x=>[x.time,x.where,x.message])]));
    bind($('clear-logs'),'click','清空屏蔽日志',()=>{
      if(confirm('清空全部屏蔽日志？'))return app.store.logs.clear();
    });
  }
  return { renderStats, createPanel, syncTheme, renderResources };
}

return { createUI };
})();

// src/ui/panel.css
const _m42 = (() => {
const css = `
#xtf-panel,#xtf-logo-button{position:fixed;z-index:99999;color:#e7e9ea;background:#000;
  border:1px solid #2f3336;border-radius:20px;box-shadow:0 8px 38px #0008,0 0 14px #ffffff14;
  box-sizing:border-box;font:14px/1.45 TwitterChirp,"Segoe UI","Microsoft YaHei",system-ui,sans-serif;
  color-scheme:dark;text-align:left}
#xtf-panel{display:flex;flex-direction:column;width:372px;overflow:hidden;isolation:isolate}
#xtf-panel[hidden],#xtf-panel [hidden]{display:none!important}
#xtf-panel *{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:#45515b transparent}
#xtf-panel .xtf-row,#xtf-panel .xtf-line,#xtf-panel summary,#xtf-panel #xtf-drag,#xtf-panel .xtf-actions{
  display:flex;align-items:center;justify-content:space-between;gap:9px}
#xtf-panel header,#xtf-panel footer{flex:none;padding:12px 16px}
#xtf-panel header{border-bottom:1px solid #24282c}
#xtf-panel #xtf-header{display:grid;grid-template-columns:minmax(0,1fr) 32px;gap:9px;align-items:center;direction:ltr}
#xtf-panel footer{border-top:1px solid #24282c}
#xtf-panel #xtf-content{overflow:auto;overscroll-behavior:contain;padding:0 15px 12px}
#xtf-panel #xtf-drag{font-weight:750;font-size:18px;min-width:0;white-space:nowrap;overflow:hidden;justify-content:start;padding:4px 0}
#xtf-panel svg{width:19px;height:19px;flex:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;fill:none}
#xtf-panel #xtf-drag svg{width:24px;height:24px;color:#1d9bf0;stroke-width:2.3}
#xtf-panel .xtf-line{padding:9px 0;cursor:pointer}
#xtf-panel #xtf-content>.xtf-line{padding:14px 6px;font-weight:650}
#xtf-panel details{border:1px solid #292e33;border-radius:14px;margin-bottom:7px;overflow:hidden;background:#101214}
#xtf-panel summary{list-style:none;font-weight:650;padding:13px 12px;cursor:pointer;user-select:none}
#xtf-panel summary::-webkit-details-marker{display:none}
#xtf-panel summary:hover{background:#ffffff08}
#xtf-panel summary::after{content:'';width:6px;height:6px;border:solid #8899a6;border-width:0 1.5px 1.5px 0;
  transform:rotate(45deg);margin:0 3px 3px;flex:none}
#xtf-panel details[open]>summary::after{transform:rotate(225deg);margin-top:5px}
#xtf-panel details[open]>summary svg{color:#1d9bf0}
#xtf-panel small,#xtf-panel .xtf-muted,#xtf-note{color:#98a4ae;font-size:12px;font-weight:400;line-height:1.55}
#xtf-panel small{display:block}
#xtf-panel small.xtf-row{display:flex;padding-top:5px}
#xtf-panel summary small{margin-left:auto;white-space:nowrap}
#xtf-panel .xtf-board{border-top:1px solid #8899a644;margin-top:10px;padding-top:9px;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
#xtf-panel .xtf-board small{white-space:pre-line}
#xtf-panel .xtf-board b{font-size:13px;font-weight:650}
#xtf-panel .xtf-board .xtf-row{margin-bottom:2px;flex-wrap:wrap;gap:3px}
#xtf-panel .xtf-body{padding:0 12px 13px}
#xtf-panel .xtf-edit{padding:0 10px 10px}
#xtf-panel .xtf-group{border-radius:11px;background:#050607}
#xtf-panel .xtf-group summary{padding:10px;font-weight:550;font-size:13px}
#xtf-panel .xtf-group summary span{overflow-wrap:anywhere;min-width:0}
#xtf-panel #xtf-groups{margin-top:9px}
#xtf-panel input,#xtf-panel button,#xtf-panel select,#xtf-panel textarea{font:inherit;color:inherit}
#xtf-panel fieldset{margin:5px 0 9px;border:1px solid #30373d;border-radius:12px;padding:5px 12px;min-width:0}
#xtf-panel legend{color:#98a4ae;font-size:12px;padding:0 6px}
#xtf-panel .xtf-radio{display:flex;align-items:center;gap:9px;cursor:pointer;padding:9px 0}
#xtf-panel .xtf-radio:has(:checked){color:#63c1ff}
#xtf-panel input[type=radio]{appearance:auto;accent-color:#1d9bf0;width:17px;height:17px;margin:0;flex:none;cursor:pointer}
#xtf-panel #xtf-rate-warning{font-size:13px;color:#ffd38a;background:#322515;padding:10px;margin:8px 0;border-radius:10px}
#xtf-panel input:where(:not([type=checkbox]):not([type=radio]):not([type=range])),#xtf-panel textarea,#xtf-panel select{
  display:block;background:#080a0b;border:1px solid #374149;border-radius:9px;padding:8px 9px;
  margin:7px 0;width:100%;font-size:13px;line-height:1.5}
#xtf-panel input[type=number]{width:83px;margin:0}
#xtf-panel #xtf-rate-check input{min-width:0;font-size:12px}
#xtf-panel #xtf-rate-check button{flex:none;padding:8px 10px}
#xtf-panel #xtf-rate-result:not(:empty){white-space:pre-line;margin:4px 0 8px;color:inherit;font-variant-numeric:tabular-nums}
#xtf-panel #xtf-registration summary{white-space:nowrap}
#xtf-panel #xtf-registration-stat{min-width:0;white-space:normal;word-break:keep-all;overflow-wrap:anywhere;text-align:right;text-wrap:balance}
#xtf-panel #xtf-reg-options{margin-top:5px;font-size:13px}
#xtf-panel #xtf-reg-mode{cursor:pointer}
#xtf-panel #xtf-reg-custom{display:flex;flex-wrap:wrap;gap:0 8px}
#xtf-panel #xtf-reg-custom label{flex:1 1 auto;min-width:0}
#xtf-panel #xtf-reg-custom input{min-width:0}
#xtf-panel #xtf-reg-hint{margin:5px 0}
#xtf-panel .xtf-targets{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin:5px 0 10px}
#xtf-panel .xtf-targets label{display:flex;align-items:center;justify-content:center;gap:6px;border:1px solid #30373d;
  background:#0a0c0e;border-radius:10px;padding:8px 0;cursor:pointer;font-size:13px;color:#a5b1bd}
#xtf-panel .xtf-targets label:has(:checked){color:#73c7ff;background:#092232;border-color:#17557a}
#xtf-panel .xtf-targets input[type=checkbox]{appearance:auto;accent-color:#1d9bf0;padding:0;flex:0 0 15px;
  height:15px;width:15px;border-radius:4px;display:inline-block}
#xtf-panel .xtf-targets input[type=checkbox]::before{content:none}
#xtf-panel #xtf-bio-policy{margin:9px 0 0;border-top:1px solid #2f3336;padding:5px 0}
#xtf-panel textarea{resize:vertical;min-height:82px;height:94px}
#xtf-panel input[type=checkbox]{appearance:none;flex:0 0 34px;width:34px;height:20px;cursor:pointer;
  background:#47515a;border-radius:20px;border:0;margin:0;padding:3px;display:block}
#xtf-panel input[type=checkbox]::before{content:'';display:block;background:white;border-radius:50%;width:14px;height:14px;transition:transform .13s}
#xtf-panel input[type=checkbox]:checked{background:#1d9bf0}
#xtf-panel input[type=checkbox]:checked::before{transform:translateX(14px)}
#xtf-panel button{background:transparent;border:1px solid #424c54;border-radius:99px;padding:7px 11px;
  font-size:13px;line-height:1.25;font-weight:600;white-space:nowrap;cursor:pointer}
#xtf-panel button:hover{background:#ffffff10}
#xtf-panel button:disabled{opacity:.55;cursor:wait}
#xtf-panel :focus-visible,#xtf-logo-button:focus-visible{outline:2px solid #1d9bf0;outline-offset:-2px}
#xtf-panel #xtf-min{display:grid;place-items:center;place-content:center;justify-self:end;
  width:32px;height:32px;min-width:0;min-height:0;margin:0;padding:0;border:0;position:static;
  appearance:none;transform:none;line-height:0}
#xtf-panel #xtf-min svg{display:block;width:18px;height:18px;stroke-width:2.25;pointer-events:none}
#xtf-panel #xtf-add{width:30px;height:30px;padding:0;font-size:21px;border:0}
#xtf-panel #xtf-add{display:grid;place-items:center;line-height:1;color:#49aff4;background:#1d9bf01c}
#xtf-panel #xtf-save{color:white;background:#148bdc;border:none;padding:10px 19px;font-size:14px}
#xtf-panel #xtf-save:hover{background:#107ac5}
#xtf-panel .xtf-actions{justify-content:start;gap:6px;flex-wrap:wrap;margin:10px 0}
#xtf-panel .xtf-actions button{flex:auto}
#xtf-panel #xtf-budget{white-space:pre-line;font-size:12px;padding:10px 12px;border-radius:12px;background:#0b2233;color:#9bd5ff;line-height:1.8}
#xtf-panel #xtf-follow-progress{color:#68c2ff}
#xtf-panel #xtf-follow-sync{color:#6ac6ff;border-color:#275276}
#xtf-panel #xtf-follow-review{background:#1d9bf014;border:1px solid #1d9bf065;padding:10px;border-radius:12px;margin:9px 0}
#xtf-panel #xtf-follow-review .xtf-actions{margin-bottom:0}
#xtf-panel #xtf-follow-diff{color:inherit}
#xtf-panel #xtf-follow-merge{background:#087aba;color:white;border-color:transparent}
#xtf-panel :is(#xtf-follow-view,#xtf-follow-direct){margin-top:8px}
#xtf-panel :is(#xtf-follow-view,#xtf-follow-direct) summary{font-size:13px;padding:10px}
#xtf-panel #xtf-follow-direct :is(small,.xtf-actions){margin:0 10px 9px;overflow-wrap:anywhere}
#xtf-panel #xtf-follow-direct button:disabled{opacity:.5;cursor:default}
#xtf-panel #xtf-follow-list{border:none;margin:0;font-size:13px}
#xtf-panel #xtf-pace{color:#7bc9ff;margin:4px 0}
#xtf-panel #xtf-advanced .xtf-line{font-size:13px;padding:5px 0}
#xtf-panel #xtf-advanced input[type=number]{width:78px;padding:5px 7px}
#xtf-panel #xtf-advanced .xtf-actions button{padding:7px 9px}
#xtf-panel .xtf-delete{color:#ff7485;border:0}
#xtf-panel #xtf-logs{max-height:200px;overflow:auto;overscroll-behavior:contain;margin-top:9px;font-size:13px}
#xtf-panel .xtf-log{border-top:1px solid #2f3336;padding:10px 3px;overflow-wrap:anywhere;font-size:12px}
#xtf-panel .xtf-log time{color:#98a4ae;font-size:11px}
#xtf-panel .xtf-log .xtf-muted{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#xtf-logo-button,#xtf-drag{touch-action:none;user-select:none;cursor:grab}
#xtf-logo-button:active,#xtf-drag:active{cursor:grabbing}
#xtf-logo-button{z-index:100000;width:60px;height:60px;padding:0;display:grid;place-items:center}
#xtf-logo-button:hover{border-color:#536471}
#xtf-logo-button svg{width:41px;height:41px;pointer-events:none}
.xtf-placeholder{box-sizing:border-box;margin:8px 0;padding:12px 14px;border:1px solid #2f3336;border-radius:12px;background:rgba(113,118,123,.08);color:inherit;font:13px/1.5 TwitterChirp,Inter,system-ui,sans-serif}
.xtf-placeholder-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.xtf-reasons{opacity:.7}
.xtf-expand{margin-top:8px;border:1px solid #536471;border-radius:999px;padding:6px 13px;background:transparent;color:inherit;cursor:pointer}
#xtf-panel .xtf-theme{display:flex;gap:4px;background:#20252a;padding:4px;border-radius:13px;margin:6px 0 9px}
#xtf-panel .xtf-theme label{display:block;flex:1;text-align:center;position:relative;font-size:13px;cursor:pointer;padding:8px 0;border-radius:10px;white-space:nowrap}
#xtf-panel .xtf-theme label:has(:focus-visible){outline-offset:1px}
#xtf-panel .xtf-theme input[type=radio]{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
#xtf-panel .xtf-theme label:has(:checked){color:#72cbff;background:#103752;font-weight:650}
#xtf-panel .xtf-theme label:has(:focus-visible){outline:2px solid #1d9bf0}
#xtf-panel #xtf-volume{width:100%;min-width:40px;flex:1;margin:0;padding:0;border:none;accent-color:#1d9bf0;cursor:pointer}
#xtf-panel #xtf-volume-text{min-width:35px;text-align:right;font-size:12px}
#xtf-panel .xtf-sound-controls{margin:5px 0 11px}
#xtf-panel .xtf-sound-controls small{margin-top:5px}
#xtf-panel .xtf-log{display:flow-root}
.xtf-placeholder{background:#101214;color:#e7e9ea;overflow-wrap:anywhere}
.xtf-expand:hover{background:#1d9bf018}
html[data-xtf-theme=light] :is(#xtf-panel,#xtf-logo-button){
  background:white;color:#0f1419;border-color:#d7e0e6;color-scheme:light;box-shadow:0 6px 30px #0f14191c,0 1px 5px #0f141912}
html[data-xtf-theme=light] #xtf-logo-button svg path{stroke:#0f1419}
html[data-xtf-theme=light] #xtf-logo-button svg path[stroke="#000"]{stroke:white}
html[data-xtf-theme=light] #xtf-logo-button:hover{background:#f7f9f9;border-color:#aab8c2}
html[data-xtf-theme=light] #xtf-panel *{scrollbar-color:#c4cfd6 transparent}
html[data-xtf-theme=light] #xtf-panel :is(header,footer,.xtf-log,#xtf-bio-policy){border-color:#eff3f4}
html[data-xtf-theme=light] #xtf-panel details{background:#f7f9f9;border-color:#e1e8ec}
html[data-xtf-theme=light] #xtf-panel .xtf-group{background:white}
html[data-xtf-theme=light] #xtf-panel :is(.xtf-muted,small,time,legend,#xtf-note){color:#536471}
html[data-xtf-theme=light] #xtf-panel :is(fieldset,button){border-color:#cfd9de}
html[data-xtf-theme=light] #xtf-panel :is(button,summary):hover{background:#0f14190b}
html[data-xtf-theme=light] #xtf-panel :is(textarea,select,input[type=text],input[type=number],input[type=date],input[type=time]){background:white;border-color:#cfd9de;color:#0f1419}
html[data-xtf-theme=light] #xtf-panel .xtf-theme{background:#e7edf0}
html[data-xtf-theme=light] #xtf-panel .xtf-theme label:has(:checked){background:white;color:#006ba5;box-shadow:0 1px 4px #0f141920}
html[data-xtf-theme=light] #xtf-panel .xtf-targets label{background:white;border-color:#cfd9de;color:#536471}
html[data-xtf-theme=light] #xtf-panel .xtf-targets label:has(:checked){color:#00699f;background:#e8f5fd;border-color:#9fd6fa}
html[data-xtf-theme=light] #xtf-panel :is(#xtf-follow-progress,#xtf-pace,#xtf-follow-sync,.xtf-radio:has(:checked)){color:#006ba5}
html[data-xtf-theme=light] #xtf-panel :is(#xtf-budget,#xtf-add){background:#e5f4ff;color:#005e94}
html[data-xtf-theme=light] #xtf-panel #xtf-rate-warning{background:#fff1cd;color:#775100}
html[data-xtf-theme=light] #xtf-panel .xtf-delete{color:#b41a34}
html[data-xtf-theme=light] #xtf-panel #xtf-save{background:#087aba;color:white;border:0}
html[data-xtf-theme=light] #xtf-panel #xtf-save:hover{background:#006ba5}
html[data-xtf-theme=light] .xtf-placeholder{background:#f7f9f9;color:#0f1419;border-color:#cfd9de}
html[data-xtf-theme=light] .xtf-expand{border-color:#cfd9de}
html[data-xtf-theme=light] #xtf-alert{background:#fff1f2!important;color:#95172c!important}
#xtf-panel .xtf-route{margin-bottom:10px;color:#68c5ff;font-size:13px;font-weight:600}
#xtf-panel .xtf-tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border-radius:13px;background:#102839;text-align:center;padding:12px 0}
#xtf-panel .xtf-tiles>div+div{border-left:1px solid #7c97a644}
#xtf-panel .xtf-tiles strong{font-size:21px;letter-spacing:-.5px;line-height:1.2;font-variant-numeric:tabular-nums}
#xtf-panel .xtf-tiles small{margin-top:4px}
#xtf-panel .xtf-measures{font-size:13px;margin:10px 0;font-variant-numeric:tabular-nums}
#xtf-panel .xtf-measures>div{padding:5px 0;gap:4px}
#xtf-panel .xtf-measures b{font-weight:600;text-align:right}
#xtf-panel #xtf-m-hint{margin:8px 0 5px}
html[data-xtf-theme=light] #xtf-panel .xtf-tiles{background:#e6f4ff}
html[data-xtf-theme=light] #xtf-panel .xtf-route{color:#006ba5}
@media(max-width:380px){#xtf-panel #xtf-resources-stat{font-size:11px}}

/* Optional, tab-local diagnostics. The dock can be closed independently. */
#xtf-debug{--line:#30363d;--muted:#a8b6c2;--accent:#62c2ff;--hit:#ff987f;--wait:#e7be69;
  position:fixed;right:12px;top:12px;z-index:100001;box-sizing:border-box;
  width:min(384px,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;overscroll-behavior:contain;
  font:13px/1.5 TwitterChirp,"Segoe UI","Microsoft YaHei",system-ui,sans-serif;
  font-variant-numeric:tabular-nums;text-align:left;color:#ecf2f8;background:#101419;
  border:1px solid var(--line);border-radius:16px;box-shadow:0 10px 34px #0003;padding:12px 14px}
html[data-xtf-theme=light] #xtf-debug{--line:#dce4eb;--muted:#536676;--accent:#006aaf;--hit:#b43c1e;--wait:#925900;
  color:#0f1419;background:white}
#xtf-debug :is(.xtf-debug-head,.xtf-debug-foot){display:flex;gap:8px;align-items:center}
#xtf-debug strong{font-size:15px;margin-right:auto}
#xtf-debug button{background:transparent;border:0;cursor:pointer;color:var(--accent);font:inherit;
  padding:4px 6px;border-radius:8px;font-weight:600;white-space:nowrap}
#xtf-debug button:hover{background:#1d9bf021}
#xtf-debug #xtf-debug-close{font:22px/1 system-ui;color:inherit}
#xtf-debug #xtf-debug-mode{color:var(--accent);padding:5px 0 3px}
#xtf-debug #xtf-debug-info,#xtf-debug #xtf-debug-writes,#xtf-debug .xtf-debug-foot,#xtf-debug time{color:var(--muted);font-size:12px}
#xtf-debug #xtf-debug-info{margin-top:3px}
#xtf-debug #xtf-debug-events{margin:9px 0 6px;padding:3px 0;font-size:12px;
  border-block:1px solid var(--line);overflow-wrap:anywhere}
#xtf-debug #xtf-debug-events>div{display:grid;grid-template-columns:52px 40px 1fr;gap:5px;align-items:baseline;padding:4px 0}
#xtf-debug #xtf-debug-events b{color:var(--muted)}
#xtf-debug #xtf-debug-events b:is([data-kind=API],[data-kind=日志]){color:var(--accent)}
#xtf-debug #xtf-debug-events b:is([data-kind=待补],[data-kind=未识别]){color:var(--wait)}
#xtf-debug #xtf-debug-events b:is([data-kind=命中],[data-kind=异常]){color:var(--hit)}
#xtf-debug .xtf-debug-foot span{margin-right:auto}
body:has(> #xtf-debug) > #xtf-alert{top:auto!important;bottom:16px;overflow-wrap:anywhere}
`;
return { css };
})();

// src/main.js
(() => {
const { createRankings } = _m2;
const { prepareFollowWorker, launchFollowWorker, currentUser } = _m10;
const { createFollowing } = _m15;
const { $ } = _m3;
const { openStore } = _m17;
const { readErrors, warn } = _m4;
const { createMetrics } = _m21;
const { observeResponses } = _m22;
const { createCache } = _m24;
const { createQueue } = _m25;
const { createTimeline } = _m27;
const { cards } = _m32;
const { createUI } = _m33;
const { css } = _m42;

function main(popupReader) {
  readErrors();
  const store = openStore();
  if (!store) return;
  const { state } = store;
  const cache = createCache(state);
  const metrics = createMetrics();
  const app = { store, cache, metrics, hooks: () => [] };
  let started = false;
  let owner = currentUser();
  let listening = false;
  let switching = false;
  let installed = false;
  const enabled = () => state.settings.enabled && state.settings.reuseTimeline;
  const worker = location.hash.startsWith('#xtf-follow-');
  const followReader = worker ? (popupReader ?? prepareFollowWorker()) : null;

  // An empty owner at document-start is common. Bind the first login to this
  // page. Once bound, never share its relationship results across a switch.
  app.onActor = user => {
    if ((owner && user !== owner) || switching) cache.reset();
    switching = !!owner && !user;
    owner = user;
  };
  app.syncCapture = () => {
    if (listening && !enabled()) cache.reset();
    listening = enabled();
    if (listening && !worker && !installed) install();
  };
  app.following = createFollowing(app);
  app.boards = createRankings(app);
  app.queue = createQueue(app);
  app.timeline = createTimeline(app);
  app.ui = createUI(app);

  // Install synchronously at document-start. No script element or message
  // bridge, no account credentials, no extra timeline calls.
  function install() {
    installed = true;
    try {
      const page = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
      app.hooks = observeResponses(page,{
        metrics, keyById: cache.keyById,
        diagnose:message=>app.debug?.event('API',message),
        begin(action) {
          if (!listening) return null;
          if (started) app.following.refreshActor();
          if (switching) {
            app.debug?.event('API','等待重新确认登录账号');
            return null;
          }
          return { ...cache.ticket(), owner: started ? owner : currentUser() || owner, action, early: state.settings.earlyFilter };
        },
        accept(stamp,rows,posts) {
          if (started) app.following.refreshActor();
          if (!listening || !cache.valid(stamp)) {
            app.debug?.event('API','忽略已失效的响应');
            return false;
          }
          const nowUser = started ? owner : currentUser() || owner;
          if (stamp.owner && nowUser && stamp.owner !== nowUser) {
            app.debug?.event('API','账号已切换，忽略旧响应');
            return false;
          }
          const hits = posts.length ? app.timeline.prepare(posts,stamp.seq) : 0;
          for (const row of rows) {
            if (cache.put(row,stamp) && started) app.timeline.changed(row.key);
          }
          app.debug?.event('API',(stamp.home?'首页':'响应')+' · 资料 '+rows.length+' · 帖子映射 '+posts.length+
            (stamp.early?' · 本地规则预命中 '+hits:''));
          return true;
        }
      });
    } catch { /* DOM-only mode is always available. */ }
  }

  app.syncCapture();

  function start() {
    if (launchFollowWorker(followReader)) return;
    try { GM_addStyle(css); } catch (e) { warn('加载样式',e); }
    try { app.following.readActor(); } catch (e) { warn('读取关注白名单',e); }
    // Neither the settings panel nor a network job is a prerequisite for filtering.
    try { app.timeline.watch(); } catch (e) { warn('监听时间线',e); }
    try { app.timeline.scan(); } catch (e) { warn('扫描时间线',e); }
    try { app.ui.createPanel(); } catch (e) { warn('加载面板',e); }
    started = true;
    let tick = 0, lastUrl = location.href;
    setInterval(() => {
      app.following.refreshActor(++tick%8 === 0);
      if (tick%2 === 0) app.ui.syncTheme();
      if (!$('panel')?.hidden) {
        if ($('advanced')?.open) app.queue.showBudget();
        app.ui.renderResources();
      }
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        setTimeout(() => app.timeline.scan(),500);
      }
    },1000);
    if (state.settings.enabled) app.boards.refresh();
    setInterval(() => { if (state.settings.enabled) app.boards.refresh(); },1800000);
  }

  // Wait for a real card or a parsed document. Some tabs briefly have a
  // temporary blank body before the actual page replaces it.
  const boot = new MutationObserver(ready);
  let booted = false;
  function ready() {
    if (booted || !document.body) return;
    if (document.readyState === 'loading' && !document.querySelector(cards)) return;
    booted = true;
    boot.disconnect();
    document.removeEventListener('DOMContentLoaded',ready);
    try { start(); } catch (e) { warn('启动',e); }
  }
  if (!state.settings.earlyFilter || worker) {
    const poll = setInterval(() => {
      if (!document.body) return;
      clearInterval(poll);
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',ready,{once:true});
      else ready();
    },100);
  } else {
    boot.observe(document,{childList:true,subtree:true});
    document.addEventListener('DOMContentLoaded',ready,{once:true});
    ready();
  }
}
// A newly opened sync tab may expose its initial about:blank document before
// the actual X URL and job fragment arrive. Never boot into that document.
if (location.protocol === 'about:') {
  // A same-origin popup can start fetching before the first poll. Arm a
  // pending importer only. It cannot read anything until origin, path and
  // job fragment match. Wait for navigation before mounting any UI.
  const reader = prepareFollowWorker();
  let tries = 0;
  const popup = setInterval(() => {
    if (location.protocol === 'about:' && ++tries < 100) return;
    clearInterval(popup);
    if (['https://x.com','https://twitter.com'].includes(location.origin)) main(reader);
  },100);
} else main();
})();
})();
