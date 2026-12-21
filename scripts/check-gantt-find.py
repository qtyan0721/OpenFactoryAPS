"""Use a clean standalone HTML in Chromium. The only data used are built-in samples."""
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist" / "board.html"


def check(page, width):
    page.set_default_timeout(45000)
    errors, requests = [], []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.on("request", lambda req: requests.append(req.url) if req.url.startswith("http") else None)
    page.goto(HTML.as_uri())
    page.select_option("#swSeed", "workforce")
    page.wait_for_selector("#plScroll .wfPhase2")

    def click(op, key=None):
        suffix = f'[data-id="{key}"]' if key else ""
        page.locator(f'[data-op="pl-{op}"]' + suffix).first.click()

    def ready():
        page.wait_for_function("!document.querySelector('#workshop').inert")

    def search(text):
        page.click("#gfOpen")
        page.fill("#gfQuery", text)

    def arrive():
        page.wait_for_selector("#gfBack")
        ready()

    def assert_width():
        page.wait_for_function("document.documentElement.scrollWidth<=innerWidth+1")
        for selector in (".gfTools", "#gfResults", "#gfTrail", "#gfDialog"):
            if page.locator(selector).count():
                assert page.eval_on_selector(selector, "e=>e.scrollWidth<=e.clientWidth+1"), selector

    def snapshot():
        return page.evaluate("""() => {
          const el=id=>document.getElementById(id);
          const pos=id=>[el(id).scrollLeft,el(id).scrollTop];
          return [scrollX,scrollY,pos('plScroll'),pos('plSecond'),
            el('plSearch').value,el('plFilter').value,el('plFloor').value,el('plUrgent').checked,
            el('gtMinutes').value,el('gtBatch').innerText,
            [...document.querySelectorAll('.swBar.chosen,.swBar.gtMarked')].map(b=>b.dataset.id),
            el('plScroll').scrollWidth,el('plScroll').dataset.mode,el('plSecond').dataset.mode];
        }""")

    def storage():
        return page.evaluate("JSON.stringify({...localStorage})")

    def unload():
        arrive()
        assert "取出し P02" in page.inner_text("#gfTrail")
        assert "09:10 – 09:15" in page.inner_text("#gfTrail")
        assert page.locator(".gfTarget").count() == 1
        assert page.eval_on_selector(".gfTarget", """b=>{
          const s=b.closest('.gtScroller'), r=b.getBoundingClientRect(), f=s.getBoundingClientRect();
          const head=s.querySelector('.swMachine').getBoundingClientRect().right;
          return b.dataset.id==='E1' && b.closest('.swTrack').dataset.worker==='P02' &&
            b.dataset.begin==='70' && b.dataset.end==='75' && r.width>=32 &&
            r.left>=head-1 && r.right<=f.right+1 && r.top>=f.top && r.bottom<=f.bottom+1;
        }""")
        assert_width()

    original = storage()
    narrow = page.locator('#plScroll .swBar.wfPhase2[data-id="E1"]').bounding_box()["width"]
    page.fill("#plSearch", "対象外")
    assert not page.locator("#plScroll").count()
    search("該当なし <img>")
    assert "該当" in page.inner_text("#gfCount") and not page.locator("#gfResults img").count()
    page.keyboard.press("Enter")
    assert page.locator("#gfDialog[open]").count()
    page.fill("#gfQuery", "Ｅ１０１")
    assert page.locator(".gfPick").count() == 2
    page.eval_on_selector("#gfQuery", """e=>e.dispatchEvent(new KeyboardEvent('keydown',
      {key:'Enter',isComposing:true,bubbles:true,cancelable:true}))""")
    assert page.locator("#gfDialog[open]").count()
    page.keyboard.press("Escape")
    ready()
    assert page.input_value("#plSearch") == "対象外" and not page.locator("#gfTrail").count()
    search("Ｅ１　Ｐ０２　取り出し")
    assert page.locator(".gfActive .gfBest").count() == 1
    assert_width()
    page.keyboard.press("Enter")
    unload()
    enlarged = page.locator(".gfTarget").bounding_box()["width"]
    assert enlarged > narrow and page.locator("#plScroll .swBar").count() == 27
    page.keyboard.press("Escape")
    ready()
    assert not page.locator("#plScroll").count() and page.input_value("#plSearch") == "対象外"
    assert original == storage()
    page.fill("#plSearch", "")
    print(width, "zero hits, IME, cancel, full-width input and 5-minute duty", narrow, enlarged, flush=True)

    click("mode", "machine")
    click("switch", "split")
    page.select_option("#plOther", "person")
    for _ in range(4):
        click("zoom", "in")
    page.select_option("#plFilter", "pending")
    page.fill("#plSearch", "W101")
    click("multi")
    click("all")
    page.fill("#gtMinutes", "17")
    page.fill("#plFloor", "11:12")
    page.check("#plUrgent")
    page.evaluate("""() => {
      plScroll.scrollTo(760,105);plSecond.scrollTo(760,180);
      gfOpen.scrollIntoView({block:'center'});gfOpen.focus({preventScroll:true});
    }""")
    page.wait_for_function("plScroll.scrollLeft>0 && plScroll.scrollLeft===plSecond.scrollLeft")
    before, prefs = snapshot(), storage()
    page.keyboard.press("/")
    page.fill("#gfQuery", "E1")
    page.keyboard.press("ArrowDown")
    assert "2件目" in page.inner_text("#gfCount")
    page.keyboard.press("ArrowUp")
    page.locator(".gfActive .gfDuty").filter(has_text="取出し").click()
    unload()
    assert not page.locator("#gtBatch").count()
    assert page.input_value("#plSearch") == page.input_value("#plFilter") == ""
    page.keyboard.press("F3")
    ready()
    assert "2 / " in page.inner_text("#gfTrail")
    page.keyboard.press("Shift+F3")
    ready()
    assert "1 / " in page.inner_text("#gfTrail")
    unload()
    search("P02 09:10 取出し")
    page.locator(".gfPick").first.click()
    unload()
    click("find-align")
    unload()
    page.click("#gfBack")
    ready()
    after = snapshot()
    assert before == after, (before, after)
    assert prefs == storage()
    print(width, "split panes, original scroll, batch selection, drafts and next/previous", before[:4], flush=True)

    click("clearMarks")
    click("clear")
    click("switch", "split")
    click("zoom", "fit")
    click("switch", "daily")
    click("mode", "load")
    search("取出し P02")
    page.locator(".gfBest").first.click()
    unload()
    page.click("#gfBack")
    assert page.get_attribute("#plScroll", "data-mode") == "load"
    assert page.get_attribute('[data-op=pl-switch][data-id=daily]', "aria-pressed") == "true"
    click("mode", "person")
    page.locator('[data-op=pl-locate][data-id=D1]').first.click()
    arrive()
    assert "D1" in page.inner_text("#gfTrail")
    click("find-stay")
    assert not page.locator(".gfTarget,#gfTrail").count()

    if width >= 1000:
        click("zoom", "fit")
        for _ in range(4):
            click("zoom", "in")
        page.eval_on_selector("#plScroll", "e=>{e.scrollIntoView({block:'center'});e.scrollTo(500,0)}")
        xy = page.eval_on_selector("#plScroll", """s=>{
          const r=s.getBoundingClientRect();
          for(let y=r.top+55;y<r.bottom-8;y+=12)for(let x=r.right-30;x>r.left+240;x-=28){
            const b=document.elementFromPoint(x,y);
            if(b?.closest('.swTrack[data-minutes]')&&!b.closest('button'))return [x,y];
          }
        }""")
        assert xy
        x, y = xy
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x-155, y-15, steps=6)
        page.mouse.up()
        assert page.eval_on_selector("#plScroll", "s=>Math.abs(s.scrollLeft-655)<2")
        assert not page.locator(".gfPan,#gtDragNote").count()
        page.locator("#plScroll").focus()
        page.keyboard.press("ArrowRight")
        page.wait_for_function("plScroll.scrollLeft>656")
        assert not page.locator(".swAlert").count()
    print(width, "daily load, direct locate, stay and scroll", flush=True)

    page.select_option("#swSeed", "dispatch")
    search("")
    count = int(page.inner_text("#gfCount").split("件")[0])
    if count > 24:
        assert page.locator(".gfPick").count() == 24
        page.click('#gfDialog [data-page="1"]')
        assert "25件目" in page.inner_text("#gfCount")
        page.keyboard.press("ArrowUp")
        assert "24件目" in page.inner_text("#gfCount")
    page.keyboard.press("Enter")
    arrive()
    page.select_option("#swSeed", "workforce")
    page.wait_for_selector("#plScroll")
    assert not page.locator("#gfTrail,#gfDialog,.gfTarget").count()
    assert not errors and not requests, (errors, requests)
    print(width, count, "work items, dataset switch, no page errors or external requests", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("APS_CHROMIUM") or None)
        for width, height in [(1366, 768), (1093, 614), (390, 844), (320, 660)]:
            page = browser.new_page(locale="ja-JP", viewport={"width": width, "height": height})
            check(page, width)
            page.close()
        browser.close()
