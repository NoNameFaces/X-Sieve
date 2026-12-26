import { accountKey, delay, parseTerms } from "../core/util.js";
import { warn } from "../core/alerts.js";
import { gmRequest } from "../core/request.js";
import { rankURL, parseReplyBoard, validRankLimit } from "./xbangdan.js";
import { parseBoardPage } from "./xbluev.js";
import { boards, nextStats, schedule, pageJitter } from "./schedule.js";
import { note } from "../ui/base.js";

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

export { createRankings, validateRank };
