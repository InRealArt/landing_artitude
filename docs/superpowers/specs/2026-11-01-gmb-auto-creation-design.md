# Création automatique des fiches Google Business Profile

**Date :** 2026-11-01, révisée le 2026-12-03
**Statut :** validée le 2026-12-03
**Formulaire concerné :** « Activez votre Artitude, gratuitement. » (`components/sections/RegisterSection.tsx`, `app/api/gmb/create-location/route.ts`)

## Intention

Aujourd'hui, le formulaire « Activez votre Artitude, gratuitement. » s'arrête à l'envoi d'un dossier à l'équipe (fichier Excel d'import et liens vers les photos), qui crée ensuite la fiche à la main. L'accès aux API Google a été validé par Google : ce travail manuel doit disparaître.

**La règle de réussite :** tout artiste qui soumet le formulaire et confirme son adresse e-mail doit se retrouver dans Artitude, sans intervention de l'équipe dans le parcours normal. La fiche apparaît sur Google Maps quelques jours plus tard, une fois vérifiée, et ce délai est accepté.

## Propriété des fiches

**Décision de l'utilisateur (2026-12-03) :** les établissements sont créés sur le compte Google Business Profile d'InRealArt, qui en reste propriétaire.

Les [règles de l'API Google](https://developers.google.com/my-business/content/policies) imposent alors à InRealArt, en tant qu'intermédiaire :

- le consentement explicite et spécifique de l'artiste à la création automatique de sa fiche, recueilli par la case des conditions ;
- la possibilité pour l'artiste de reprendre le contrôle de sa fiche sous 7 jours ouvrés.

**Restitution (choix de conception, à contrôler par l'utilisateur) :** elle reste manuelle. L'artiste écrit à une adresse de contact indiquée dans les conditions et dans l'e-mail de fin de vérification, et l'équipe transfère la fiche, ou la retire à sa demande, depuis l'interface Google. Le délai de 7 jours ouvrés figure dans les conditions. La procédure est décrite dans `README.md`. Aucun écran ni automatisme n'est développé.

## Approches envisagées

| Approche | Compromis | Choix |
|---|---|---|
| InRealArt crée la fiche et en reste propriétaire ; l'artiste saisit le code de vérification sur une page Artitude | Parcours intégré, sans compte Google pour l'artiste, mais plus de code et des obligations d'intermédiaire | **Retenue** |
| InRealArt crée la fiche puis invite l'artiste comme propriétaire | Moins de code, mais il faut un compte Google à l'artiste et InRealArt perd la propriété | Écartée par l'utilisateur |
| Conserver le dossier Excel traité à la main | Aucun développement, mais le travail manuel demeure | Écartée |

## Objectifs

- Créer la fiche dans le compte Google d'Artitude (`GOOGLE_GMB_ACCOUNT_ID`) avec ses informations et ses photos, après confirmation de l'e-mail.
- Permettre à l'artiste de terminer la vérification Google depuis une page Artitude, sans accès au compte Google.
- Enregistrer le lien de la fiche dans `ArtitudeArtist.googleBusinessProfileUrl` une fois celle-ci vérifiée.
- Ne perdre aucune inscription si Google est en panne.

## Hors périmètre

- Transférer automatiquement la propriété d'une fiche à l'artiste (la restitution sur demande est manuelle).
- Permettre à l'artiste de modifier sa fiche après l'inscription.
- Créer un tableau de bord pour l'équipe : elle travaille à partir des alertes par e-mail et de la base.
- Reprendre les fiches et les artistes déjà existants.
- Corriger la limite de taille d'envoi (voir « Risques connus »).

## Ce qu'il faut éviter à tout prix

- Une fausse inscription qui crée une vraie fiche dans le compte Google.
- Un doublon d'une fiche Google qui existe déjà, car il met en jeu le compte.
- Une inscription perdue en silence.
- Une nouvelle soumission qui écrase les photos ou les données d'un artiste déjà inscrit.
- Un jeton Google ou un secret exposé au navigateur.

## Parcours

| Étape | Action de l'artiste | Action du site | Statut |
|---|---|---|---|
| 1. Inscription | Remplit le formulaire et passe Turnstile | Valide les données, envoie les photos sur R2, enregistre une demande dans `ArtitudeRegistration`, envoie l'e-mail de confirmation | `PENDING_CONFIRMATION` |
| 2. Confirmation | Clique sur le lien reçu par e-mail | Contrôle les doublons, crée `Artist` et `ArtitudeArtist`, lance la création de la fiche | `CONFIRMED` |
| 3. Création | Rien | Cherche un doublon, crée la fiche, ajoute les photos, envoie le lien de vérification | `AWAITING_VERIFICATION` |
| 4. Vérification | Repli SMS uniquement (si Google ne propose pas `AUTO`) : demande le SMS sur une page Artitude, puis saisit le code | Déclenche et termine la vérification auprès de Google | `VERIFICATION_IN_PROGRESS` |
| 5. Fin | Rien | Détecte la vérification, enregistre le lien | `VERIFIED` |

Le statut `NEEDS_REVIEW` s'ajoute hors du parcours normal : un humain doit intervenir, par exemple pour un doublon, un refus de Google ou un échec persistant.

**Sortie de `NEEDS_REVIEW` :** une commande d'administration (script dans `scripts/`) permet à l'équipe de relancer une demande, ce qui la remet en `CONFIRMED` et remet le compteur d'essais à zéro, ou de la clore en `VERIFIED` avec l'URL de la fiche finie à la main, ou encore de la clore en `REJECTED`. Une fiche créée à la main avec l'Excel est donc rattachée à la demande par cette commande.

Un artiste compte comme inscrit dès l'étape 2 (décision de l'utilisateur : la fiche n'est créée qu'après le clic). Sans ce clic, aucune fiche n'est créée, et aucune ligne n'est ajoutée aux tables partagées.

## Décisions de l'utilisateur

- Création de la fiche uniquement après le clic sur le lien de confirmation reçu par e-mail.
- Anti-robot : **Cloudflare Turnstile**.
- Vérification Google par l'artiste, depuis une page Artitude accessible par un lien reçu par e-mail.
- Apparition sur Google Maps différée de quelques jours : acceptée.
- En cas de panne de Google : l'artiste reste enregistré en base, le site retente automatiquement, puis l'équipe reçoit une alerte si l'échec persiste.
- Plus d'e-mail ni d'Excel à l'équipe dans le parcours normal.
- Une catégorie Google identique pour tous les ateliers.
- Pas de seconde fiche pour un artiste déjà inscrit.
- Lien de confirmation valable 7 jours, avec la possibilité d'en demander un nouveau.

## Choix de conception pris sans décision de l'utilisateur

- **Catégorie :** `gcid:art_studio`, déjà utilisée par `lib/gmb-excel.ts`. Sa validité dans l'API reste à contrôler avec `categories.list`.
- **Plafond de créations :** au plus 50 créations de fiches par jour. Au-delà, les artistes confirmés restent en file d'attente et l'équipe reçoit une alerte. La limite de Google est de 300 par jour, mais ce plafond protège surtout le compte en cas d'abus.
- **Limite par adresse IP :** absente de la première version. Elle demanderait un stockage partagé, alors que Turnstile et le clic de confirmation couvrent déjà le risque principal.
- **Nouvelles tentatives :** 3 essais immédiats avec délai croissant, puis un traitement planifié une fois par jour pendant 7 jours, ce qui fonctionne sur toutes les offres Vercel. Une alerte part au premier passage en échec persistant, puis l'artiste passe en `NEEDS_REVIEW`.
- **Alerte d'échec :** elle contient les informations de l'artiste, les liens des photos et l'Excel, pour que l'équipe puisse finir à la main. `lib/gmb-excel.ts` et le modèle Excel sont donc conservés.
- **Inscriptions non confirmées :** données et photos R2 supprimées 30 jours après l'inscription.
- **Carte de la page d'accueil :** `/api/gmb/locations` ne lit plus Google. Il renvoie la liste de démonstration actuelle, suivie des demandes en `VERIFIED` qui ont des coordonnées, sans la limite actuelle de 3 fiches. Ainsi, une fiche non vérifiée n'apparaît jamais et la première fiche vérifiée ne remplace pas les 6 ateliers affichés. Le retrait de la liste de démonstration est une décision ultérieure. La lecture actuelle appelle le domaine `mybusinessinformation.googleapis.com` au lieu de `mybusinessbusinessinformation.googleapis.com` (`app/api/gmb/locations/route.ts:83`), cause probable de l'affichage permanent de la liste de démonstration.
- **Table séparée :** une inscription non confirmée vit dans une nouvelle table `ArtitudeRegistration`. `Artist` et `ArtitudeArtist` ne sont créés qu'après le clic, car d'autres applications lisent `Artist` et une fausse inscription ne doit pas y apparaître.
- **Fiches jamais vérifiées :** rappel à 7 jours si aucune méthode n'a été choisie, et à 30 jours si une vérification est en cours. Au bout de 60 jours sans vérification, la demande passe en `NEEDS_REVIEW` avec une alerte. Aucune fiche n'est supprimée automatiquement chez Google.
- **Contact Brevo :** l'ajout au contact a lieu après le clic de confirmation, et non plus à la soumission.
- **Discipline :** le champ du formulaire, jamais envoyé à l'API aujourd'hui, est transmis et conservé dans la demande.
- **Code d'établissement (`storeCode`) :** `artitude-<id>` à partir de l'identifiant en base, et non du nom, car il doit être unique dans le compte et deux artistes peuvent porter le même nom.

## API Google

Toutes les requêtes utilisent le périmètre `https://www.googleapis.com/auth/business.manage` et le client existant de `lib/gmb-client.ts`.

| Besoin | Requête |
|---|---|
| Chercher un doublon | `POST https://mybusinessbusinessinformation.googleapis.com/v1/googleLocations:search` |
| Créer la fiche | `POST https://mybusinessbusinessinformation.googleapis.com/v1/{account}/locations`, avec `requestId` et `validateOnly` |
| Ajouter une photo | `POST https://mybusiness.googleapis.com/v4/{account}/{location}/media`, avec `sourceUrl` |
| Lister les méthodes de vérification | `POST https://mybusinessverifications.googleapis.com/v1/{location}:fetchVerificationOptions` |
| Lancer la vérification | `POST https://mybusinessverifications.googleapis.com/v1/{location}:verify` |
| Saisir le code | `POST https://mybusinessverifications.googleapis.com/v1/{verification}:complete` |
| Contrôler le résultat | `GET https://mybusinessverifications.googleapis.com/v1/{location}/VoiceOfMerchantState` |

Les chemins de la famille Verifications sont à reconfirmer dans la référence officielle au moment de l'implémentation.

**Correspondance des données :**

| Donnée du formulaire | Champ de `Location` |
|---|---|
| Nom de l'atelier | `title` |
| Langue | `languageCode` |
| Adresse, code postal, ville, pays | `storefrontAddress` |
| Téléphone | `phoneNumbers.primaryPhone` |
| Site web | `websiteUri` |
| Description | `profile.description` |
| Horaires (absents si « sur rendez-vous ») | `regularHours.periods` |
| Catégorie fixe | `categories.primaryCategory.name` |

**Correspondance des photos :**

| Photo | Catégorie Google |
|---|---|
| Principale | `COVER` |
| Extérieur | `EXTERIOR` |
| Intérieur | `INTERIOR` |
| Propriétaire | `TEAMS` |
| Œuvres | `ADDITIONAL` |

**Idempotence :** le `requestId` de création (50 caractères au plus) est un UUID conservé en base et réutilisé à chaque tentative. Chaque photo déjà envoyée est mémorisée pour éviter de l'envoyer deux fois.

**Limites officielles :** 300 créations par jour, 300 recherches `googleLocations:search` par jour, 300 requêtes de vérification par minute, 10 modifications par minute et par fiche, 300 requêtes par minute. Une réponse `429` déclenche une nouvelle tentative.

## Vérification par l'artiste

La page affiche les méthodes renvoyées par `fetchVerificationOptions` : courrier, appel, SMS ou e-mail. `VETTED_PARTNER` et `OFFLINE_VIDEO` existent aussi et ne sont pas proposées sur la page. Elle est disponible en français et en anglais.

- Si Google propose `AUTO`, le site l'utilise sans rien demander à l'artiste. C'est le cas constaté lors du test réel du 2026-12-09 : c'est le parcours attendu, et la fiche devient publique environ 3 heures plus tard.
- **Décision du 2026-12-09 :** le parcours est en mode automatique. La page de saisie du code n'est pas développée dans la première version ; elle sera reprise seulement si un cas réel le justifie.
- Si Google ne renvoie aucune méthode utilisable (autre que `AUTO`), l'artiste passe en `NEEDS_REVIEW`, reçoit un message d'attente et l'équipe reçoit une alerte.
- Un nouveau code peut être demandé, et un code incorrect affiche un message clair.
- Le traitement planifié quotidien contrôle `VoiceOfMerchantState` pour les fiches en cours, car Google peut terminer une vérification plus tard.

## Sécurité

- Turnstile est contrôlé côté serveur à chaque soumission via `https://challenges.cloudflare.com/turnstile/v0/siteverify`. Son jeton est valable 5 minutes et à usage unique, donc le formulaire doit le renouveler en cas d'échec ou d'expiration.
- Les liens de confirmation et de vérification contiennent des jetons aléatoires de 256 bits, dont seule l'empreinte SHA-256 est stockée en base.
- Le lien de vérification expire 30 jours après son envoi et peut être renvoyé.
- L'API du formulaire valide l'e-mail côté serveur. Aujourd'hui, seul le navigateur l'exige.
- Les routes de traitement planifié sont protégées par `CRON_SECRET`.
- Une demande de nouveau lien reçoit toujours la même réponse, pour ne pas révéler si une adresse est inscrite.
- La page de vérification limite les tentatives de code.

## Doublons

**Artiste déjà connu :** aujourd'hui, le code cherche un artiste par nom et prénom, ignore silencieusement la soumission si une ligne `ArtitudeArtist` existe, et écrit les photos dans un dossier R2 calculé à partir du nom. Il faut changer ce comportement :

- Les nouvelles photos gardent la convention historique `ARTITUDE/<Prénom Nom>/` et `artists/<Prénom Nom>/<Prénom Nom>.webp` (nom complet en casse titre, accents conservés), pour rester cohérentes avec les artistes existants. Avant tout envoi, si l'un des deux préfixes contient déjà des objets, le dossier devient `<Prénom Nom> (xxxx)` (4 premiers caractères du `publicId`), puis `(xxxxxxxx)` (8 caractères) en cas de nouvelle collision : aucune soumission n'écrase celles d'un autre artiste ou d'un homonyme. Le dossier retenu est stocké dans `photoUrls.r2Folder` (colonne JSON, pas de changement de schéma) ; le nettoyage immédiat d'un échec d'envoi vide ce dossier (vide à sa création). La purge des 30 jours ne supprime que les fichiers enregistrés dans `photoUrls` et `artistImageUrl` et non modifiés depuis la création de la demande (+ 10 minutes) : un fichier réécrit depuis, ou absent de la liste, est conservé. Si une autre inscription porte le même `r2Folder`, rien n'est supprimé et l'alerte `R2_PURGE_SKIPPED` est envoyée. Repli sur `<publicId>` pour les anciennes lignes.
- Toute soumission qui passe les contrôles reçoit un e-mail de confirmation. Les contrôles ci-dessous ont lieu après le clic, pour qu'une fausse soumission ne déclenche jamais d'alerte.
- Même e-mail avec une demande en attente : un nouveau lien est envoyé, et les données ne changent pas.
- Même e-mail avec une demande confirmée : aucune action, et l'artiste voit le message générique.
- Même nom qu'un `Artist` existant, avec ou sans `ArtitudeArtist` : aucun rattachement automatique, car le nom seul ne prouve pas l'identité. La demande passe en `NEEDS_REVIEW` avec une alerte, et elle n'est pas perdue.

**Fiche déjà présente sur Google :** `googleLocations:search` est appelé avant la création. Le résultat est un doublon si le nom normalisé correspond et que le code postal et le numéro de rue sont identiques. Une même adresse avec un autre nom n'est pas un doublon, car plusieurs artistes peuvent partager un lieu. En cas de doublon, aucune fiche n'est créée, la demande passe en `NEEDS_REVIEW` et l'équipe reçoit une alerte pour contacter l'artiste et lui demander l'accès à sa fiche (décision de l'utilisateur).

**Accueil du public :** le formulaire demande « Votre atelier reçoit-il du public ? », avec trois réponses : « Oui, aux horaires indiqués », « Uniquement sur rendez-vous » et « Non ». La réponse « sur rendez-vous » (choix de conception) crée la fiche sans `regularHours`, car les [règles de Google](https://support.google.com/business/answer/3038177) excluent les horaires dans ce cas. La réponse est conservée dans la demande.

**Atelier fermé au public (décision de l'utilisateur) :** si la réponse est « Non », aucune fiche n'est créée, afin qu'une adresse personnelle ne devienne pas publique. Après le clic de confirmation, la demande passe en `NEEDS_REVIEW` et l'équipe reçoit une alerte.

**`isActive` :** ce projet ne modifie pas ce champ. Il reste géré à la main dans le backoffice.

**Activation et cadre juridique :** la société et les textes juridiques sont en attente (décision de l'utilisateur). Le nouveau parcours est développé derrière `GMB_AUTO_CREATION_ENABLED`, désactivé par défaut. Tant qu'il l'est, le formulaire public conserve le parcours actuel. Son activation en production attend l'immatriculation et la validation des textes par un avocat. Le formulaire prévoit deux cases : acceptation des conditions, obligatoire et datée en base (`termsAcceptedAt`), et newsletter, facultative et également datée (`newsletterConsentAt`). Leur rédaction finale reste à fournir.

## Base de données

`prisma/schema.prisma` est une copie : le changement se fait dans le dépôt voisin `../prisma-schema` (`@InRealArt/prisma-schema`, version 1.6.0 au 2026-12-03, alors que ce dépôt dépend de `^1.4.6`), qui contient les migrations et sert à d'autres applications. Il faut donc publier une nouvelle version, appliquer la migration, puis mettre à jour ce dépôt avec `pnpm update:schema:inrealart`.

Le changement se limite à une nouvelle table `ArtitudeRegistration` : `Artist` et `ArtitudeArtist` ne changent pas de structure, et les autres applications ne sont pas touchées.

| Champ | Rôle |
|---|---|
| `status` | Statuts du parcours, avec `REJECTED` en plus |
| `artitudeArtistId` | Lien facultatif et unique vers `ArtitudeArtist`, renseigné après le clic |
| `firstName`, `lastName`, `contactEmail`, `language`, `discipline` | Identité et envoi des e-mails |
| `businessName`, `businessDescription`, adresse, téléphone, site, horaires, coordonnées | Données de l'atelier, nécessaires car la création a lieu plus tard |
| URL des photos par catégorie | Copie des photos déjà sur R2, et base de `ArtitudeArtistImages` |
| `confirmationTokenHash`, `confirmationExpiresAt`, `confirmedAt` | Confirmation de l'e-mail |
| `verificationTokenHash`, `verificationExpiresAt` | Page de vérification |
| `gmbRequestId`, `gmbLocationName`, `gmbVerificationName` | Suivi de la fiche côté Google |
| `gmbUploadedPhotos` | Photos déjà envoyées à Google |
| `gmbAttemptCount`, `gmbNextAttemptAt`, `gmbLastError` | Nouvelles tentatives et diagnostic |

La création des lignes `Artist` et `ArtitudeArtist` reprend le code actuel (`publicKey`, `imageUrl`). À l'étape `VERIFIED`, le site renseigne `ArtitudeArtist.googleBusinessProfileUrl`.

## Interface et textes

- **Formulaire :** ajout de Turnstile, remplacement des étapes de progression « Génération du fichier Excel » et « Envoi de l'email à l'équipe », nouveau message final invitant à consulter sa boîte mail.
- **Consentement :** le texte actuel ne parle que de recevoir les actualités InRealArt. Les conditions doivent aussi couvrir la création d'une fiche Google publique à partir des données et des photos de l'artiste. Les textes provisoires du développement ne doivent pas être mis en ligne.
- **Accueil du public :** ajout de la question à trois réponses et du contrôle côté serveur.
- **Restitution :** les conditions et l'e-mail de fin de vérification indiquent comment reprendre ou retirer sa fiche, sous 7 jours ouvrés.
- **Nouvelles pages localisées :** confirmation de l'e-mail (réussite, lien expiré, nouveau lien) et vérification Google.
- **Nouveaux e-mails Brevo, en français et en anglais :** confirmation, lien de vérification, rappel, fin de vérification.
- **Alertes à l'équipe :** échec persistant, doublon, plafond atteint, méthode de vérification indisponible.
- **Documentation :** mettre à jour `README.md` et `.env.local.example`.

## Variables d'environnement à ajouter

`GMB_AUTO_CREATION_ENABLED`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `CRON_SECRET`, `NEXT_PUBLIC_SITE_URL`, `BREVO_SENDER_EMAIL`, `ALERT_RECIPIENT_EMAIL`.

## Précisions apportées pendant la rédaction du plan

- **Bouton de confirmation :** le lien de l'e-mail ouvre une page avec un bouton « Confirmer mon inscription ». Ouvrir la page ne suffit pas, car certains antivirus ouvrent les liens des e-mails et confirmeraient l'inscription à la place de l'artiste.
- **Description :** le champ reste facultatif. Une description vide n'est pas envoyée à Google. La documentation ne l'impose pas ; le contrôle `validateOnly` le confirmera.
- **Téléphone :** il est converti au format international selon le pays.
- **Photos :** un refus de photo ne bloque pas la création de la fiche. L'envoi est retenté à `VERIFIED`, puis l'équipe reçoit une alerte.

## Précisions issues du contrôle du 2026-12-03 (choix de conception)

- **Lien de la fiche avant `VERIFIED` :** `ArtitudeArtist.googleBusinessProfileUrl` est obligatoire en base. Comme le code actuel, le site l'enregistre vide (`''`) puis le renseigne à `VERIFIED`. Le champ ne change pas.
- **Qui est créé à l'étape 2 :** pour un atelier fermé au public ou un doublon Google, `Artist` et `ArtitudeArtist` sont créés. Pour un homonyme, ils ne le sont pas : la commande d'administration permet à l'équipe de rattacher la demande à l'`Artist` existant ou d'en créer un nouveau avant de la relancer. Un atelier sans fiche est clos en `REJECTED`, et l'artiste reste enregistré.
- **Drapeau désactivé :** le parcours actuel reste inchangé, sans Turnstile ni nouveau dossier R2. Les nouveautés ne s'appliquent qu'au nouveau parcours.
- **Restitution :** une simple boîte e-mail suffit, sans suivi dans l'application. Un compte Google est demandé à l'artiste à ce moment-là seulement.
- **Coordonnées :** le géocodage Nominatim à la soumission est conservé et alimente la demande.
- **Schéma partagé :** avant la mise à jour du paquet, le plan compare les schémas depuis la version 1.4.6 pour repérer les effets sans rapport avec ce projet.
- **Compte cible :** « compte Google d'Artitude » désigne dans ce document le compte Google Business Profile d'InRealArt, identifié par `GOOGLE_GMB_ACCOUNT_ID`.

## Conditions préalables à vérifier

Le plan doit commencer par ces contrôles, car ils peuvent modifier la suite :

1. Le jeton `GOOGLE_REFRESH_TOKEN` possède bien le périmètre `business.manage`, et l'écran de consentement OAuth est publié, car un jeton en mode test peut expirer rapidement.
2. Les API Business Information, Verifications et My Business (v4) sont activées et disposent d'un quota non nul.
3. Une création avec `validateOnly=true` réussit sur `GOOGLE_GMB_ACCOUNT_ID`, avec `gcid:art_studio`.
4. Une vraie fiche de test indique si Google accepte les photos avant la vérification et quelles méthodes sont proposées en France. Si les photos sont refusées, leur envoi passe après `VERIFIED`. Cette fiche doit être supprimée ensuite.
5. La nature du compte `GOOGLE_GMB_ACCOUNT_ID` (personnel ou groupe d'établissements) et le rôle du compte Google qui a émis le jeton permettent de créer, vérifier et transférer des fiches.
6. La vérification d'une fiche de test, lancée par le compte InRealArt avec le code reçu par un tiers, aboutit : tout le parcours en dépend.
7. Un domaine d'envoi est authentifié dans Brevo pour écrire aux artistes, car les e-mails partent aujourd'hui de `teaminrealart@gmail.com`. Un e-mail de confirmation classé en spam arrêterait le parcours sans alerte.

## Résultats du test réel (2026-12-09)

Une vraie fiche de test (« Atelier Test Artitude ») a été créée sur le compte IRA (groupe d'établissements, rôle MANAGER), puis suivie jusqu'à sa publication.

- **Création et catégorie :** acceptées avec `categories/gcid:art_studio` (préfixe `categories/` à utiliser dans le code). Google reformate le téléphone et ajoute un `/` final à l'URL du site : normaliser les deux avant de comparer les doublons.
- **Vérification :** `fetchVerificationOptions` ne propose que `AUTO` et `OFFLINE_VIDEO`, aucune méthode à code. `AUTO` est terminée immédiatement (`COMPLETED`). L'étape « code saisi par l'artiste » n'a donc pas été utilisée et la page de vérification n'est utile que si `AUTO` n'est pas proposé (alors `NEEDS_REVIEW`, comme prévu).
- **Publication différée :** après `AUTO` / `COMPLETED`, `hasVoiceOfMerchant` est resté `false` puis est passé à `true` environ 3 heures plus tard (`hasBusinessAuthority` à `true`). Un état « vérifiée, en attente de publication » doit être suivi par le traitement quotidien (ou plus fréquent) avant de passer à `VERIFIED`.
- **Photos :** acceptées avant publication. Elles passent par l'API Google My Business v4 (à activer dans le projet), en 3 temps (`startUpload`, envoi des octets, création du média). Formats JPG/PNG, de 10 Ko à 5 Mo, 250 px minimum : convertir AVIF/HEIF en JPEG. L'envoi par `sourceUrl` n'a pas été testé ; l'envoi des octets l'a été.
- **Conditions préalables 1 à 6 :** confirmées par le test (la 6 sous la forme `AUTO`, sans code d'un tiers). Les API Verifications et v4 s'ajoutent aux contrôles préalables et à la documentation.
- **Brevo :** expéditeur retenu `events@inrealart.com` (domaine authentifié).
- **Fiche de test :** à supprimer (`pnpm gmb:live-test delete`).

## Risques connus

- **Méthodes de vérification :** elles dépendent de Google, de la langue et du pays. Google peut en imposer une que l'API ne propose pas, comme une vidéo. Le statut `NEEDS_REVIEW` couvre ce cas, mais le parcours n'est alors plus entièrement automatique.
- **Vérification groupée :** les sources tierces se contredisent sur l'éligibilité d'un compte qui gère plusieurs entreprises, et aucune règle officielle trouvée ne tranche. Elle n'est donc pas prévue.
- **Vérification et propriété :** les règles réservent le lancement de la vérification au propriétaire de la fiche. Ici, le compte InRealArt la lance et l'artiste ne fait que fournir le code. Cette lecture n'est pas confirmée par Google.
- **Conformité aux règles de Google :** une série de fiches gérées par InRealArt pour des entreprises distinctes peut attirer l'attention de Google. L'accès API validé ne garantit pas l'acceptation de chaque fiche.
- **Taille des envois :** le formulaire accepte 14 photos de 1 Mo envoyées en une seule requête, sans compression côté navigateur. Cela peut dépasser la limite de taille des requêtes de Vercel, documentée à 4,5 Mo. Ce problème est antérieur à ce projet et reste à vérifier séparément.

## Tests attendus

Le dépôt n'a pas d'outil de test à ce jour. Le plan doit en ajouter un et couvrir :

- La transformation des données du formulaire en `Location` et le format des horaires.
- Les transitions de statut, les nouvelles tentatives et le `requestId` stable.
- Les jetons : validité, expiration, réutilisation.
- Tous les cas de doublon.
- Le refus sans Turnstile valide.
- Un test réel de bout en bout sur une fiche de test, avant la mise en production.

## Laissé au choix de l'implémentation

- L'exécution de la création après le clic (`after()` de Next.js ou traitement planifié), à condition que la page de confirmation réponde rapidement et que la durée maximale d'exécution soit respectée.
- La découpe des modules dans `lib/` et le découpage des routes.
- L'outil de test.
- La conception des pages et des e-mails, dans le style existant du site.

## Sources

- [Création d'une fiche](https://developers.google.com/my-business/reference/businessinformation/rest/v1/accounts.locations/create)
- [Données d'une fiche](https://developers.google.com/my-business/content/location-data)
- [Vérification](https://developers.google.com/my-business/content/manage-verification)
- [Photos](https://developers.google.com/my-business/content/upload-photos) et [référence des médias](https://developers.google.com/my-business/reference/rest/v4/accounts.locations.media)
- [Catégories](https://developers.google.com/my-business/reference/businessinformation/rest/v1/categories/list)
- [Limites](https://developers.google.com/my-business/content/limits)
- [Turnstile, validation serveur](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)
- [Vercel, tâches planifiées](https://vercel.com/docs/cron-jobs/usage-and-pricing)
