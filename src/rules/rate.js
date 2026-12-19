function withinScope(mode,blue,han) {
  return mode==='all' || (blue && (mode==='blue' || (mode==='zhBlue' && han)));
}
function checkRate(opts, p, reasons, now) {
  if(opts.blueVRateEnabled && p.createdAt && p.statusesCount!=null){
    const days=Math.max(1,(now-Date.parse(p.createdAt))/86400000);
    const rate=p.statusesCount/days;
    if(rate>opts.blueVRateLimit) reasons.push('日均发帖 '+rate.toFixed(1)+' > '+opts.blueVRateLimit);
  }
}

export { withinScope, checkRate };
