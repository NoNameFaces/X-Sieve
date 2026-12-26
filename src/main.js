import { createRankings } from "./sources/rankings.js";
import { prepareFollowWorker, launchFollowWorker, currentUser } from "./following/worker.js";
import { createFollowing } from "./following/snapshot.js";
import { $ } from "./core/util.js";
import { openStore } from "./core/state.js";
import { readErrors, warn } from "./core/alerts.js";
import { createMetrics } from "./core/metrics.js";
import { observeResponses } from "./metadata/observe.js";
import { createCache } from "./metadata/cache.js";
import { createQueue } from "./metadata/queue.js";
import { createTimeline } from "./timeline/controller.js";
import { cards } from "./timeline/dom.js";
import { createUI } from "./ui/panel.js";
import { css } from "./ui/panel.css";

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
