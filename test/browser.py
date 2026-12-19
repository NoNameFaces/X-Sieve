"""Offline browser integration. All traffic goes to fixtures; never log in to X."""
from pathlib import Path
import json, os
from playwright.sync_api import sync_playwright

bundle = (Path(__file__).resolve().parents[1] / 'x-timeline-filter.user.js').read_text()
base = 'https://x.com'
url = '/i/api/graphql/fixture/HomeTimeline'
page_html = '''<!doctype html><meta charset="utf-8"><body style="background:black;color:white">
<a data-testid="AppTabBar_Profile_Link" href="/Alice">Profile</a><main></main></body>'''
fixture = r"""
(()=>{
  const saved = {
    settings:{ blueVRateEnabled:true, rateScope:'all', ...OPTIONS },
    cryptoTerms:['btc'], followBaitTerms:['互关'], whitelist:['manual'], rank041:true,
    accounts:{ blocked:{username:'blocked',xbluev:{username:'blocked'}} },
    lastSuccessfulUpdate:Date.now(),lastXbangdanUpdate:Date.now()
  };
  const data = {'xtf_v1_state':saved,xtf_following_08_alice:{owner:'alice',time:Date.now(),rows:['snapshot']}};
  window.store=data;
  window.GM_getValue=(k,v)=>structuredClone(data[k]??v);
  window.GM_setValue=(k,v)=>{data[k]=structuredClone(v)};
  window.GM_addStyle=css=>{const x=document.createElement('style');x.textContent=css;document.head.append(x)};
  window.GM_openInTab=()=>{throw Error('unplanned tab')};
  window.requests=[];
  window.jobs=[];
  window.GM_xmlhttpRequest=opts=>{
    requests.push(opts.url);
    jobs.push(opts);
  };
  window.complete=(name,code=200,bio='btc',count=1)=>{
    const job=jobs.shift();
    const u={legacy:{screen_name:name,description:bio,created_at:'2020-01-01',statuses_count:count}};
    const wrong={legacy:{screen_name:'unrelated',description:'btc',created_at:'2020-01-01',statuses_count:9999999}};
    job.onload({status:code,response:'<script type="application/json">'+JSON.stringify({rows:[wrong,u]})+'</script>'});
  };
  window.post=(name,id,body='hello')=>{
    const a=document.createElement('article');
    a.id='p'+id;a.dataset.testid='tweet';
    a.innerHTML='<div data-testid="User-Name"><a href="/'+name+'">Name @'+name+'</a><a href="/'+name+'/status/'+id+'"><time datetime="2026-01-01">now</time></a><svg data-testid="icon-verified"></svg></div><div data-testid="tweetText">'+body+'</div>';
    document.querySelector('main').append(a);
  };
  window.testFetch=async path=>(await fetch(path)).json();
  window.testXHR=(path,kind='json')=>new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest();
    xhr.open('GET',path);xhr.responseType=kind;
    xhr.onload=()=>resolve(kind==='json'?xhr.response:JSON.parse(xhr.responseText));
    xhr.onerror=reject;
    xhr.send();
  });
  window.unsafeWindow=window;
})();
"""

def user(name, **updates):
    data = dict(core={'screen_name':name,'created_at':'2020-01-01'},
                profile_bio={'description':''},tweet_counts={'tweets':1},
                relationship_perspectives={'following':False},is_blue_verified=True)
    data.update(updates)
    return data

def timeline(*users):
    return {'data':{'home':{'instructions':[{'entries':[
        {'content':{'tweet_results':{'result':{'core':{'user_results':{'result':u}}}}}}
        for u in users]}]}}}

def run(browser):
    errors=[]
    payload={}
    delayed=[]
    def serve(route):
        path=route.request.url
        if path==base+'/home':
            return route.fulfill(content_type='text/html',body=page_html)
        if path.endswith('?delay'):
            return delayed.append(route)
        return route.fulfill(content_type='application/json',body=json.dumps(payload))

    def setup(frozen=False,clock=False,**settings):
        page=browser.new_page(viewport={'width':1080,'height':860})
        page.set_default_timeout(4500)
        if clock: page.clock.install()
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.route('**/*',serve)
        pre=fixture.replace('OPTIONS',json.dumps(settings))
        if frozen:
            pre += "Object.freeze(XMLHttpRequest.prototype);Object.defineProperty(window,'fetch',{value:fetch,writable:false});"
        page.add_init_script(pre+'\n'+bundle)
        page.goto(base+'/home')
        page.wait_for_selector('#xtf-panel')
        return page

    def deliver(page,data,method='testFetch',path=url,kind='json'):
        nonlocal payload
        payload=data
        # The caller must still get the complete, unmodified native response.
        assert page.evaluate('([m,path,k])=>window[m](path,k)',[method,path,kind])==data
        page.wait_for_timeout(80)

    def status(page):
        return page.evaluate('Array.from(document.querySelectorAll("article"), x=>x.style.display==="none")')

    def requests(page):
        return page.evaluate('requests')

    # Inspect the script at the next animation frame; no measured X view
    # counts or outbound telemetry are involved.
    page=setup(pauseProfiles=True)
    page.click('#xtf-advanced>summary')
    assert page.locator('#xtf-advanced #xtf-early').count()==1
    assert page.is_checked('#xtf-early')
    assert '提前过滤会减少帖子浏览曝光' in page.inner_text('#xtf-early-hint')
    if os.getenv('XTF_EARLY_SCREENSHOT'):
        page.locator('#xtf-early').evaluate("e=>e.scrollIntoView({block:'center'})")
        page.locator('#xtf-panel').screenshot(path=os.environ['XTF_EARLY_SCREENSHOT'])
    def frame(page, code):
        return page.evaluate("""()=>new Promise(resolve=>{
          """+code+"""
          requestAnimationFrame(()=>resolve(Array.from(document.querySelectorAll('article'),
            e=>getComputedStyle(e).display==='none')));
        })""")
    result=frame(page,"post('blocked',100);post('good',101);post('manual',102,'互关');post('foo',103,'互关');")
    assert result==[True,False,False,True],result
    assert page.locator('.xtf-placeholder').count()==2
    traffic=[]
    page.on('request',lambda req:traffic.append(req.url))
    assert page.locator('.xtf-expand').last.evaluate("""button=>{
      const original = document.querySelector('#p103');
      let scans = 0;
      const query = document.querySelectorAll;
      document.querySelectorAll = function(selector){
        if(selector.includes('article')) scans++;
        return query.call(this,selector);
      };
      try { button.click() } finally { delete document.querySelectorAll }
      return scans===0 && original===document.querySelector('#p103') &&
        original.style.display!=='none' && !button.isConnected;
    }""")
    assert frame(page,"document.getElementById('p103').append('like');")[-1] is False
    assert not traffic and not requests(page)
    assert page.locator('.xtf-placeholder').count()==1
    page.click('#xtf-early')
    page.click('#xtf-save')
    assert not page.evaluate('store.xtf_v1_state.settings.earlyFilter')
    assert not frame(page,"post('visible',104,'互关');")[-1]
    page.wait_for_timeout(240)
    assert status(page)[-1]
    page.click('#xtf-reset-advanced')
    assert page.is_checked('#xtf-early')
    page.click('#xtf-pause')
    page.click('#xtf-advanced>summary')
    page.click('#xtf-display>summary')
    page.click('[name="xtf-display"][value="hide"]')
    page.click('#xtf-save')
    assert frame(page,"post('quick',105,'互关');")[-1]
    assert page.locator('.xtf-placeholder').count()==0
    page.click('#xtf-reveal-all')
    assert not any(status(page))
    assert not traffic and not requests(page)
    page.click('#xtf-refilter')
    assert status(page)[-1]
    page.click('#xtf-enabled')
    page.click('#xtf-save')
    assert not any(frame(page,"post('blocked',106);"))
    assert not requests(page)
    page.close()
    print('PASS default next-frame fold, opt-out returns to batching, immediate hide, reveal and master switch')

    page=setup()
    traffic=[]
    page.on('request',lambda req:traffic.append(req.url))
    assert frame(page,"post('blocked',110);post('blocked',111);")==[True,True]
    page.evaluate("document.querySelector('#p110').remove()")
    page.wait_for_function("document.querySelectorAll('.xtf-placeholder').length===1")
    page.click('.xtf-expand')
    assert not frame(page,"document.querySelector('#p111').remove();post('blocked',111);")[0]
    page.wait_for_timeout(350)
    assert not traffic and not requests(page)
    assert page.locator('.xtf-placeholder').count()==0
    page.close()
    print('PASS placeholder cleanup, expanded post remount and no traffic with profile lookup enabled')

    page=setup(pauseProfiles=True)
    page.evaluate("""()=>{
        const a=document.createElement('a');
        a.href='/underlying';
        a.style.cssText='position:fixed;inset:0;display:block';
        document.body.append(a);
    }""")
    button=page.locator('#xtf-logo-button')
    for x,y,edge,want in [(25,435,'x',10),(530,820,'y',790),(1040,415,'x',1010)]:
        b=button.bounding_box()
        page.mouse.move(b['x']+b['width']/2,b['y']+b['height']/2)
        page.mouse.down()
        page.mouse.move(x,y,steps=6)
        page.mouse.up()
        assert button.bounding_box()[edge]==want,button.bounding_box()
    assert page.url==base+'/home' and page.is_visible('#xtf-panel')
    button.click()
    assert page.is_hidden('#xtf-panel')
    button.click()
    assert page.is_visible('#xtf-panel')
    page.close()
    print('PASS docking over links without native drags, normal clicks preserved')

    page=setup()
    def entry(name,id,text,**updates):
        return {'__typename':'Tweet','rest_id':str(id),'legacy':{'full_text':text},
                'core':{'user_results':{'result':user(name,**updates)}}}
    response={'data':{'timeline':[
        entry('partial',201,'互关'), entry('prefetched',202,'互关'),
        entry('followed',203,'互关',relationship_perspectives={'following':True}),
        entry('normal',204,'hello',tweet_counts={'tweets':900000}),
        entry('late',205,'hello')
    ]}}
    deliver(page,response)
    assert not requests(page)
    assert not page.evaluate('store.xtf_v1_state.filterLogs?.length')
    result=frame(page,"""post('partial',201,'');post('followed',203,'互关');post('normal',204);
        document.querySelector('#p201 time').parentNode.setAttribute('role','link');
        post('late',205);post('notprefetched',202,'');
        document.querySelector('#p202').insertAdjacentHTML('beforeend',
          '<div role="link"><div data-testid="tweetText">互关</div></div>');
        """)
    assert result==[True,False,True,False,False],result
    assert frame(page,"document.querySelector('#p205 [data-testid=tweetText]').textContent='互关'")[3]
    assert not frame(page,"document.querySelector('#p201 [data-testid=tweetText]').textContent='updated'")[0]
    assert not requests(page)
    assert 'prefetched' not in page.evaluate('store.xtf_v1_state.filterLogs.map(x=>x.username)')
    page.close()
    print('PASS API plan before body, profile cache, delayed text, live follow, quote and ID checks, no prefetch I/O')

    page=setup(reuseTimeline=False,blueVRateEnabled=False)
    assert frame(page,"post('local',401,'互关');")==[True]
    assert not frame(page,"post('pending',402);")[-1]
    assert frame(page,"document.querySelector('#p402 [data-testid=tweetText]').textContent='互关'")[-1]
    page.wait_for_timeout(350)
    assert not requests(page)
    page.click('#xtf-resources>summary')
    assert page.inner_text('#xtf-m-early')=='2'
    assert page.inner_text('#xtf-m-homeResponses')=='—'
    page.close()
    print('PASS DOM-only immediate filtering; a partially rendered profile never starts an extra request')

    authors=[user('u'+str(i),tweet_counts={'tweets':900000 if i%2 else 0}) for i in range(10)]
    page=setup()
    deliver(page,timeline(*authors))
    page.evaluate("for(let i=0;i<10;i++)post('u'+i,i)")
    page.wait_for_timeout(550)
    assert requests(page)==[] and status(page)==[False,True]*5
    page.click('#xtf-resources>summary')
    assert page.inner_text('#xtf-m-posts')=='10'
    assert page.inner_text('#xtf-m-viaApi')=='10'
    assert page.inner_text('#xtf-m-requests')=='0'
    assert page.inner_text('#xtf-m-homeResponses')=='1'
    assert '100.0%' in page.inner_text('#xtf-m-ready')
    assert not page.evaluate("JSON.stringify(store.xtf_v1_state.profileCache).includes('u1')")
    if os.getenv('XTF_SCREENSHOT'):
        page.locator('#xtf-resources').scroll_into_view_if_needed()
        page.locator('#xtf-panel').screenshot(path=os.environ['XTF_SCREENSHOT'])
    page.wait_for_timeout(2550)
    assert page.inner_text('#xtf-m-posts')=='10' and not requests(page)
    page.click('#xtf-reset-metrics')
    assert page.inner_text('#xtf-m-posts')=='0'
    assert page.inner_text('#xtf-m-homeResponses')=='0'
    page.close()
    print('PASS native fetch, rate, 10 distinct authors with complete metadata -> 0 profile requests, metrics & reset')

    # Same 10 authors in one tab. Advance the browser clock across each
    # 36 second interval. The production code and rate budget remain intact.
    page=setup(reuseTimeline=False,clock=True)
    deliver(page,timeline(*authors))
    page.evaluate("for(let i=0;i<10;i++)post('u'+i,i)")
    for i in range(10):
        if i: page.clock.fast_forward(36100)
        page.wait_for_function(f"requests.length==={i+1}")
        page.evaluate("i=>complete('u'+i,200,'',i%2?900000:0)",i)
        page.wait_for_timeout(100)
    assert len(requests(page))==10 and status(page)==[False,True]*5,status(page)
    page.close()
    print('PASS same 10 decisions with reuse off -> 10 requests, advancing clock between calls')

    page=setup(pauseProfiles=True)
    deliver(page,timeline(user('blocked',relationship_perspectives={'following':True}),
                         user('manual'),user('snapshot'),
                         {'legacy':{'screen_name':'old','description':'btc','following':False}}),'testXHR')
    page.evaluate("post('blocked',1);post('manual',2,'互关');post('snapshot',3,'互关');post('old',4)")
    page.wait_for_timeout(300)
    assert status(page)==[False,False,True,True],status(page)
    deliver(page,{'screen_name':'blocked','following':False},'testXHR','/i/api/1.1/friendships/destroy.json','text')
    assert status(page)[0]
    deliver(page,{'screen_name':'blocked','following':True},'testFetch','/i/api/1.1/friendships/create.json')
    assert not status(page)[0]
    page.evaluate("document.querySelector('[data-testid=AppTabBar_Profile_Link]').href='/Bob'")
    page.wait_for_function('document.getElementById("p1").style.display==="none"')
    assert not requests(page)
    assert page.evaluate("store.xtf_following_08_alice.rows")==['snapshot']
    page.click('#xtf-resources>summary')
    assert page.inner_text('#xtf-m-homeResponses')=='1'
    assert page.inner_text('#xtf-m-responses').startswith('3 / ')
    print('PASS XHR json/text, confirmed follow/unfollow, list priority, snapshot isolation, login change')
    page.close()

    page=setup()
    deliver(page,timeline(user('writer',profile_bio={})))
    page.evaluate("post('writer',10);post('writer',11);post('other',12)")
    page.wait_for_function('requests.length===1')
    assert requests(page)==[base+'/writer']
    deliver(page,timeline(user('other',profile_bio={'description':'btc'})))
    assert status(page)==[False,False,True]
    page.evaluate("complete('writer')")
    page.wait_for_timeout(150)
    assert status(page)==[True]*3 and len(requests(page))==1
    page.click('#xtf-resources>summary')
    assert page.inner_text('#xtf-m-pending')=='0 / 1'
    assert page.inner_text('#xtf-m-viaProfile')=='0 / 2'
    assert page.inner_text('#xtf-m-viaApi')=='1'
    print('PASS partial merge, 2 shared posts -> 1 fallback, late data cancels queued author')
    page.close()

    page=setup()
    page.evaluate("post('writer',1)")
    page.wait_for_function('requests.length===1')
    deliver(page,timeline(user('writer',relationship_perspectives={'following':True})))
    page.evaluate("complete('writer')")
    page.wait_for_timeout(120)
    assert status(page)==[False]
    page.evaluate("window.pending=testFetch('/i/api/graphql/h/TweetDetail?delay');true")
    page.wait_for_timeout(120)
    deliver(page,timeline(user('writer',profile_bio={'description':'btc'})))
    assert status(page)==[True]
    delayed.pop().fulfill(json=timeline(user('writer',relationship_perspectives={'following':True})))
    page.evaluate('pending')
    page.wait_for_timeout(100)
    assert status(page)==[True]
    page.click('.xtf-expand')
    deliver(page,timeline(user('writer',tweet_counts={'tweets':999999})))
    assert status(page)==[False]
    page.close()
    print('PASS in-flight response, reordered fetches, and manually expanded card protected')

    page=setup(pauseProfiles=True,reuseTimeline=False)
    page.evaluate("post('blocked',50)")
    page.wait_for_timeout(240)
    assert status(page)==[True]
    page.click('#xtf-advanced>summary')
    page.click('#xtf-reuse')
    page.click('#xtf-save')
    page.click('#xtf-advanced>summary')
    row=timeline(user('blocked',relationship_perspectives={'following':True}))
    deliver(page,row,path='/i/api/graphql/hash/DmConversation')
    assert status(page)==[True]
    deliver(page,row)
    assert status(page)==[False]
    page.click('#xtf-trusted>summary')
    page.click('#xtf-live')
    page.click('#xtf-save')
    assert status(page)==[True]
    page.click('#xtf-live')
    page.click('#xtf-save')
    assert status(page)==[False]
    page.click('#xtf-trusted>summary')
    page.click('#xtf-advanced>summary')
    page.click('#xtf-reuse')
    page.click('#xtf-save')
    assert status(page)==[True]
    assert not requests(page)
    page.close()
    print('PASS activation without reload, ignored other endpoint, opt-outs and live updates')

    page=setup()
    page.evaluate("post('waiting',75)")
    page.wait_for_function('requests.length===1')
    page.evaluate("complete('waiting',200,'',0)")
    page.wait_for_timeout(150)
    assert status(page)==[False]
    page.evaluate("post('waiting',76)")
    page.wait_for_timeout(250)
    assert status(page)==[False,False] and len(requests(page))==1
    page.close()
    print('PASS unrelated HTML user ignored, empty bio and 0 statuses cached')

    page=setup(frozen=True)
    page.evaluate("post('dom',90);post('local',91,'互关')")
    page.wait_for_function("requests.length===1")
    assert status(page)==[False,True]
    page.evaluate("complete('dom',429);post('next',92)")
    page.wait_for_timeout(400)
    assert len(requests(page))==1
    page.click('#xtf-resources>summary')
    assert page.inner_text('#xtf-m-errors')=='1 / 1'
    assert 'DOM' in page.inner_text('#xtf-m-mode')
    page.click('#xtf-reset-metrics')
    assert page.evaluate("store.xtf_profile_budget_08.pause>Date.now()")
    print('PASS frozen network APIs -> DOM fallback and 429 cooldown outlives reset')
    page.close()
    assert not errors,errors

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--disable-gpu'])
        try:
            run(browser)
        finally:
            browser.close()
