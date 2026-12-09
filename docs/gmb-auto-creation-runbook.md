# Runbook : création automatique des fiches Google

Spécification : `docs/superpowers/specs/2026-11-01-gmb-auto-creation-design.md`. Ce document décrit ce qui est réellement implémenté, comment activer le parcours, le désactiver et traiter les alertes.

## Stockage des photos (R2)

Les photos suivent la convention historique : `ARTITUDE/<Prénom Nom>/<cover/main|exterior/1|…>.<ext>` et `artists/<Prénom Nom>/<Prénom Nom>.webp`, avec le nom complet en casse titre (accents conservés). Avant tout envoi, le site vérifie que ni `ARTITUDE/<Prénom Nom>/` ni `artists/<Prénom Nom>/` ne contient déjà d'objet ; sinon le dossier devient `<Prénom Nom> (xxxx)` (4 premiers caractères du `publicId`), puis `<Prénom Nom> (xxxxxxxx)` (8 caractères) en cas de nouvelle collision. Un artiste existant ou un homonyme n'est donc jamais écrasé. Le dossier retenu est mémorisé dans `photoUrls.r2Folder` et sert au nettoyage et à la purge des 30 jours. La purge supprime uniquement les fichiers enregistrés pour la demande qui n'ont pas été modifiés depuis sa création (un fichier réécrit depuis ou inconnu de la demande est conservé) ; si une autre inscription partage le même dossier, rien n'est supprimé et l'alerte `R2_PURGE_SKIPPED` demande une vérification manuelle.

## Fonctionnement en bref

La vérification est entièrement automatique. Google propose la méthode `AUTO` ; le site l'appelle (`verifyLocation`) juste après la création de la fiche. La fiche devient publique environ 3 heures plus tard (`hasVoiceOfMerchant`). Le traitement quotidien (cron Vercel `0 6 * * *`, route `/api/cron/registrations`) passe alors l'inscription en `VERIFIED` et écrit l'URL Maps dans `ArtitudeArtist.googleBusinessProfileUrl`. Dans ce cas il n'y a ni page de vérification pour l'artiste, ni saisie de code. Si Google ne propose pas `AUTO` mais propose `SMS`, le parcours de repli ci-dessous s'applique (aucune action de l'équipe). Ni `AUTO` ni `SMS` : l'inscription passe en `NEEDS_REVIEW` avec une alerte.

## Parcours de repli : vérification par SMS saisie par l'artiste

Constaté en test réel : Google ne propose plus `AUTO` (`SMS`, `EMAIL`, `OFFLINE_VIDEO` seulement). Quand `AUTO` est absent et que l'option `SMS` porte un numéro :

1. À la création, la demande passe en `AWAITING_VERIFICATION` et l'artiste reçoit l'e-mail « Dernière étape : recevez un code par SMS » (lien `/<lang>/inscription/verification?token=...`). L'e-mail part **avant** la bascule de statut : s'il échoue, la demande reste `CONFIRMED` et suit les relances habituelles (nouvel essai le lendemain avec un nouveau jeton), donc aucun jeton n'est perdu. Le jeton clair n'est jamais stocké (seul `verificationTokenHash`) ; il expire au bout de 60 jours (`verificationExpiresAt`, le même délai que `NEVER_VERIFIED`).
2. Sur la page, l'artiste voit son numéro masqué (`+33 •• •• •• 30`) et demande le SMS : Google l'envoie au numéro renvoyé par **sa propre** option `SMS` (jamais une saisie du navigateur). Il saisit ensuite le code à 6 chiffres. Un lien « Renvoyer un SMS » est disponible.
3. Un code juste (`completeVerification`) passe la demande en `VERIFICATION_IN_PROGRESS` ; la publication intervient environ 2 à 3 h plus tard et le balayage quotidien (`finalizeIfVerified`) la passe en `VERIFIED` et envoie l'e-mail de fin. Une tentative immédiate de finalisation est faite à la saisie.
4. Rappel : si aucun SMS n'a été demandé 3 jours après l'entrée en `AWAITING_VERIFICATION` (`reminderSentAt` vide), le balayage renvoie **un seul** rappel avec un nouveau lien (l'ancien lien cesse de fonctionner) et pose `reminderSentAt`. Si l'envoi échoue, l'ancien jeton est rétabli et le rappel est retenté au passage suivant. Sans action pendant 60 jours : `NEVER_VERIFIED` comme d'habitude.

**Les options Google évoluent.** Constaté : environ 1 minute après la création, Google propose SMS + EMAIL + OFFLINE_VIDEO ; environ 30 minutes plus tard AUTO + OFFLINE_VIDEO (plus de SMS). Donc : (a) au clic sur « Recevoir le code par SMS », les options sont relues ; si AUTO est proposée elle prime, est lancée, et la page affiche « plus rien à faire » (`AUTO_STARTED`, statut `VERIFICATION_IN_PROGRESS`) ; (b) si ni AUTO ni SMS : message « réessayez dans une heure ou écrivez-nous », aucune escalade, la demande reste en attente (l'opération compte dans le plafond) ; (c) le balayage quotidien relit les options des demandes en attente dont le SMS n'a jamais été demandé et lance AUTO si elle est apparue ; (d) si un SMS a déjà été lancé, le code saisi reste valable tant que Google l'accepte.

**Plafond.** Aucun champ dédié n'existe (pas de migration) : `verificationAttempts` compte ensemble les envois de SMS et les codes saisis, plafonné à **10 opérations** par demande (`MAX_VERIFICATION_OPERATIONS`). Le compteur est réservé de façon atomique avant l'appel Google : une erreur Google consomme donc une opération. Il est remis à zéro à chaque entrée en `AWAITING_VERIFICATION` (y compris après `retry`).

**Si `VERIFICATION_ATTEMPTS_EXCEEDED` (TOO_MANY_ATTEMPTS).** La demande passe en `NEEDS_REVIEW`, l'équipe reçoit l'alerte (avec l'Excel d'import joint) et l'artiste l'e-mail d'attente ; la page affiche un message avec l'adresse de contact. Que faire : contacter l'artiste, puis soit faire la vérification à la main dans Google Business Profile et clore avec `close-verified`, soit `retry` (la demande repasse par `CONFIRMED` : nouveau lien et compteur à zéro).

**Si Google ne propose plus de SMS à la saisie** (option `SMS` disparue entre l'e-mail et le clic) : `NEEDS_REVIEW` avec `NO_VERIFICATION_METHOD`, même traitement.

Garanties : la page et les routes (`/api/artitude/verification/{state,start,complete}`) répondent 404 si `GMB_AUTO_CREATION_ENABLED` n'est pas `true`, ne renvoient jamais d'identifiant Google ni de numéro complet, et le code saisi n'est ni stocké ni journalisé. `isActive` n'est jamais modifié.

Le même traitement quotidien relance les créations en échec (une fois par jour pendant 7 jours), purge les inscriptions non confirmées après 30 jours (données et photos R2 enregistrées pour la demande, non modifiées depuis sa création), signale le plafond de 50 créations par 24 h et escalade les fiches jamais publiées au bout de 60 jours. La route répond `{ skipped: true }` quand le drapeau est désactivé.

## Cycle de vie des statuts

`PENDING_CONFIRMATION` -> `CONFIRMED` -> `VERIFICATION_IN_PROGRESS` -> `VERIFIED`

- `PENDING_CONFIRMATION` : formulaire reçu, e-mail de confirmation envoyé (lien valable 7 jours).
- `CONFIRMED` : clic sur le bouton de confirmation ; `Artist` et `ArtitudeArtist` créés ; création chez Google en cours ou à retenter (`gmbNextAttemptAt`).
- `VERIFICATION_IN_PROGRESS` : fiche créée, vérification `AUTO` demandée, publication attendue.
- `VERIFIED` : fiche publique, URL en base, e-mail de fin envoyé à l'artiste. Statut final.
- `NEEDS_REVIEW` : un humain doit intervenir (voir ci-dessous). L'artiste reçoit un e-mail d'attente.
- `REJECTED` : clos à la main par `registration:admin reject`. Statut final ; l'`Artist` et l'`ArtitudeArtist` déjà créés sont conservés.
- `AWAITING_VERIFICATION` : repli SMS uniquement (Google ne propose pas `AUTO`) ; l'artiste doit demander puis saisir le code Google sur la page de vérification. Passe en `VERIFICATION_IN_PROGRESS` après un code juste.

Sortie de `NEEDS_REVIEW` : uniquement vers `CONFIRMED` (retry), `VERIFIED` (close-verified) ou `REJECTED` (reject).

## Raisons de NEEDS_REVIEW (`reviewReason`)

| Valeur | Cause |
|---|---|
| `NAME_MATCH` | Un `Artist` de même nom et prénom existe déjà ; aucun rattachement automatique. Posé au clic de confirmation. |
| `CLOSED_TO_PUBLIC` | L'atelier ne reçoit pas de public : aucune fiche n'est créée. Posé au clic de confirmation. |
| `GOOGLE_DUPLICATE` | Une fiche équivalente existe déjà chez Google (nom normalisé, code postal et numéro de rue identiques). |
| `NO_VERIFICATION_METHOD` | Google ne propose ni `AUTO` ni `SMS` (avec numéro) pour cette fiche. |
| `VERIFICATION_ATTEMPTS_EXCEEDED` | Plus de 10 opérations de vérification par SMS (envois et codes saisis) pour cette demande. |
| `GOOGLE_REJECTED` | Google a refusé la demande de façon définitive (erreur non réessayable). Le détail figure dans l'alerte et dans `gmbLastError`. |
| `PERSISTENT_FAILURE` | 7 échecs réessayables (un par passage quotidien, soit environ 7 jours). Le compteur est remis à zéro par `retry`. |
| `NEVER_VERIFIED` | Aucune publication 60 jours après la création de la fiche. Rien n'est supprimé chez Google. |

## Alertes et commandes

Les alertes arrivent à `ALERT_RECIPIENT_EMAIL` avec l'objet `[ ARTITUDE - <TYPE> ] Prénom Nom (#id)`, les informations de l'artiste et l'Excel d'import manuel en pièce jointe. Le `#id` de l'objet est l'identifiant numérique ; les commandes prennent l'identifiant public (`publicId`) affiché par `list`.

Commandes (à lancer par l'administrateur, elles lisent la base) :

```bash
pnpm registration:admin list
pnpm registration:admin retry <id> [--link-artist <n> | --new-artist] [--skip-duplicate-check]
pnpm registration:admin close-verified <id> <url-maps-https>
pnpm registration:admin reject <id> <motif>
```

- `list` : demandes en `NEEDS_REVIEW` (id, raison, atelier, ville, artiste oui/non, fiche oui/non).
- `retry` : remet la demande en `CONFIRMED` (compteurs, verrou et erreur remis à zéro) et relance la création. Si l'`ArtitudeArtist` n'existe pas encore, `--link-artist <n>` rattache l'`Artist` existant `n`, `--new-artist` en crée un nouveau. `--skip-duplicate-check` saute la recherche de doublon Google. `--link-artist` et `--new-artist` sont refusés avec une erreur claire si la demande a déjà un `ArtitudeArtist`. `retry` remet aussi à zéro le délai de 60 jours de vérification.
- `close-verified` : la fiche a été publiée à la main ; enregistre l'URL (https obligatoire) et passe en `VERIFIED`. Exige un `ArtitudeArtist` (lancer d'abord `retry` avec `--link-artist` ou `--new-artist` sinon).
- `reject` : clôture en `REJECTED` avec le motif.

| Alerte | Signification | Action |
|---|---|---|
| `NAME_MATCH` | Homonyme d'un `Artist` existant. | Vérifier s'il s'agit de la même personne. Même personne : `retry <id> --link-artist <n>`. Personne différente : `retry <id> --new-artist`. Sinon `reject`. `--link-artist` est **refusé** si l'`ArtitudeArtist` de cet `Artist` a déjà une URL Google (pas de seconde fiche pour un artiste déjà inscrit) : utiliser alors `close-verified <id> <url>` ou `reject`. |
| `CLOSED_TO_PUBLIC` | Atelier fermé au public, aucune fiche créée pour ne pas publier une adresse privée. | Normalement `reject <id> <motif>`. Ne **jamais** lancer `retry` sans l'accord écrit de l'artiste pour une fiche publique : la fiche publierait l'adresse de son atelier. |
| `GOOGLE_DUPLICATE` | Fiche déjà présente chez Google. | Contacter l'artiste pour obtenir l'accès à sa fiche. Fiche reprise à la main : `close-verified <id> <url>`. Faux positif : `retry <id> --skip-duplicate-check`. Sinon `reject`. |
| `NO_VERIFICATION_METHOD` | Google ne propose pas `AUTO` (la fiche existe chez Google). | Vérifier la fiche depuis l'interface Google puis `close-verified <id> <url>` ; ou `retry <id>` pour redemander la vérification plus tard. |
| `GOOGLE_REJECTED` | Refus définitif de Google (détail dans l'alerte). | Corriger la cause (adresse, catégorie, contenu) ; `retry <id>` ; ou création à la main avec l'Excel joint puis `close-verified` ; ou `reject`. |
| `PERSISTENT_FAILURE` | Échec depuis plus de 7 jours. | Chercher la cause (quota, jeton, panne Google), corriger, puis `retry <id>` ; ou création à la main avec l'Excel puis `close-verified`. |
| `NEVER_VERIFIED` | 60 jours sans publication. | Regarder la fiche dans l'interface Google. Publiée : `close-verified <id> <url>`. Sinon `retry <id>` ou `reject`. Supprimer à la main la fiche chez Google si l'inscription est rejetée. |
| `GOOGLE_AUTH` | Jeton OAuth Google refusé (`invalid_grant`, client révoqué). Une alerte par passage ; aucune demande n'est déplacée, aucun compteur n'avance. | Renouveler `GOOGLE_REFRESH_TOKEN` (et redéployer). Les demandes repartent seules au passage suivant. Pas de commande. |
| `DAILY_CAP` | 50 créations atteintes sur 24 h, des demandes attendent. | Information : la demande reste `CONFIRMED` et repart d'elle-même au passage suivant. Vérifier l'absence d'abus. Pas de commande. |
| `PHOTO_REJECTED` | Photos refusées par Google après publication (liste des URL dans l'alerte). | L'inscription est déjà `VERIFIED`. Ajouter les photos à la main dans l'interface Google. Pas de commande. |
| `R2_PURGE_SKIPPED` | La purge à 30 jours a trouvé une autre inscription avec le même dossier R2 (soumissions simultanées du même nom). | Aucune photo supprimée ; la ligne périmée est supprimée. Vérifier le dossier dans R2 et supprimer à la main ce qui est en trop. Pas de commande. |

## Restitution et retrait d'une fiche

Procédure manuelle, depuis l'interface Google Business Profile : l'artiste écrit à `LISTING_CONTACT_EMAIL` (adresse indiquée dans les conditions et l'e-mail de fin). Pour une restitution, l'équipe transfère la propriété de la fiche ; l'artiste doit alors avoir un compte Google. Pour un retrait, l'équipe supprime la fiche. Délai annoncé : 7 jours ouvrés. Penser à vider `ArtitudeArtist.googleBusinessProfileUrl` si la fiche disparaît.

## Avant l'activation en production

### Checklist

- [ ] Société immatriculée.
- [ ] Conditions et textes de consentement validés par un avocat. Les textes actuels sont **provisoires** : ne pas les mettre en ligne. Intégrer les textes définitifs dans les dictionnaires (`dictionaries/fr.json`, `dictionaries/en.json`).
- [ ] Brevo : domaine authentifié et expéditeur `events@inrealart.com` actif (`BREVO_SENDER_EMAIL`).
- [ ] Variables définies sur Vercel : `GMB_AUTO_CREATION_ENABLED`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `CRON_SECRET`, `NEXT_PUBLIC_SITE_URL`, `BREVO_SENDER_EMAIL`, `ALERT_RECIPIENT_EMAIL`, `LISTING_CONTACT_EMAIL`, ainsi que les variables Google, Brevo, R2 et base de données existantes.
- [ ] API activées dans le projet Google Cloud : Account Management, Business Information, Verifications et Google My Business v4 (photos).
- [ ] Écran de consentement OAuth en production (un jeton en mode test expire vite) ; `GOOGLE_REFRESH_TOKEN` valide avec le périmètre `business.manage`.
- [ ] `pnpm gmb:preflight` sans échec.
- [ ] Recette réelle en préversion (ci-dessous).
- [ ] Points de la section suivante traités ou acceptés.

### À traiter avant l'activation en production

- La commande `registration:admin retry` doit afficher le statut final (aujourd'hui elle affiche seulement « Relance effectuée. »). En attendant, relancer `list` pour voir le résultat.
- Renseigner `NEXT_PUBLIC_TURNSTILE_SITE_KEY` quand le drapeau est activé : sans clé, le script Turnstile n'est pas chargé et les soumissions sont refusées.
- Un doublon peut apparaître chez Google si une création expire côté site alors que Google l'a bien traitée : supprimer la fiche en trop dans l'interface Google.
- Deux soumissions simultanées avec le même nom peuvent partager un même dossier R2 (risque accepté ; la purge est alors ignorée et l'alerte `R2_PURGE_SKIPPED` part).

## Recette réelle avant activation (à faire par un humain)

Dans une préversion Vercel où le drapeau est activé, avec une fiche de test :

- [ ] Le formulaire affiche Turnstile et est envoyé sans erreur.
- [ ] L'e-mail de confirmation arrive (pas en spam), depuis `events@inrealart.com`.
- [ ] Le clic sur le lien puis sur le bouton confirme l'inscription (`CONFIRMED`).
- [ ] La fiche est créée chez Google avec ses photos (`VERIFICATION_IN_PROGRESS`).
- [ ] Environ 3 heures plus tard, le traitement quotidien (ou un appel manuel de la route avec `CRON_SECRET`) passe l'inscription en `VERIFIED`.
- [ ] L'URL Maps est en base dans `ArtitudeArtist.googleBusinessProfileUrl`.
- [ ] La fiche est visible sur la carte de la page d'accueil et sur Google Maps ; l'artiste reçoit l'e-mail de fin.
- [ ] Supprimer la fiche de test chez Google, puis ses lignes (`ArtitudeRegistration`, `ArtitudeArtistImages`, `ArtitudeArtist`, `Artist`) et les photos R2 correspondantes (dossiers `ARTITUDE/<Prénom Nom>/` et `artists/<Prénom Nom>/`, éventuellement suffixés ; voir `photoUrls.r2Folder`).

## Modèles d'e-mails Brevo (optionnels)

Les e-mails de confirmation, de vérification par SMS et de fiche publiée peuvent utiliser des modèles dessinés (HTML dans `templates/emails/`). Sans configuration, le code envoie les e-mails HTML en ligne actuels ; l'e-mail « en cours d'examen » et les alertes internes ne changent pas.

1. Aperçu local (sans réseau ni clé) : `pnpm brevo:templates preview <dossier>`, puis ouvrir les fichiers HTML produits.
2. Création ou mise à jour dans Brevo (lit `BREVO_API_KEY`) : `pnpm brevo:templates sync`. Le script affiche les 6 lignes `BREVO_TEMPLATE_*=<id>`. `pnpm brevo:templates list` liste les modèles existants.
3. Coller ces lignes dans `.env.local`, puis dans les variables Vercel, et redéployer.
4. Retour arrière : supprimer (ou vider) les variables `BREVO_TEMPLATE_*` et redéployer : les e-mails HTML en ligne reviennent. Après une modification des fichiers HTML, relancer `sync` (les identifiants ne changent pas).

## Activation

1. Dérouler la checklist ci-dessus.
2. Définir `GMB_AUTO_CREATION_ENABLED=true` et `NEXT_PUBLIC_TURNSTILE_SITE_KEY` sur Vercel (production).
3. **Redéployer** : la page d'accueil est statique, le drapeau et la clé de site sont figés au build.
4. Vérifier le formulaire en production et surveiller les premières alertes.

## Retour arrière

1. Passer `GMB_AUTO_CREATION_ENABLED` à `false` sur Vercel.
2. **Redéployer** (sans cela, le formulaire garde le parcours automatique). Le formulaire revient au parcours historique (e-mail à l'équipe avec l'Excel).
3. Le traitement quotidien répond `skipped` : les inscriptions en cours restent en base et reprendront à la réactivation. Les fiches déjà créées chez Google ne sont pas touchées.
