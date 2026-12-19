// Passive, read-only JSON tap shared by the timeline and the one-off import tab.
// Each caller selects only the operations it needs, before any body is copied.
const maxSize = 6 * 1024 * 1024;

async function boundedText(response) {
  if (Number(response.headers.get('content-length')) > maxSize) return null;
  const reader = response.clone().body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let size = 0, text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      if ((size += value.byteLength) > maxSize) return null;
      text += decoder.decode(value,{stream:true});
    }
  } finally {
    if (size > maxSize) reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function observeJSON(page, { beginRead, matches, consume, skipped = () => {}, failed = () => {} }) {
  const installed = [];
  const read = (value,ticket) => {
    if (value == null || (typeof value === 'string' && value.length > maxSize)) return skipped();
    try { consume(value,ticket); } catch { skipped(); }
  };
  function expose(fn) {
    return typeof exportFunction === 'function' && page !== window ? exportFunction(fn,page) : fn;
  }
  function attach(obj, key, wrapper, label) {
    const proxied = expose(wrapper);
    obj[key] = proxied;
    if (obj[key] === proxied) installed.push({ obj, key, proxied, label });
  }

  // Never await extraction on the critical path. Return the original promise,
  // response, XHR instance, status, events and errors unchanged.
  try {
    const original = page.fetch;
    if (typeof original === 'function') {
      attach(page,'fetch',function fetch(input) {
        const promise = Reflect.apply(original,this,arguments);
        try {
          const url = typeof input === 'string' ? input : input?.url ?? input?.href;
          const ticket = beginRead(url);
          if (ticket) promise.then(res => {
            if (res.url && !matches(res.url,ticket)) return;
            if (!res.ok) return failed(ticket,res.status);
            return boundedText(res).then(text => read(text,ticket));
          }, () => {}).catch(skipped);
        } catch { skipped(); }
        return promise;
      },'Fetch');
    }
  } catch { /* A locked-down page can still use the DOM and profile fallback. */ }

  try {
    const proto = page.XMLHttpRequest.prototype;
    const original = proto.open;
    const listeners = new WeakMap();
    attach(proto,'open',function open(method, url) {
      const result = Reflect.apply(original,this,arguments);
      try {
        const old = listeners.get(this);
        if (old) this.removeEventListener('load',old);
        const ticket = beginRead(url);
        if (ticket) {
          const onLoad = expose(() => {
            try {
              if (this.responseURL && !matches(this.responseURL,ticket)) return;
              if (this.status < 200 || this.status >= 300) return failed(ticket,this.status);
              if (Number(this.getResponseHeader('content-length')) > maxSize) return skipped();
              if (this.responseType === 'json') read(this.response,ticket);
              else if (!this.responseType || this.responseType === 'text') read(this.responseText,ticket);
            } catch { skipped(); }
          });
          listeners.set(this,onLoad);
          this.addEventListener('load',onLoad,{once:true});
        }
      } catch { skipped(); }
      return result;
    },'XHR');
  } catch { /* Fetch and XHR are independent. */ }

  return () => installed.filter(({obj,key,proxied}) => {
    try { return obj[key] === proxied; } catch { return false; }
  }).map(x => x.label);
}

export { observeJSON };
