// Account creation only. The metadata layer normalizes author timestamps to ISO.
const registrationDefaults = {
  registrationEnabled: false, registrationMode: 'thisMonth',
  registrationMonths: 1, registrationYears: 1, registrationDate: '', registrationTime: ''
};
const registrationModes = {
  thisMonth: '本月注册', months: '近 N 个月注册', years: '近 N 年注册',
  before: '自定义时间之前', after: '自定义时间之后'
};
const pad = n => String(n).padStart(2, '0');
function localDate(d) {
  return String(d.getFullYear()).padStart(4, '0') + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate());
}
function localTime(d) {
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function validRegistration(opts) {
  const {registrationEnabled: enabled, registrationMode: mode, registrationDate: date, registrationTime: time} = opts;
  if (typeof enabled !== 'boolean' || typeof mode !== 'string' || !Object.hasOwn(registrationModes, mode)) return false;
  if (![opts.registrationMonths, opts.registrationYears].every(n => Number.isSafeInteger(n) && n > 0)) return false;
  if (typeof time !== 'string' || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) return false;
  if (date === '') return !enabled || (mode !== 'before' && mode !== 'after');
  if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) || date.startsWith('0000')) return false;
  // Parse as local time. A bare YYYY-MM-DD would be parsed as UTC.
  const d = new Date(date + 'T' + (time || '00:00'));
  return localDate(d) === date && (!time || localTime(d) === time);
}
function registrationLabel(opts) {
  if (!opts.registrationEnabled) return '关闭';
  switch (opts.registrationMode) {
    case 'months': return '近 ' + opts.registrationMonths + ' 个月';
    case 'years': return '近 ' + opts.registrationYears + ' 年';
    case 'before': case 'after':
      return opts.registrationDate + (opts.registrationTime ? ' ' + opts.registrationTime : '') +
        (opts.registrationMode === 'before' ? ' 之前' : ' 之后');
    default: return registrationModes.thisMonth;
  }
}

// Count back in calendar months, clamping Mar 31 to Feb 28/29, not Mar 2/3.
function monthsAgo(now, count) {
  const start = new Date(now);
  if (count > start.getFullYear() * 12) return -Infinity;
  const month = start.getMonth() - count;
  const last = new Date(start.getFullYear(), month+1, 0).getDate();
  start.setMonth(month, Math.min(start.getDate(), last));
  return start.getTime();
}
function checkRegistration(opts, createdAt, reasons, now) {
  if (!opts.registrationEnabled || !createdAt) return;
  const stamp = Date.parse(createdAt);
  if (!Number.isFinite(stamp) || stamp > now) return;
  const created = new Date(stamp);
  const {registrationMode: mode, registrationDate: date, registrationTime: time} = opts;
  let match = false;
  if (mode === 'thisMonth') {
    const today = new Date(now);
    match = created.getFullYear() === today.getFullYear() && created.getMonth() === today.getMonth();
  } else if (mode === 'months' || mode === 'years') {
    match = stamp >= monthsAgo(now, mode === 'months' ? opts.registrationMonths : opts.registrationYears * 12);
  } else if ((mode === 'before' || mode === 'after') && date) {
    // No time means compare calendar dates, excluding the whole selected day.
    const value = time ? stamp : localDate(created);
    const cutoff = time ? Date.parse(date + 'T' + time) : date;
    match = mode === 'before' ? value < cutoff : value > cutoff;
  }
  if (match) {
    const seconds = (mode === 'before' || mode === 'after') && time ? ':' + pad(created.getSeconds()) : '';
    reasons.push('注册于 ' + localDate(created) + ' ' + localTime(created) + seconds + '（' + registrationLabel(opts) + '）');
  }
}

export { registrationDefaults, registrationModes, validRegistration, registrationLabel, checkRegistration };
