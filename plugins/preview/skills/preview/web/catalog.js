(async () => {
  const node = (tag, properties = {}, ...children) => {
    const element = Object.assign(document.createElement(tag), properties);
    element.append(...children);
    return element;
  };
  const link = (id, path) => `${path || "/"}${(path || "").includes("?") ? "&" : "?"}poc=${encodeURIComponent(id)}`;
  const list = document.getElementById("entries");

  const response = await fetch("/_preview/catalog.json", { cache: "no-store" });
  if (!response.ok) {
    list.replaceChildren(
      node("p", {
        className: "meta",
        textContent: "Catalogue illisible : recharge la page.",
      }),
    );
    return;
  }
  const entries = await response.json();
  if (!entries.length) {
    list.replaceChildren(
      node("p", { className: "meta", textContent: "Aucun PoC publié." }),
    );
    return;
  }

  list.replaceChildren(
    ...entries.map((entry) => {
      const published = new Date(entry.published).toLocaleString("fr-FR", {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: "Europe/Paris",
      });
      const card = node(
        "article",
        {},
        node(
          "header",
          {},
          node("span", { className: "id", textContent: entry.id }),
          node("h2", { textContent: entry.title }),
        ),
        node("p", {
          className: "meta",
          textContent: `${entry.branch} · ${String(entry.commit).slice(0, 8)} · publié le ${published}`,
        }),
        node("a", {
          className: "open",
          href: link(entry.id),
          textContent: `Ouvrir ${entry.id}`,
        }),
      );
      if (entry.steps.length) {
        card.append(
          node(
            "details",
            {},
            node("summary", {
              textContent: `Étapes de test (${entry.steps.length})`,
            }),
            ...entry.steps.map((point) =>
              node(
                "div",
                { className: "point" },
                point.path
                  ? node("a", {
                      href: link(entry.id, point.path),
                      textContent: point.title,
                    })
                  : node("strong", { textContent: point.title }),
                node(
                  "ul",
                  {},
                  ...point.steps.map((step) =>
                    node("li", { textContent: step }),
                  ),
                ),
              ),
            ),
          ),
        );
      }
      return card;
    }),
  );
})();

navigator.serviceWorker?.register("/service-worker.js");
