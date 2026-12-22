"""Exercise the real app against synthetic fixtures in Chromium. No Supabase connection or credentials."""
from datetime import datetime, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import os

from playwright.sync_api import sync_playwright


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


FIXTURE = r"""(() => {
  const today = '2026-12-17', yesterday = '2026-12-16';
  const words = ['revere','foremost','ramification','uncharacteristically','delve','pledge'].map((word,i) =>
    ({id:String(i), word, slug:word, added:i<3 ? today : yesterday, pos:'n.', zh:'測試釋義',
      examples:[{en:'This is a **sample**.',zh:'這是範例。'}], en_def:'A sample definition.'}));
  const days = [today, yesterday].map((date,i)=>({date,new_words:i ? ['4','5'] : ['0','1','2'],
    passage_en:'The **foremost** musicians **revere** the tradition. '.repeat(4)+'There are **ramifications**.',
    passage_zh:'測試中譯',hook:{title:'Reading '+date},topic:i ? 'markets' : 'music'}));
  const ask=(slug,sentence,answer,wrong)=>({slug,sentence,stem:'句子裡是＿＿的意思。',answer,distractors:wrong,why:'測試說明'});
  days[0].comprehension=[ask('ramification','There are **ramifications**.','後續影響',['歷史淵源','反對聲浪']),
    ask('revere','The **foremost** musicians **revere** the tradition.','崇敬',['質疑','改編']),
    ask('foremost','The **foremost** musicians **revere** the tradition.','最頂尖',['最年長','最早出道'])];
  const my_cards=words.map(({id,added},i)=>({word_id:id,introduced_on:added,due:i===3 ? today : '2026-12-18',
    preview:{1:'2026-12-18',2:'2026-12-19',3:'2026-12-20'}}));
  my_cards[4].clinic={date:today,quiz:[{q:'I ___ in.',options:['delve','read'],answer:'delve',why:'sample'}]};
  if (location.search.includes('phone=1')) {
    my_cards[4].due=my_cards[5].due=today;
    words[3].en_def='A long definition on a narrow phone. '.repeat(12);
    days[0].passage_en=days[0].passage_en.repeat(4);
  }
  if (location.search.includes('queued=1')) my_cards.splice(2,1);
  const review=location.search.includes('review=1');
  if (review) {
    days[0].new_words=[]; days[0].weak=['0','1','2'];
    for (const c of my_cards) if (c.introduced_on===today) c.introduced_on=yesterday;
  }
  const db={words,days,my_cards,word_requests:[],word_feedback:[]};
  let session=location.search.includes('guest=1') ? null : {user:{id:'mock-user'}}, notify;
  window.calls=[];
  window.sent=[];
  window.switchTo=id=>{session=id ? {user:{id}} : null; notify('change',session)};
  window.supabase={createClient:()=>({
    auth:{
      onAuthStateChange:f=>{notify=f;setTimeout(()=>f('init',session),0)},
      signOut:async()=>{window.switchTo(null);return {}},
      getSession:async()=>({data:{session}})
    },
    from:table=>({select:()=>({maybeSingle:()=>({data:null}),order:()=>({
      limit:()=>({data:db[table]}),
      range:(a,b)=>({data:db[table].slice(a,b+1),count:db[table].length})
    })})}),
    rpc:async(name,args)=>{
      window.calls.push(name);
      if (name==='latest_lesson_topic') {
        if (location.search.includes('noart=1')) throw Error('theme unavailable');
        return {data:days[0].topic};
      }
      if (!navigator.onLine) throw Error('offline');
      if (name==='record_event') {
        window.sent.push(args);
        const card=my_cards.find(c=>c.word_id===args.p_word);
        if (args.p_kind==='archive') card.archived=true;
        if (args.p_kind==='grade') card.last_review=today;
        return {data:[card]};
      }
      return {data:({today_plan:review ? {auto:0,cap:5,started:0,lesson:0,custom:0,backlog:0,limit:30,target:0,
          due_left:45,forecast:3,extra:0,skipped:false,review_day:true} : {auto:3,cap:5,started:3,limit:30,target:3,due_left:1,forecast:0},
        research_access:true, my_calibration:[], research_report_dates:[], research_archive:[],
        research_report:{report_date:today,window_start:yesterday,window_end:today,markdown:'## First\n\ntext\n\n## Second'}
      })[name]??null};
    }
  })};
})();"""


def run(browser, url, width):
    errors = []
    ctx = browser.new_context(viewport=dict(width=width, height=844), service_workers="block",
                              timezone_id="Asia/Taipei", has_touch=width <= 840)
    ctx.add_init_script(FIXTURE)
    ctx.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())

    def open_page(path=""):
        p = ctx.new_page()
        p.on("pageerror", lambda err: errors.append(str(err)))
        p.set_default_timeout(4000)
        p.clock.set_fixed_time(datetime(2026, 12, 17, 6, tzinfo=timezone.utc))
        p.goto(url + path)
        if "guest=1" in path:
            p.wait_for_selector("#login" if path.startswith("research") else "#auth")
        else:
            p.wait_for_selector(".passage" if "queued=1" in path or "review=1" in path else "#reader" if path else "#reveal")
        return p

    def fits():
        assert p.evaluate("document.documentElement.scrollWidth <= innerWidth"), (width, p.url)

    guest = open_page("?guest=1")
    guest.wait_for_selector('#login-scene[data-issue-art="music"]')
    assert "音樂廳" in guest.inner_text("#place-label") and guest.evaluate("calls") == ["latest_lesson_topic"]
    assert not guest.is_visible(".editor")
    guest.close()
    guest = open_page("research.html?guest=1")
    guest.wait_for_selector('#research-cover[data-issue-art="music"]')
    assert guest.evaluate("calls") == ["latest_lesson_topic"] and not guest.is_visible(".editor")
    guest.close()
    p = open_page("?queued=1#reading")
    p.wait_for_selector(".passage .waiting")
    assert "尚未學習" in p.inner_text(".reading-side .fresh")
    p.click(".passage .waiting")
    assert "尚未學習" in p.inner_text(".peek")
    p.click(".peek [data-lookup]")
    assert p.inner_text("#dict-body .hw") == "ramification"
    p.keyboard.press("Escape")
    p.click("[data-peek-close]")
    p.click("[data-mode=plain]")
    assert not p.locator(".passage .waiting").count()
    p.click("[data-mode=quiz]")
    p.click(".passage .waiting")
    p.click(".waiting-card")
    assert p.inner_text("#dict-body .hw") == "ramification"
    p.keyboard.press("Escape")
    assert p.inner_text("#quiz-score") == "0 / 3"
    fits()
    p.click("#nav-words")
    p.fill("#q", "ramifications")
    assert "待學" in p.inner_text("#tb") and p.locator(".row-open").count() == 1
    p.click(".row-open")
    assert "尚未學習" in p.inner_text("#tb")
    fits()
    assert not p.evaluate("sent")
    p.close()
    p = open_page()
    fits()
    assert p.input_value("#companion-mode") == "quiet"
    assert p.get_attribute("#today-art .editor", "data-pose") == "0"
    assert not p.is_visible("#today-art .guidance")
    p.click("#today-art .editor")
    assert p.get_attribute("#today-art .editor", "data-pose") == "4"
    assert p.locator("#newwords button").count() == 3
    p.click(".theme")
    assert p.locator("html").get_attribute("data-theme") == "dark"
    p.click("#newwords button")
    p.keyboard.press("ArrowRight")
    assert p.inner_text("#dict-body .hw") == "foremost"
    p.keyboard.press("Escape")
    p.click("#tab-clinic")
    p.click("[data-quiz]")
    assert "答對" in p.inner_text(".why")
    assert p.is_visible('.why [data-pose="3"]')
    p.click("#nav-reading")
    p.click("[data-mode=quiz]")
    assert p.locator(".passage mark.q").count() == 9 and not p.is_visible(".reading-side .fresh")
    assert p.get_attribute("#reading-art .editor", "data-pose") == "2"
    assert p.inner_text("#quiz-score") == "0 / 3"
    p.click('.passage mark.q:last-of-type button')
    assert "ramifications" in p.inner_text(".peek .q-en") and p.locator(".peek [data-pick]").count() == 3
    if width <= 740:
        assert p.evaluate("""[...document.querySelectorAll('.passage mark')].at(-1).getBoundingClientRect().bottom <=
                             document.querySelector('.peek').getBoundingClientRect().top""")
    p.click('.peek [data-pick]:not(:has-text("後續影響"))')
    assert p.get_attribute("#reading-art .editor", "data-pose") == "5"
    assert "意思是「後續影響」" in p.inner_text(".peek .why") and p.inner_text(".peek .fill") == "後續影響"
    assert p.inner_text("#quiz-score") == "1 / 3" and p.locator(".passage mark.q.bad").count() == 1
    p.dispatch_event('.peek [data-pick]:has-text("歷史淵源")', 'click')  # answered questions are locked
    assert p.inner_text("#quiz-score") == "1 / 3"
    p.click(".peek .q-foot .primary")
    assert "foremost" in p.inner_text(".peek .q-en") and p.get_attribute("#reading-art .editor", "data-pose") == "2"
    p.click('[data-peek-close]')
    assert not p.is_visible(".peek")
    if width in (390, 1280):
        for n, answer in ((0, "最頂尖"), (1, "崇敬")):
            p.click(f'.passage [data-item="{n}"]')
            key = p.evaluate(f"[...document.querySelectorAll('.peek [data-pick]')].findIndex(b => b.textContent.includes('{answer}')) + 1")
            p.keyboard.press(str(key))
            assert p.get_attribute("#reading-art .editor", "data-pose") == "3"
        assert p.inner_text("#quiz-score") == "3 / 3" and p.is_visible("#restart")
        p.click("#restart")
        assert p.inner_text("#quiz-score") == "0 / 3" and p.get_attribute("#reading-art .editor", "data-pose") == "2"
    assert not p.evaluate("sent")
    p.click("[data-mode=marked]")
    p.click('[data-font="2"]')
    p.click("#translate")
    p.click("#collapse-translation")
    p.click('[data-issue="1"]')
    assert p.input_value("#issues") == "2026-12-16" and p.is_disabled("[data-mode=quiz]")
    assert p.get_attribute("html","data-edition") == "markets"
    assert p.get_attribute("#reading-art .editor", "data-pose") == "1"
    fits()
    p.keyboard.press("/")
    p.wait_for_selector("#q:focus")
    p.fill("#q", "revere")
    p.click("#mask")
    assert "測試釋義" not in p.inner_text("#tb")
    p.press(".row-open", "Enter")
    assert "測試釋義" in p.inner_text("#tb")
    fits()
    assert not p.evaluate("sent")
    p.click("#add")
    p.fill("#aw-input", "private-draft")
    p.evaluate("window.switchTo('other')")
    p.wait_for_selector("#add-dialog", state="hidden")
    assert not p.input_value("#aw-input") and not p.input_value("#q")
    p.click("#nav-today")
    p.wait_for_selector("#reveal")
    p.keyboard.press("f")
    assert p.is_visible(".focused .review") and not p.is_visible(".mast")
    assert not p.is_visible("#today-art .editor")
    p.keyboard.press("h")
    assert p.get_attribute("#today-art .editor", "data-pose") == "2"
    p.keyboard.press("Space")
    assert p.locator(".grade button").count() == 2
    fits()
    p.keyboard.press("3")
    p.wait_for_selector(".done-actions")
    p.wait_for_function("sent.length === 1")
    assert p.evaluate("sent[0].p_grade === 2 && sent[0].p_hinted")
    p.keyboard.press("Escape")
    p.click("#nav-settings")
    p.click("#meet-editors")
    assert p.locator(".staff button").count() == 7 and p.locator(".pose-list button").count() == 6
    p.click('[data-choose="light"]')
    assert p.get_attribute(".folio","data-light") == "light"
    assert p.get_attribute("html","data-theme") == "dark"
    for key in ["markets","tech-stocks","taiwan","ethics-psych-gender","music","film","taiwan-opinion"]:
        p.click(f'[data-choose="{key}"]')
        assert p.get_attribute(".folio", "data-issue-art") == key
        assert p.evaluate("document.querySelector('#editor-studio').scrollWidth <= document.querySelector('#editor-studio').clientWidth")
        if width == 820:
            for n in range(6):
                p.click(f'[data-choose="p{n}"]')
                assert p.get_attribute(".folio .editor", "data-pose") == str(n)
                assert p.locator(".folio .editor").bounding_box()["width"] > 100
    p.click('[data-choose="p5"]')
    assert "文乃的小插曲" in p.inner_text(".bio")
    p.keyboard.press("Escape")
    for mode in ["full","light","off"]:
        p.select_option("#companion-mode", mode)
        p.click("#nav-today")
        p.wait_for_selector("#v-today:visible")
        assert p.get_attribute("html","data-edition") == "music"
        assert p.is_visible("#today-art .editor") == (mode != "off")
        assert p.is_visible("#today-art .ask") == (mode == "full")
        if mode == "full":
            p.click("#today-art .ask")
            p.click('[data-choose="q1"]')
            assert "詩音" in p.inner_text(".reply")
            p.keyboard.press("Escape")
        fits()
        p.click("#nav-settings")
    assert p.evaluate("sent.length === 1")
    p.select_option("#companion-mode","quiet")
    p.click("#signout")
    p.wait_for_selector("#auth")
    assert "測試釋義" not in p.locator("#app").text_content()
    p = open_page("research.html")
    assert p.locator("#report-header details a").count() == 2
    p.wait_for_selector('#research-cover[data-issue-art="music"] .editor[data-pose="1"]')
    p.click("#research-cover .editor")
    assert p.get_attribute(".editor","data-pose") == "4"
    assert set(p.evaluate("calls")) == {"research_access","research_report","latest_lesson_topic"}
    if width == 390:
        preferences = open_page()
        preferences.click("#nav-settings")
        for mode in ["off","light","full","quiet"]:
            preferences.select_option("#companion-mode",mode)
            if mode == "off":
                p.wait_for_selector(".editor",state="hidden")
                assert p.is_visible("#research-cover .vista")
            if mode == "light":
                p.wait_for_selector(".guidance")
                assert not p.is_visible(".ask")
            if mode == "full":
                p.click(".ask")
                assert p.is_visible("#guide") and "詩音" in p.inner_text("#guide p")
            if mode == "quiet":
                p.wait_for_selector(".credit")
                assert not p.is_visible("#guide") and not p.is_visible(".guidance")
        preferences.close()
    fits()
    p.evaluate("window.switchTo(null)")
    p.wait_for_selector("#login")
    assert not p.locator("#report").text_content()
    assert not p.locator("#report-header").text_content()
    assert not p.is_visible(".editor")
    p = open_page("research-history.html")
    p.wait_for_selector('.editor[data-pose="2"]')
    assert p.get_attribute("#research-cover","data-issue-art") == "music"
    fits()
    if width == 320:
        fallback = open_page("research.html?noart=1")
        fallback.wait_for_selector('#research-cover[data-issue-art="music"]')
        assert fallback.is_visible("#report")
        fallback.close()
    if width == 820:
        # Both tabs have the original queue. Undo the first grade while tab two holds a stale copy.
        a, b = open_page(), open_page()
        ctx.set_offline(True)
        a.click("#reveal")
        a.click('[data-g="3"]')
        a.wait_for_selector(".done-actions")
        b.click("#newwords button")
        b.click("[data-archive]")
        b.wait_for_function("document.querySelector('#sync').textContent.includes('2 筆')")
        a.click("#undo")
        a.wait_for_selector(".grade")
        ctx.set_offline(False)
        a.wait_for_function("document.querySelector('#sync').hidden")
        b.wait_for_function("document.querySelector('#sync').hidden")
        sent = a.evaluate("sent") + b.evaluate("sent")
        assert [e["p_kind"] for e in sent] == ["archive"], sent
    # A review day: no new words, the passage reviews weak old words (R10).
    p = open_page("?review=1#reading")
    assert "本期複習字" in p.inner_text(".reading-side .fresh") and "本期單字" not in p.inner_text(".reading-side .fresh")
    assert p.locator(".reading-side .fresh .wordline").count() == 3
    assert "複習日" in p.inner_text(".reader .eyebrow")
    fits()
    p.click("#nav-today")
    assert "今天是複習日" in p.inner_text("#newwords")
    p.close()
    assert not errors, errors
    ctx.close()
    print(f"Passed {width}px", flush=True)


def run_phone(browser, url):
    """Check visible reactions with touch, automatic scrolling and a long card."""
    errors = []
    ctx = browser.new_context(viewport=dict(width=375, height=667), service_workers="block",
                              is_mobile=True, has_touch=True, timezone_id="Asia/Taipei")
    ctx.add_init_script(FIXTURE)
    ctx.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
    p = ctx.new_page()
    p.on("pageerror", lambda err: errors.append(str(err)))
    p.set_default_timeout(5000)
    p.clock.set_fixed_time(datetime(2026, 12, 17, 6, tzinfo=timezone.utc))

    def mini(pose):
        p.wait_for_selector(f'.mini:visible [data-pose="{pose}"]')
        box = p.locator(".mini").bounding_box()
        assert box["y"] == 0 and 44 <= box["height"] <= 70, box

    p.goto(url + "?phone=1")
    p.wait_for_selector("#reveal")
    assert not p.is_visible(".mini")
    p.tap("#reveal")
    mini(1)
    p.evaluate("document.querySelector('.reviewfoot').scrollIntoView({block:'end'})")
    p.tap('[data-g="1"]')
    mini(5)
    assert "不記得" in p.inner_text(".mini")
    assert p.locator("#review").bounding_box()["y"] >= p.locator(".mini").bounding_box()["height"]
    p.wait_for_function("sent.length === 1")
    mini(1)  # expiry survives the sync render
    p.tap(".mini")
    mini(4)
    p.tap("#hint")
    mini(2)
    p.tap("#reveal")
    p.tap('[data-g="2"]')
    mini(2)
    p.wait_for_selector('.mini:visible:has-text("模糊")')
    p.tap("#reveal")
    mini(1)
    p.tap('[data-g="1"]')
    mini(5)
    assert p.is_visible(".done-actions")
    mini(3)
    p.wait_for_function("sent.length === 3")
    assert p.evaluate("sent.map(e=>e.p_grade)") == [1, 2, 1]
    p.tap("#nav-reading")
    p.tap("[data-mode=quiz]")
    p.evaluate("scrollTo(0,document.body.scrollHeight)")
    mini(2)
    p.tap('.passage mark.q:last-of-type button')
    p.tap('.peek [data-pick]:not(:has-text("後續影響"))')
    mini(5)
    assert "答錯" in p.inner_text(".mini")
    p.tap(".peek .q-foot .primary")
    p.tap('.peek [data-pick]:has-text("最頂尖")')
    mini(3)
    p.tap(".mini")
    assert p.is_visible(".peek")
    p.tap("#nav-words")
    p.fill("#q", "delve")
    p.tap(".row-open")
    p.tap(".det details summary")
    p.tap('.det [data-opt="read"]')
    assert p.is_visible('.det details[open] .why [data-pose="5"]')
    assert "正確答案是 delve" in p.inner_text(".det .why")
    p.tap("#nav-today")
    p.tap("#tab-clinic")
    assert p.is_visible('#clinic .why [data-pose="5"]')
    p.tap("#nav-settings")
    p.select_option("#companion-mode", "off")
    p.tap("#nav-today")
    p.tap("#tab-clinic")
    assert not p.is_visible(".mini") and not p.is_visible("#clinic .quiz-face")
    assert p.evaluate("sent.length") == 3
    p.tap("#nav-settings")
    p.select_option("#companion-mode", "full")
    p.tap("#nav-reading")
    p.wait_for_selector("#v-reading:visible .ask")
    p.evaluate("scrollTo(0,document.body.scrollHeight)")
    p.tap(".mini")
    assert p.is_visible("#editor-studio .reply")
    p.goto(url + "research.html")
    p.wait_for_selector("#report-header")
    p.evaluate("document.querySelector('#report').style.minHeight='200vh'; scrollTo(0,700)")
    mini(1)
    p.tap(".mini")
    assert p.is_visible("#guide")
    p.evaluate("window.switchTo(null)")
    p.wait_for_selector("#login")
    assert not p.is_visible(".mini")
    assert not errors, errors
    ctx.close()
    print("Passed phone reactions", flush=True)


if __name__ == "__main__":
    handler = partial(Handler, directory=str(Path(__file__).resolve().parents[2]))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"))
        for width in (320, 390, 820, 1280):
            run(browser, f"http://127.0.0.1:{server.server_port}/", width)
        run_phone(browser, f"http://127.0.0.1:{server.server_port}/")
        browser.close()
        server.shutdown()
