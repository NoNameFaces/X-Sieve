// Local to a tab, no tweet text, handle list or GM writes. Use a bounded
// deduplication window so periodic DOM rescans do not inflate the totals.
function createMetrics() {
  const seen = new Map();
  const totals = {};
  function count(name, n = 1) { totals[name] = (totals[name] || 0) + n; }
  function once(name, key) {
    if (!key) return;
    if (!seen.has(name)) seen.set(name,new Set());
    const keys = seen.get(name);
    if (keys.has(key)) return;
    if (keys.size >= 20000) keys.delete(keys.values().next().value);
    keys.add(key);
    count(name);
    return true;
  }
  function reset() {
    seen.clear();
    for (const k of Object.keys(totals)) delete totals[k];
  }
  return { count, once, reset, totals };
}

export { createMetrics };
