"""Offline acceptance of QA03–05. Use Playwright Chromium and openpyxl; synthetic records only."""
from io import BytesIO
import json
import os
from pathlib import Path
import sys

from openpyxl import Workbook
from playwright.sync_api import sync_playwright


def workbook(value):
    book = Workbook()
    items = book.active
    items.title = "品目"
    items.append(["品目コード", "品目名", "単位"])
    items.append(["QA", "検査品", "台"])
    receipts = book.create_sheet("材料")
    receipts.append(["ロット番号", "品目コード", "数量"])
    receipts.append(["QA1", "QA", 1])
    receipts.append(["QA2", "QA", value])
    stream = BytesIO()
    book.save(stream)
    return dict(name="batch.xlsx", mimeType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                buffer=stream.getvalue())


def exercise(browser, url):
    context = browser.new_context(locale="ja-JP")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.set_default_timeout(90000)
    page.goto(url)
    version = page.evaluate("WorkshopJournal.key('')")
    key = version + 'ready'

    def settle():
        page.wait_for_function("!document.querySelector('#workshop').inert")

    def click(action, name=None):
        selector = f'#workshop [data-op="{action}"]'
        if name:
            selector += f'[data-id="{name}"]'
        page.locator(selector).first.click()
        settle()

    def restore(payload):
        page.set_input_files("#swImport", dict(name="replay.json", mimeType="application/json", buffer=payload))
        settle()

    def read(name):
        return page.evaluate("key=>localStorage.getItem(key)", name)

    page.select_option('#swSeed', 'blank')
    click('tab', 'excel')
    for value in (True, False, '=1+0', 1):
        page.set_input_files('#catFile', workbook(value))
        settle()
        if page.locator('[data-op=cat-preview]').count():
            click('cat-preview')
        assert bool(page.locator('[data-op=cat-commit]:enabled').count()) == (type(value) is int)
        if type(value) is bool:
            assert 'C3' in page.inner_text('#swMessage')
        assert read(version + 'blank') is None
    print("QA03 checks cell type, address and atomicity", flush=True)

    page.select_option('#swSeed', 'ready')
    page.evaluate("""key=>{
        const write=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){
            if(k===key)throw new DOMException("Full","QuotaExceededError");
            write.call(this,k,v);
        };
    }""", key)
    click("tab", "work")
    click("work", "G1")
    click("start")
    assert '未保存' in page.inner_text('#swTools')
    with page.expect_download() as backup:
        page.select_option('#swSeed', 'blank')
    raw = backup.value.path().read_bytes()
    assert json.loads(raw)['log'][0]['command']['id'] == 'G1'
    page.select_option('#swSeed', 'ready')
    assert '更新 1' in page.inner_text('#swTools') and read(key) is None
    page.reload()
    assert '更新 0' in page.inner_text('#swTools')
    click('settings')
    restore(raw)
    assert json.loads(read(key)) == json.loads(raw)['log']
    print("QA04 recovers the exact unsaved command after a fresh load", flush=True)

    for broken in ('[{"revision":', '{}', json.dumps([{**json.loads(raw)['log'][0],
                                                       'command': {'type': 'invalid'}}])):
        page.evaluate("([k,v])=>localStorage.setItem(k,v)", [key, broken])
        page.reload()
        assert page.locator('#swSeed').is_visible() and '復旧' in page.inner_text('#swContent')
        with page.expect_download() as original:
            click('export')
        assert original.value.path().read_bytes() == broken.encode()
        restore(b'{"schema":"aps.workshop.backup.v1","seed":"blank","log":[]}')
        assert read(key) == broken
        restore(raw)
        assert json.loads(read(key)) == json.loads(raw)['log']
        assert page.evaluate("""([key,value])=>Object.keys(localStorage).some(
            k=>k.startsWith(key+'.recovery.')&&localStorage.getItem(k)===value)""", [key, broken])
    assert not errors, errors
    print("QA05 verifies original bytes, wrong-dataset rejection, archive and restore")
    context.close()


if __name__ == "__main__":
    path = Path(sys.argv[1]) if len(sys.argv)>1 else Path("dist/board.html")
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.getenv("APS_CHROMIUM"))
        try:
            exercise(chromium, path.resolve().as_uri())
        finally:
            chromium.close()
