"""poc-browse — opens pages in a headless Chromium and says what it saw; poc.ts decides.

stdin: {"pages": [{"key", "url", "width", "height", "capture"}], "cookie": {"name", "value", "url"}}
stdout: [{"key", "width", "status", "text", "media", "console": [{"type", "text"}], "errors", "capture", "failure"?}]

A thin adapter around Playwright, run by `poc.sh publish` only: what a page means is poc.ts's
`problemsOf`. Exit 0 with the list, 3 when Playwright cannot start (the reason on stderr).
"""


def main():  # pragma: no cover - needs a browser; the decisions are poc.ts's, tested there
    import json
    import sys

    wait_ms = 30000
    settle_ms = 1500
    request = json.load(sys.stdin)
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("playwright is not installed: pip install playwright && playwright install chromium", file=sys.stderr)
        return 3
    seen = []
    with sync_playwright() as playwright:
        try:
            browser = playwright.chromium.launch()
        except Exception as error:
            print("chromium cannot start: %s (playwright install chromium)" % error, file=sys.stderr)
            return 3
        for page_request in request["pages"]:
            context = browser.new_context(viewport={"width": page_request["width"], "height": page_request["height"]})
            context.add_cookies([dict(request["cookie"])])
            page = context.new_page()
            messages = []
            errors = []
            page.on("console", lambda message: messages.append({"type": message.type, "text": message.text}))
            page.on("pageerror", lambda error: errors.append(str(error)))
            fact = {"key": page_request["key"], "width": page_request["width"], "capture": page_request["capture"]}
            try:
                response = page.goto(page_request["url"], wait_until="networkidle", timeout=wait_ms)
                page.wait_for_timeout(settle_ms)
                fact["status"] = response.status if response is not None else None
                fact["text"] = page.evaluate("() => (document.body ? document.body.innerText.trim().length : 0)")
                fact["media"] = page.evaluate("() => document.querySelectorAll('img, svg, canvas, video').length")
                page.screenshot(path=page_request["capture"], full_page=False)
            except Exception as error:
                fact["failure"] = str(error).splitlines()[0] if str(error) else type(error).__name__
            fact["console"] = messages
            fact["errors"] = errors
            seen.append(fact)
            context.close()
        browser.close()
    json.dump(seen, sys.stdout)
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
