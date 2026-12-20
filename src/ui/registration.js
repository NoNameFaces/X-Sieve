import { $ } from "../core/util.js";
import { note } from "./base.js";
import { registrationModes, validRegistration } from "../rules/registration.js";

function registrationMarkup(toggle) {
  const options = Object.entries(registrationModes).map(([value,label]) =>
    '<option value="' + value + '">' + label + '</option>').join('');
  return toggle('reg-enabled','启用注册时间过滤') + `
    <div id="xtf-reg-options" hidden>
      <label for="xtf-reg-mode">要屏蔽的注册时间范围</label>
      <select id="xtf-reg-mode">${options}</select>
      <label class="xtf-line" hidden><span>最近几个月</span>
        <input id="xtf-reg-months" type="number" min="1" step="1" required></label>
      <label class="xtf-line" hidden><span>最近几年</span>
        <input id="xtf-reg-years" type="number" min="1" step="1" required></label>
      <div id="xtf-reg-custom" hidden>
        <label>日期<input id="xtf-reg-date" type="date" required></label>
        <label>时间（可选）<input id="xtf-reg-time" type="time" step="60"></label>
      </div>
      <small id="xtf-reg-hint"></small>
      <small>适用于蓝V和普通账号，白名单优先。注册时间缺失时按高级设置的限额补查，查不到就跳过此规则。</small>
    </div>`;
}

function syncRegistration() {
  const enabled = $('reg-enabled').checked;
  const mode = $('reg-mode').value;
  const custom = mode === 'before' || mode === 'after';
  $('reg-options').hidden = !enabled;
  $('reg-mode').disabled = !enabled;
  for (const unit of ['months','years']) {
    const field = $('reg-'+unit);
    field.disabled = field.parentElement.hidden = !enabled || mode !== unit;
  }
  $('reg-custom').hidden = $('reg-date').disabled = $('reg-time').disabled = !enabled || !custom;
  $('reg-hint').textContent = custom
    ? '按本地时间比较。只填日期时不含当天，填写时间后不含指定时刻。'
    : mode === 'thisMonth' ? '从本地时间本月 1 日零点算到现在。'
    : '从现在往前推算，包含起点。遇到没有对应日期的月份，按当月最后一天算。';
}
function fillRegistration(opts) {
  $('reg-enabled').checked = opts.registrationEnabled;
  $('reg-mode').value = opts.registrationMode;
  $('reg-months').value = opts.registrationMonths;
  $('reg-years').value = opts.registrationYears;
  $('reg-date').value = opts.registrationDate;
  $('reg-time').value = opts.registrationTime;
}
function readRegistration(previous) {
  function invalid(field, message) {
    $('registration').open = true;
    field.focus();
    note(message);
    throw Error(message);
  }
  function count(unit, fallback) {
    const field = $('reg-'+unit);
    if (Number.isSafeInteger(field.valueAsNumber) && field.valueAsNumber > 0) return field.valueAsNumber;
    if (!field.disabled) invalid(field, (unit === 'months' ? '月数' : '年数') + '请填写正整数');
    field.value = fallback;
    return fallback;
  }
  const date = $('reg-date'), time = $('reg-time');
  if (!date.disabled && !date.validity.valid) invalid(date, '请选择有效的注册日期');
  if (!time.disabled && !time.validity.valid) invalid(time, '请填写完整的时和分，或清空时间');
  const values = {
    registrationEnabled: $('reg-enabled').checked, registrationMode: $('reg-mode').value,
    registrationMonths: count('months', previous.registrationMonths),
    registrationYears: count('years', previous.registrationYears),
    registrationDate: date.value, registrationTime: time.value
  };
  if (!validRegistration(values)) {
    if (!date.disabled) invalid(date, '请选择有效的本地日期和时间');
    values.registrationDate = date.value = previous.registrationDate;
    values.registrationTime = time.value = previous.registrationTime;
  }
  return values;
}

export { registrationMarkup, syncRegistration, fillRegistration, readRegistration };
