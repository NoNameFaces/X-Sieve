import { accountKey } from "../core/util.js";

function ownTextNode(article) {
  for(const text of article.querySelectorAll('[data-testid="tweetText"]')){
    if(text.closest('article')!==article)continue;
    const quote=text.closest('[data-testid="quoteTweet"],[role="link"],blockquote');
    if(quote && quote!==article && article.contains(quote))continue;
    return text;
  }
  return null;
}
function hasChineseBody(article) {
  return /\p{Script=Han}/u.test(ownTextNode(article)?.textContent||'');
}
function getAuthor(article) {
  const userName = [...article.querySelectorAll('[data-testid="User-Name"]')].find(node => {
    const quote = node.closest('[data-testid="quoteTweet"],blockquote,[role="link"]');
    return node.closest('article') === article && (!quote || quote === article || !article.contains(quote));
  });
  if (!userName) return null;
  const links = [...userName.querySelectorAll('a[href]')];
  const profileLink = links.find(a => {
    const p = new URL(a.href, location.origin).pathname.split('/').filter(Boolean);
    return p.length === 1 && /^[A-Za-z0-9_]{1,15}$/.test(p[0]) && !['i','search','home','explore','notifications','messages'].includes(p[0]);
  });
  if (!profileLink) return null;
  const handle = decodeURIComponent(new URL(profileLink.href).pathname.split('/')[1] || '');
  const displayName = (userName.textContent || '').split('@')[0].trim();
  const blue = !!userName.querySelector('[data-testid="icon-verified"],svg[aria-label*="Verified"],[aria-label*="Verified account"],[data-testid*="verified"]');
  return { handle, displayName, blue };
}
function postInfo(article, author) {
  const handle = accountKey(author.handle);
  let tweetId = '';
  for (const a of article.querySelectorAll('[data-testid="User-Name"] a[href*="/status/"],a[href*="/status/"]:has(time)')) {
    const quote = a.parentElement.closest('[data-testid="quoteTweet"],blockquote,[role="link"]');
    if (a.closest('article') !== article || (quote && quote !== article && article.contains(quote))) continue;
    const m = new URL(a.href,location.origin).pathname.match(/^\/(\w+)\/status\/(\d+)/);
    if (m && accountKey(m[1])===handle) { tweetId=m[2]; break; }
  }
  const node = ownTextNode(article);
  const body = node?.textContent || node?.innerText || '';
  const stamp = article.querySelector('time')?.dateTime || '';
  const text = body.normalize('NFKC').replace(/(显示更多|Show more)\s*$/i,'').replace(/[\s\u200b-\u200d]/g,'');
  const fingerprint = text||stamp ? JSON.stringify([handle,stamp,text]) : '';
  const id = tweetId ? 'id:'+tweetId : stamp ? handle+'@'+stamp : fingerprint;
  return {id, tweetId, fingerprint, body, handle, stamp};
}

export { ownTextNode, hasChineseBody, getAuthor, postInfo };
