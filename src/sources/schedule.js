// The sources have independent schedules. Only a nonempty, deduplicated
// batch is a sample. A saved page replaces this run's provisional sample.
const boards = {
  xbangdan: { name:'X榜单', enabled:'xbangdanListEnabled', limit:'xbangdanTopN',
    stamp:'lastXbangdanUpdate', result:'lastXbangdanResult', metric:'replyRequests' },
  xbluev: { name:'xbluev', enabled:'cumulativeListEnabled', limit:'topN',
    stamp:'lastSuccessfulUpdate', result:'lastUpdateResult', metric:'boardRequests' }
};
const hour = 3600000;
const maxHours = 168;
const baseHours = n => Number.isInteger(n) && n >= 1 && n <= maxHours ? n : 12;
const maxStep = base => Math.ceil(Math.log2(maxHours / baseHours(base)));
const pageJitter = (random = Math.random) => Math.floor(random() * 10001);

function intervalHours(base, stats) {
  return Math.min(maxHours, baseHours(base) * 2 ** (stats?.step || 0));
}
function nextStats(previous, count, added, limit, base) {
  if (!Number.isInteger(count) || count < 1 || count > limit ||
      !Number.isInteger(added) || added < 0 || added > count) throw Error('无效的榜单统计');
  const runs = (previous?.runs || 0) + 1;
  let step = Math.min(previous?.step || 0, maxStep(base));
  if (runs > 1 && added / count < 0.05) step++;
  else if (added / count >= 0.10) step--;
  step = Math.max(0, Math.min(step, maxStep(base), runs - 1));
  return { runs, step, count, added, limit };
}
function schedule(state, source) {
  const hours = intervalHours(state.settings.updateHours, state.boardStats?.[source]);
  const last = state[boards[source].stamp] || 0;
  const hold = state.boardHold?.[source] || 0;
  return { hours, hold, next:Math.max(last ? last + hours * hour : 0, hold) };
}
// Only copy known numerical fields from a backup. Cooldowns stay local.
function readBoardStats(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('榜单统计格式无效');
  const result = {};
  for (const name of Object.keys(boards)) {
    if (!Object.hasOwn(input,name)) continue;
    const { runs, step, count, added, limit } = input[name] || {};
    if (![runs,step,count,added,limit].every(Number.isSafeInteger) ||
        runs < 1 || step < 0 || step > Math.min(runs - 1, maxStep(1)) ||
        count < 1 || count > limit || limit > 5000 || added < 0 || added > count) {
      throw Error('榜单统计格式无效');
    }
    result[name] = { runs, step, count, added, limit };
  }
  return result;
}

export { boards, pageJitter, intervalHours, nextStats, schedule, readBoardStats };
