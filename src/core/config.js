import { norm, accountKey, download } from "./util.js";
import { DEFAULTS, prefs09, advanced, advancedNumbers } from "./state.js";
import { validTargets, groupTargets, readTargets, defaultCrypto, defaultFollow, legacyTargets } from "../rules/keywords.js";
import { validSnapshot } from "../following/snapshot.js";
import { registrationDefaults, validRegistration } from "../rules/registration.js";
import { readBoardStats } from "../sources/schedule.js";

const configType='x-timeline-filter';
const scopeNames={zhBlue:'中文正文 · 蓝V',blue:'全部蓝V',all:'全部账号'};
const rateWarning='可能会产生大量请求导致HTTP 429限流！';
const configKeys=Object.keys(DEFAULTS.settings);
function exportConfig(dock, state, snapshot) {
  const settings=Object.fromEntries(configKeys.map(k=>[k,state.settings[k]]));
  const day=new Date().toISOString().slice(0,10);
  download('x-timeline-filter-config-'+day+'.json',{
    type:configType,format:4,version:'2.4.0',exportedAt:new Date().toISOString(),
    settings,dock,cryptoTargets:state.cryptoTargets,followBaitTargets:state.followBaitTargets,
    cryptoTerms:state.cryptoTerms,followBaitTerms:state.followBaitTerms,
    groups:state.groups,whitelist:state.whitelist,following:snapshot,accounts:state.accounts,
    boardStats:state.boardStats,
    lastSuccessfulUpdate:state.lastSuccessfulUpdate,lastXbangdanUpdate:state.lastXbangdanUpdate
  });
}
function parseConfig(text) {
  let data;
  try{data=JSON.parse(text.replace(/^\uFEFF/,''))}catch{throw Error('配置不是有效的 JSON 文件')}
  const object=x=>x!==null && typeof x==='object' && !Array.isArray(x);
  const requireValid=(ok,part)=>{if(!ok)throw Error('配置无效（'+part+'），未更改现有设置')};
  requireValid(object(data)&&data.type===configType&&[1,2,3,4].includes(data.format),'请使用整套配置备份');
  requireValid(object(data.settings),'设置项');
  const settings={};
  const hasRegistration=Object.keys(registrationDefaults).some(k=>Object.hasOwn(data.settings,k));
  for(const key of configKeys){
    if(!hasRegistration && Object.hasOwn(registrationDefaults,key)){
      settings[key]=registrationDefaults[key];
      continue;
    }
    const v=['liveFollowing','reuseTimeline','earlyFilter'].includes(key) && !Object.hasOwn(data.settings,key)
      ? DEFAULTS.settings[key] : data.format<4 && Object.hasOwn(prefs09,key) ? prefs09[key] : data.format<3 && Object.hasOwn(advanced,key) && !Object.hasOwn(data.settings,key)
      ?advanced[key]:data.settings[key];
    requireValid(typeof v===typeof DEFAULTS.settings[key],key);
    settings[key]=v;
  }
  requireValid(['auto','light','dark'].includes(settings.theme),'主题');
  requireValid(Object.hasOwn(scopeNames,settings.rateScope),'扫描范围');
  requireValid(validRegistration(settings),'注册时间过滤');
  for(const [key,min,max] of [['xbangdanTopN',1,5000],['soundVolume',0,100],['topN',50,5000],['updateHours',1,168],['blueVRateLimit',1,1000000],
    ...advancedNumbers.map(([,key,,min,max])=>[key,min,max]),['scrapeDelayMs',250,60000]]){
    const v=settings[key];
    requireValid(Number.isSafeInteger(v)&&v>=min&&v<=max,key);
  }
  const d=data.dock;
  requireValid(object(d)&&['left','right','top','bottom'].includes(d.side)&&
    Number.isFinite(d.offset)&&d.offset>=0&&d.offset<=1&&typeof d.closed==='boolean','停靠位置');
  const dock={side:d.side,offset:d.offset,closed:d.closed};
  const terms=list=>{
    requireValid(Array.isArray(list)&&list.every(s=>typeof s==='string'&&s.trim().length),'屏蔽词');
    return [...new Set(list.map(s=>s.trim()))];
  };
  const names=new Set();
  requireValid(Array.isArray(data.groups),'分组');
  const groups=data.groups.map(g=>{
    requireValid(object(g)&&typeof g.name==='string'&&g.name.trim()&&g.name.length<=40&&
      !names.has(norm(g.name.trim()))&&(data.format===1?Object.hasOwn(legacyTargets,g.scope):validTargets(g.targets))&&typeof g.enabled==='boolean','自定义分组');
    names.add(norm(g.name.trim()));
    return {name:g.name.trim(),targets:groupTargets(g),enabled:g.enabled,terms:terms(g.terms)};
  });
  const handle=s=>typeof s==='string'&&/^@?\w{1,15}$/.test(s);
  requireValid(Array.isArray(data.whitelist)&&data.whitelist.every(handle),'白名单');
  const whitelist=data.whitelist.map(s=>s.replace(/^@/,''));
  requireValid(object(data.accounts),'账号名单');
  const accounts=Object.create(null);
  for(const [k,row] of Object.entries(data.accounts)){
    requireValid(object(row)&&handle(row.username)&&accountKey(row.username)===k,'账号名');
    const out={username:row.username.replace(/^@/,'')};
    for(const source of ['xbluev','xbangdan','manual']){
      if(!Object.hasOwn(row,source))continue;
      const meta=row[source];
      requireValid(object(meta),'名单来源');
      const copy={username:out.username};
      for(const field of ['addedAt','lastSeenAt','rank','lastRank','dailyPosts','replies']){
        if(meta[field]!=null){
          requireValid(Number.isFinite(meta[field])&&meta[field]>=0,'账号统计');
          copy[field]=meta[field];
        }
      }
      if(source!=='manual')copy.source=source;
      out[source]=copy;
    }
    requireValid(!!(out.xbluev||out.xbangdan||out.manual),'账号来源');
    accounts[k]=out;
  }
  const stamp=v=>{
    requireValid(Number.isSafeInteger(v)&&v>=0&&v<8640000000000000,'更新时间');
    return Math.min(Date.now(),v);
  };
  const cryptoTargets=readTargets(data.cryptoTargets,data.format===1?defaultCrypto:undefined);
  const followBaitTargets=readTargets(data.followBaitTargets,data.format===1?defaultFollow:undefined);
  const following=data.format>=3?data.following:null;
  if(following!==null)requireValid(validSnapshot(following),'关注名单');
  return {dock,following,values:{settings,groups,whitelist,accounts,cryptoTargets,followBaitTargets,cryptoTerms:terms(data.cryptoTerms),
    followBaitTerms:terms(data.followBaitTerms),lastSuccessfulUpdate:stamp(data.lastSuccessfulUpdate),
    lastXbangdanUpdate:stamp(data.lastXbangdanUpdate),rank041:true,
    boardStats:readBoardStats(data.boardStats),lastUpdateResult:'',lastXbangdanResult:'',
    lastUpdateAdded:data.boardStats?.xbluev?.added || 0}};
}

export { exportConfig, parseConfig, scopeNames, rateWarning };
