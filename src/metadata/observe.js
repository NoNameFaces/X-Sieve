import { observeJSON } from "./network.js";
import { projectTweet } from "../timeline/early.js";
import { extractUsers } from "./extract.js";

const reads = new Set([
  'TweetDetail','TweetResultByRestId','TweetResultsByRestIds',
  'SearchTimeline','UserTweets','UserTweetsAndReplies','UserMedia','UserHighlightsTweets',
  'UserByScreenName','UserByRestId','UsersByRestIds','ListLatestTweetsTimeline','ListTimeline',
  'CommunityTweetsTimeline','CommunityMediaTimeline','CommunitiesExploreTimeline',
  'Likes','Bookmarks','BookmarkFolderTimeline','Followers','Following','BlueVerifiedFollowers',
  'FollowersYouKnow','Favoriters','Retweeters','TweetQuotes','ExplorePage','ExploreSidebar'
]);

// Exact origin/path allowlist. No request headers, variables, body or
// credentials are needed. Do not inspect messages, login or settings.
function classifyURL(url, origin) {
  try {
    const u = new URL(url,origin);
    if (u.protocol !== 'https:' || u.port || !/^(?:api\.)?(?:x|twitter)\.com$/.test(u.hostname)) return '';
    const path = u.pathname;
    const op = path.match(/^\/(?:i\/api\/)?graphql\/(?:[\w-]+\/)?(\w+)\/?$/)?.[1];
    if (op === 'HomeTimeline' || op === 'HomeLatestTimeline') return 'home';
    if (reads.has(op)) return 'read';
    if (op === 'CreateFriendship') return 'follow';
    if (op === 'DestroyFriendship') return 'unfollow';
    const friendship = path.match(/^\/(?:i\/api\/)?1\.1\/friendships\/(create|destroy)\.json$/);
    if (friendship) return friendship[1] === 'create' ? 'follow' : 'unfollow';
    if (/^\/(?:i\/api\/)?(?:2\/timeline\/home(?:_latest)?(?:\/\d+)?|1\.1\/statuses\/home_timeline)\.json$/.test(path)) return 'home';
    if (/^\/(?:i\/api\/)?(?:2\/timeline\/(?:profile|conversation|list|search)(?:\/\d+)?|1\.1\/statuses\/user_timeline)\.json$/.test(path)) return 'read';
  } catch { /* An unparseable URL is outside this adapter. */ }
  return '';
}

function route(url,origin) {
  const kind = classifyURL(url,origin);
  return kind === 'home' ? 'read' : kind;
}

function observeResponses(page, { metrics, begin, accept, keyById, diagnose }) {
  const skipped = () => {
    metrics.count('apiSkipped');
    diagnose?.('跳过响应，正文不可读、过大或解析失败');
  };
  const read = (value, ticket) => {
    const start = performance.now();
    try {
      const body = typeof value === 'string' ? JSON.parse(value) : value;
      const posts = [];
      const collect = ticket.action === 'read' ? node => {
        if (posts.length >= 256) return;
        const post = projectTweet(node);
        if (post) posts.push(ticket.early ? post : {id:post.id,key:post.key});
      } : undefined;
      const rows = extractUsers(body, ticket.action === 'read' ? '' : ticket.action, keyById, collect);
      if (accept(ticket,rows,posts)) {
        metrics.count('responses');
        if (ticket.home) metrics.count('homeResponses');
        metrics.count('rows', rows.length);
      }
    } catch { skipped(); }
    finally { metrics.count('parseMs', performance.now() - start); }
  };
  function beginRead(url) {
    const kind = classifyURL(url,location.origin);
    if (!kind) return null;
    const ticket = begin(kind === 'home' ? 'read' : kind);
    if (ticket) ticket.home = kind === 'home';
    return ticket;
  }
  return observeJSON(page,{ beginRead, consume:read, skipped,
    failed:(_,status)=>diagnose?.('请求失败 · HTTP '+Number(status)),
    matches:(url,ticket)=>route(url,location.origin)===ticket.action });
}

export { observeResponses, route, classifyURL };
