"""The pages in a real browser, on the fixture's data, at a phone's and a desktop's width.

`--shots <directory>` keeps a capture of each page. Skipped, exit 0, where Playwright or its browser is
not installed.
"""
import json
import os
import subprocess
import sys
import tempfile
import urllib.request
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
NODE = ["node", "--experimental-strip-types", "--no-warnings"]
SIZES = ((390, 844), (1280, 800))
TABS = (("Sessions", "/", "sessions"), ("Questions", "/questions", "questions"), ("Réponses", "/reponses", "answers"),
        ("Décisions", "/decisions", "decisions"), ("Demandes", "/demandes", "requests"), ("Rapports", "/rapports", "reports"))

try:
    from playwright.sync_api import Error, expect, sync_playwright
except ImportError:
    print("e2e: skipped, Playwright is not installed")
    sys.exit(0)


def count(base, name):
    with urllib.request.urlopen(f"{base}/api/{name}") as answer:
        read = json.load(answer)
    return len(read if isinstance(read, list) else read.get("entries", read.get("requests")))


def check(browser, base, root, width, height, shots):
    context = browser.new_context(viewport={"width": width, "height": height}, locale="fr-FR", device_scale_factor=2 if width < 500 else 1)
    page = context.new_page()
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda message: errors.append(message.text) if message.type == "error" else None)

    def settled(name):
        page.wait_for_selector("#app:not([aria-busy])")
        expect(page.locator("[data-link=live]")).to_be_attached()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name} overflows at {width}"
        if shots:
            page.screenshot(path=os.path.join(shots, f"{name}-{width}.png"))

    entries = page.locator("[data-entry]")
    page.goto(base + "/")
    bar = page.locator("nav.tabs a")
    expect(page.locator("nav.tabs a > span")).to_have_text([name for name, _, _ in TABS])
    # The bar is at the thumb on a phone, at the head of the page on a desktop.
    assert (bar.first.bounding_box()["y"] > height / 2) == (width < 900)

    # Each tab, reached by its name, shows its entries, every one of them.
    for name, path, kind in TABS:
        bar.filter(has_text=name).click()
        page.wait_for_url(base + path)
        expect(bar.filter(has_text=name)).to_have_attribute("aria-current", "page")
        expect(entries).to_have_count(count(base, kind))
        settled(kind)
    expect(bar.filter(has_text="Questions").locator(".count")).to_have_text("2")

    # The quick figures stand at the head of Sessions, and each leads to its entries.
    page.goto(base + "/")
    figures = page.locator("[data-figures]")
    expect(figures.locator("b")).to_have_text(["2", "4", "2", "2"])
    figures.get_by_text("questions").click()
    page.wait_for_url(base + "/questions")

    # A tap opens an entry on its detail.
    page.goto(base + "/")
    shop = entries.filter(has=page.locator(".title", has_text="Orch: boutique"))
    expect(shop.get_by_text("Work: panier vide")).to_be_hidden()
    shop.locator("summary").click()
    expect(shop.get_by_text("Work: panier vide")).to_be_visible()
    settled("session-open")
    page.goto(base + "/questions")
    entries.first.locator("summary").click()
    expect(page.get_by_text("Combien de temps garder le panier ?")).to_be_visible()
    settled("question-open")

    # A question asked meanwhile appears by itself, what the reader opened kept.
    with open(os.path.join(root, "round/q-1.json"), encoding="utf-8") as asked:
        more = {**json.load(asked), "id": "q-9", "subject": "Une question posée pendant la lecture"}
    with open(os.path.join(root, "round/q-9.json"), "w", encoding="utf-8") as asked:
        json.dump(more, asked)
    expect(entries).to_have_count(3)
    expect(bar.filter(has_text="Questions").locator(".count")).to_have_text("3")
    expect(page.get_by_text("Combien de temps garder le panier ?").first).to_be_visible()

    # His own questions open on the last one; an answer unfolds whole, its table with it.
    page.goto(base + "/reponses")
    expect(page.get_by_text("Pourquoi la page produit est-elle lente")).to_have_count(2)
    expect(entries.last).to_be_in_viewport()
    entries.first.locator("summary").click()
    expect(entries.first.locator("table")).to_be_visible()
    settled("answer-open")

    page.goto(base + "/demandes")
    entries.filter(has_text="Alléger les photos").locator("summary").click()
    expect(page.get_by_text("On vise deux fois moins.")).to_be_visible()
    settled("request-open")

    # A report is found by its words and read; its markup is text: its image is no element, its script never ran.
    page.goto(base + "/rapports")
    page.locator('input[name="rapport"]').fill("expiration atelier")
    expect(entries).to_have_count(1)
    entries.first.click()
    expect(page.locator("article h1")).to_have_text("Panier vidé à l’expiration de la session")
    assert page.locator("article img").count() == 0 and "cassé" not in page.title()
    settled("report")

    page.goto(base + "/nulle-part")
    expect(page.locator("h2", has_text="Introuvable")).to_be_visible()
    assert errors == [], errors

    # These pages' worker rules their own server's address, for the page to open without the network.
    assert page.evaluate("navigator.serviceWorker.ready.then(one => one.active.scriptURL)") == base + "/service-worker.js"
    context.close()
    context = browser.new_context(viewport={"width": width, "height": height}, locale="fr-FR", service_workers="block")
    page = context.new_page()
    page.set_default_timeout(8000)

    # A read that fails, answers late or answers what the page cannot draw is said, never left as a loading page.
    for name, answer, said in (("failed", {"status": 502, "body": ""}, "/api/sessions: 502"), ("odd", {"json": [{}]}, "undefined")):
        page.route("**/api/sessions", lambda route, _, answer=answer: route.fulfill(**answer))
        page.goto(base + "/")
        expect(page.locator("main .note")).to_contain_text(said)
        settled(name)
        page.unroute("**/api/sessions")
    held = []
    page.route("**/api/sessions", lambda route: held.append(route))
    page.clock.install()
    page.goto(base + "/")
    expect(page.get_by_text("Lecture de la supervision…")).to_be_visible()
    page.clock.run_for(20_000)
    expect(page.locator("main .note")).to_contain_text("/api/sessions")
    held.pop().abort()

    # Where the pages' own files never come, the document itself says so.
    page.route("**/app.js", lambda route: route.abort())
    page.goto(base + "/")
    expect(page.locator(".late")).to_be_attached()
    context.close()


def run(size, shots):
    """One width, on its own data, server and browser."""
    width, height = size
    with sync_playwright() as playwright, tempfile.TemporaryDirectory(prefix="dashboard-e2e-") as root:
        browser = playwright.chromium.launch()
        subprocess.run([*NODE, os.path.join(HERE, "fixture.ts"), root], check=True)
        server = subprocess.Popen([*NODE, os.path.join(HERE, "..", "server", "main.ts"), "--port", "0", "--root", root],
                                  stdout=subprocess.PIPE, text=True, env={**os.environ, "HOME": os.path.join(root, "home")})
        try:
            check(browser, server.stdout.readline().split()[1], root, width, height, shots)
        finally:
            server.terminate()
            server.wait()
            browser.close()
    return f"e2e: {width} px, passed"


def main():
    shots = sys.argv[sys.argv.index("--shots") + 1] if "--shots" in sys.argv else None
    with sync_playwright() as playwright:
        try:
            playwright.chromium.launch().close()
        except Error as error:
            if "Executable doesn't exist" not in str(error):
                raise
            print("e2e: skipped, Playwright has no browser")
            return
    with ThreadPoolExecutor() as pool:
        for line in pool.map(lambda size: run(size, shots), SIZES):
            print(line)


main()
