# Artitude

Landing page du programme **Artitude** d'[InRealArt](https://www.inrealart.com) : un service gratuit qui rend les ateliers d'artistes visibles sur Google, sans qu'ils aient à s'en occuper.

**Production :** [artitude.inrealart.com](https://artitude.inrealart.com)

## Le cas d'usage

Beaucoup d'artistes n'ont pas de fiche Google à jour, et donc pas de présence sur les recherches locales. Le site leur présente l'offre et recueille en quelques minutes ce dont l'équipe a besoin pour créer leur fiche.

1. **L'artiste s'inscrit** via le formulaire de la section `#register` : coordonnées, adresse, horaires et photos.
2. **Le site prépare le dossier (parcours historique, drapeau désactivé) :** les photos partent sur Cloudflare R2, l'adresse est géocodée et un fichier Excel d'import Google Business Profile est généré.
3. **L'équipe reçoit le dossier par e-mail** avec l'Excel en pièce jointe et les liens vers les photos, puis se charge de la fiche.
4. **L'artiste est enregistré en base** (`Artist`, `ArtitudeArtist`, `ArtitudeArtistImages`).

> Tant que `GMB_AUTO_CREATION_ENABLED` n'est pas `true`, la fiche n'est pas créée automatiquement sur Google : le site s'arrête à l'envoi du dossier à l'équipe.

### Création automatique des fiches Google (derrière un drapeau)

Le drapeau `GMB_AUTO_CREATION_ENABLED` (désactivé par défaut) choisit le parcours du formulaire. La page d'accueil est générée statiquement : le drapeau et `NEXT_PUBLIC_TURNSTILE_SITE_KEY` sont figés **au build**, il faut donc **redéployer** pour l'activer ou le désactiver.

| | Drapeau désactivé (par défaut) | Drapeau activé |
|---|---|---|
| Endpoint | `/api/gmb/create-location` | `/api/artitude/register` |
| Anti-robot | aucun | Cloudflare Turnstile |
| Résultat | e-mail à l'équipe avec l'Excel, fiche créée à la main | e-mail de confirmation à l'artiste, puis fiche créée par le site |

Parcours automatique : l'artiste remplit le formulaire (inscription `PENDING_CONFIRMATION`), clique sur le lien reçu par e-mail puis sur le bouton « Confirmer » (`CONFIRMED`). Le site crée alors la fiche chez Google, envoie les photos et demande la vérification `AUTO` (`VERIFICATION_IN_PROGRESS`). La fiche devient publique environ 3 heures plus tard ; le traitement quotidien (`vercel.json`, 6 h UTC) passe alors l'inscription en `VERIFIED`, enregistre l'URL Google Maps dans `ArtitudeArtist.googleBusinessProfileUrl` et prévient l'artiste. Il n'y a aucune étape de vérification pour l'artiste. Côté stockage, les photos suivent la convention historique : `ARTITUDE/<Prénom Nom>/<cover/main|exterior/1|…>.<ext>` et `artists/<Prénom Nom>/<Prénom Nom>.webp`, avec le nom complet en casse titre (accents conservés). Avant tout envoi, le site vérifie que ni `ARTITUDE/<Prénom Nom>/` ni `artists/<Prénom Nom>/` ne contient déjà d'objet ; sinon le dossier devient `<Prénom Nom> (xxxx)` (4 premiers caractères du `publicId`), puis `<Prénom Nom> (xxxxxxxx)` (8 caractères) en cas de nouvelle collision. Un artiste existant ou un homonyme n'est donc jamais écrasé. Le dossier retenu est mémorisé dans `photoUrls.r2Folder` et sert au nettoyage et à la purge des 30 jours. Si Google ne propose pas `AUTO`, ou en cas de doublon, d'homonyme ou d'atelier fermé au public, l'inscription passe en `NEEDS_REVIEW` et l'équipe reçoit une alerte.

**Administration** (lit la base, à lancer par l'administrateur) :

```bash
pnpm registration:admin list
pnpm registration:admin retry <id> [--link-artist <n> | --new-artist] [--skip-duplicate-check]
pnpm registration:admin close-verified <id> <url-maps-https>
pnpm registration:admin reject <id> <motif>
```

`<id>` est l'identifiant public de l'inscription (`publicId`, affiché par `list`), pas l'identifiant numérique.

`pnpm gmb:preflight` contrôle l'accès Google (jeton, compte, catégorie, création en `validateOnly`) et les expéditeurs Brevo.

**Restitution ou retrait d'une fiche (procédure manuelle) :** l'artiste écrit à `LISTING_CONTACT_EMAIL`. L'équipe transfère alors la propriété de la fiche, ou la supprime, depuis l'interface Google Business Profile. Pour un transfert, l'artiste doit disposer d'un compte Google, que l'on ne lui demande qu'à ce moment-là. Délai annoncé dans les conditions : 7 jours ouvrés.

Le détail (contrôles avant activation, retour arrière, signification des alertes) est dans [`docs/gmb-auto-creation-runbook.md`](docs/gmb-auto-creation-runbook.md).

## Fonctionnalités

- **Page d'accueil multilingue** en français et en anglais (`/fr`, `/en`), avec une redirection selon la langue du navigateur (`proxy.ts`).
- **Carte interactive des ateliers** (Leaflet et fonds de carte CARTO). Elle affiche une liste fixe d'ateliers, complétée par les inscriptions vérifiées (`VERIFIED`) lues en base et par les fiches vérifiées de tous les comptes Google Business Profile accessibles (mises en cache 6 h). Les fiches sans adresse publique, fermées ou de test sont écartées ; `lib/gmb/map-exclusions.ts` permet d'en retirer à la demande, et `pnpm map:preview` montre le résultat.
- **Formulaire d'inscription** avec envoi des photos : photo principale, au moins une photo d'intérieur et photo du propriétaire obligatoires, 15 Mo maximum par photo (réduites dans le navigateur avant l'envoi, 4 Mo au total, limite Vercel de 4,5 Mo).
- **Inscription à la newsletter** via Brevo.
- **Page de mentions légales** (`/[lang]/legal-notice`).

## Stack

| Domaine | Technologie |
|---|---|
| Framework | Next.js 16 (App Router), React 18, TypeScript |
| Interface | Tailwind CSS, GSAP, Leaflet |
| Données | Prisma 7, PostgreSQL |
| Stockage des photos | Cloudflare R2 |
| E-mails et newsletter | Brevo |
| Fichiers et images | ExcelJS, sharp |
| Hébergement | Vercel |

## Installation

**Prérequis :** Node.js, pnpm et un jeton GitHub *classic* avec le droit `read:packages`. Ce jeton est indispensable, car `@InRealArt/prisma-schema` est un paquet privé hébergé sur GitHub Packages.

```bash
# 1. Créer les fichiers d'environnement (voir le tableau ci-dessous)
cp .env.local.example .env.local
echo "GITHUB_TOKEN=votre_jeton" >> .env

# 2. Installer les dépendances avec le jeton chargé
npx dotenv-cli -e .env -- pnpm install

# 3. Générer le client Prisma
npx prisma generate

# 4. Lancer le site sur http://localhost:3000
pnpm dev
```

## Variables d'environnement

| Variable | Rôle | Fichier en local |
|---|---|---|
| `GITHUB_TOKEN` | Téléchargement du paquet privé `@InRealArt/prisma-schema` | `.env` |
| `DATABASE_URL` | Connexion PostgreSQL | `.env` |
| `NEXT_PUBLIC_CARTO_API_KEY` | Fonds de carte CARTO, visible dans le navigateur | `.env.local` |
| `BREVO_API_KEY` | E-mails transactionnels et newsletter | `.env.local` |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL` | Stockage des photos | `.env.local` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `GOOGLE_GMB_ACCOUNT_ID` | Accès à Google Business Profile (lecture et création des fiches) | `.env.local` |
| `GMB_AUTO_CREATION_ENABLED` | Drapeau de la création automatique (`true` pour l'activer), lu au build | `.env.local` |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile (la clé de site est lue au build) | `.env.local` |
| `CRON_SECRET` | Protège `/api/cron/registrations` | `.env.local` |
| `NEXT_PUBLIC_SITE_URL` | URL publique, utilisée dans les liens des e-mails | `.env.local` |
| `BREVO_SENDER_EMAIL`, `ALERT_RECIPIENT_EMAIL`, `LISTING_CONTACT_EMAIL` | Expéditeur, destinataire des alertes, contact de restitution (valeurs par défaut dans le code) | `.env.local` |
| `BREVO_TEMPLATE_ARTITUDE_CONFIRMATION_FR`, `BREVO_TEMPLATE_ARTITUDE_CONFIRMATION_EN`, `BREVO_TEMPLATE_ARTITUDE_VERIFICATION_FR`, `BREVO_TEMPLATE_ARTITUDE_VERIFICATION_EN`, `BREVO_TEMPLATE_ARTITUDE_VERIFIED_FR`, `BREVO_TEMPLATE_ARTITUDE_VERIFIED_EN` | Identifiants des modèles Brevo (optionnels : sans eux, e-mails HTML en ligne) | `.env.local` |

Toutes ces variables doivent aussi être définies sur Vercel.

**Clés CARTO :** CARTO impose une clé distincte pour `localhost`. Utilisez donc la clé limitée à `localhost` dans `.env.local` et celle limitée à `artitude.inrealart.com` sur Vercel. Les [clés se créent ici](https://carto.com/basemaps/apikey/), et l'attribution OpenStreetMap / CARTO doit rester visible sur la carte.

## Commandes

| Commande | Rôle |
|---|---|
| `pnpm dev` | Serveur de développement |
| `pnpm build` | Génère le client Prisma, puis compile le site avec webpack |
| `pnpm start` | Lance le site compilé |
| `pnpm test` | Tests Vitest |
| `pnpm registration:admin` | Sortie de `NEEDS_REVIEW` (liste, relance, clôture, rejet) |
| `pnpm brevo:templates` | Modèles d'e-mails Brevo : `preview <dossier>`, `sync`, `list` (voir le runbook) |
| `pnpm gmb:preflight` | Contrôles préalables Google et Brevo |
| `pnpm gmb:live-test` | Fiche de test réelle chez Google (suivi et suppression) |
| `pnpm update:schema:inrealart` | Met à jour `@InRealArt/prisma-schema`, remplace `prisma/schema.prisma` et régénère le client |

## Structure du projet

```text
app/[lang]/               Pages localisées (accueil, mentions légales)
app/api/gmb/              Inscription historique des ateliers et carte (liste de démonstration + inscriptions VERIFIED)
app/api/artitude/         Inscription automatique : register, confirm, resend-confirmation
app/api/cron/             Traitement quotidien des inscriptions
lib/registration/         Parcours d'inscription, statuts, alertes, traitement quotidien
lib/gmb/                  Appels aux API Google, construction des fiches, doublons
scripts/                  registration-admin, gmb-preflight, gmb-live-test
app/api/newsletter/       Inscription à la newsletter
components/sections/      Sections de la landing page
components/ui/            Composants réutilisables, dont LeafletMap
dictionaries/             Textes français et anglais
lib/                      Clients Brevo, R2, Google et Prisma, génération de l'Excel
prisma/schema.prisma      Copie du schéma partagé InRealArt, à ne pas modifier à la main
templates/GMB/            Modèle Excel d'import Google Business Profile
docs/superpowers/         Spécifications et plans de développement
```

## Bon à savoir

- **Build webpack :** `next build --webpack` est volontaire. Avec Turbopack, le binaire natif de `sharp` provoquait une erreur `dlopen` sur Vercel.
- **Erreur `ERR_PNPM_FETCH_401` au build :** le `GITHUB_TOKEN` est expiré ou révoqué. Remplacez-le sur Vercel et dans `.env`.
- **Filigrane « API KEY REQUIRED » sur la carte :** `NEXT_PUBLIC_CARTO_API_KEY` est absente, ou la clé n'autorise pas le domaine utilisé. Cette variable est lue au build : redéployez après l'avoir modifiée.
- **Destinataire des inscriptions :** l'adresse est définie par `RECIPIENT_EMAIL` dans `app/api/gmb/create-location/route.ts`.
- **Échec de l'enregistrement en base :** l'inscription reste valide, car l'e-mail est déjà parti. Une alerte est envoyée par e-mail à l'équipe.
