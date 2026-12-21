"""QA07. Run with the built HTML path and the same dependencies as check-hotfix.py."""
from datetime import date
from io import BytesIO
import json
import os
from pathlib import Path
import sys

from openpyxl import Workbook
from playwright.sync_api import sync_playwright


def workbook(value, fmt=None, iso=False):
    book = Workbook(iso_dates=iso)
    items = book.active
    items.title = "品目"
    items.append(["品目コード", "品目名", "単位"])
    items.append(["QA", "検査品", "台"])
    lots = book.create_sheet("材料")
    lots.append(["ロット番号", "品目コード", "数量", "入荷日"])
    lots.append(["QA1", "QA", 5, date(2026, 12, 20)])
    lots.append(["QA2", "QA", value, date(2026, 12, 21)])
    if fmt:
        lots["C3"].number_format = fmt
    buf = BytesIO()
    book.save(buf)
    return dict(name="qa07.xlsx", buffer=buf.getvalue(),
                mimeType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


def exercise(page, url):
    def settle():
        page.wait_for_function("!document.querySelector('#workshop').inert")

    def click(op):
        page.locator(f'#workshop [data-op="{op}"]').first.click()
        settle()

    def log():
        return json.loads(page.evaluate("localStorage.getItem(WorkshopJournal.key('blank')) || '[]'"))

    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(90000)
    page.goto(url)
    page.select_option("#swSeed", "blank")
    settle()
    page.locator('[data-op="tab"][data-id="excel"]').first.click()
    settle()
    commit = page.locator('[data-op="cat-commit"]:enabled')
    for data, reject in [
        (workbook(46377), False),
        (workbook(date(2026, 12, 21)), True),
        (workbook(date(2026, 12, 21), iso=True), True),
        (workbook(46377, "mm-dd-yy"), True),
        (workbook(46377, 'yyyy"年"m"月"d"日"'), True),
        (workbook(2, "[h]:mm:ss"), True),
        (workbook("7", "yyyy-mm-dd"), False),
        (workbook(46377, '0" mm"'), False),
    ]:
        page.set_input_files("#catFile", data)
        settle()
        click("cat-preview")
        assert not log()
        message = page.inner_text("#swMessage")
        if reject:
            assert not commit.count(), "Date accepted as a quantity"
            assert all(s in message for s in ("材料", "C3", "数量", "日付")), message
        else:
            assert commit.count() == 1, message

    click("cat-commit")
    page.reload()
    assert len(log()) == 1
    assert log()[0]["command"]["batch"]["receipts"] == [
        {"lot": "QA1", "item": "QA", "qty": 5}, {"lot": "QA2", "item": "QA", "qty": 46377}]
    assert not errors, errors
    print("QA07 passed 8 Excel previews, atomicity and reload")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("APS_CHROMIUM"))
        try:
            exercise(browser.new_page(locale="ja-JP"), Path(sys.argv[1]).resolve().as_uri())
        finally:
            browser.close()
