# La voix sur une touche de session : plan de l'étape 1

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**But :** maintenir la touche d'une session, parler, relire le texte, et l'envoyer à cette session.

**Architecture :** le guichet (`desk`) est un programme Python sans IA du plugin `orchestrator`, avec deux commandes : `listen` enregistre, `send` remet le texte. Il réutilise le moteur de `hooks/voice_view.py`. D3vDeck l'appelle par un port, et tout se joue aussi dans le simulateur.

**Technique :** Python 3 (bibliothèque standard), tmux, AppleScript d'iTerm2, TypeScript, Vitest, Playwright.

**Spec :** `docs/specs/2026-12-26-desk-design.md`.

## Ce que l'essai a montré (26 décembre 2026)

- **Démarrage** : moteur prêt, l'enregistrement commence en 0,27 à 0,28 s (3 essais). Moteur éteint, il faut 0,67 s de plus.
- **Fin** : sans parole, le résultat arrive environ 1,6 s après le relâchement. Avec de la parole, ce délai n'est pas mesuré.
- **Micro** : l'application Stream Deck est signée sans droit au micro. Le moteur doit donc naître dans iTerm. Un programme extérieur à iTerm a bien piloté un moteur né dans iTerm.
- **Mémoire** : environ 200 Mo pour le moteur gardé prêt.
- **Non essayé** : une vraie phrase dictée depuis le deck. C'est la dernière tâche, avec la voix de l'opérateur.

## Contraintes globales

- Rien ne part sans un appui sur « Envoyer ».
- Un appui court garde son effet actuel, sur toutes les touches.
- Une session qui attend une décision (`waiting.kind == "operator"`) n'enregistre jamais : la touche ouvre son onglet.
- Un texte déjà saisi dans la session n'est jamais écrasé.
- Ni le son ni le texte dicté n'entrent dans un journal.
- Le texte passe par l'entrée standard, jamais par la ligne de commande.
- Seuil de l'appui long : 400 ms. Relecture abandonnée après 60 s.
- claude-plugins : une PR, aucune version relevée, aucun token de prompt ajouté, contrat décrit dans `docs/contracts.md`.
- D3vDeck : `make check`, couverture à 100 %, textes en français et en anglais, captures bureau et mobile.

## À surveiller

1. **Relâcher avant que l'enregistrement commence** : rien n'est enregistré, et la bande dit « Maintiens et parle » (tâche 5).
2. **Dictée déjà en cours dans une session distante** : la touche dit « Micro occupé », et l'autre dictée continue (tâche 2).
3. **La session se ferme pendant la relecture** : « Envoyer » échoue avec la raison, et le texte va dans le presse-papiers (tâche 3).
4. **Double appui sur « Envoyer »** : un seul message arrive (tâche 3).
5. **Texte dicté avec des guillemets, des accents ou un saut de ligne** : il arrive à l'identique et en un seul message (tâche 3).

---

## Partie A : claude-plugins, `plugins/orchestrator`

### Tâche 1 : le contrat et l'aiguillage

**Fichiers :** créer `skills/iterm-agents/scripts/desk.py`, `desk.sh`, `tests/desk_test.py`, `docs/specs/desk-design.md` et `docs/plans/desk-step-1.md` ; modifier `docs/contracts.md` et `tests/run-tests.sh`.

**Produit :**
- `desk.sh listen` : une ligne JSON par événement, `{"event":"listening"}`, `{"event":"words","text":…}`, puis une seule fin, `{"event":"text","text":…}` ou `{"event":"failed","reason":"busy"|"no-engine"|"no-voice"|"error"}`. Lit `stop` ou `cancel` sur son entrée. Une entrée fermée vaut `cancel`.
- `desk.sh send --id <uuid> --session <clé de deck.json>` : le texte sur l'entrée, et une ligne `{"outcome":"delivered"|"clipboard"|"failed","reason":…,"tty":…}`.
- `target_of(deck: dict, key: str) -> Target | None`, avec `Target(kind: "tmux"|"tab"|"remote", tty, pane, name, waiting)`.

- [ ] Tests de `target_of` : une session sous tmux, une session en onglet simple, une session distante, une clé inconnue (`None`), un `deck.json` d'une autre version (`None`).
- [ ] Les voir échouer : `python3 tests/desk_test.py`.
- [ ] Écrire `target_of` et l'analyse des arguments. Une clé ou un identifiant mal formé sort avec le code 2.
- [ ] Les voir passer, écrire la ligne du contrat « Desk », puis commit : `feat(orchestrator): name the session a desk request goes to`.

### Tâche 2 : écouter

**Fichiers :** modifier `desk.py` et `tests/desk_test.py`. `hooks/voice_view.py` n'est modifié que s'il faut rendre `Engine` importable, sans changer son comportement.

**Utilise :** `Engine.ensure`, `Engine.dictate(stop, cancel, post)`, le verrou `dictation.lock`.
**Produit :** `listen(config, commands, say) -> int`, et `born_in_iterm(engine) -> bool`, qui démarre le moteur par un onglet iTerm refermé aussitôt.

- [ ] Tests, avec un faux moteur : `stop` donne le texte ; `cancel` ne donne aucun texte ; l'entrée fermée annule ; un verrou pris donne `busy` sans toucher au moteur ; la voix éteinte dans les réglages donne `no-voice` ; aucun texte dicté sur la sortie d'erreur.
- [ ] Le moteur du guichet a son propre serveur tmux, `desk-voice` : la fermeture de la dernière vue distante ne l'arrête pas. Il partage `dictation.lock`, un seul enregistrement à la fois sur le Mac.
- [ ] Un moteur né ailleurs que dans iTerm n'est jamais utilisé : test sur `born_in_iterm` avec un lancement AppleScript refusé, qui donne `no-engine`.
- [ ] Commit : `feat(orchestrator): record a desk request on this Mac`.

### Tâche 3 : remettre le texte

**Fichiers :** modifier `desk.py` et `tests/desk_test.py`.

**Utilise :** `target_of`, `input_line(screen) -> (text, dim, level)`.
**Produit :** `deliver(target, text, tools) -> Outcome`.

| Cible | Vérification | Remise |
|---|---|---|
| Sous tmux | `capture-pane -p -e`, puis `input_line` : saisie vide | `load-buffer`, `paste-buffer -p -d`, puis Entrée |
| Onglet simple | contenu de l'onglet : saisie vide | collage encadré par AppleScript, puis Entrée |
| Distante | sa vue ouverte par `view-show.sh`, puis comme un onglet simple | la même |

- [ ] Tests : saisie vide, `delivered` ; texte déjà saisi, `clipboard` et rien d'écrit ; aucune saisie visible (un menu, une question), `clipboard` ; session en attente d'une décision, `clipboard` ; session disparue, `failed` et texte dans le presse-papiers.
- [ ] Test : un texte avec guillemets, accents, `$(date)` et un saut de ligne arrive à l’identique, en un seul message.
- [ ] Test : deux `send` du même `--id` ne remettent qu'une fois, et le second répète le résultat du premier. Seuls l'identifiant et le résultat sont gardés, un jour, jamais le texte.
- [ ] Essai réel sur une session jetable sous tmux, puis dans un onglet simple.
- [ ] Commit, PR, CI verte, fusion : `feat(orchestrator): hand a desk request to its session`.

## Partie B : D3vDeck

### Tâche 4 : l'appui long

**Fichiers :** modifier `KeyAction.ts`, `PluginController.ts`, `DeviceScreen.ts`, `ScreenInterface.ts`, `simulator/web/app.js`, `src/simulator/Protocol.ts`, `SimulatorSession.ts`, et leurs tests.

**Produit :** `Item.hold?: Effect`, `PluginController.keyDown(id)` et `keyUp(id)`, `HOLD_MS = 400`.

- [ ] Tests : une touche sans `hold` agit dès l'appui, comme aujourd'hui ; une touche avec `hold` agit au relâchement avant 400 ms ; à 400 ms, elle lance `hold` et le relâchement ne fait plus l'appui court ; une touche qui disparaît pendant l'appui annule.
- [ ] Le simulateur envoie `down` et `up` à la souris, au doigt et au clavier.
- [ ] Commit : `feat(keys): tell a long press from a short one`.

### Tâche 5 : dicter, relire, envoyer

**Fichiers :** créer `application/port/DeskInterface.ts`, `application/desk/Dictation.ts`, `infrastructure/desk/OrchestratorDesk.ts` et `infrastructure/process/ProcessStreamInterface.ts` ; modifier `SessionsScreen.ts`, `Board.ts`, `Effect.ts`, `EffectRunner.ts`, `Container.ts`, les textes `en.json` et `fr.json`, et leurs tests.

**Produit :**
- `DeskInterface.listen(on: (event: DeskEvent) => void): DeskRecording`, avec `DeskRecording.stop()` et `cancel()`.
- `DeskInterface.send(id: string, session: string, text: string): Promise<DeskOutcome>`.
- `EffectKind.Speak`, avec la clé et le nom de la session.

- [ ] Tests de `Dictation` : la bande passe de « J'écoute » aux mots entendus, puis au texte entier avec « Envoyer », « Recommencer » et « Annuler » ; 60 s sans réponse l'abandonnent ; rien n'est remis avant « Envoyer » ; relâcher avant `listening` annule et dit « Maintiens et parle » ; un texte vide dit « Rien entendu ».
- [ ] Tests de `SessionsScreen` : `hold` présent sur une session, absent sur une session qui attend une décision.
- [ ] Tests du résultat : `delivered` dit « Envoyé » ; `clipboard` ouvre l'onglet et dit « Copié : à coller » ; `failed` dit la raison. La touche reprend ensuite son état habituel, qui montre déjà le travail en cours et la question posée.
- [ ] Un plugin `orchestrator` sans `desk.sh` : aucune touche n'a d'appui long.
- [ ] Commit : `feat(sessions): speak to a session from its key`.

### Tâche 6 : le simulateur, la documentation, la livraison

- [ ] Quatre scénarios : dictée réussie, micro occupé, texte copié, session qui attend une décision. Aucun n'ouvre le micro.
- [ ] Un parcours Playwright : maintenir, relire, envoyer, bureau et mobile.
- [ ] `docs/architecture.md`, `docs/reference/ergonomics.md`, `README.md`, et la ligne de `requests.md`.
- [ ] `make check` et `npm run e2e`, captures, PR, CI verte, fusion.

### Tâche 7 : l'essai avec ta voix

- [ ] Sur le vrai deck, une phrase à une session locale, une à une session distante, et une à une session où du texte est déjà saisi.
- [ ] Mesurer le temps entre le relâchement et le texte affiché. Au-delà de 3 s, le signaler avant de passer à l'étape 2.

## Écarts avec la conception

- **Suivi sur la touche** : la touche d'une session montre déjà son état. L'étape 1 y ajoute seulement « Envoyé », « Copié » ou l'échec. Le suivi complet arrive à l'étape 2, quand le guichet ouvre des sessions.
- **Coordinateur informé** : reporté à l'étape 2. Parler à une session déjà ouverte ne crée pas de collision.
