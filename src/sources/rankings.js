import { accountKey, delay, parseTerms } from "../core/util.js";
import { warn } from "../core/alerts.js";
import { gmRequest } from "../core/request.js";
import { fetchRank, validRankLimit } from "./xbangdan.js";
import { parseBoardPage } from "./xbluev.js";
import { note } from "../ui/base.js";

function validateRank(rows,limit=1000){
  const seen=new Set();
  if(!validRankLimit(limit)||rows.length!==limit)throw Error('未取得完整前 '+limit+' 名');
  return rows.map(([username,replies],i)=>{
    const key=accountKey(username);
    if(!/^\w{1,15}$/.test(username)||seen.has(key)||!Number.isFinite(replies)||replies<0||(i&&replies>rows[i-1][1]))throw Error('第 '+(i+1)+' 名重复、无效或未降序');
    seen.add(key);
    return {username,replies,rank:i+1};
  });
}
function createRankings(app) {
  const { state, save } = app.store;
  const renderStats = () => app.ui.renderStats();
  const reprocessTimeline = () => app.timeline.reprocessTimeline();
  state.accounts=Object.assign(Object.create(null),state.accounts);
  if(!state.rank041){
    mergeRows('xbluev',Object.values(state.cumulativeAccounts),state.lastSuccessfulUpdate||Date.now());
    state.legacyXbangdan=state.xbangdanAccounts;
    state.lastXbangdanUpdate=0;state.lastXbangdanResult='';
    state.rank041=true;
  }
  delete state.cumulativeAccounts;delete state.xbangdanAccounts;
  async function updateBlueVList(force = false) {
    const revision=app.store.revision;
    const now = Date.now();
    const interval = Math.max(1, Number(state.settings.updateHours) || 12) * 3600000;
    if (!force && now - (state.lastSuccessfulUpdate || 0) < interval) return { skipped: true };
    if (state._updating) return { busy: true };
    state._updating = true;
    save();
    let all = [];
    try {
      const pageSize = 50;
      const pages = Math.ceil(Math.max(1, Number(state.settings.topN) || 1000) / pageSize);
      for (let page = 1; page <= pages; page++) {
        const url = `https://xbluev.com/zh/boards?board=posts${page > 1 ? `&page=${page}` : ''}&view=full`;
        app.metrics.count("boardRequests");
        const html = await gmRequest(url);
        if(revision!==app.store.revision)return;
        const rows = parseBoardPage(html);
        if (!rows.length) throw new Error(`第 ${page} 页未解析到账号，停止更新以保护旧名单`);
        all.push(...rows);
        if (page < pages) await delay(Math.max(250, Number(state.settings.scrapeDelayMs) || 650));
      }
      all.sort((a, b) => a.rank - b.rank);
      all = all.slice(0, Math.max(1, Number(state.settings.topN) || 1000));
      if (all.length < Math.min(50, Number(state.settings.topN) || 1000)) {
        throw new Error(`只抓到 ${all.length} 个账号，数据不足，保留旧名单`);
      }

      if(new Set(all.map(r=>accountKey(r.username))).size!==Number(state.settings.topN))throw Error('xbluev 数量不足或分页重复，保留旧名单');
      const added=mergeRows('xbluev',all,now);
      state.lastSuccessfulUpdate = now;
      state.lastUpdateAdded = added;
      state.lastUpdateResult = `成功：抓取 ${all.length} 个，新增 ${added} 个；累计 ${Object.keys(state.accounts).length} 个`;
      save();
      return { added, count: all.length };
    } catch (e) {
      state.lastUpdateResult = `失败：${e.message}`;
      save();
      throw e;
    } finally {
      state._updating = false;
      save();
    }
  }


  function mergeRows(source,rows,now){
    const accounts=Object.assign(Object.create(null),state.accounts);
    let added=0;
    for(const item of rows){
      const k=accountKey(item.username);
      if(!accounts[k])added++;
      accounts[k]={...accounts[k],username:item.username,[source]:{...item,addedAt:accounts[k]?.[source]?.addedAt||now,lastSeenAt:now}};
    }
    state.accounts=accounts;
    return added;
  }
  async function updateXbangdanList(force=false){
    if(!force&&Date.now()-state.lastXbangdanUpdate<state.settings.updateHours*3600000)return;
    try{
      const revision=app.store.revision;
      const limit=state.settings.xbangdanTopN;
      app.metrics.count("boardJobs");
      const rows=validateRank(await fetchRank(limit),limit);
      if(revision!==app.store.revision)return;
      if(limit!==state.settings.xbangdanTopN)throw Error('抓取人数已改变，请按新设置重新更新');
      const added=mergeRows('xbangdan',rows,Date.now());
      state.lastXbangdanUpdate=Date.now();
      state.lastXbangdanResult='昨日评论 '+limit+' 人，合并新增 '+added;
    }catch(e){state.lastXbangdanResult='失败：'+e.message;throw e}
    finally{save()}
  }
  let running=false;
  async function refresh(force=false){
    if(running)return;
    running=true;
    try{
      renderStats();
      const before=[state.lastSuccessfulUpdate,state.lastXbangdanUpdate];
      await Promise.all([['xbluev',updateBlueVList],['X榜单',updateXbangdanList]].map(async ([name,fn])=>{
        try{await fn(force)}catch(e){warn(name,e)}
      }));
      for(const [name,last] of [['xbluev',state.lastSuccessfulUpdate],['X榜单',state.lastXbangdanUpdate]]){
        if(last&&Date.now()-last>state.settings.updateHours*7200000)warn(name,'累计名单已超过两个更新周期未更新');
      }
      if(before[0]!==state.lastSuccessfulUpdate||before[1]!==state.lastXbangdanUpdate) reprocessTimeline();
    }catch(e){warn('名单更新',e)}finally{running=false;renderStats()}
  }
  function importAccounts(text) {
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
    const saved=save();
    renderStats();
    reprocessTimeline();
    if(saved)note('已合并，新增 '+newCount+' 个账号');
  }
  return { refresh, importAccounts, get running(){return running}, updateXbangdanList, mergeRows };
}

export { createRankings, validateRank };
