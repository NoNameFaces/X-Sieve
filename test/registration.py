"""Registration filtering and panel layout on an offline X fixture."""
from datetime import datetime, timezone
import json
import os
from playwright.sync_api import sync_playwright
from browser import base, url, fixture, page_html, bundle, timeline, user


def run(browser):
    def account(name, date, following=False):
        return user(name, core=dict(screen_name=name, created_at=date), is_blue_verified=False,
                    relationship_perspectives=dict(following=following))

    # Shanghai local time puts the first registration on April 1 at 00:15.
    recent = '2025-03-31T16:15:00Z'
    data = timeline(account('recent', recent), account('older', '2025-03-31T15:59:00Z'),
                    account('friend', recent, True), account('manual', recent),
                    account('Alice', recent), account('veteran', '2020-03-24T10:10:00Z'))

    def serve(route):
        if route.request.url == base + '/home':
            return route.fulfill(content_type='text/html', body=page_html)
        return route.fulfill(content_type='application/json', body=json.dumps(data))

    page = browser.new_page(viewport={'width':1080, 'height':850}, timezone_id='Asia/Shanghai')
    page.set_default_timeout(5000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('**/*', serve)
    page.clock.install(time=datetime(2025, 4, 10, 12, tzinfo=timezone.utc))
    page.add_init_script(fixture.replace('OPTIONS','{blueVRateEnabled:false,cryptoEnabled:false}') + bundle)
    page.goto(base + '/home')

    def el(name):
        return page.locator('#xtf-' + name)

    def hidden():
        return page.eval_on_selector_all('article', 'items=>items.filter(a=>a.style.display==="none").map(a=>a.id)')

    el('panel').wait_for()
    # Simulate host styles that displaced the old text glyph and button.
    reset = page.add_style_tag(content='button{display:flex;justify-content:flex-start;align-items:flex-start;'
                                      'margin-inline-end:9px;text-align:inherit;line-height:44px}')
    for width, theme in [(1080,'dark'), (386,'light'), (350,'dark')]:
        page.set_viewport_size({'width':width, 'height':720})
        page.evaluate("t=>document.body.style.background=t==='light'?'white':'black'", theme)
        page.wait_for_function("t=>document.documentElement.dataset.xtfTheme===t", arg=theme)
        header, btn, icon = page.evaluate("""() => new Promise(done => requestAnimationFrame(() =>
            done(['header','min','min svg'].map(s=>document.querySelector('#xtf-'+s).getBoundingClientRect().toJSON()))))""")
        assert btn['width'] == btn['height'] == 32
        assert abs(header['x'] + header['width'] - btn['x'] - btn['width'] - 16) < 1
        assert abs(header['y'] + header['height']/2 - btn['y'] - btn['height']/2) < 1
        for coord, size in [('x','width'),('y','height')]:
            assert abs(btn[coord] + btn[size]/2 - icon[coord] - icon[size]/2) < .5
        el('min').click()
        assert not el('panel').is_visible()
        el('logo-button').click()
        el('panel').wait_for()
    reset.evaluate('s=>s.remove()')
    print('PASS centered collapse control, day/night, narrow and regular widths, collapse and reopen')

    page.set_viewport_size({'width':1080, 'height':850})
    page.evaluate('path=>testFetch(path)', url)
    page.evaluate("()=>['recent','older','friend','manual','Alice','veteran'].forEach((name,i)=>post(name,i+1))")
    el('registration > summary').click()
    assert el('registration-stat').text_content() == '关闭'
    assert not el('reg-mode').is_visible() and hidden() == []
    el('reg-enabled').check()
    assert el('reg-mode').input_value() == 'thisMonth'
    el('save').click()
    assert hidden() == ['p1']
    assert '注册于 2025-04-01 00:15' in page.locator('.xtf-reasons').text_content()
    assert '本月注册' in page.evaluate('store.xtf_v1_state.filterLogs[0].reasons[0]')
    for mode, count in [('months','2'),('years','3')]:
        el('reg-mode').select_option(mode)
        field = el('reg-' + mode)
        field.fill('0')
        el('save').click()
        assert '正整数' in el('alert').text_content()
        assert page.evaluate('store.xtf_v1_state.settings.registrationMode') != mode
        el('alert').click()
        field.fill(count)
        el('save').click()
        assert hidden() == ['p1','p2']
    el('reg-mode').select_option('before')
    el('save').click()
    assert '有效的注册日期' in el('alert').text_content()
    el('alert').click()
    el('reg-date').fill('2025-03-31')
    el('save').click()
    assert hidden() == ['p6']
    el('reg-mode').select_option('after')
    el('save').click()
    assert hidden() == ['p1']
    el('reg-time').fill('23:58')
    el('save').click()
    assert hidden() == ['p1','p2']
    assert page.evaluate('requests') == []
    for width in [375, 320, 1080]:
        page.set_viewport_size({'width':width,'height':810})
        assert el('reg-custom').evaluate('el=>el.scrollWidth<=el.clientWidth')
        assert el('registration').evaluate('el=>el.scrollWidth<=el.clientWidth')
        assert el('registration-stat').evaluate('el=>el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight')
    print('PASS five modes, local time, validation, allowlist, self, follow, logs, no profile requests')

    el('config > summary').click()
    with page.expect_download() as info:
        el('config-export').click()
    backup = info.value.path().read_bytes()
    saved = json.loads(backup)['settings']
    assert saved['registrationMonths'] == 2 and saved['registrationYears'] == 3
    assert saved['registrationTime'] == '23:58'
    el('reg-enabled').uncheck()
    el('save').click()
    assert hidden() == [] and not el('reg-mode').is_visible()
    page.once('dialog', lambda d: d.accept())
    el('config-file').set_input_files(dict(name='test.json', mimeType='application/json', buffer=backup))
    page.wait_for_function('store.xtf_v1_state.settings.registrationEnabled')
    assert el('reg-enabled').is_checked() and el('reg-mode').input_value() == 'after'
    assert el('reg-time').input_value() == '23:58' and hidden() == ['p1','p2']
    page.locator('.xtf-expand').first.click()
    assert hidden() == ['p2']
    print('PASS exported backup, disabling restores posts, importing restores filter, manual expansion')

    el('reg-mode').select_option('before')
    el('save').click()
    page.evaluate("()=>{post('unknown',7); post('unknown',8)}")
    page.wait_for_function('requests.length === 1')
    assert hidden() == ['p6']
    page.evaluate("complete('unknown',200,'')")
    page.wait_for_function("document.getElementById('p8').style.display==='none'")
    assert hidden() == ['p6','p7','p8']
    assert len(page.evaluate('requests')) == 1
    assert not errors, errors
    print('PASS two posts share one missing registration lookup and are rechecked')
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'), args=['--disable-gpu'])
        run(browser)
        browser.close()
