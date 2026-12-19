import { delay } from "../core/util.js";

const jobKey = 'xtf_rank_job_041';
const validRankLimit=n=>Number.isInteger(n)&&n>=1&&n<=5000;
const rankTimeout=n=>Math.max(180000,n*150);
async function collect(limit=1000) {
  if(!validRankLimit(limit))throw Error('X榜单抓取人数应为 1 至 5000');
  const visible = e=>e.getClientRects().length && !e.disabled;
  const label = e=>e.textContent.trim().replace(/\s/g,'');
  const find = re=>{
    for(const q of ['button,a,[role=button],label','span,li,div']){
      const e=[...document.querySelectorAll(q)].find(e=>e.childElementCount<4&&re.test(label(e))&&visible(e));
      if(e)return e;
    }
  };
  const selected = e=>!!e && (e.matches('[aria-selected=true],[aria-pressed=true],[data-active=true],:checked') ||
    /(^|[ _-])(active|selected|on|current|checked)([ _-]|$)/i.test(e.className) || !!e.querySelector('input:checked'));
  async function until(fn,msg,n=16){
    for(let i=0;i<n;i++){const v=fn();if(v)return v;await delay(600)}
    throw Error(msg);
  }
  const yesterday=()=>find(/^昨日$/);
  const metric=/^(昨日)?(评论|回帖|回复)(数|量)?[↓↑▼▲↕]?$/;
  const select=()=>[...document.querySelectorAll('select')].find(s=>[...s.options].some(o=>metric.test(label(o))));
  const isMetric=()=>select()?metric.test(label(select().selectedOptions[0])):selected(find(metric));
  const day=await until(yesterday,'未找到昨日按钮，请检查站点验证或登录状态',30);
  if(!selected(day)) day.click();
  await until(()=>selected(yesterday()),'无法确认昨日已选中');
  await delay(1100);
  if(!isMetric()){
    const s=select();
    if(s){s.selectedIndex=[...s.options].findIndex(o=>metric.test(label(o)));s.dispatchEvent(new Event('input',{bubbles:true}));s.dispatchEvent(new Event('change',{bubbles:true}))}
    else (await until(()=>find(metric),'找不到评论排序')).click();
  }
  await delay(1500);
  function read(){
    if(!selected(yesterday())||!isMetric())return;
    for(const table of document.querySelectorAll('table')){
      if(!visible(table))continue;
      const head=[...table.rows[0]?.cells||[]].map(label);
      const col=head.findIndex(t=>metric.test(t.replace(/[（(]?估算[）)]?|[?？]/g,'')));
      if(col<0||!head.includes('账号'))continue;
      const rows=[];
      for(const tr of [...table.rows].slice(1)){
        if(!visible(tr))continue;
        const a=tr.cells[head.indexOf('账号')]?.querySelector('a[href*="x.com/"],a[href*="twitter.com/"]');
        const user=a?.href.match(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/(\w{1,15})\/?(?:[?#].*)?$/i)?.[1];
        const m=tr.cells[col]&&label(tr.cells[col]).replace(/[,，+≈~]/g,'').match(/^(\d+(?:\.\d+)?)(万|亿|[kKmM])?$/);
        if(!user||!m)return;
        rows.push([user,Number(m[1])*({万:1e4,亿:1e8,k:1e3,m:1e6}[m[2]?.toLowerCase()]||1)]);
      }
      if(rows.length)return rows;
    }
  }
  let all=[],prev='',stalls=0;
  while(all.length<limit){
    const rows=await until(read,'无法确认昨日评论列或账号数据');
    const sig=JSON.stringify(rows);
    if(sig===prev){
      if(++stalls>5)throw Error('榜单停止加载，仅取得 '+all.length+' 人，未入库');
    }else{
      stalls=0;
      if(all.length&&rows[0][0]===all[0][0]){
        if(JSON.stringify(rows.slice(0,all.length))!==JSON.stringify(all))throw Error('加载过程中排名变化');
        all=rows;
      }else all.push(...rows);
      prev=sig;
    }
    if(all.length>=limit)break;
    const next=find(/^(下一页|加载更多|查看更多账号|更多账号|下页|›|→)$/);
    if(next&&!stalls)next.click();
    else {
      const end=[...document.querySelectorAll('table')].find(t=>visible(t)&&t.rows[0]?.innerText.includes('账号'))?.rows;
      end?.[end.length-1]?.scrollIntoView({block:'center'});
      window.dispatchEvent(new Event('scroll'));
    }
    await delay(1500);
  }
  return all.slice(0,limit);
}
function runRankWorker() {
  const run=()=>{
    const job=GM_getValue(jobKey,null);
    if(!job||location.hash!=='#xtf-'+job.id||job.error||job.rows||!validRankLimit(job.limit)||
       Date.now()-job.time>=rankTimeout(job.limit))return;
    const finish=result=>{if(GM_getValue(jobKey,null)?.id===job.id)GM_setValue(jobKey,{...job,...result})};
    collect(job.limit).then(rows=>finish({rows})).catch(e=>finish({error:e.message}));
  };
  if(document.readyState==='complete')run();else window.addEventListener('load',run,{once:true});
}
async function fetchRank(limit){
  if(!validRankLimit(limit))throw Error('X榜单抓取人数应为 1 至 5000');
  const old=GM_getValue(jobKey,null);
  if(old&&!old.rows&&!old.error&&Date.now()-old.time<rankTimeout(old.limit||1000))throw Error('其他标签页正在更新');
  const id=crypto.randomUUID(),time=Date.now();
  GM_setValue(jobKey,{id,time,limit});
  let tab;
  try{
    tab=GM_openInTab('https://xbangdan.com/accounts/#xtf-'+id,{active:false,insert:true});
    while(Date.now()-time<rankTimeout(limit)){
      await delay(1000);
      const j=GM_getValue(jobKey,null);
      if(j?.id!==id)throw Error('更新被中断');
      if(j.error)throw Error(j.error);
      if(j.rows)return j.rows;
      if(tab?.closed)break;
    }
    throw Error('榜单标签页关闭或超时，请检查油猴权限和网站验证');
  }finally{
    tab?.close?.();
    if(GM_getValue(jobKey,null)?.id===id)GM_setValue(jobKey,null);
  }
}

export { runRankWorker, fetchRank, validRankLimit, collect };
