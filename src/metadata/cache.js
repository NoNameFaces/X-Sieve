import { parseDate } from "./extract.js";

const profileKeys = ['bio', 'statusesCount', 'createdAt'];
const apiKeys = [...profileKeys, 'following', 'blueVerified'];
const relationTTL = 15 * 60 * 1000;

// Per-field times prevent a new relationship-only response from rejuvenating
// stale bios or counters. API rows (especially relationships) never go to GM.
function createCache(state, capacity = 2500) {
  const entries = new Map();
  const ids = new Map();
  const tweetAuthors = new Map();
  let serial = 0;
  let epoch = 0;
  const ticket = () => ({ epoch, seq: ++serial });
  const valid = t => t?.epoch === epoch;
  const ttl = () => state.settings.profileCacheHours * 3600000;

  // A generic /i/status/ID URL contains no handle. Join on this exact ID
  // only. No text, profile data or prefetch counters are persisted here.
  function rememberTweet(post,seq) {
    const old = tweetAuthors.get(post.id);
    if (old && old.seq > seq) return false;
    tweetAuthors.delete(post.id);
    if (tweetAuthors.size >= 1000) tweetAuthors.delete(tweetAuthors.keys().next().value);
    tweetAuthors.set(post.id,{key:post.key,seq,until:Date.now()+15*60000});
    return old?.key !== post.key;
  }
  function tweetAuthor(id) {
    const row=tweetAuthors.get(id);
    if (state.settings.reuseTimeline && row && row.until>Date.now()) return row.key;
  }

  function remove(key) {
    const old = entries.get(key);
    if (old?.id && ids.get(old.id) === key) ids.delete(old.id);
    entries.delete(key);
  }

  function merge(row, source, stamp, time = Date.now()) {
    if (!valid(stamp) || !row || !/^\w{1,15}$/.test(row.key)) return false;
    const { key, id } = row;
    let entry = entries.get(key);
    let changed = false;
    if (id && entry?.id && entry.id !== id) {
      if (stamp.seq < entry.seq) return false;
      remove(key);
      delete state.profileCache[key];
      delete state.profileFailCache[key];
      entry = undefined;
      changed = true;
    }
    if (id) {
      const oldName = ids.get(id);
      if (oldName && oldName !== key) {
        if (stamp.seq < entries.get(oldName).seq) return false;
        remove(oldName);
        delete state.profileCache[oldName];
      }
      ids.set(id,key);
    }
    entry ??= { seq: 0, fields: {} };
    if (id) entry.id = id;
    entry.seq = Math.max(entry.seq,stamp.seq);
    for (const k of source === 'api' ? apiKeys : profileKeys) {
      if (row[k] == null) continue;
      const prev = entry.fields[k];
      if (prev && (prev.seq > stamp.seq ||
          (source === 'profile' && prev.source === 'api' && time - prev.time < ttl()))) continue;
      const maxAge = k === 'following' ? relationTTL : ttl();
      if (prev?.value !== row[k] || time - prev.time >= maxAge) changed = true;
      entry.fields[k] = { value: row[k], source, seq: stamp.seq, time };
    }
    entries.delete(key);
    entries.set(key,entry);
    while (entries.size > capacity) remove(entries.keys().next().value);
    return changed;
  }

  function get(key, now = Date.now()) {
    const result = { sources: {} };
    const entry = entries.get(key);
    if (!entry) return result;
    for (const [k,field] of Object.entries(entry.fields)) {
      const age = now - field.time;
      if (age < 0 || age >= (k === 'following' ? relationTTL : ttl())) continue;
      if (field.source === 'api' && !state.settings.reuseTimeline) continue;
      result[k] = field.value;
      result.sources[k] = field.source;
    }
    return result;
  }

  // Preserve only validated fields from the old bounded-by-age profile cache.
  // Its old blueVerified=false default meant "unknown"; do not trust it.
  function loadProfiles() {
    const old = state.profileCache;
    const now = Date.now();
    state.profileCache = Object.create(null);
    const rows = Object.entries(old || {}).filter(([key,p]) =>
      /^\w{1,15}$/.test(key) && p && Number.isFinite(p.checkedAt) &&
      now >= p.checkedAt && now - p.checkedAt < ttl())
      .sort((a,b) => a[1].checkedAt - b[1].checkedAt).slice(-Math.min(600,capacity));
    for (const [key,p] of rows) {
      const row = { key: key.toLowerCase(), checkedAt: p.checkedAt };
      if (typeof p.bio === 'string') row.bio = p.bio.slice(0,2048);
      if (Number.isSafeInteger(p.statusesCount) && p.statusesCount >= 0) row.statusesCount = p.statusesCount;
      if (parseDate(p.createdAt)) row.createdAt = parseDate(p.createdAt);
      if (typeof p.id === 'string' && /^\d{1,24}$/.test(p.id)) row.id = p.id;
      if (!profileKeys.some(k => row[k] != null)) continue;
      state.profileCache[row.key] = row;
      merge(row,'profile',ticket(),p.checkedAt);
    }
  }

  function writeProfile(row, stamp) {
    if (!valid(stamp) || !profileKeys.some(k => row[k] != null)) return false;
    const current = entries.get(row.key);
    if (current && current.seq > stamp.seq && row.id && current.id && current.id !== row.id) return false;
    const checkedAt = Date.now();
    const saved = { key: row.key, checkedAt };
    // Persist only fields actually supplied by this profile (never renew
    // an older field with a newer timestamp just because another field arrived).
    const changed = merge(row,'profile',stamp,checkedAt);
    const updated = entries.get(row.key);
    if (row.id || current?.id) saved.id = row.id || current.id;
    for (const k of profileKeys) {
      const cell = updated?.fields[k];
      if (cell?.source === 'profile' && cell.seq === stamp.seq) saved[k] = cell.value;
    }
    if (profileKeys.some(k => saved[k] != null)) {
      delete state.profileCache[row.key];
      state.profileCache[row.key] = saved;
      const keys = Object.keys(state.profileCache);
      if (keys.length > 600) {
        const first = keys.reduce((a,b) => state.profileCache[a].checkedAt < state.profileCache[b].checkedAt ? a : b);
        delete state.profileCache[first];
      }
    }
    return changed;
  }

  function reset() {
    epoch++;
    entries.clear();
    ids.clear();
    tweetAuthors.clear();
    loadProfiles();
  }
  loadProfiles();
  return { get, ticket, valid, reset, writeProfile, rememberTweet, tweetAuthor,
    hasAuthor:key=>entries.has(key), get size(){ return entries.size; },
    put: (row,stamp) => merge(row,'api',stamp), keyById: id => ids.get(id) };
}

export { createCache, relationTTL };
