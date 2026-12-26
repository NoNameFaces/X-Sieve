"""Offline regression for compact sidebars and posts without X testing attributes."""
import os
from playwright.sync_api import sync_playwright
from browser import base, bundle, fixture, user, url
from following import web

nav='<header role="banner"><nav><a href="/Alice" aria-label="个人资料"></a></nav></header>'
html='<!doctype html><meta charset="utf-8"><body>'+nav+'<main></main></body>'
settings='{pauseProfiles:true,rateScope:"blue",blueVRateLimit:30}'
setup=fixture.replace('OPTIONS',settings)

def entry(name,tid,count,following=False):
    author=user(name,core={'screen_name':name,'name':'Display','created_at':'2023-05-15T00:00:00Z'},
                tweet_counts={'tweets':count},relationship_perspectives={'following':following})
    return {'__typename':'Tweet','rest_id':str(tid),'legacy':{'full_text':'hello'},'core':{'user_results':{'result':author}}}

def run(browser):
    errors=[]
    ctx=browser.new_context(viewport={'width':850,'height':820},timezone_id='Asia/Shanghai')
    data={'data':{'timeline':[entry('exampleAuthorXX',21,20000),entry('fast',22,50000),
                              entry('subscribed',23,50000,True),entry('numeric',24,50000)]}}
    def serve(route):
        if route.request.url==base+url:return route.fulfill(json=data)
        return route.fulfill(content_type='text/html',body=html)
    ctx.route('**/*',serve)
    ctx.add_init_script(setup+bundle)
    p=ctx.new_page()
    p.set_default_timeout(7000)
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.goto(base+'/home')
    p.wait_for_function("document.querySelector('#xtf-follow-count')?.textContent.includes('@alice')")
    p.evaluate("""()=>{
      document.querySelector('main').innerHTML=`
       <article id="slow"><div role="link"><span dir="ltr">@exampleAuthorXX</span></div>
         <time datetime="2026-12-01">5分</time><div dir="auto" lang="en">hello</div></article>
       <article id="fast"><div role="link"><span dir="ltr">@<b>fast</b></span></div>
         <time datetime="2026-12-01">6分</time><div dir="auto" lang="en">hello</div></article>
       <article id="sub"><a href="/i/status/23"><time>2分</time></a></article>
       <article id="numeric"><a href="/i/web/status/24"><time>1分</time></a></article>
       <article id="safe"><span dir="ltr">@other</span><time>8分</time>
         <div dir="auto" lang="en"><span>@fast</span> hello</div>
         <div role="link"><span>@fast</span><time>7分</time><div lang="zh" dir="auto">互关</div></div></article>
       <article id="quote"><blockquote><span>@fast</span><a href="/i/status/22"><time>1分</time></a></blockquote></article>
       <article id="mention"><div data-testid="tweetText"><span>@fast</span></div></article>
       <article id="keyword"><span dir="ltr">@local</span><time>3分</time><div lang="zh" dir="auto">互关</div></article>`;
      window.gone=id=>document.getElementById(id).style.display==='none';
      document.querySelector('#xtf-resources').open=true;
    }""")
    p.wait_for_function("gone('keyword')")
    assert not p.evaluate("gone('numeric')")
    p.evaluate('path=>testFetch(path)',url)
    p.wait_for_function("gone('numeric') && gone('fast')")
    assert p.evaluate("['slow','sub','safe','quote','mention'].every(id=>!gone(id))")
    p.wait_for_function("document.querySelector('#xtf-m-visible').textContent==='6 / 8'")
    assert p.text_content('#xtf-m-matches')=='3 / 1'
    p.evaluate("document.querySelector('#xtf-structure').click()")
    report=p.text_content('#xtf-m-structure')
    assert '卡片 8' in report and '登录账号已识别' in report and 'Alice' not in report and 'fast' not in report
    p.evaluate("""document.querySelector('main').insertAdjacentHTML('beforeend',
        '<article id="flat"><div>Display @fast · 5分</div><time>5分</time></article>')""")
    p.wait_for_function("gone('flat')")
    p.evaluate("document.querySelector('#xtf-resources').open=false")
    p.click('#xtf-profile>summary')
    def check(handle):
        p.fill('#xtf-check-handle',handle)
        p.click('#xtf-check-rate')
        return p.text_content('#xtf-rate-result')
    result=check('@exampleAuthorXX')
    assert '20000 帖' in result and '未超过阈值' in result and '已保存的规则' not in result,result
    assert '符合发帖量屏蔽条件' in check('fast')
    assert '已关注' in check('subscribed')
    assert '缺少注册时间、总帖数' in check('unknown')
    p.evaluate("history.pushState({},'', '/exampleAuthorXX')")
    assert '未超过阈值' in check('')
    assert p.evaluate("requests")==[]
    print('PASS no test ids or profile links, late /i/status join, 20k vs 50k, follow exemption, quote/mention isolation, no extra requests')
    p.evaluate("""document.querySelector('header').innerHTML=
        '<button data-testid="SideNav_AccountSwitcher_Button"><div data-testid="UserAvatar-Container-Bob"></div></button>'""")
    p.wait_for_function("document.querySelector('#xtf-follow-count').textContent.includes('@bob')")
    p.evaluate("""document.querySelector('header').innerHTML=
        '<nav><a data-testid="AppTabBar_Profile_Link" href="/alice"></a></nav>'+
        '<button data-testid="SideNav_AccountSwitcher_Button"><bdi>\u200e@Bob</bdi></button>'""")
    p.wait_for_function("document.querySelector('#xtf-follow-count').textContent.includes('等待识别')")
    p.evaluate("""document.querySelector('header').innerHTML=
        '<nav><a href="https://other.invalid/foreign" aria-label="个人资料"></a></nav>';
        document.querySelector('main').insertAdjacentHTML('beforeend','<nav aria-label="个人资料"><a href="/wrong" aria-label="个人资料"></a></nav>')""")
    p.wait_for_timeout(1100)
    assert '等待识别' in p.text_content('#xtf-follow-count')
    p.evaluate("""document.querySelector('header').innerHTML='<button aria-label="账号菜单"><span>\u200e@Alice</span></button>'""")
    p.wait_for_function("document.querySelector('#xtf-follow-count').textContent.includes('@alice')")
    assert not errors,errors
    ctx.close()
    print('PASS localized navigation, compact avatar, RTL marks, conflict, foreign URL and profile-page isolation')

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--disable-gpu'])
        try:
            run(browser)
            # Start the import with no native test ids. Delay the localized
            # profile link until the user clicks, and keep the worker compact.
            web(browser,html+"""<script>
                if(location.pathname==='/home'){
                    const header=document.querySelector('header');
                    header.remove();
                    document.addEventListener('click',e=>{
                        if(e.target.id==='xtf-follow-sync')setTimeout(()=>document.body.prepend(header),300);
                    },{once:false,capture:true});
                }
            </script>""")
            print('PASS delayed localized sidebar through the complete import and both worker pages')
        finally:
            browser.close()
