"""Optional end-to-end checks for the local API, browser build and offline demo."""
from contextlib import contextmanager
from pathlib import Path
import socket
from threading import Thread
from time import monotonic, sleep

from playwright.sync_api import Page, expect, sync_playwright
import uvicorn

from fastapi.staticfiles import StaticFiles
from scripts.build_web import build
from tracemind.api import app

ROOT = Path(__file__).resolve().parents[1]


@contextmanager
def local_api(application=app):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config(application, log_level="error"))
        thread = Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            deadline = monotonic() + 15
            while not server.started:
                if not thread.is_alive() or monotonic() >= deadline:
                    raise RuntimeError("Could not start local API")
                sleep(.05)
            yield f"http://127.0.0.1:{sock.getsockname()[1]}"
        finally:
            server.should_exit = True
            thread.join(5)


def check_dashboard(page: Page, url: str):
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.goto(url)
    expect(page.locator("#cards strong")).to_have_count(4, timeout=15000)
    page.locator("#chart").hover()
    expect(page.locator("#tooltip")).to_be_visible()
    page.locator("#top .incident").first.click()
    expect(page.locator("#detail")).to_contain_text("Suggested investigation")
    name = page.locator("#incidentTitle").inner_text()
    page.locator("#focusService").click()
    expect(page.locator("#service")).to_have_value(name)
    page.select_option("#service", "")
    page.click("#view")
    page.select_option("#sort", "time")
    expect(page.locator("#all .incident").first).to_be_visible()
    page.click("[data-page=model]")
    expect(page.locator("#evaluation")).to_contain_text("Precision")
    page.click("[data-page=overview]")
    with page.expect_download() as info:
        page.click("#export")
    report = info.value.path().read_text(encoding="utf-8")
    assert "INC-001" in report and "320 windows" in report
    for width in (360, 390, 768, 1050, 1440):
        page.set_viewport_size({"width": width, "height": 900})
        assert page.evaluate("document.body.scrollWidth <= innerWidth"), width
    if url.startswith("http"):
        page.click("#load")
        page.set_input_files("#baseline", ROOT / "data" / "baseline.csv")
        page.set_input_files("#observed", ROOT / "data" / "baseline.csv")
        page.click("#run")
        expect(page.locator("#error")).to_contain_text("baseline must end")
        page.set_input_files("#observed", ROOT / "data" / "observed.csv")
        page.click("#run")
        expect(page.locator("#source")).to_have_text("Imported CSV", timeout=15000)
        page.click("[data-page=model]")
        expect(page.locator("#evaluation")).to_be_hidden()
        page.click("#load")
        page.get_by_role("button", name="Load demo").click()
        expect(page.locator("#source")).to_have_text("Synthetic demo")
    else:
        expect(page.locator("#load")).to_be_hidden()
    assert not errors, errors


if __name__ == "__main__":
    build(ROOT / "dist")
    web = StaticFiles(directory=ROOT / "dist", html=True)
    with local_api() as url, local_api(web) as static_url, sync_playwright() as pw:
        browser = pw.chromium.launch()
        for location in (url, static_url, (ROOT / "TraceMind-Demo.html").as_uri()):
            tab = browser.new_page()
            posted = []
            tab.on("request", lambda req: posted.append(req.url) if req.method == "POST" else None)
            check_dashboard(tab, location)
            if location == static_url:
                assert not posted, "The static dashboard must keep CSV files in the browser"
            tab.close()
        browser.close()
        print("Local API, hosted dashboard and offline report checks passed.")
