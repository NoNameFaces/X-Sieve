// Only the tweet's own author and text may be paired. A nested quote can
// get its own plan, but must never supply text to the outer card.
function projectTweet(node) {
  if (!node?.core?.user_results || (node.__typename && node.__typename !== 'Tweet')) return null;
  const user = node.core.user_results.result;
  const legacy = node.legacy;
  const id = node.rest_id ?? legacy?.id_str;
  const handle = user?.core?.screen_name ?? user?.legacy?.screen_name ?? user?.screen_name;
  if (typeof id !== 'string' || !/^\d{1,24}$/.test(id) ||
      typeof handle !== 'string' || !/^\w{1,15}$/.test(handle)) return null;
  if (legacy?.user_id_str && user.rest_id && legacy.user_id_str !== user.rest_id) return null;
  if (legacy?.retweeted_status_result || node.retweeted_status_result || legacy?.retweeted_status_id_str) return null;
  const display = user.core?.name ?? user.legacy?.name ?? user.name;
  const text = node.note_tweet?.note_tweet_results?.result?.text ?? legacy?.full_text ?? legacy?.text;
  return {
    id, key: handle.toLowerCase(),
    name: (typeof display === 'string' ? display.slice(0,128) : '') + ' @' + handle,
    // Extremely long notes and unknown formats use the normal DOM path.
    body: typeof text === 'string' && text.length <= 4096 ? text : ''
  };
}

// Short-lived rule matches, never a persistent copy of the feed. No queries,
// statistics, logs or DOM changes occur for posts that were only prefetched.
function createEarlyFilter(limit = 256, ttl = 30000) {
  const plans = new Map();
  let timer = 0;
  function expire() {
    timer = 0;
    const now = Date.now();
    for (const [id,plan] of plans) {
      if (now >= plan.until) plans.delete(id);
    }
    if (plans.size) schedule();
  }
  function schedule() {
    if (timer || !plans.size) return;
    const first = plans.values().next().value;
    timer = setTimeout(expire,Math.max(1,first.until - Date.now()));
  }
  function clear() {
    clearTimeout(timer);
    timer = 0;
    plans.clear();
  }
  function prepare(post, seq, decide) {
    const old = plans.get(post.id);
    if (old && old.seq > seq) return false;
    const hits = decide.prepare(post);
    plans.delete(post.id);
    if (!hits) return !!old;
    if (plans.size >= limit) plans.delete(plans.keys().next().value);
    plans.set(post.id,{ key:post.key, hits, seq, until:Date.now()+ttl });
    schedule();
    return true;
  }
  function lookup(info) {
    const plan = plans.get(info.tweetId);
    if (plan && plan.key === info.handle && Date.now() < plan.until) return plan.hits;
  }
  return { clear, prepare, lookup };
}

export { createEarlyFilter, projectTweet };
