// Only use controls for the signed-in account. A profile URL, post author,
// suggestion or the first account in a menu is not evidence of who is signed in.
const ignored = 'main,article,[role="article"],[data-testid="tweet"],aside,[role="menu"],[role="dialog"],#xtf-panel,[hidden],[aria-hidden="true"]';
const profileLabel = /^(?:profile|my profile|个人资料|個人資料|个人主页|個人主頁|个人档案|個人檔案|我的主页|我的主頁|プロフィール)$/i;
const menuLabel = /^(?:account menu|switch accounts|账号菜单|帳號選單|账户菜单|帐户菜单|切换账号|切換帳號|アカウントメニュー)$/i;
const clean = s => (s || '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,'').trim();

function profileKey(link) {
  try {
    const url = new URL(link.getAttribute('href'),location.origin);
    if (!/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.origin)) return '';
    const key = url.pathname.match(/^\/@?(\w{1,15})\/?$/)?.[1].toLowerCase();
    if (key && !/^(?:i|home|explore|compose|messages|notifications|settings|search|bookmarks|profile|login|logout)$/.test(key)) return key;
  } catch { /* Partially rendered or malformed link. */ }
  return '';
}

function loginIdentity() {
  const names = new Set();
  const add = key => { if (key) names.add(key.toLowerCase()); };
  function switcher(el) {
    // A compact sidebar can show only the avatar. A display name can itself
    // look like a handle, so require agreement if both are present.
    for (const avatar of el.querySelectorAll('[data-testid^="UserAvatar-Container-"]')) {
      const key=avatar.dataset.testid.match(/^UserAvatar-Container-(\w{1,15})$/i)?.[1];
      if (key && !/^(undefined|null|unknown)$/i.test(key)) add(key);
    }
    for (const node of [el,...el.querySelectorAll('span,bdi,[dir="ltr"]')]) {
      add(clean(node.textContent).match(/^@(\w{1,15})$/)?.[1]);
    }
    for (const label of [el.getAttribute('aria-label'),el.title]) {
      add(clean(label).match(/(?:^|[\s,，:：])@(\w{1,15})(?=$|[\s,，])/i)?.[1]);
    }
  }
  for (const node of document.querySelectorAll('[data-testid="AppTabBar_Profile_Link"],[data-testid="SideNav_AccountSwitcher_Button"]')) {
    if (node.closest(ignored)) continue;
    if (node.dataset.testid==='SideNav_AccountSwitcher_Button') switcher(node);
    else {
      const a = node.closest('a[href]') || node.querySelector('a[href]');
      if (a) add(profileKey(a));
    }
  }
  if (!names.size) {
    // Alternate layouts may remove both testing ids, while retaining accessible
    // navigation labels. Do not infer identity from an arbitrary profile link.
    for (const nav of document.querySelectorAll('[role="banner"],header,nav,[role="navigation"]')) {
      if (nav.closest(ignored)) continue;
      for (const el of nav.querySelectorAll('a[href],button[aria-label],[role="button"][aria-label]')) {
        if (el.closest(ignored)) continue;
        const label=clean(el.getAttribute('aria-label'));
        if (el.matches('a[href]')) {
          if ([label,clean(el.title),clean(el.textContent)].some(s=>profileLabel.test(s))) add(profileKey(el));
        } else if (menuLabel.test(label.split(/[，,:：]/)[0].trim())) switcher(el);
      }
    }
  }
  return { user:names.size===1 ? names.values().next().value : '', conflict:names.size>1 };
}
function currentUser() { return loginIdentity().user; }

export { currentUser, loginIdentity };
