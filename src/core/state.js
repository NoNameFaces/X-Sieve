import { warn, setAlertPrefs } from "./alerts.js";
import { validTargets, defaultCrypto, defaultFollow, legacyTargets, groupTargets } from "../rules/keywords.js";
import { registrationDefaults, validRegistration } from "../rules/registration.js";

const KEY = 'xtf_v1_state';
const advanced={
  queueDepth:25,windowMinutes:30,windowLimit:50,minGapSeconds:12,
  profileCacheHours:72,cooldownMinutes:60,pauseProfiles:false
};
const advancedNumbers=[
  ['queue-depth','queueDepth','等待队列上限（人）',1,300],
  ['window-min','windowMinutes','滚动窗口（分钟）',1,1440],
  ['window-limit','windowLimit','窗口内最多请求（次）',1,1000],
  ['min-gap','minGapSeconds','最短间隔（秒）',5,3600],
  ['cache-hours','profileCacheHours','主页缓存（小时）',1,8760],
  ['cooldown','cooldownMinutes','429 冷却（分钟）',1,1440]
];
const prefs09={theme:'auto',errorSound:false,soundVolume:25,xbangdanTopN:1000};
const DEFAULTS = {
  settings: {
    enabled: true,
    earlyFilter: true,
    reuseTimeline: true,
    liveFollowing: true,
    updateHours: 12,
    ...prefs09,
    topN: 1000,
    scrapeDelayMs: 650,
    cryptoEnabled: true,
    followBaitEnabled: true,
    blueOnlyProfiles: true,
    blueVRateEnabled: false,
    rateScope: 'zhBlue',
    blueVRateLimit: 30,
    ...registrationDefaults,
    manualEnabled: true,
    cumulativeListEnabled: true,
    xbangdanListEnabled: true,
    collapseInsteadOfRemove: true,
    ...advanced,
    showPanel: true,
    dockPosition: 'bottom-right'
  },
  cryptoTerms: [
    'bitcoin','btc','ethereum','eth','solana','sol','bnb','xrp','ripple',
    'dogecoin','doge','ada','cardano','trx','tron','toncoin','ton',
    'usdt','usdc','币安','binance','okx','欧易','bybit','coinbase',
    'gate.io','gateio','kucoin','火币','htx','bitget','mexc',
    '合约','永续','链上','web3','defi','nft','memecoin','meme币',
    '空投','打新','土狗','发币','加密货币','数字货币','crypto'
  ],
  followBaitTerms: [
    '互fo','互关','互粉','互follow','互关互粉','互粉互关',
    '浇朋友','交朋友','扩列','求fo','求关','回关','关注必回',
    'follow back','followback','follow for follow','f4f','lfl'
  ],
  whitelist: [],
  cumulativeAccounts: {},
  xbangdanAccounts: {},
  lastXbangdanUpdate: 0,
  profileCache: {},
  lastSuccessfulUpdate: 0,
  lastUpdateResult: '尚未更新',
  lastUpdateAdded: 0,
  filterLogs: [],
  profilePauseUntil: 0,
  profileFailCache: {}
};
function openStore() {
  let raw;
  try{raw=GM_getValue(KEY,{});if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('数据格式异常')}
  catch(e){warn('读取设置失败，停止运行以保护数据',e);return}
  const state = Object.assign({}, DEFAULTS, raw);
  delete state._updating;delete state._xbangdanUpdating;
  state.settings = Object.assign({}, DEFAULTS.settings, state.settings || {});
  if (!validRegistration(state.settings)) {
    Object.assign(state.settings, registrationDefaults);
    warn('注册时间过滤', Error('设置无效，已关闭该规则'));
  }
  setAlertPrefs(state.settings);
  if(!['zhBlue','blue','all'].includes(raw.settings?.rateScope)){
    state.settings.rateScope=state.settings.blueVRateEnabled?'blue':'zhBlue';
  }
  state.cryptoTerms = Array.isArray(state.cryptoTerms) ? state.cryptoTerms : DEFAULTS.cryptoTerms;
  state.followBaitTerms = Array.isArray(state.followBaitTerms) ? state.followBaitTerms : DEFAULTS.followBaitTerms;
  state.cryptoTargets=validTargets(state.cryptoTargets)?state.cryptoTargets:[...defaultCrypto];
  state.followBaitTargets=validTargets(state.followBaitTargets)?state.followBaitTargets:[...defaultFollow];
  state.groups = Array.isArray(state.groups)?state.groups.filter(g=>g && typeof g.name==='string' &&
    Array.isArray(g.terms) && (validTargets(g.targets)||(g.targets===undefined&&Object.hasOwn(legacyTargets,g.scope))))
    .map(g=>({name:g.name,enabled:g.enabled!==false,terms:g.terms,targets:groupTargets(g)})):[];
  state.whitelist = Array.isArray(state.whitelist) ? state.whitelist : [];
  state.cumulativeAccounts = state.cumulativeAccounts || {};
  state.xbangdanAccounts = state.xbangdanAccounts || {};
  state.lastXbangdanUpdate = Number(state.lastXbangdanUpdate) || 0;
  state.profileCache = state.profileCache || {};
  state.filterLogs = Array.isArray(state.filterLogs) ? state.filterLogs : [];
  state.profilePauseUntil = Number(state.profilePauseUntil) || 0;
  state.profileFailCache = Object.assign(Object.create(null), state.profileFailCache);
  for (const [key, until] of Object.entries(state.profileFailCache)) {
    if (!(until > Date.now())) delete state.profileFailCache[key];
  }

  const save = () => {try{const data={...state};delete data._updating;GM_setValue(KEY,data);return true}catch(e){warn('写入失败，当前修改仅在本页生效',e);return false}};
  return { state, save, revision: 0 };
}

export { KEY, advanced, advancedNumbers, prefs09, DEFAULTS, openStore };
