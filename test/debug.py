"""Offline regression for author isolation and opt-in, read-only diagnostics."""
import json, os
from playwright.sync_api import sync_playwright
from browser import base, bundle, fixture, page_html, url
from identity import entry

def run(browser):
    items=[entry('below',11,20000),entry('above',12,50000),entry('subscribed',13,50000,True),
           entry('plain',14,50000),entry('later',15,50000),entry('privateLabel',16,1)]
    items[3]['core']['user_results']['result']['is_blue_verified']=False
    items[5]['legacy']['full_text']='互关 privateBody'
    errors=[]
    p=browser.new_page(viewport={'width':1140,'height':818})
    p.set_default_timeout(7000)
    p.on('pageerror',lambda e:errors.append(str(e)))
    def serve(r):
        if r.request.url==base+'/home':
            return r.fulfill(content_type='text/html',body=page_html)
        if r.request.url==base+url+'?error':
            return r.fulfill(status=429,json={'message':'privateAPI'})
        assert r.request.url==base+url,r.request.url
        r.fulfill(json={'data':{'timeline':items}})
    p.route('**/*',serve)
    options='{pauseProfiles:true,rateScope:"blue",blueVRateLimit:30,collapseInsteadOfRemove:true}'
    p.add_init_script(fixture.replace('OPTIONS',options)+'''
      store.xtf_v1_state.profileCache={cached:{checkedAt:Date.now(),createdAt:'2023-05-15',statusesCount:80000,bio:''}};
      store.xtf_v1_state.accounts.ranked={username:'ranked',xbangdan:{username:'ranked'}};
    '''+bundle)
    p.goto(base+'/home')
    p.wait_for_selector('#xtf-panel')
    p.evaluate("""()=>{
        window.folded=id=>document.getElementById('p'+id).style.display==='none';
        window.logs=()=>store.xtf_filter_logs_v1||[];
        window.wrap=(id,controls=true)=>{
          const el=document.getElementById('p'+id);
          el.innerHTML='<div role="link">'+el.innerHTML+(controls?'<button data-testid="reply">Reply</button>':'')+'</div>';
        };
        post('manual',1,'互关');post('unknown',2);post('later',15);
        document.querySelector('main').insertAdjacentHTML('beforeend','<article><div>no author</div></article>');
        document.querySelector('#xtf-resources').open=true;
    }""")
    p.wait_for_timeout(360)
    assert not p.locator('#xtf-debug').count()
    before=p.evaluate('[JSON.stringify(store),requests.length,logs().length]')
    p.click('#xtf-debug-open')
    panel=p.locator('#xtf-debug')
    assert panel.bounding_box()['x']>700 and panel.bounding_box()['y']<24
    text=panel.inner_text()
    assert all(k in text for k in ['作者 3/4','手填白名单','未识别','主页查询已暂停','全部蓝V','快照','日均 > 30']),text
    assert before==p.evaluate('[JSON.stringify(store),requests.length,logs().length]')
    def export():
        with p.expect_download() as d:
            p.click('#xtf-debug-export')
        return json.loads(d.value.path().read_text())
    initial=export()
    assert initial['counts']=={'total':4,'recognized':3,'hit':0,'pass':1,'waiting':2},initial
    assert initial['loginRecognized'] and not any(initial['writes'].values())
    assert len(initial['events'])==4 and all(e['snapshot'] for e in initial['events'])
    print('PASS opt-in top-right snapshot reads saved settings and current posts with zero side effects')
    p.evaluate("path=>testFetch(path)",url+'?error')
    p.evaluate("path=>testFetch(path)",url)
    p.wait_for_function("folded(15)")
    p.evaluate("""()=>{
      post('below',11); post('above',12); wrap(12);
      post('subscribed',13); post('plain',14);
      post('privateLabel',16,'互关 privateBody');
    }""")
    p.wait_for_function("logs().length===3")
    assert p.evaluate('[11,12,13,14,15,16].map(folded)')==[False,True,False,False,True,True]
    assert p.locator('.xtf-placeholder').count()==3
    data=export()
    events=data['events']
    assert any(e['kind']=='API' and 'HTTP 429' in e['detail'] for e in events)
    assert data['writes']['新增']==3
    assert any(e['kind']=='API' and '本地规则预命中 1' in e['detail'] for e in events),events
    assert {'新增','实时已关注'} <= {e['detail'] for e in events}
    assert sum(e['kind']=='日志' for e in events)==3
    assert any(e['kind']=='放行' and '≤ 30' in e['detail'] for e in events)
    assert any(e['kind']=='放行' and 'API 非蓝V' in e['detail'] for e in events)
    assert any(e['kind']=='命中' and '正文' in e['detail'] and '预判' in e['detail'] for e in events)
    hit=next(e for e in events if e['kind']=='命中' and '> 30' in e['detail'])
    assert any(e['kind']=='待补' and e['number']==hit['number'] for e in events)
    assert any(e['kind']=='日志' and e['number']==hit['number'] for e in events)
    dump=json.dumps(data,ensure_ascii=False)
    assert not any(x in dump for x in ['below','above','subscribed','privateLabel','互关','privateBody','privateAPI','https://','@manual','hello','2023-05-15']),dump
    assert p.evaluate('requests')==[]
    print('PASS exact API source, below/above threshold, exemption, delayed join, keyword pre-match, log write and sanitized export')
    p.evaluate("""()=>{
        post('above',31,'互关');wrap(31,false);
        p31.querySelector('a').append(' · ');
        post('above',32,'互关');wrap(32);p32.firstChild.setAttribute('data-testid','quoteTweet');
        post('above',33,'互关');wrap(33);p33.querySelector('a').href='/different';
        post('above',34,'互关');wrap(34);p34.insertAdjacentHTML('afterbegin','<div data-testid="User-Name"><a href="/manual">@manual</a></div>');
        post('above',35,'互关');wrap(35);p35.firstChild.setAttribute('data-testid','card.wrapper');
        post('below',36,'互关');wrap(36);
    }""")
    p.wait_for_function("folded(36)")
    assert p.evaluate('[31,32,33,34,35].every(id=>!folded(id))')
    assert '作者栏被排除' in str(export())
    print('PASS only a complete clickable outer post is accepted, not a nested quote, mismatched link or preview')
    p.evaluate("""()=>{
        post('cached',39);post('ranked',40);post('blocked',41);
        p12.remove();post('above',12,'互关');
    }""")
    p.wait_for_function("folded(39)&&folded(40)&&folded(41)&&logs().some(item=>item.tweetId==='12'&&item.reasons.length===2)")
    check=export()
    assert all(k in str(check['events']) for k in ['主页缓存','X榜单评论榜','xbluev 名单','合并'])
    assert check['writes']['合并']==1 and check['writes']['新增']==7
    p.wait_for_timeout(400)
    p.click('#xtf-debug-pause')
    paused=p.inner_text('#xtf-debug-events')
    p.evaluate("p12.remove();post('above',12);")
    p.wait_for_function("folded(12)")
    p.wait_for_timeout(340)
    assert paused==p.inner_text('#xtf-debug-events')
    assert any(e['detail']=='重复' for e in export()['events'])
    p.click('#xtf-debug-pause')
    assert '重复' in p.inner_text('#xtf-debug-events')
    p.evaluate("""()=>{
       const original=window.GM_setValue;
       window.GM_setValue=(k,v)=>{if(k==='xtf_filter_logs_v1')throw Error('privateError');original(k,v)};
       post('above',38);
    }""")
    p.wait_for_function("folded(38)")
    p.wait_for_function("document.querySelector('#xtf-debug-events').innerText.includes('保存失败')")
    assert 'privateError' not in str(export())
    p.click('#xtf-debug-clear')
    cleared=export()
    assert not cleared['events'] and not any(cleared['writes'].values())
    p.evaluate("for(let i=100;i<310;i++) post('manual',i)")
    p.wait_for_function("document.querySelector('#xtf-debug-count').innerText.includes('放行 21')")
    assert len(export()['events'])==200
    p.click('#xtf-debug-close')
    assert not panel.count()
    assert not errors,errors
    assert p.evaluate('requests')==[]
    print('PASS pause display, duplicate and failed writes, clear, bounded history and close')
    p.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--disable-gpu'])
        try: run(browser)
        finally: browser.close()
