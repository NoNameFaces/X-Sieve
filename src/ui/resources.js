import { openDebug } from "./debug.js";
import { $ } from "../core/util.js";
import { bind, note } from "./base.js";
import { cards, isCard } from "../timeline/dom.js";
import { loginIdentity } from "../following/identity.js";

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

export { resourcesMarkup, createResources };
