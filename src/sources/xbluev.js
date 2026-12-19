const parseCount = s => {
  const n = String(s || '').replace(/,/g, '').match(/\d+/);
  return n ? Number(n[0]) : null;
};

// BlueV page rows contain a rank, @handle, total-post count and daily delta.
function parseBoardPage(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const text = (doc.body?.innerText || doc.body?.textContent || '').replace(/\s+/g, ' ');
  const found = new Map();
  const re = /(?:^|\s)(\d{1,5})\s+\d{1,5}\s+(.{1,100}?)\s+@([A-Za-z0-9_]{1,15})\s+总帖数.{0,100}?\+([\d,]+)\s*条/g;
  let m;
  while ((m = re.exec(text))) {
    const handle = m[3];
    if (!found.has(handle.toLowerCase())) {
      found.set(handle.toLowerCase(), {
        username: handle,
        rank: Number(m[1]),
        dailyPosts: parseCount(m[4]),
        source: 'xbluev',
        addedAt: Date.now()
      });
    }
  }
  // Fallback: identify row-like containers if the flattened-text layout changes.
  if (!found.size) {
    const candidates = [...doc.querySelectorAll('tr, li, article, [class*="row"], [class*="item"], div')];
    for (const el of candidates) {
      const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 1200 || !t.includes('总帖数')) continue;
      const h = t.match(/@([A-Za-z0-9_]{1,15})/);
      const p = t.match(/\+([\d,]+)\s*条/);
      const r = t.match(/^\s*(\d{1,5})\b/);
      if (h && p && r && !found.has(h[1].toLowerCase())) {
        found.set(h[1].toLowerCase(), {
          username: h[1], rank: Number(r[1]), dailyPosts: parseCount(p[1]),
          source: 'xbluev', addedAt: Date.now()
        });
      }
    }
  }
  return [...found.values()];
}

export { parseBoardPage };
