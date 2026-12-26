import { $ } from "../core/util.js";
import { warn } from "../core/alerts.js";
import { advanced, advancedNumbers } from "../core/state.js";
import { gmRequest } from "../core/request.js";
import { parseProfileHtml } from "./profile.js";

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

export { createQueue };
