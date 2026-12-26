function retrySecondsFrom(headers){
  const raw=headers?.match(/^retry-after:[ \t]*([^\r\n]+)/im)?.[1]?.trim();
  if(!raw)return 0;
  if(/^\d+$/.test(raw))return Number(raw);
  const when=Date.parse(raw);
  return Number.isFinite(when)?Math.max(0,Math.ceil((when-Date.now())/1000)):0;
}
function gmRequest(url, responseType = 'text', { nocache = false, timeout = 25000 } = {}) {
  return new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      method: 'GET', url, responseType, timeout, nocache,
      headers: { 'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' },
      onload: r => r.status >= 200 && r.status < 300 ? resolve(r.response || r.responseText) : reject(Object.assign(new Error(`HTTP ${r.status}`), { status: r.status, retryAfter: retrySecondsFrom(r.responseHeaders) })),
      onabort:()=>reject(new Error('请求中断')),
      onerror: () => reject(new Error('网络请求失败')),
      ontimeout: () => reject(new Error('请求超时'))
    });
  });
}

export { gmRequest };
