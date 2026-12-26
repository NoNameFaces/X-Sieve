import { chooseTokenFile, syncViaAPI } from "./official.js";
import { delay, $, accountKey } from "../core/util.js";
import { warn } from "../core/alerts.js";
import { note } from "../ui/base.js";
import { currentUser, followJobKey, followExpiry } from "./worker.js";
import { loginIdentity } from "./identity.js";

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

export { createFollowing, followKey, validSnapshot, pendingKey };
