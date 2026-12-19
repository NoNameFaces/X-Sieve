// Group posts from the same DOM batch into one storage write and one redraw.
let scheduled = false;
function flushSoon({ state, save }) {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    save();
    renderLogs(state);
  });
}

function addFilterLog(store, author, reasons, article, info) {
  const { state } = store;
  const {tweetId,body,fingerprint,stamp}=info;
  const now=Date.now();
  const old=state.filterLogs.find(x=>tweetId&&x.tweetId?tweetId===x.tweetId:
    fingerprint&&x.fingerprint===fingerprint&&(stamp||now-x.time<300000));
  if(old){
    const merged=[...new Set([...old.reasons,...reasons])];
    if(merged.length!==old.reasons.length||(!old.tweetId&&tweetId)){
      old.tweetId ||= tweetId;old.reasons=merged;flushSoon(store);
    }
    return;
  }
  const entry={time:now,tweetId,fingerprint,username:author.handle,displayName:author.displayName||'',reasons:[...new Set(reasons)],snippet:(body||article.innerText||'').replace(/\s+/g,' ').trim().slice(0,240)};
  state.filterLogs.unshift(entry);
  if (state.filterLogs.length > 500) state.filterLogs.length = 500;
  flushSoon(store);
}
function renderLogs(state) {
  const host = document.getElementById('xtf-logs');
  const count = document.getElementById('xtf-log-count');
  if (!host || !count) return;
  count.textContent = state.filterLogs.length+' 条';
  host.replaceChildren();
  for (const item of state.filterLogs.slice(0, 5)) {
    const row = document.createElement('div'); row.className = 'xtf-log';
    const time = document.createElement('time'); time.textContent = new Date(item.time).toLocaleString();
    const who = document.createElement('b'); who.textContent = ` @${item.username}`;
    const why = document.createElement('div'); why.textContent = `命中：${(item.reasons || []).join('；')}`;
    const snippet = document.createElement('div'); snippet.className = 'xtf-muted'; snippet.textContent = item.snippet || '';
    row.append(time, who, why, snippet); host.appendChild(row);
  }
  if (!state.filterLogs.length) host.textContent = '暂无过滤记录';
}

export { addFilterLog, renderLogs };
