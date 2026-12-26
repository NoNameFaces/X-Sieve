"""Offline integration of the optional official API and the normal X web importer.

Run python -B test/following.py with Playwright. No live API or OAuth token is used.
"""
import os
from playwright.sync_api import sync_playwright
from browser import base,bundle,fixture,page_html

official=r"""
window.api=[];
window.mode='full';
window.aborts=0;
window.GM_xmlhttpRequest=o=>{
  const me=o.url.includes('/users/me?');
  api.push({url:o.url,ok:o.method==='GET' && o.anonymous===true && o.redirect==='error' &&
    o.headers.Authorization==='Bearer MOCK-OAUTH-FOR-OFFLINE-TESTS'});
  if(mode==='delay')return {abort(){aborts++;o.onabort()}};
  const n=mode==='partial'?248:250;
  const body=me ? {data:{id:'123',username:mode==='foreign'?'bob':'alice',public_metrics:{following_count:250}}}:
    {meta:{result_count:n},data:Array.from({length:n},(_,i)=>({id:String(1000+i),username:'User'+i}))};
  const status=mode==='rate'&&!me?429:200;
  if(mode==='switch'&&me)document.querySelector('[data-testid=AppTabBar_Profile_Link]').href='/bob';
  setTimeout(()=>o.onload({status,responseText:status===200?JSON.stringify(body):o.headers.Authorization}),10);
  return {abort(){o.onabort()}};
};
"""

def direct(browser):
    page=browser.new_page(viewport={'width':1100,'height':850})
    page.set_default_timeout(5000)
    errors,traffic,dialogs=[],[],[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('request',lambda r:traffic.append(r.url))
    page.route('**/*',lambda route:route.fulfill(content_type='text/html',body=page_html))
    page.add_init_script(fixture.replace('OPTIONS','{pauseProfiles:true}')+official+bundle)
    accept=True
    def dialog(d):
        dialogs.append(d.message)
        if accept:d.accept()
        else:d.dismiss()
    page.on('dialog',dialog)
    page.goto(base+'/home')
    get=page.evaluate
    def snapshot():
        return get("store.xtf_following_08_alice.rows")
    page.click('#xtf-trusted>summary')
    page.click('#xtf-follow-direct>summary')
    if os.getenv('XTF_FOLLOW_SCREENSHOT'):
        page.locator('#xtf-follow-api').evaluate("e=>e.scrollIntoView({block:'center'})")
        page.locator('#xtf-panel').screenshot(path=os.environ['XTF_FOLLOW_SCREENSHOT'])
    def choose(mode,token=b'MOCK-OAUTH-FOR-OFFLINE-TESTS'):
        get("m=>{window.mode=m;api.length=0;document.getElementById('xtf-alert')?.remove()}",mode)
        with page.expect_file_chooser() as info:
            page.click('#xtf-follow-api')
        info.value.set_files({'name':'dummy.txt','mimeType':'text/plain','buffer':token})
        page.wait_for_timeout(140)
    assert snapshot()==['snapshot'] and get('api.length')==0
    accept=False
    choose('full')
    assert get('api.length')==0 and snapshot()==['snapshot'] and len(dialogs)==1
    accept=True
    choose('bad',b'bad\ninput')
    assert get('api.length')==0 and snapshot()==['snapshot']
    assert page.locator('#xtf-alert').count()==1
    choose('foreign')
    assert get('api.length')==1 and snapshot()==['snapshot']
    assert '不一致' in page.inner_text('#xtf-alert')
    choose('rate')
    assert get('api.length')==2 and snapshot()==['snapshot'] and '429' in page.inner_text('#xtf-alert')
    assert 'MOCK-OAUTH' not in get("JSON.stringify(store)+document.body.textContent")
    choose('delay')
    assert get("api.length") == 1
    page.click('#xtf-follow-sync')
    page.wait_for_function("aborts===1 && !store.xtf_follow_job_08")
    assert snapshot()==['snapshot']
    choose('partial')
    assert page.is_visible('#xtf-follow-review') and snapshot()==['snapshot']
    assert '248 / 250' in page.inner_text('#xtf-follow-diff')
    page.click('#xtf-follow-merge')
    assert len(snapshot())==249 and 'snapshot' in snapshot()
    choose('full')
    assert snapshot()==['user'+str(i) for i in range(250)]
    assert '官方 API' in page.inner_text('#xtf-follow-count')
    assert get("api.length===2 && api.every(q=>q.ok && q.url.startsWith('https://api.x.com/2/users/'))")
    assert get("store.xtf_v1_state.whitelist")==['manual']
    assert get("!store.xtf_follow_job_08 && !store.xtf_follow_review_091_alice")
    assert 'MOCK-OAUTH' not in get("JSON.stringify(store)+document.body.textContent")
    assert traffic==[base+'/home'] and len(page.context.pages)==1,traffic
    page.click('#xtf-resources>summary')
    assert int(page.inner_text('#xtf-m-followApiRequests'))==8
    page.click('#xtf-resources>summary')
    choose('switch')
    assert get('api.length')==1 and len(snapshot())==250
    assert get('!store.xtf_following_08_bob')
    assert not errors,errors
    page.close()
    print('PASS official UI: consent, anonymous GET, cancellation, 429, partial, complete, account switch, no tab or persisted token')


def web(browser, page_html=page_html):
    context=browser.new_context(viewport={'width':1100,'height':850})
    errors,seen=[],[]
    def watch(p):
        p.on('pageerror',lambda e:errors.append(str(e)))
        p.on('dialog',lambda dialog:dialog.accept())
    context.on('page',watch)
    def serve(route):
        path=route.request.url[len(base):].split('#')[0]
        seen.append(path)
        if path=='/home':return route.fulfill(content_type='text/html',body=page_html)
        if path=='/alice':
            # Deliberately no profile count in HTML. Only this user's response supplies it.
            return route.fulfill(content_type='text/html',body=page_html.replace('<body',"""
              <script>fetch('/i/api/graphql/key/UserByScreenName').then(r=>r.json())</script><body"""))
        if path=='/alice/following':
            # Most rows are NEVER rendered. GraphQL contains the authoritative items.
            # An unrelated prefetch arrives first. Scrolling loads a final XHR page.
            return route.fulfill(content_type='text/html',body=page_html+"""
              <script>
                const mode=localStorage.mode;
                const url='/i/api/graphql/key/Following?variables=';
                function path(id,cursor) {
                  return url+encodeURIComponent(JSON.stringify({userId:id,cursor}));
                }
                async function start(){
                  await fetch(path('999','wrong'));
                  await fetch(path('123',mode));
                  if(mode==='mixed')document.querySelector('main').innerHTML=
                    '<div data-testid="UserCell"><a href="/u249">@u249</a><button data-testid="9-unfollow">Following</button></div>';
                }
                start();
                let done=false;
                window.scrollBy=()=>{
                  if(done || mode!=='first')return;
                  done=true;
                  const xhr=new XMLHttpRequest();
                  xhr.open('GET',path('123','last'));xhr.responseType='json';xhr.send();
                };
              </script>""")
        if path.endswith('/UserByScreenName'):
            return route.fulfill(json={'data':{'user':{'result':{'rest_id':'123','core':{'screen_name':'Alice'},
                'relationship_counts':{'following':250}}}}})
        if '/Following?' in path:
            if 'error429' in path:return route.fulfill(status=429,json={})
            if 'wrong' in path:names=['outsider']
            elif 'mixed' in path:names=['u'+str(i) for i in range(249)]
            elif 'last' in path:names=['u247','u248','u249']
            else:names=['u'+str(i) for i in range(248)]
            def entry(name):
                i='500' if name=='outsider' else str(1000+int(name[1:]))
                return {'entryId':'user-'+i,'content':{'itemContent':{'itemType':'TimelineUser','user_results':{
                    'result':{'rest_id':i,'core':{'screen_name':name},'relationship_perspectives':{'following':True}}}}}}
            entries=[entry(name) for name in names]
            entries.append({'entryId':'suggested-7','content':{'items':[entry('u999')]}})
            return route.fulfill(json={'data':{'user':{'result':{'timeline':{'timeline':{'instructions':[
                {'type':'TimelineAddEntries','entries':entries}]}}}}}})
        route.abort()
    context.route('**/*',serve)
    context.add_init_script("""(()=>{
      window.GM_getValue=(k,v)=>JSON.parse(localStorage.getItem(k)??'null')??v;
      window.GM_setValue=(k,v)=>localStorage.setItem(k,JSON.stringify(v));
      window.GM_addStyle=css=>{const el=document.createElement('style');el.textContent=css;document.head.append(el)};
      window.unsafeWindow=window;
      window.GM_xmlhttpRequest=()=>{throw Error('unexpected active API request')};
      window.GM_openInTab=url=>window.open(url,'_blank');
      if(location.pathname==='/home'){
        GM_setValue('xtf_v1_state',{settings:{pauseProfiles:true},whitelist:['manual'],rank041:true,
          lastSuccessfulUpdate:Date.now(),lastXbangdanUpdate:Date.now()});
        GM_setValue('xtf_following_08_alice',{owner:'alice',time:Date.now(),rows:['saved']});
      }
    })();"""+bundle)
    page=context.new_page()
    page.set_default_timeout(12000)
    page.goto(base+'/home')
    page.click('#xtf-trusted>summary')
    def sync(mode):
        page.evaluate("mode=>localStorage.mode=mode",mode)
        page.click('#xtf-follow-sync')
        page.wait_for_function("!GM_getValue('xtf_follow_job_08') && !document.querySelector('#xtf-follow-sync').disabled && document.querySelector('#xtf-follow-sync').textContent.includes('导入')")
        return page.evaluate("GM_getValue('xtf_following_08_alice')")
    names={'u'+str(i) for i in range(250)}
    rows=sync('first')
    assert set(rows['rows'])==names and rows['source']=='web',(rows.get('source'),len(rows['rows']),seen,errors)
    assert '网页 API' in page.inner_text('#xtf-follow-count')
    assert sum('/Following?' in x for x in seen)==3
    print('PASS normal import: profile fetch before DOM, 248+2 via Fetch/XHR, duplicate, prefetch and recommendation ignored')
    rows=sync('mixed')
    assert set(rows['rows'])==names and rows['source']=='mixed',rows.get('source')
    assert sync('error429')==rows
    assert '429' in page.inner_text('#xtf-alert')
    assert page.evaluate("GM_getValue('xtf_v1_state').whitelist")==['manual']
    assert not errors,errors
    context.close()
    print('PASS web API + one DOM-only row, HTTP 429 stops without overwriting, manual whitelist retained')

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--disable-gpu'])
        try:
            direct(browser)
            web(browser)
        finally:
            browser.close()
