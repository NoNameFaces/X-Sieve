import { accountKey } from "../core/util.js";

// The public account board downloads one table and paginates it in memory.
// Resolve columns by name. Never fall back to today's replies or the default board.
const rankURL = 'https://xbangdan.com/accounts/data.json';
const validRankLimit = n => Number.isInteger(n) && n >= 1 && n <= 5000;
function amount(value) {
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function parseReplyBoard(raw, limit = 1000) {
  if (!validRankLimit(limit)) throw Error('X榜单抓取上限应为 1 至 5000');
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw.replace(/^\uFEFF/, '')); }
    catch { throw Error('未取得 X榜单 JSON 数据'); }
  }
  if (!Array.isArray(data?.cols) || !Array.isArray(data.rows)) throw Error('X榜单数据格式变化');
  const { cols, rows } = data;
  const handle = cols.indexOf('h'), replies = cols.indexOf('reply_d');
  if (handle < 0 || replies < 0 || handle !== cols.lastIndexOf('h') || replies !== cols.lastIndexOf('reply_d')) {
    throw Error('无法确认账号和昨日评论列');
  }

  // Clicking 昨日 and then 评论 keeps the previous views order for tied counts.
  const views = cols.indexOf('views_d'), today = cols.indexOf('views_t');
  const unique = new Map();
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[handle] !== 'string') continue;
    const username = row[handle].trim().replace(/^@/, '');
    const count = amount(row[replies]);
    if (!/^\w{1,15}$/.test(username) || count === null) continue;
    const key = accountKey(username);
    if (unique.has(key) && unique.get(key).count >= count) continue;
    unique.set(key, { username, count, views:amount(row[views]) ?? -1, today:amount(row[today]) ?? -1 });
  }
  return [...unique.values()]
    .sort((a,b) => b.count - a.count || b.views - a.views || b.today - a.today)
    .slice(0,limit).map(({username,count}) => [username,count]);
}

export { rankURL, validRankLimit, parseReplyBoard };
