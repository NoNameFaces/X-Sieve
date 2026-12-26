// Accept explicit user fields only. A tweet has its own created_at, and an
// author's following count is not a relationship with the current viewer.
function parseDate(value) {
  if (typeof value === 'string' && /^\d{12,13}$/.test(value)) value = Number(value);
  const t = typeof value === 'number' ? value :
    typeof value === 'string' && value.length <= 80 ? Date.parse(value) : NaN;
  if (Number.isFinite(t) && t >= Date.UTC(2006,0,1) && t <= Date.now() + 60000) {
    return new Date(t).toISOString();
  }
}
function userFields(user) {
  if (!user || typeof user !== 'object') return null;
  if (user.__typename && user.__typename !== 'User') return null;
  const legacy = user.legacy || user;
  const core = user.core || {};
  const name = core.screen_name ?? legacy.screen_name ?? user.screen_name ??
    (user.public_metrics || user.__typename === 'User' ? user.username : undefined);
  if (typeof name !== 'string' || !/^\w{1,15}$/.test(name)) return null;
  const out = { key: name.toLowerCase() };
  const id = user.rest_id ?? user.id_str ?? legacy.id_str;
  if (typeof id === 'string' && /^\d{1,24}$/.test(id)) out.id = id;
  const bio = user.profile_bio?.description ?? legacy.description;
  if (typeof bio === 'string') out.bio = bio.slice(0,2048);
  // Only exact lifetime counters on this user. A missing/invalid modern
  // field must not mask an exact count or date in another representation.
  for (const number of [user.tweet_counts?.tweets,legacy.statuses_count,user.statuses_count,
    user.public_metrics?.tweet_count,user.tweet_counts?.statuses_count]) {
    if ((typeof number === 'number' || typeof number === 'string' && /^\d+$/.test(number))
        && Number.isSafeInteger(+number) && +number >= 0) {
      out.statusesCount = +number;
      break;
    }
  }
  const created = parseDate(core.created_at_ms) || parseDate(core.created_at) ||
    parseDate(legacy.created_at) || parseDate(user.created_at_ms) || parseDate(user.created_at);
  if (created) out.createdAt = created;
  const blue = user.verification?.is_blue_verified ?? user.is_blue_verified ?? legacy.is_blue_verified;
  if (typeof blue === 'boolean') out.blueVerified = blue;
  const following = user.relationship_perspectives?.following ?? legacy.following ?? user.following;
  if (typeof following === 'boolean') out.following = following;
  return out;
}

// Bounded traversal handles instructions, modules, quotes, reposts and REST
// globalObjects.users. Never combine fields from two different user nodes.
function extractUsers(root, action = '', keyById = () => undefined, onTweet) {
  if (!root || typeof root !== 'object') return [];
  const rows = new Map();
  if (action && !root.errors?.length) {
    const target = root.data?.create_friendship?.user_results?.result ??
                   root.data?.destroy_friendship?.user_results?.result ?? root.user ?? root;
    const id = target?.rest_id ?? target?.id_str;
    const known = typeof id === 'string' && keyById(id);
    const row = userFields(target) || (known ? { key:known, id } : null);
    if (!row) return [];
    if (row.following === undefined && !target.follow_request_sent && !target.legacy?.follow_request_sent &&
        !target.relationship_perspectives?.follow_request_sent) {
      row.following = action === 'follow';
    }
    return [row];
  }
  if (action) return [];
  const stack = [root];
  let visited = 0;
  while (stack.length && ++visited <= 60000 && rows.size < 1500) {
    const node = stack.pop();
    if (onTweet && node.core?.user_results) onTweet(node);
    const row = userFields(node);
    if (row && Object.keys(row).length > 1) {
      const existing = rows.get(row.key);
      if (!existing || !existing.id || !row.id || existing.id === row.id) {
        rows.set(row.key, { ...existing, ...row });
      }
      continue; // Do not reinterpret nested core/legacy as independent authors.
    }
    for (const [k,v] of Object.entries(node)) {
      if (k === 'entities' || k === 'extended_entities' || k === 'binding_values') continue;
      if (v && typeof v === 'object' && stack.length < 60000) stack.push(v);
    }
  }
  return [...rows.values()];
}

export { extractUsers, userFields, parseDate };
