import { $, accountKey } from "../core/util.js";
import { bind } from "./base.js";
import { cards, isCard, getAuthor, postInfo } from "../timeline/dom.js";
import { dailyRate } from "../rules/rate.js";
import { exemption } from "../rules/allowlist.js";

// Inspect saved rules against this tab's actual user data. No lookup, post
// mutation, new log or request budget is involved.
function explainRate(app,key) {
  const opts = app.store.state.settings;
  const data = app.cache.get(key);
  const posts = [];
  for (const el of document.querySelectorAll(cards)) {
    if (!isCard(el)) continue;
    const author = getAuthor(el,app.cache);
    if (!author || accountKey(author.handle)!==key) continue;
    const info = postInfo(el,author);
    posts.push({blue:data.blueVerified ?? author.blue,han:/\p{Script=Han}/u.test(info.body)});
  }
  const rate = dailyRate(data);
  const lines = ['@'+key+' · 本页识别到 '+posts.length+' 条帖子'];
  if (rate!=null) {
    lines.push(data.statusesCount+' 帖 · '+new Date(data.createdAt).toLocaleDateString('zh-CN')+' 注册');
    lines.push('日均 '+rate.toFixed(2)+' 条 · 阈值 > '+opts.blueVRateLimit);
  }
  const skip=exemption(key,app.following,data.following,opts.liveFollowing);
  const why={self:'当前登录账号',manual:'手填白名单',live:'已关注',snapshot:'已导入的关注名单'};
  if (!opts.enabled || !opts.blueVRateEnabled) lines.push(!opts.enabled?'过滤已停用':'发帖量屏蔽未开启');
  else if (skip) lines.push(why[skip]+'，优先放行');
  else if (opts.rateScope!=='all' && (data.blueVerified===false || (posts.length && !posts.some(p=>p.blue)))) {
    lines.push('未识别为蓝V，不在扫描范围内');
  } else if (opts.rateScope==='zhBlue' && posts.length && !posts.some(p=>p.blue && p.han)) {
    lines.push('本页未识别到该作者的中文蓝V帖子');
  } else if (rate==null) {
    const missing = [!data.createdAt && '注册时间',data.statusesCount==null && '总帖数'].filter(Boolean).join('、');
    lines.push('缺少'+missing+'，暂时无法计算日均');
  } else if (rate<=opts.blueVRateLimit) lines.push('未超过阈值，发帖量规则不屏蔽');
  else if (!posts.length) lines.push('超过阈值，尚未识别到可检查的帖子');
  else lines.push('符合发帖量屏蔽条件');
  return lines.join('\n');
}
function bindRateCheck(app,isDirty) {
  const input=$('check-handle'), output=$('rate-result');
  input.addEventListener('input',()=>{output.textContent='';});
  const run=()=>{
    const profile=location.pathname.match(/^\/(\w{1,15})(?:\/(?:with_replies|media|status\/\d+))?\/?$/)?.[1];
    const fallback=profile && !/^(?:home|i|explore|settings|search|messages|notifications|compose)$/i.test(profile) ? profile : '';
    const key=accountKey(input.value.trim() || fallback);
    output.textContent=/^\w{1,15}$/.test(key) ?
      (isDirty()?'按已保存的规则检查。\n':'')+explainRate(app,key) : '请输入 @用户名，或在作者主页直接检查';
  };
  bind($('check-rate'),'click','检查发帖量',run);
  bind(input,'keydown','检查发帖量',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();run();}});
}

export { bindRateCheck };
