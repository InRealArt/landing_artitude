# Modèles d'e-mails Brevo

Modèles HTML (tables, CSS en ligne, 600 px) des e-mails envoyés à l'artiste : `confirmation.{fr,en}.html`, `verification.{fr,en}.html` (code SMS Google, parcours de repli et rappel) et `verified.{fr,en}.html`.

Paramètres Brevo (`{{ params.X }}`, valeur échappée par Brevo) : `FIRST_NAME`, `BUSINESS_NAME`, `CONFIRM_URL`, `VERIFY_URL`, `DAYS`, `MAPS_URL`, `CONTACT_EMAIL`.

Les textes reprennent `registration.emails.*` des dictionnaires ; seuls la bande « Et ensuite ? » et le texte de repli du lien sont propres aux modèles. L'objet vient du dictionnaire au moment du `sync`.

```bash
pnpm brevo:templates preview /tmp/apercu   # rendu local avec valeurs d'exemple
pnpm brevo:templates sync                  # crée ou met à jour les modèles dans Brevo
pnpm brevo:templates list
```

Détails et retour arrière : `docs/gmb-auto-creation-runbook.md`.
