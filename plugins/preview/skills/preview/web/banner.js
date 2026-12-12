/*
 * The identifier of the build on screen, discreet: a tab on the left edge, which opens the test steps of the screen and the
 * way back to the catalogue. In a shadow root, so that neither side's styles reach the other.
 */
(() => {
  const id = document.currentScript.dataset.poc;
  const commit = document.currentScript.dataset.commit;
  const host = document.createElement("preview-banner");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      button, a { font: inherit; cursor: pointer; }
      .tab { position: fixed; left: 0; top: 42%; z-index: 2147483000; writing-mode: vertical-rl; border: 0;
        border-radius: 0 6px 6px 0; padding: 8px 2px; background: #111827; color: #fff; opacity: .7; box-shadow: 0 0 0 1px rgba(255,255,255,.55);
        font: 700 10px/1.2 -apple-system, system-ui, sans-serif; }
      .panel { position: fixed; left: 8px; right: 8px; bottom: calc(8px + env(safe-area-inset-bottom)); z-index: 2147483001;
        max-width: 420px; max-height: 70dvh; overflow: auto; padding: 14px; border-radius: 14px; background: #111827; color: #f9fafb;
        font: 14px/1.45 -apple-system, system-ui, sans-serif; box-shadow: 0 8px 30px rgba(0,0,0,.4); }
      .stale { position: fixed; left: 8px; right: 8px; top: calc(8px + env(safe-area-inset-top)); z-index: 2147483002;
        max-width: 420px; margin: 0 auto; padding: 12px; border: 0; border-radius: 10px; background: #b45309; color: #fff;
        font: 600 14px/1.3 -apple-system, system-ui, sans-serif; box-shadow: 0 8px 30px rgba(0,0,0,.4); }
      .tab[hidden], .panel[hidden], .stale[hidden] { display: none; }
      header { display: flex; align-items: center; gap: 8px; }
      header strong { flex: 1; }
      .close { border: 0; background: #374151; color: #fff; border-radius: 8px; min-width: 44px; min-height: 44px; }
      .back { display: block; margin-top: 10px; padding: 12px; border-radius: 10px; text-align: center; background: #058abe;
        color: #fff; text-decoration: none; font-weight: 600; }
      .section { font-size: 12px; margin: 14px 0 0; text-transform: uppercase; letter-spacing: .04em; color: #9ca3af; }
      h3 { font-size: 14px; margin: 10px 0 4px; }
      h3 a { color: #7dd3fc; }
      ul { margin: 0; padding-left: 18px; }
    </style>
    <button type="button" class="stale" hidden>Nouvelle version publiée : toucher pour recharger</button>
    <button type="button" class="tab"></button>
    <section class="panel" hidden>
      <header><strong></strong><button type="button" class="close" aria-label="Fermer">✕</button></header>
      <div class="steps"></div>
      <a class="back" href="/_preview/">Catalogue des PoC</a>
    </section>`;

  const stale = root.querySelector(".stale");
  stale.addEventListener("click", () => window.location.reload());

  /*
   * The build on screen is the one the catalogue serves: a page kept open, or restored from a cache, after the same id was
   * published again reloads once for the new commit, then shows a notice rather than reload again.
   */
  const fresh = async () => {
    if (!commit) {
      return;
    }
    const response = await fetch("/_preview/catalog.json", { cache: "no-store" });
    if (!response.ok) {
      return;
    }
    const entry = (await response.json()).find((candidate) => candidate.id === id);
    const served = entry ? String(entry.commit || "") : "";
    if (!served || served.startsWith(commit) || commit.startsWith(served)) {
      stale.hidden = true;
      return;
    }
    const key = `preview-reloaded-${id}`;
    if (window.sessionStorage.getItem(key) !== served) {
      window.sessionStorage.setItem(key, served);
      window.location.reload();
      return;
    }
    stale.hidden = false;
  };
  // An unreadable catalogue leaves the page as it is: the check never shows an error of its own
  const check = () => fresh().catch(() => {});
  check();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      check();
    }
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      check();
    }
  });

  const tab = root.querySelector(".tab");
  const panel = root.querySelector(".panel");
  const steps = root.querySelector(".steps");
  tab.textContent = id;
  root.querySelector("strong").textContent = id;
  root.querySelector(".close").addEventListener("click", () => toggle(false));

  const node = (tag, text) =>
    Object.assign(document.createElement(tag), { textContent: text });

  // The tab steps aside while the panel is open: it would show through beside it
  const toggle = (open) => {
    panel.hidden = !open;
    tab.hidden = open;
  };

  tab.addEventListener("click", async () => {
    toggle(true);
    const entries = await (
      await fetch("/_preview/catalog.json", { cache: "no-store" })
    ).json();
    const entry = entries.find((candidate) => candidate.id === id);
    if (!entry) {
      return;
    }
    root.querySelector("strong").textContent = `${id} · ${entry.title}`;
    // Every point to test, those of this screen first, the others under a heading of their own
    const onScreen = (point) =>
      point.path.split("?")[0] === window.location.pathname;
    const here = entry.steps.filter(onScreen);
    const elsewhere = entry.steps.filter((point) => !onScreen(point));
    const draw = (points) =>
      points.flatMap((point) => {
        const title = node("h3", "");
        if (point.path) {
          title.append(
            Object.assign(node("a", point.title), {
              href: `${point.path}${
                point.path.includes("?") ? "&" : "?"
              }poc=${encodeURIComponent(id)}`,
            })
          );
        } else {
          title.textContent = point.title;
        }
        const list = document.createElement("ul");
        list.append(...point.steps.map((step) => node("li", step)));
        return [title, list];
      });
    const section = (text) =>
      Object.assign(node("h2", text), { className: "section" });
    steps.replaceChildren(
      ...(here.length ? [section("Sur cet écran"), ...draw(here)] : []),
      ...(elsewhere.length
        ? [
            section(here.length ? "Les autres points" : "Tous les points"),
            ...draw(elsewhere),
          ]
        : [])
    );
  });

  document.body.append(host);
})();
