import { createEarlyFilter } from "./early.js";
import { accountKey } from "../core/util.js";
import { warn } from "../core/alerts.js";
import { note } from "../ui/base.js";
import { createEngine } from "../rules/engine.js";
import { cards, isCard, getAuthor, postInfo } from "./dom.js";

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

export { createTimeline };
