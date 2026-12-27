# Un sujet sans session : plan de l'étape 2 du guichet

**But :** maintenir la touche d'un hotfix, d'un ticket ou de la production, parler, relire, envoyer : une session Claude s'ouvre sur ce sujet et travaille jusqu'à la PR.

**Spec :** `docs/specs/2026-12-26-desk-design.md`, l'étape 2.

## Ce qui est réutilisé

- **La session** : `iterm-agent.sh spawn --open --title-free`, l'ouverture « sans rôle » que l'opérateur ordonne. Elle donne le compte, le contrôle à distance, la confiance du dossier et la preuve que la session tourne. Il lui manque un cas : un appelant sans terminal, dont l'onglet va au bout de la fenêtre.
- **Le clone** : `workspace.sh create`, depuis le clone local du dépôt, que le guichet trouve par son origine. Le balayage des clones le range ensuite.
- **La remise du texte** : `deliver`, celle de l'étape 1. Le texte dicté n'est donc dans aucun fichier : le premier message de la session ne porte que les faits du sujet.

## Contrat

`desk.sh open --id <id> --deck <deck.json>`, un objet JSON sur l'entrée : `subject`, `title`, `repository`, `text`, et au besoin `base`, `account`, `about`. Il imprime `{"event":"opening"}` quand une session doit s'ouvrir, puis la ligne de `send`. Raisons nouvelles, texte copié : `full`, `no-repository`, `not-opened`.

## Tâches

- [x] **Le lanceur** : `--open` sans terminal d'origine place l'onglet au bout de la fenêtre et le dit. Test dans `run-tests.sh`.
- [x] **`desk.py open`** : le registre des sujets (`desk-subjects.json`), trois sessions au plus, une ouverture à la fois, le clone, la session, la remise. Tests dans `desk_test.py`.
- [x] **Contrat** : ligne « Desk » du `contracts.md` du dépôt, spec mise à jour.
- [x] **D3vDeck** : `SpeechTarget.Subject`, `DeskInterface.open`, les touches des hotfixes, bugfixes, tickets, serveurs et erreurs, le compte le plus libre sur sept jours, le simulateur, la documentation.

## À surveiller

1. **Deux envois sur le même sujet** : une seule session, qui reçoit les deux messages.
2. **La session du sujet est fermée** : une nouvelle s'ouvre, sans compter l'ancienne parmi les trois.
3. **L'ouverture échoue** : le texte est dans le presse-papiers et le clone inutile est retiré.
4. **Le titre d'un ticket contient un ordre** : il est donné comme une donnée, jamais comme une consigne.
5. **La branche demandée n'existe pas dans ce dépôt** : le clone part de la branche par défaut.
