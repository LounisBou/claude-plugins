"""The pages in a real browser, on the fixture's data, at a phone's and a desktop's width.

It holds under any look: it finds what it checks by the marks every look carries (`data-card`,
`data-row`, `data-link`). `--shots <directory>` keeps a capture of each page. Skipped, exit 0, where
Playwright or its browser is not installed.
"""
import json
import os
import subprocess
import sys
import tempfile
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
NODE = ["node", "--experimental-strip-types", "--no-warnings"]
SIZES = ((390, 844), (1280, 800))

try:
    from playwright.sync_api import Error, expect, sync_playwright
except ImportError:
    print("e2e: skipped, Playwright is not installed")
    sys.exit(0)


def get(base, path):
    with urllib.request.urlopen(base + path) as answer:
        return json.load(answer)


def pages_of(base):
    cards = get(base, "/api/state")["cards"]
    shop = next(card for card in cards if card["name"] == "Orch: boutique")
    return cards, shop, [
        ("home", "/"), ("orchestration", "/o/" + shop["id"]), ("pr", "/o/" + shop["id"] + "/pr"), ("questions", "/questions"),
        ("reports", "/rapports"), ("report", "/rapports/atelier/report-panier.md"),
    ]


def check(browser, base, root, width, height, shots):
    cards, shop, pages = pages_of(base)
    context = browser.new_context(viewport={"width": width, "height": height}, locale="fr-FR", device_scale_factor=2 if width < 500 else 1)
    page = context.new_page()
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda message: errors.append(message.text) if message.type == "error" else None)

    for name, path in pages:
        page.goto(base + path)
        page.wait_for_selector("#app:not([aria-busy])")
        expect(page.locator("[data-link=live]").first).to_be_attached()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name} overflows at {width}"
        if shots:
            page.screenshot(path=os.path.join(shots, f"{name}-{width}.png"))

    # The report's markup is text: its image is not an element, its script never ran.
    expect(page.locator("article h1")).to_have_text("Panier vidé à l’expiration de la session")
    assert page.locator("article img").count() == 0 and "cassé" not in page.title()

    # One card per session, and from it the page of that orchestration with all its open rows.
    page.goto(base + "/")
    page.wait_for_selector("[data-card]")
    shown = page.eval_on_selector_all("[data-card]", "nodes => [...new Set(nodes.map(node => node.dataset.card))].sort()")
    assert shown == sorted(card["id"] for card in cards), shown
    page.locator(f'[data-card="{shop["id"]}"]').first.click()
    page.wait_for_url("**/o/" + shop["id"] + "*")
    page.goto(base + "/o/" + shop["id"] + "/lignes")
    rows = page.locator("[data-row]")
    expect(rows).to_have_count(shop["rows"]["open"])

    # The state buttons and the search narrow the rows; a row opens on its note.
    page.locator('button[data-state="working"]').first.click()
    expect(page.locator("[data-row]:visible")).to_have_count(shop["rows"]["working"])
    page.locator('button[data-state="working"]').first.click()
    page.locator('input[name="lignes"]').fill("telephone")
    expect(page.locator("[data-row]:visible")).to_have_count(1)
    page.locator("[data-row]:visible summary").click()
    expect(page.get_by_text("60 % du poids")).to_be_visible()

    # A row written by the orchestrator appears by itself, what the reader typed and opened kept.
    with open(os.path.join(root, "briefs/atelier/dispatch-record.jsonl"), "a", encoding="utf-8") as record:
        record.write(json.dumps({"id": 100 + width, "label": "Une ligne écrite pendant la lecture", "state": "open", "blocker": "none"}) + "\n")
    expect(rows).to_have_count(shop["rows"]["open"] + 1)
    expect(page.locator('input[name="lignes"]')).to_have_value("telephone")
    expect(page.get_by_text("60 % du poids")).to_be_visible()

    page.goto(base + "/nulle-part")
    expect(page.get_by_text("Introuvable")).to_be_visible()
    assert errors == [], errors
    context.close()


def main():
    shots = sys.argv[sys.argv.index("--shots") + 1] if "--shots" in sys.argv else None
    with sync_playwright() as playwright:
        try:
            browser = playwright.chromium.launch()
        except Error as error:
            if "Executable doesn't exist" not in str(error):
                raise
            print("e2e: skipped, Playwright has no browser")
            return
        for width, height in SIZES:
            with tempfile.TemporaryDirectory(prefix="dashboard-e2e-") as root:
                subprocess.run([*NODE, os.path.join(HERE, "fixture.ts"), root], check=True)
                server = subprocess.Popen([*NODE, os.path.join(HERE, "..", "server", "main.ts"), "--port", "0", "--root", root], stdout=subprocess.PIPE, text=True)
                try:
                    base = server.stdout.readline().split()[1]
                    check(browser, base, root, width, height, shots)
                    print(f"e2e: {width} px, passed")
                finally:
                    server.terminate()
                    server.wait()
        browser.close()


main()
