"""poc-browse — opens pages in a headless Chromium and says what it saw; poc.ts decides.

stdin: {"pages": [{"key", "url", "width", "height", "capture"}], "cookie": {"name", "value", "url"},
        "route": {"origin", "to"}, "login"?: {"path", "steps": [{"fill", "env"} | {"click"}]}}
stdout: [{"key", "width", "status", "text", "media", "console": [{"type", "text", "url"}], "errors", "final",
          "capture", "failure"?}]

A thin adapter around Playwright, run by `poc.sh publish` only: what a page means is poc.ts's
`problemsOf`. Every request to the route's origin is answered by the local router (no service worker
is registered, its script request escaping the route; an event stream
is answered empty, it would hold the page open; a redirect is followed: on a page by sending the
browser to its target, which is routed again, so the address it ends on is the redirect's). With a `login`, each page first signs in: a `fill`
step types the value of the environment variable it names (else of the same name in `~/.env`), a
`click` step clicks, then the browser must leave the sign-in path. A value is never printed: a
failed sign-in names its step and the error's type only. What the sign-in logged is dropped, so
the facts are the point's. Exit 0 with the list, 3 when Playwright cannot start (the reason on stderr).
"""


def main():  # pragma: no cover - needs a browser; tested by poc.spec.ts when Playwright is installed
    import json
    import os
    import sys
    from urllib.parse import urljoin, urlparse

    wait_ms = 30000
    settle_ms = 3000
    request = json.load(sys.stdin)
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("playwright is not installed: pip install playwright && playwright install chromium", file=sys.stderr)
        return 3

    def secret(name):
        if os.environ.get(name):
            return os.environ[name]
        try:
            with open(os.path.join(os.path.expanduser("~"), ".env"), encoding="utf-8") as env_file:
                for line in env_file:
                    key, sep, value = line.strip().removeprefix("export ").partition("=")
                    if sep and key.strip() == name:
                        return value.strip().strip("\"'") or None
        except OSError:
            return None
        return None

    origin, to = request["route"]["origin"], request["route"]["to"]
    login = request.get("login")

    def through_router(route):
        asked = route.request
        if "text/event-stream" in asked.headers.get("accept", ""):
            return route.fulfill(status=204, body="")
        local = to + asked.url[len(origin):]
        answer = route.fetch(url=local, headers=asked.all_headers(), max_redirects=0)
        target = answer.headers.get("location")
        if 300 <= answer.status < 400 and target:
            if not asked.is_navigation_request():
                return route.fulfill(response=route.fetch(url=local, headers=asked.all_headers()))
            # Chromium does not route a redirect's own request: the page goes there itself.
            target = urljoin(asked.url, target)
            target = origin + target[len(to):] if target.startswith(to) else target
            return route.fulfill(status=200, content_type="text/html", body="<script>location.replace(%s)</script>" % json.dumps(target))
        return route.fulfill(response=answer)

    def sign_in(page):
        try:
            page.goto(origin + login["path"], wait_until="load", timeout=wait_ms)
        except Exception as error:
            return "sign-in: %s not opened (%s)" % (login["path"], type(error).__name__)
        for number, step in enumerate(login["steps"], start=1):
            what = "fill %s" % step["fill"] if "fill" in step else "click %s" % step["click"]
            try:
                if "fill" in step:
                    value = secret(step["env"])
                    if value is None:
                        return "sign-in step %d (%s): %s is set neither in the environment nor in ~/.env" % (number, what, step["env"])
                    page.locator(step["fill"]).first.fill(value, timeout=wait_ms)
                else:
                    page.locator(step["click"]).first.click(timeout=wait_ms)
            except Exception as error:
                return "sign-in step %d (%s): %s" % (number, what, type(error).__name__)
        try:
            page.wait_for_url(lambda url: not urlparse(url).path.startswith(login["path"]), timeout=wait_ms)
        except Exception as error:
            return "sign-in: still on %s after its steps (%s)" % (login["path"], type(error).__name__)
        return None

    seen = []
    with sync_playwright() as playwright:
        try:
            browser = playwright.chromium.launch()
        except Exception as error:
            print("chromium cannot start (playwright install chromium): %s" % error, file=sys.stderr)
            return 3
        for page_request in request["pages"]:
            context = browser.new_context(viewport={"width": page_request["width"], "height": page_request["height"]}, service_workers="block")
            context.add_cookies([dict(request["cookie"])])
            context.route(origin + "/**", through_router)
            page = context.new_page()
            messages = []
            errors = []
            page.on("console", lambda message: messages.append({"type": message.type, "text": message.text, "url": message.location.get("url", "")}))
            page.on("pageerror", lambda error: errors.append(str(error)))
            fact = {"key": page_request["key"], "width": page_request["width"], "capture": page_request["capture"]}
            refused = sign_in(page) if login else None
            if refused is not None:
                fact["failure"] = refused
            else:
                del messages[:], errors[:]
                try:
                    response = page.goto(page_request["url"], wait_until="load", timeout=wait_ms)
                    page.wait_for_timeout(settle_ms)
                    fact["status"] = response.status if response is not None else None
                    fact["final"] = page.url
                    fact["text"] = page.evaluate("() => (document.body ? document.body.innerText.trim().length : 0)")
                    fact["media"] = page.evaluate("() => document.querySelectorAll('img, svg, canvas, video').length")
                    page.screenshot(path=page_request["capture"], full_page=False)
                except Exception as error:
                    fact["failure"] = str(error).splitlines()[0] if str(error) else type(error).__name__
            fact["console"] = messages
            fact["errors"] = errors
            seen.append(fact)
            # A request still on its way would fail in the route after the close, and take the next page with it.
            context.unroute_all(behavior="ignoreErrors")
            context.close()
        browser.close()
    json.dump(seen, sys.stdout)
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
