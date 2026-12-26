import { warn } from "../core/alerts.js";

// Only the log writer touches this key. A board checkpoint in another tab
// (even a failed request) must never save a stale snapshot of the history.
const logKey = 'xtf_filter_logs_v1';
function validLogs(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.filter(x => x && Number.isFinite(x.time) && Math.abs(x.time) < 8640000000000000 &&
    typeof x.username === 'string' && Array.isArray(x.reasons) && x.reasons.every(r => typeof r === 'string') &&
    ['snippet','displayName','fingerprint','tweetId'].every(k => x[k] == null || typeof x[k] === 'string')).slice(0,500);
}
function mergeLog(rows,entry,stamp) {
  const {tweetId,fingerprint,time,reasons} = entry;
  const old = rows.find(x => tweetId && x.tweetId ? tweetId === x.tweetId :
    fingerprint && x.fingerprint === fingerprint && (stamp || Math.abs(time-x.time) < 300000));
  if (old) {
    const merged = [...new Set([...old.reasons,...reasons])];
    if (merged.length === old.reasons.length && (old.tweetId || !tweetId)) return false;
    old.tweetId ||= tweetId;
    old.reasons = merged;
  } else {
    rows.unshift(entry);
    if (rows.length > 500) rows.length = 500;
  }
  return true;
}
function createLogs(legacy) {
  let rows = validLogs(legacy);
  let pending = [];
  const read = () => validLogs(GM_getValue(logKey,legacy || []));
  function refresh() {
    try { rows = read(); }
    catch (e) { warn('读取屏蔽日志',e); }
    renderLogs(rows);
    return rows;
  }
  // Serialize the short read/merge/write only. Never wait for a ranking fetch.
  function locked(fn) {
    const locks = globalThis.navigator?.locks;
    return locks?.request ? locks.request(logKey,fn) : Promise.resolve().then(fn);
  }
  async function flush() {
    const batch = pending;
    pending = [];
    let latest, failed = false;
    try {
      await locked(() => {
        latest = read();
        let changed = false;
        for (const item of batch) {
          const updated = mergeLog(latest,item.entry,item.stamp);
          if (updated) changed = true;
          if (item.report) item.status = !updated ? '重复' : latest[0]===item.entry ? '新增' : '合并';
        }
        if (changed) GM_setValue(logKey,latest);
        rows = latest;
      });
    } catch (e) {
      failed = true;
      for (const {entry,stamp} of batch) mergeLog(rows,entry,stamp);
      warn('保存屏蔽日志失败，本页仍继续过滤',e);
    }
    for (const item of batch) item.report?.(failed ? '保存失败' : item.status);
    renderLogs(rows);
  }
  function add(author,reasons,article,info,report) {
    const {tweetId,body,fingerprint,stamp} = info;
    const entry = {time:Date.now(),tweetId,fingerprint,username:author.handle,displayName:author.displayName||'',
      reasons:[...new Set(reasons)],snippet:(body||article.innerText||'').replace(/\s+/g,' ').trim().slice(0,240)};
    if (!pending.length) queueMicrotask(flush);
    pending.push({entry,stamp,report});
  }
  async function clear() {
    await locked(() => {
      GM_setValue(logKey,[]);
      rows = [];
    });
    renderLogs(rows);
  }
  return { add, refresh, clear };
}

function renderLogs(rows) {
  const host = document.getElementById('xtf-logs');
  const count = document.getElementById('xtf-log-count');
  if (!host || !count) return;
  count.textContent = rows.length+' 条';
  host.replaceChildren();
  for (const item of rows.slice(0,5)) {
    const row = document.createElement('div'); row.className = 'xtf-log';
    const time = document.createElement('time'); time.textContent = new Date(item.time).toLocaleString();
    const who = document.createElement('b'); who.textContent = ` @${item.username}`;
    const why = document.createElement('div'); why.textContent = `命中：${item.reasons.join('；')}`;
    const snippet = document.createElement('div'); snippet.className = 'xtf-muted'; snippet.textContent = item.snippet || '';
    row.append(time,who,why,snippet); host.appendChild(row);
  }
  if (!rows.length) host.textContent = '暂无过滤记录';
}

export { logKey, validLogs, mergeLog, createLogs };
