import { delay } from "../core/util.js";
import { warn } from "../core/alerts.js";
import { listenFollowing } from "./web.js";

// Read only the logged-in user's profile and Following tab. No cookies or API tokens.
const followJobKey='xtf_follow_job_08';
const followExpiry=45*60000;
function currentUser(){
  const profile=document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
  const a=profile?.getAttribute('href')?.match(/^(?:https:\/\/(?:x|twitter)\.com)?\/(\w{1,15})\/?(?:[?#].*)?$/i)?.[1]?.toLowerCase();
  const switcher=document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
  const b=[...switcher?.querySelectorAll('span')||[]].map(x=>x.textContent.trim()).find(s=>/^@\w{1,15}$/.test(s))?.slice(1).toLowerCase();
  if(a&&b&&a!==b)return '';
  return a||b||'';
}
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

export { currentUser, followJobKey, followExpiry, prepareFollowWorker, launchFollowWorker };
