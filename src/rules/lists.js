function checkLists(opts, account, reasons) {
  if(opts.manualEnabled && account?.manual) reasons.push('手动导入名单');
  if (opts.cumulativeListEnabled && account?.xbluev) reasons.push('xbluev 累计名单');
  if (opts.xbangdanListEnabled && account?.xbangdan) reasons.push('X榜单昨日评论累计名单');
}

export { checkLists };
