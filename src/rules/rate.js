function withinScope(mode,blue,han) {
  return mode==='all' || (blue && (mode==='blue' || (mode==='zhBlue' && han)));
}
function dailyRate(p,now=Date.now()) {
  if (!p.createdAt || p.statusesCount == null) return;
  const age = (now-Date.parse(p.createdAt))/86400000;
  if (Number.isFinite(age) && age>=0) return p.statusesCount/Math.max(1,age);
}
function checkRate(opts, p, reasons, now) {
  if (!opts.blueVRateEnabled) return;
  const rate=dailyRate(p,now);
  if (rate>opts.blueVRateLimit) {
    const label=rate.toFixed(2);
    reasons.push(+label>opts.blueVRateLimit ? '日均发帖 '+label+' > '+opts.blueVRateLimit :
      '日均发帖略高于 '+opts.blueVRateLimit);
  }
}

export { withinScope, dailyRate, checkRate };
