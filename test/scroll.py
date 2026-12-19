"""Simulate a host page that preloads based on distance to the end of a feed.

This tests the real userscript on a toy feed. Its viewport size, batch sizes,
card heights, scroll distance and trigger are test inputs, not X parameters.
"""
from browser import base, bundle, fixture, page_html, url
import json, os
from playwright.sync_api import sync_playwright


def measure(browser, mode, early):
    page = browser.new_page(viewport={'width': 1080, 'height': 800})
    calls, errors = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def serve(route):
        if route.request.url == base + '/home':
            return route.fulfill(content_type='text/html', body=page_html)
        calls.append(route.request.url)
        if not route.request.url.startswith(base + url + '?batch='):
            return route.abort()
        n = len(calls)
        data = [{'id': 10*n+i, 'body': '互关' if i%2 else 'hello'} for i in range(10)]
        return route.fulfill(json=data)

    page.route('**/*', serve)
    settings = dict(enabled=mode!='off', earlyFilter=early, collapseInsteadOfRemove=mode=='fold',
                    pauseProfiles=True, blueVRateEnabled=False)
    page.add_init_script(fixture.replace('OPTIONS', json.dumps(settings))+'\n'+bundle)
    page.goto(base+'/home')
    page.wait_for_selector('#xtf-panel')
    page.add_style_tag(content="""
        html, body { margin:0; overflow-anchor:none; scroll-behavior:auto; }
        body > a { display:none; }
        main { display:flow-root; width:600px; }
        article { box-sizing:border-box; height:200px; overflow:hidden; }
    """)
    # Only this mock site's load() fetches a batch. Wait longer than the
    # userscript's 120 ms batch interval before measuring a settled list.
    result = page.evaluate("""async path=>{
        const feed = document.querySelector('main');
        const distance = () => feed.getBoundingClientRect().bottom - innerHeight;
        let batches = 0;
        async function load() {
            if (++batches>8) throw Error('unexpected continuous loads');
            const rows = await testFetch(path+'?batch='+batches);
            for(const row of rows) post('author'+row.id,row.id,row.body);
            await new Promise(done=>setTimeout(done,220));
        }
        await load();
        const height=feed.offsetHeight;
        const filtered=feed.querySelectorAll('article[style*="display: none"]').length;
        const thresholds=[];
        for(let y=0;y<=2400;y+=100){
            window.scrollTo(0,y);
            await new Promise(done=>requestAnimationFrame(done));
            if(scrollY!==y) throw Error('scroll target inaccessible '+y+'/'+scrollY);
            while(distance()<=300){
                thresholds.push(scrollY);
                await load();
            }
        }
        return {height, filtered, thresholds, batches, profiles: requests.length};
    }""", url)
    assert not errors, errors
    assert result['profiles'] == 0, result
    assert result['filtered'] == (0 if mode=='off' else 5), result
    assert calls == [base+url+'?batch='+str(i+1) for i in range(result['batches'])], calls
    if mode!='off':
        page.click('#xtf-resources>summary')
        assert int(page.inner_text('#xtf-m-homeResponses')) == len(calls)
    print(mode, 'early='+str(early), result)
    page.close()
    return result


def run(browser):
    baseline = measure(browser, 'off', False)
    fold = measure(browser, 'fold', True)
    hide = measure(browser, 'hide', True)
    assert fold == measure(browser, 'fold', False)
    assert hide == measure(browser, 'hide', False)
    assert baseline['height'] > fold['height'] > hide['height']
    assert baseline['batches'] < fold['batches'] < hide['batches']
    print('PASS same scroll, settled layout: denser feed can need more batches')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'), args=['--disable-gpu'])
        try:
            run(browser)
        finally:
            browser.close()
