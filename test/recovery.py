"""Offline installed-script regression tests for failed refreshes and timeline recovery."""
import os
import json
from playwright.sync_api import sync_playwright
from browser import base, fixture, page_html, bundle, timeline, user, url

# Simulate same-origin tabs sharing one userscript store. No real network traffic.
shared = fixture.replace('OPTIONS', '{pauseProfiles:true,blueVRateEnabled:false}') + r"""
Math.random=()=>0;
window.previous = store.xtf_v1_state;
previous.lastXbangdanUpdate = Date.now()-13*3600000;
previous.accounts.rank = {username:'rank',xbangdan:{username:'rank'}};
previous.filterLogs = [{time:Date.now()-21*3600000,username:'yesterday',reasons:['old'],tweetId:'1'}];
if (location.search.includes('corrupt')) previous.filterLogs.unshift(null,{time:1,username:'bad',reasons:{}});
if (!localStorage.getItem('xtf_v1_state')) localStorage.setItem('xtf_v1_state',JSON.stringify(previous));
window.GM_getValue=(k,v)=>JSON.parse(localStorage.getItem(k)??'null')??structuredClone(v);
window.GM_setValue=(k,v)=>localStorage.setItem(k,JSON.stringify(v));
window.ids=()=>GM_getValue('xtf_filter_logs_v1',[]).map(x=>x.tweetId);
window.hidden=id=>document.getElementById('p'+id).style.display==='none';
if (location.search.includes('panel')) {
  const create=document.createElement.bind(document);
  document.createElement=(tag,...args)=>{
    if(tag==='section') throw Error('panel fixture');
    return create(tag,...args);
  };
}
if (location.search.includes('storage')) {
  const write=GM_setValue;
  window.GM_setValue=(k,v)=>{
    if(k==='xtf_filter_logs_v1') throw Error('storage fixture');
    write(k,v);
  };
}
"""

def run(browser):
    errors=[]
    def context():
        ctx=browser.new_context()
        ctx.route('**/*',lambda r:r.fulfill(content_type='text/html',body=page_html))
        ctx.add_init_script(shared+';\n'+bundle)
        ctx.set_default_timeout(6000)
        return ctx

    def launch(ctx, query=''):
        p=ctx.new_page()
        p.on('pageerror',lambda e:errors.append(str(e)))
        p.goto(base+'/home?'+query)
        if query!='panel':
            p.wait_for_selector('#xtf-panel')
        return p

    for fail in ['ontimeout()', 'onload({status:403})', 'onload({status:429})', 'onerror()',
                 'onload({status:200,response:"<html>Just a moment...</html>"})']:
        ctx=context()
        p=launch(ctx,'corrupt')
        p.wait_for_function('jobs.length===1')
        assert p.evaluate('requests')==['https://xbangdan.com/accounts/data.json']
        p.evaluate("post('rank',11);post('blocked',12);post('foo',13,'互关');post('manual',14,'互关');post('fine',15)")
        p.wait_for_function('ids().length===4')
        assert p.evaluate('[11,12,13,14,15].map(hidden)')==[True,True,True,False,False]
        p.evaluate("jobs.shift()."+fail)
        p.wait_for_function("GM_getValue('xtf_v1_state').lastXbangdanResult?.includes('失败')")
        p.evaluate("post('rank',16);post('after',17,'互关');post('blocked',18)")
        p.wait_for_function('ids().length===7')
        assert p.evaluate('[16,17,18].every(hidden)')
        assert p.evaluate('ids()')==['18','17','16','13','12','11','1']
        assert p.evaluate("GM_getValue('xtf_v1_state').lastXbangdanUpdate===previous.lastXbangdanUpdate")
        assert p.evaluate("!('filterLogs' in GM_getValue('xtf_v1_state'))")
        p.evaluate("document.querySelector('#xtf-resources').open=true")
        p.wait_for_function("document.querySelector('#xtf-m-posts').textContent==='8'")
        assert p.text_content('#xtf-m-matches')=='6 / 0'
        assert len(p.evaluate('requests'))==1
        ctx.close()
    print('PASS pending, timeout, 403, 429, offline, challenge, malformed history, old lists and live counters')

    ctx=context()
    old=launch(ctx)
    old.wait_for_function('jobs.length===1')
    current=launch(ctx)
    current.evaluate("post('rank',21);post('foo',22,'互关');post('blocked',23)")
    current.wait_for_function('ids().length===4')
    current.evaluate("document.querySelector('#xtf-manual').click();document.querySelector('#xtf-save').click()")
    old.evaluate('jobs.shift().ontimeout()')
    old.wait_for_function("GM_getValue('xtf_v1_state').lastXbangdanResult?.includes('失败')")
    assert not old.evaluate("GM_getValue('xtf_v1_state').settings.manualEnabled")
    assert old.evaluate('ids()')==['23','22','21','1']
    old.evaluate("document.querySelector('#xtf-history').open=true")
    old.wait_for_function("document.querySelector('#xtf-log-count').textContent==='4 条'")
    old.evaluate("post('rank',21);post('rank',24)")
    current.evaluate("post('rank',25)")
    current.wait_for_function('ids().length===6')
    assert sorted(current.evaluate('ids()'))==['1','21','22','23','24','25']
    current.on('dialog',lambda d:d.accept())
    current.evaluate("document.querySelector('#xtf-clear-logs').click()")
    old.wait_for_function('!ids().length')
    old.evaluate("post('rank',26)")
    old.wait_for_function("ids().length===1")
    assert old.evaluate('ids()')==['26']
    ctx.close()
    print('PASS stale failed refresh cannot rewind logs/settings, two writers merge and clear stays cleared')

    ctx=context()
    p=launch(ctx)
    p.evaluate("""()=>{
        post('rank',31);
        document.querySelector('#p31 [data-testid="User-Name"] a').remove();
        post('blocked',32);
        document.querySelector('#p32').removeAttribute('data-testid');
        document.querySelector('#p32 [data-testid="User-Name"]').removeAttribute('data-testid');
        document.querySelector('main').insertAdjacentHTML('beforeend',`
          <div id="p33" role="article"><a href="/person/status/33"><time></time></a>
           <div data-testid="tweetText">互关</div></div>
          <article id="p34"><div role="link"><a href="/rank/status/34"><time></time></a>
            <div data-testid="tweetText">互关</div></div></article>
          <article id="p35" data-testid="tweet"><a href="https://other.invalid/rank/status/35"><time></time></a></article>
          <div id="p36" data-testid="tweet"><div data-testid="Tweet-User-Avatar"><a href="/rank"></a></div></div>
          <article id="p37" data-testid="tweet"><div data-testid="tweetText"><a href="/rank/status/37"><time></time></a></div></article>
        `);
        document.querySelector('#xtf-resources').open=true;
    }""")
    p.wait_for_function("ids().length===5")
    assert p.evaluate('[31,32,33,34,35,36,37].map(hidden)')==[True,True,True,False,False,True,False]
    p.wait_for_function("document.querySelector('#xtf-m-visible').textContent==='4 / 7'")
    assert '—' not in p.text_content('#xtf-m-scan')
    p.evaluate("""()=>{
        document.querySelector('main').replaceWith(document.createElement('main'));
        post('fine',38);
    }""")
    p.wait_for_function("document.querySelector('#xtf-m-posts').textContent==='5'")
    assert not p.evaluate('hidden(38)')
    p.evaluate("""document.querySelector('#p38 [data-testid="tweetText"]').textContent='互关'""")
    p.wait_for_function("hidden(38)")
    assert p.evaluate('requests')==['https://xbangdan.com/accounts/data.json']
    ctx.close()
    print('PASS alternate cards, status/author fallback, quote and foreign-link isolation, timeline replacement')

    # The network reader and the DOM counters measure different things.
    ctx=context()
    payload=timeline(*(user('person'+str(i)) for i in range(47)))
    ctx.route('**/HomeTimeline',lambda route:route.fulfill(content_type='application/json',body=json.dumps(payload)))
    p=launch(ctx)
    p.wait_for_function('jobs.length===1')
    p.evaluate("jobs.shift().ontimeout()")
    p.evaluate("path=>testFetch(path)",url)
    p.evaluate("document.querySelector('#xtf-resources').open=true")
    p.wait_for_function("document.querySelector('#xtf-m-responses').textContent==='1 / 47'")
    assert p.text_content('#xtf-m-posts')=='0' and p.evaluate('ids()')==['1']
    p.evaluate("""()=>{
        document.querySelector('main').insertAdjacentHTML('beforeend',`
          <div id="p51" data-testid="cellInnerDiv"><a href="/rank/status/51"><time></time></a></div>
          <article id="p52"><a href="/person1/status/52"><time></time></a><div lang="zh" dir="auto">互关</div></article>
          <div id="p53" data-testid="cellInnerDiv"><a href="/rank/status/53"><time></time></a>
            <a href="/person2/status/54"><time></time></a></div>
          <div id="p55" data-testid="cellInnerDiv"><article id="p56"><a href="/person3/status/56"><time></time></a>
            <div role="link"><div lang="zh" dir="auto">互关</div></div></article></div>
        `);
        post('manual',57,'互关');
        post('yesterday',1,'互关');
    }""")
    p.wait_for_function("document.querySelector('#xtf-m-posts').textContent==='5'")
    assert p.text_content('#xtf-m-matches')=='3 / 0'
    assert p.evaluate('[51,52,53,55,56,57,1].map(hidden)')==[True,True,False,False,False,False,True]
    assert p.evaluate("ids()")==['52','51','1']
    assert p.evaluate("GM_getValue('xtf_filter_logs_v1')[2].time===previous.filterLogs[0].time")
    ctx.close()
    print('PASS 1 / 47 alone never causes a hit, fallback cards, whitelist and repeated post keep first log time')

    for problem in ['panel','storage']:
        ctx=context()
        p=launch(ctx,problem)
        p.wait_for_function('jobs.length===1')
        p.evaluate("post('rank',41);post('foo',42,'互关')")
        p.wait_for_function('hidden(41)&&hidden(42)')
        p.evaluate("jobs.shift().ontimeout()")
        p.wait_for_function("GM_getValue('xtf_v1_state').lastXbangdanResult?.includes('失败')")
        p.evaluate("post('blocked',43)")
        p.wait_for_function('hidden(43)')
        ctx.close()
    print('PASS panel or history failure never prevents first or later local matches')
    assert not errors,errors

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--disable-gpu'])
        try:
            run(browser)
        finally:
            browser.close()
