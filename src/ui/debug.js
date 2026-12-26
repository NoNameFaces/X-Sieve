import { $, download } from "../core/util.js";
import { scopeNames } from "../core/config.js";
import { cards, isCard, authorClues } from "../timeline/dom.js";
import { dailyRate } from "../rules/rate.js";
import { bind } from "./base.js";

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

export { openDebug };
