import { $, parseTerms, download } from "../core/util.js";
import { setAlertPrefs, primeAudio, chime, listenAudio, errors } from "../core/alerts.js";
import { writeBoardState, advanced, advancedNumbers, prefs09 } from "../core/state.js";
import { scopeNames, rateWarning, exportConfig, parseConfig } from "../core/config.js";
import { note, bind, clearNote } from "./base.js";
import { createTheme } from "./theme.js";
import { createEditor } from "./keywords.js";
import { dockKey, wireDock } from "./dock.js";
import { currentUser } from "../following/worker.js";
import { followKey, pendingKey } from "../following/snapshot.js";
import { createResources, resourcesMarkup } from "./resources.js";
import { bindRateCheck } from "./rate-check.js";
import { registrationLabel } from "../rules/registration.js";
import { registrationMarkup, syncRegistration, fillRegistration, readRegistration } from "./registration.js";
import { boards, schedule } from "../sources/schedule.js";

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

export { createUI };
