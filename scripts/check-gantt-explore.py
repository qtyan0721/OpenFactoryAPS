"""Real mouse/keyboard checks on the standalone board, using only built-in data."""
import os
from pathlib import Path
import re
import sys

from playwright.sync_api import sync_playwright

HTML = (Path(sys.argv[1]) if len(sys.argv) > 1 else
        Path(__file__).resolve().parents[1] / "dist/board.html")


def check(p):
    errors, requests, confirmations = [], [], []

    def dismiss(dialog):
        confirmations.append(dialog.message)
        dialog.dismiss()

    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on("request", lambda r: requests.append(r.url) if r.url.startswith("http") else None)
    p.on("dialog", dismiss)
    p.set_default_timeout(90000)
    p.goto(HTML.resolve().as_uri())
    p.select_option("#swSeed", "workforce")
    p.wait_for_selector("#plScroll .wfPhase2")

    def toggle(name):
        p.click(f'[data-gx="{name}"]')

    def clock(x):
        return p.eval_on_selector("#plScroll .swTrack[data-minutes]",
                                  "(e,x)=>(x-e.getBoundingClientRect().left)*e.dataset.minutes/e.getBoundingClientRect().width", x)

    def fits():
        assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
        for sel in [".gtActions", ".gxTools", "#gxMap", "#gxLegend", "#gxTip"]:
            if p.locator(sel).count():
                assert p.eval_on_selector(sel, "e=>e.scrollWidth<=e.clientWidth+1"), sel

    def journal():
        return p.evaluate("""JSON.stringify(Object.entries(localStorage).filter(([k])=>
            /\\.(staff|workforce)$/.test(k)))""")

    before = journal()
    p.fill("#plFloor", "11:23")
    p.check("#plUrgent")
    for name in ("chain", "map", "cross"):
        toggle(name)
    p.locator('#plScroll [data-id="E1"].wfPhase2').hover()
    p.wait_for_selector("#gxTip")
    assert "09:10 – 09:15" in p.inner_text("#gxTip")
    assert "75分" in p.inner_text("#gxTip") and "P02" in p.inner_text("#gxTip")
    assert "25分遅れ" in p.inner_text("#gxTip")
    assert p.locator('#plScroll [data-id="D1"][data-gx-route=after]').count()
    assert re.match(r"09:1[0-5]", p.inner_text("#gxCursor span"))
    p.keyboard.press("Escape")
    assert not p.locator("#gxTip").count()
    print("P02 duty, duration, handoff, next operation, cursor", flush=True)

    p.eval_on_selector("#plScroll", "e=>e.scrollIntoView({block:'center'})")
    g = p.locator("#plScroll").bounding_box()
    x, y = int(g["x"]+g["width"]*0.45), int(g["y"]+80)
    p.mouse.move(x, y)
    first = clock(x)
    for n in range(3):
        prior = p.eval_on_selector("#plScroll", "e=>e.scrollWidth")
        p.mouse.wheel(0, -120)
        p.wait_for_function("w=>plScroll.scrollWidth>w", arg=prior)
        assert abs(clock(x)-first) < 1, (first, clock(x))
    assert p.input_value("#plFloor") == "11:23" and p.is_checked("#plUrgent")
    el = p.locator("#gxMap [role=slider]")
    el.press("End")
    p.wait_for_function("plScroll.scrollLeft>1000")
    right = p.eval_on_selector("#plScroll", "e=>e.scrollLeft")
    r = el.bounding_box()
    p.mouse.move(r["x"]+r["width"]*.8, r["y"]+25)
    p.mouse.down()
    p.mouse.move(r["x"]+r["width"]*.23, r["y"]+25, steps=4)
    p.mouse.up()
    assert 0 < p.eval_on_selector("#plScroll", "e=>e.scrollLeft") < right
    el.press("Home")
    p.wait_for_function("plScroll.scrollLeft===0")
    p.mouse.move(x, y)
    old = p.eval_on_selector("#plScroll", "e=>e.scrollWidth")
    p.mouse.wheel(0, 120)
    p.wait_for_function("n=>plScroll.scrollWidth<n", arg=old)
    assert not p.eval_on_selector("#plScroll .swTrack[data-minutes]", """e=>{
        const w=new WheelEvent('wheel',{deltaY:-100,clientX:450,ctrlKey:true,cancelable:true,bubbles:true});
        e.dispatchEvent(w);return w.defaultPrevented;
    }""")
    toggle("wheel")
    assert not p.eval_on_selector("#plScroll .swTrack[data-minutes]", """e=>{
        const w=new WheelEvent('wheel',{deltaY:100,clientX:450,cancelable:true,bubbles:true});
        e.dispatchEvent(w);return w.defaultPrevented;
    }""")
    toggle("wheel")
    print("wheel ±, anchored time, drafts, map drag, arrows and Ctrl+wheel", flush=True)

    p.click('[data-op="pl-switch"][data-id="split"]')
    toggle("full")
    p.wait_for_function("document.querySelector('#workshop.gxFull')!==null")
    assert p.locator(".plChart").bounding_box()["width"] >= p.viewport_size["width"]-2
    assert p.locator("#plSecond").is_visible()
    p.locator("#gxMap [role=slider]").press("End")
    p.wait_for_function("plScroll.scrollLeft>0&&plSecond.scrollLeft===plScroll.scrollLeft")
    p.locator("#gxMap [role=slider]").press("Home")
    p.wait_for_function("plScroll.scrollLeft===0&&plSecond.scrollLeft===0")
    if p.locator("#gfOpen").count():
        p.click("#gfOpen")
        p.fill("#gfQuery", "E1 P02 取出し")
        p.keyboard.press("Enter")
        p.wait_for_selector("#gfBack")
        assert p.locator(".gxFull .gfTarget").count() == 1
        p.click("#gfBack")
    p.keyboard.press("Escape")
    p.wait_for_selector("#workshop.gxFull", state="detached")
    p.click('[data-op="pl-switch"][data-id="split"]')
    assert journal() == before
    print("full window, split sync, exit, no command", flush=True)
    p.select_option("#swSeed", "staff")
    job = p.locator('#plScroll .swBar[data-id="H104-1-A"]').first
    job.scroll_into_view_if_needed()
    job.hover()
    p.wait_for_selector("#gxTip")
    assert p.locator('[data-gx-route="before"]').count()
    assert p.locator('[data-gx-route="after"]').count()
    r = job.bounding_box()
    x, y = r["x"]+r["width"]/2, r["y"]+r["height"]/2
    before = journal()

    def drag(offset):
        p.mouse.move(x, y)
        p.mouse.down()
        p.mouse.move(x+offset, y, steps=4)
        p.wait_for_selector("#gtDragNote")

    drag(145)
    p.wait_for_function("gtDragNote.innerText.includes('納入見込')")
    note = p.inner_text("#gtDragNote")
    assert "13:30 – 14:30" in note and "再計算" in note
    assert not confirmations and journal() == before
    p.mouse.up()
    p.wait_for_selector("#gtDragNote", state="detached")
    assert len(confirmations) == 1, confirmations
    after = note.split("再計算")[1].strip().splitlines()[0]
    counts = note.split("全体の")[1].split("悪化")[0].splitlines()[0].strip()
    # The Japanese layout uses both narrow and full-width spaces.
    words = " ".join(confirmations[-1].split())
    assert after in words and " ".join(counts.split()) in words, (note, confirmations[-1])
    assignment = note.split("割付　")[-1].splitlines()[0].split(" → ")[-1]
    if "割付　" in note:
        assert assignment in words, (note, confirmations[-1])
    assert journal() == before
    print("identical timing and due impact", note.replace("\n", " / "), flush=True)
    drag(-310)
    p.wait_for_function("gtDragNote.innerText.includes('移動不可')")
    p.keyboard.press("Escape")
    p.mouse.up()
    assert not p.locator("#gtDragNote,.moving").count() and len(confirmations) == 1
    assert journal() == before
    for w, h in [(1366, 768), (1093, 614), (390, 844), (320, 660)]:
        p.set_viewport_size({"width": w, "height": h})
        fits()
        toggle("full")
        fits()
        toggle("full")
        p.wait_for_selector(".gxFull", state="detached")
    assert not errors and not requests, (errors, requests)
    print("invalid drop cancelled, 4 widths, no exceptions or external requests", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("APS_CHROMIUM") or None)
        check(browser.new_page(locale="ja-JP", viewport={"width": 1440, "height": 930}))
        browser.close()
