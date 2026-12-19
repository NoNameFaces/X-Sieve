// Unknown is distinct from false. An explicit unfollow may supersede a snapshot,
// but can never remove a user's manual exception.
function exemption(key, lists, liveFollowing, useLive) {
  if (lists.manual.has(key)) return 'manual';
  if (lists.actor === key) return 'self';
  if (useLive && typeof liveFollowing === 'boolean') return liveFollowing ? 'live' : null;
  return lists.followed.has(key) ? 'snapshot' : null;
}

export { exemption };
