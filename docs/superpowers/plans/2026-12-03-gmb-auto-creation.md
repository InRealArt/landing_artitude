# Création automatique des fiches Google Business Profile : plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal :** remplacer le dossier Excel envoyé à l'équipe par une création automatique de la fiche Google après confirmation de l'e-mail, puis une vérification menée par l'artiste sur une page Artitude.

**Architecture :** une table `ArtitudeRegistration` porte une machine à états, de `PENDING_CONFIRMATION` à `VERIFIED`. Des services purs dans `lib/registration/` et un client fin dans `lib/gmb/` sont appelés par de petites routes API, un traitement `after()` et une tâche planifiée quotidienne. Tout est désactivé tant que `GMB_AUTO_CREATION_ENABLED` n'est pas à `true`.

**Tech Stack :** Next.js 16 (App Router), TypeScript, Prisma 7, PostgreSQL, Cloudflare R2, Brevo, Cloudflare Turnstile, Vitest, Vercel Cron.

**Spec :** `docs/superpowers/specs/2026-11-01-gmb-auto-creation-design.md` (révisée et validée le 2026-12-03)

## Global Constraints

- Répondre à l'utilisateur en français. Les textes visibles existent en français et en anglais, dans `dictionaries/fr.json` et `dictionaries/en.json`, sous `register` ou `registration`.
- Le parcours actuel (`/api/gmb/create-location`) reste strictement inchangé tant que `GMB_AUTO_CREATION_ENABLED` n'est pas à `true`. Ne pas le supprimer dans ce plan.
- Ne jamais activer le drapeau en production : cela attend l'immatriculation et la validation des textes par un avocat. Les textes de conditions sont provisoires et marqués comme tels dans le code.
- Périmètre OAuth : `https://www.googleapis.com/auth/business.manage`. Secrets et jetons uniquement côté serveur.
- Les fiches sont créées sur le compte Google Business Profile d'InRealArt (`GOOGLE_GMB_ACCOUNT_ID`), qui en reste propriétaire. Aucun transfert automatique ni invitation de l'artiste.
- Restitution ou retrait d'une fiche sous 7 jours ouvrés, sur simple e-mail à `LISTING_CONTACT_EMAIL`, traité à la main. L'adresse et le délai figurent dans les conditions, l'e-mail de fin de vérification et la documentation.
- La description de l'atelier est facultative.
- Catégorie fixe : `gcid:art_studio`. Plafond : 50 créations de fiches par 24 h. Lien de confirmation : 7 jours. Lien de vérification : 30 jours. Purge des demandes non confirmées : 30 jours.
- `ArtitudeArtist.googleBusinessProfileUrl` reste obligatoire en base : `''` jusqu'à `VERIFIED`.
- Ne pas modifier `Artist.isActive`, `ArtitudeArtist.isActive` ni la structure de `Artist` et `ArtitudeArtist`.
- `prisma/schema.prisma` n'est jamais modifié à la main : il vient de `../prisma-schema`.
- Publier le paquet de schéma, modifier la base partagée, créer une vraie fiche Google, commiter dans un autre dépôt ou pousser : demander l'accord explicite de l'utilisateur à chaque fois.
- Ne jamais afficher la valeur d'une variable de `.env` ou `.env.local`.
- Exécuter les commandes avec `pnpm`. Si un outil demande `GITHUB_TOKEN`, le charger depuis `.env` sans l'afficher.

## Résultats du test réel (2026-12-09) à appliquer

Détails dans la spec, section « Résultats du test réel ». Conséquences par tâche :

- **Tâche 3 :** catégorie `categories/gcid:art_studio` ; normaliser téléphone (format Google) et URL (`/` final) avant comparaison des doublons.
- **Tâche 4 :** photos via l'API v4 en 3 temps (`startUpload`, octets, `media`), conversion AVIF/HEIF en JPEG, 10 Ko à 5 Mo, 250 px minimum.
- **Tâche 7 :** après création, lancer `AUTO` si proposée ; sinon `NEEDS_REVIEW`.
- **Tâche 8 :** reportée (décision du 2026-12-09) : parcours en mode automatique, sans page de saisie du code.
- **Tâche 9 :** gérer l'état « vérifiée, en attente de publication » (`hasVoiceOfMerchant=false` pendant environ 3 h) et ne passer à `VERIFIED` que lorsque `hasVoiceOfMerchant=true`.
- **Tâche 12 :** ajouter les API Verifications et My Business v4 aux contrôles préalables et à la documentation.

## Review Focus

Chacune de ces lignes est couverte par un test dans la tâche indiquée.

1. **Un antivirus de messagerie ouvre le lien de confirmation :** ouvrir la page ne confirme rien. Seul le bouton (POST) confirme (tâche 6).
2. **Double clic, ou tâche planifiée pendant un traitement en cours :** une seule fiche est créée, grâce au verrou et au `requestId` stable (tâche 7).
3. **Une photo refusée par Google (moins de 10 240 octets, moins de 250 px) :** la fiche est quand même créée, les autres photos partent et l'équipe reçoit une alerte si la photo reste refusée à `VERIFIED` (tâche 7).
4. **Téléphone sans indicatif (`06 12 34 56 78`) ou jours tous fermés :** le téléphone est normalisé selon le pays, et `regularHours` est omis au lieu d'envoyer une liste vide (tâche 3).
5. **Jeton Turnstile expiré après une longue saisie :** erreur claire et nouveau jeton, sans perdre le formulaire ni les photos (tâche 5 pour l'API, tâche 11 pour le formulaire).

---

## Carte des fichiers

| Fichier | Responsabilité |
|---|---|
| `scripts/gmb-preflight.ts` | Contrôles préalables, sans écriture chez Google |
| `lib/registration/status.ts` | Statuts, transitions autorisées |
| `lib/registration/tokens.ts` | Création et empreinte des jetons |
| `lib/registration/config.ts` | Drapeau, constantes, `siteUrl()` |
| `lib/registration/parse.ts` | Lecture et validation du formulaire |
| `lib/registration/submit.ts` | Étape 1 |
| `lib/registration/confirm.ts` | Étape 2, doublons internes, création `Artist` |
| `lib/registration/provision.ts` | Étape 3 : création de la fiche et des photos |
| `lib/registration/verification.ts` | Étape 4 et contrôle de fin |
| `lib/registration/sweep.ts` | Traitement quotidien |
| `lib/registration/notify.ts` | E-mails aux artistes et alertes à l'équipe |
| `lib/gmb/api.ts` | Appels HTTP à Google et `GmbApiError` |
| `lib/gmb/location-payload.ts` | Données du formulaire vers `Location` et photos vers médias |
| `lib/gmb/duplicates.ts` | Règle de doublon Google |
| `lib/turnstile.ts` | Contrôle Turnstile |
| `app/api/artitude/*` | Routes publiques |
| `app/api/cron/registrations/route.ts` | Tâche planifiée |
| `app/[lang]/inscription/confirmer/page.tsx` | Page de confirmation |
| `app/[lang]/inscription/verification/page.tsx` | Page de vérification |
| `scripts/registration-admin.ts` | Sortie de `NEEDS_REVIEW` |
| `tests/` | Tests Vitest |

---

### Task 1 : Outil de test et contrôles préalables

**Files :**
- Create : `vitest.config.ts`, `scripts/gmb-preflight.ts`, `tests/smoke.test.ts`
- Modify : `package.json` (scripts `test`, `gmb:preflight`), `pnpm-lock.yaml`

**Interfaces :**
- Produces : `pnpm test` (`vitest run`), alias `@` vers la racine, `tests/**/*.test.ts`.

- [ ] **Step 1 : installer `vitest` et `tsx` en dépendances de développement et configurer l'alias `@`**
- [ ] **Step 2 : écrire `tests/smoke.test.ts` (`expect(1 + 1).toBe(2)`) et lancer `pnpm test`**

Expected : 1 test PASS.

- [ ] **Step 3 : écrire `scripts/gmb-preflight.ts`, sans jamais afficher de jeton**

Avec `getAccessToken()` de `lib/gmb-client.ts`, il affiche OK ou l'erreur pour :
1. `GET https://oauth2.googleapis.com/tokeninfo?access_token=…` : le périmètre `business.manage` est présent.
2. `GET https://mybusinessaccountmanagement.googleapis.com/v1/accounts` : `GOOGLE_GMB_ACCOUNT_ID` figure dans la liste, avec son type (personnel ou groupe d'établissements) et le rôle (`role`) du compte qui a émis le jeton.
3. `GET https://mybusinessbusinessinformation.googleapis.com/v1/{account}/locations?readMask=name,title&pageSize=10` : nombre de fiches.
4. `GET …/v1/categories?regionCode=FR&languageCode=fr&view=BASIC&filter=displayName=…` : `gcid:art_studio` existe.
5. `POST …/v1/{account}/locations?validateOnly=true` avec une fiche fictive : réponse.
6. `POST https://mybusinessverifications.googleapis.com/v1/{location}:fetchVerificationOptions`, seulement si le compte a déjà une fiche : méthodes proposées.
7. `GET https://api.brevo.com/v3/senders` : domaines et expéditeurs validés.

- [ ] **Step 4 : lancer `pnpm gmb:preflight` et rapporter le résultat à l'utilisateur**

Expected : tous les contrôles OK. **S'arrêter et prévenir l'utilisateur en cas d'échec**, ainsi que pour la nature du compte et l'expéditeur Brevo à utiliser.

- [ ] **Step 5 : demander l'accord de l'utilisateur pour un test réel**

Créer une fiche de test, noter si Google accepte les photos avant vérification et quelles méthodes il propose, **lancer la vérification depuis le compte InRealArt et la terminer avec le code reçu par un tiers**, puis supprimer la fiche. À faire seulement avec son accord et ses informations de test. **Si la vérification par un tiers échoue, s'arrêter : le parcours de la spec en dépend.**

- [ ] **Step 6 : commiter (`chore: add vitest and GMB preflight script`)**

---

### Task 2 : Schéma partagé

**Files :**
- Modify : `../prisma-schema/schema.prisma`, `../prisma-schema/package.json`
- Modify ensuite : `package.json`, `pnpm-lock.yaml`, `prisma/schema.prisma` (via `pnpm update:schema:inrealart`)

**Interfaces :**
- Produces : le modèle `ArtitudeRegistration` ci-dessous dans le client Prisma.

- [ ] **Step 1 : comparer les schémas, puis ajouter à `../prisma-schema/schema.prisma`**

Partir de la version 1.6.0 ou plus récente (le schéma est passé en 1.7.0 le 2026-12-09 avec ces ajouts, non publié). Ce dépôt dépend de `^1.4.6` : lister les changements depuis cette version et signaler à l'utilisateur ceux qui touchent un modèle utilisé ici.

```prisma
enum ArtitudeRegistrationStatus {
  PENDING_CONFIRMATION
  CONFIRMED
  AWAITING_VERIFICATION
  VERIFICATION_IN_PROGRESS
  VERIFIED
  NEEDS_REVIEW
  REJECTED

  @@schema("artitude")
}

enum ArtitudePublicAccess {
  HOURS
  APPOINTMENT
  NO

  @@schema("artitude")
}

// Inscription au programme Artitude et suivi de la fiche Google
model ArtitudeRegistration {
  id        Int      @id @default(autoincrement())
  publicId  String   @unique @default(uuid())
  status    ArtitudeRegistrationStatus @default(PENDING_CONFIRMATION)
  reviewReason String?

  artitudeArtistId Int? @unique
  artitudeArtist   ArtitudeArtist? @relation(fields: [artitudeArtistId], references: [id], onDelete: SetNull)

  firstName String
  lastName  String
  contactEmail String
  language  String
  discipline String
  businessName String
  businessDescription String @db.Text
  addressLine String
  postalCode String
  locality String
  regionCode String
  phone String
  websiteUri String? @db.Text
  hours Json
  latitude Decimal? @db.Decimal(9, 6)
  longitude Decimal? @db.Decimal(9, 6)
  publicAccess ArtitudePublicAccess
  photoUrls Json // { cover, exterior[], interior[], owner, artworks[] }
  artistImageUrl String @db.Text

  termsAcceptedAt DateTime
  newsletterConsentAt DateTime?

  confirmationTokenHash String? @unique
  confirmationExpiresAt DateTime?
  confirmationSentAt DateTime?
  confirmedAt DateTime?

  verificationTokenHash String? @unique
  verificationExpiresAt DateTime?
  verificationAttempts Int @default(0)
  reminderSentAt DateTime?

  gmbRequestId String @default(uuid())
  gmbLocationName String?
  gmbVerificationName String?
  gmbCreatedAt DateTime?
  gmbUploadedPhotos Json @default("[]") // URL déjà envoyées
  gmbAttemptCount Int @default(0)
  gmbNextAttemptAt DateTime?
  gmbLastError String? @db.Text
  gmbLockedUntil DateTime?
  skipDuplicateCheck Boolean @default(false)

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@index([status])
  @@index([contactEmail])
  @@schema("artitude")
}
```

Ajouter `"artitude"` à la liste `schemas` du `datasource` (nouveau schéma PostgreSQL, créé par `CREATE SCHEMA IF NOT EXISTS "artitude"`). Les enums et la table sont dans ce schéma, pas dans `landing`. Ajouter aussi `registration ArtitudeRegistration?` sur `ArtitudeArtist` : c'est un champ de relation sans colonne, donc la table `ArtitudeArtist` ne change pas.

- [ ] **Step 2 : lancer `npm run validate` dans `../prisma-schema`**

Expected : schéma valide.

- [ ] **Step 3 : produire le SQL avec `npx prisma migrate diff`, puis contrôler que la partie de ce projet ne fait que créer une table, deux types et des index**

Le dossier `migrations/` du dépôt ne donne pas de convention claire. Demander à l'utilisateur comment le schéma est appliqué à la base partagée.

- [ ] **Step 4 : soumettre le SQL à l'utilisateur et attendre son accord**

Après accord seulement : appliquer le SQL, lancer `npm run version:minor`, puis commiter et pousser. Une poussée sur `main` publie le paquet automatiquement.

- [ ] **Step 5 : lancer `pnpm update:schema:inrealart` dans ce dépôt**

Expected : `src/generated/prisma` contient `ArtitudeRegistration`, et `pnpm exec tsc --noEmit` passe.

- [ ] **Step 6 : commiter (`chore: update shared Prisma schema with ArtitudeRegistration`)**

---

### Task 3 : Fondations pures

**Files :**
- Create : `lib/registration/config.ts`, `lib/registration/status.ts`, `lib/registration/tokens.ts`, `lib/gmb/location-payload.ts`, `lib/gmb/duplicates.ts`
- Test : `tests/registration/foundations.test.ts`, `tests/gmb/location-payload.test.ts`, `tests/gmb/duplicates.test.ts`
- Modify : `package.json` (`libphonenumber-js`), `pnpm-lock.yaml`

**Interfaces :**
- Produces :
  - `isAutoCreationEnabled(): boolean` : vrai seulement si `GMB_AUTO_CREATION_ENABLED === 'true'`.
  - `siteUrl(): string` : depuis `NEXT_PUBLIC_SITE_URL`, sans `/` final.
  - `DAILY_CREATION_CAP = 50`, `CONFIRMATION_TTL_DAYS = 7`, `VERIFICATION_TTL_DAYS = 30`, `PURGE_AFTER_DAYS = 30`, `MAX_CODE_ATTEMPTS = 5`, `RETRY_WINDOW_DAYS = 7`, `RESEND_MIN_INTERVAL_MINUTES = 10`.
  - `canTransition(from: Status, to: Status): boolean`.
  - `createToken(): { token: string; hash: string }` : 32 octets aléatoires en base64url, empreinte SHA-256 en hexadécimal.
  - `hashToken(token: string): string`.
  - `PublicAccess = 'HOURS' | 'APPOINTMENT' | 'NO'`.
  - `buildLocationPayload(reg: RegistrationForGmb): GmbLocationPayload` : `regularHours` omis si `publicAccess` vaut `APPOINTMENT`, `profile` omis si la description est vide.
  - `buildMediaItems(photoUrls: PhotoUrls): Array<{ sourceUrl: string; category: GmbMediaCategory }>`.
  - `PhotoUrls = { cover: string; exterior: string[]; interior: string[]; owner: string; artworks: string[] }`, exporté depuis `lib/gmb/location-payload.ts`.
  - `isGoogleDuplicate(reg: { businessName: string; addressLine: string; postalCode: string }, candidate: GoogleLocationCandidate): boolean`.

- [ ] **Step 1 : écrire les tests qui échouent**

```ts
test('transitions', () => {
  expect(canTransition('PENDING_CONFIRMATION', 'CONFIRMED')).toBe(true)
  expect(canTransition('PENDING_CONFIRMATION', 'VERIFIED')).toBe(false)
  expect(canTransition('NEEDS_REVIEW', 'CONFIRMED')).toBe(true)
  expect(canTransition('NEEDS_REVIEW', 'VERIFIED')).toBe(true)
  expect(canTransition('VERIFIED', 'CONFIRMED')).toBe(false)
})
test('token', () => {
  const { token, hash } = createToken()
  expect(Buffer.from(token, 'base64url')).toHaveLength(32)
  expect(hashToken(token)).toBe(hash)
  expect(hash).not.toContain(token)
})
test('payload', () => {
  const p = buildLocationPayload(reg({ phone: '06 12 34 56 78', regionCode: 'FR' }))
  expect(p.categories.primaryCategory.name).toBe('gcid:art_studio')
  expect(p.phoneNumbers.primaryPhone).toBe('+33 6 12 34 56 78')
  expect(p.storefrontAddress).toMatchObject({ regionCode: 'FR', languageCode: 'fr', addressLines: ['18 rue X'], postalCode: '33000', locality: 'Bordeaux' })
  expect(p.storeCode).toBe('artitude-42')
})
test('horaires', () => {
  const p = buildLocationPayload(reg({ hours: [
    { day: 'MONDAY', open: true, openTime: '09:30', closeTime: '18:00' },
    { day: 'TUESDAY', open: false, openTime: '09:00', closeTime: '18:00' },
  ] }))
  expect(p.regularHours?.periods).toEqual([
    { openDay: 'MONDAY', openTime: { hours: 9, minutes: 30 }, closeDay: 'MONDAY', closeTime: { hours: 18, minutes: 0 } },
  ])
})
test('tous fermés', () => {
  expect(buildLocationPayload(reg({ hours: [] })).regularHours).toBeUndefined()
})
test('sur rendez-vous: pas d\'horaires', () => {
  expect(buildLocationPayload(reg({ publicAccess: 'APPOINTMENT' })).regularHours).toBeUndefined()
})
test('description vide: pas de profile', () => {
  expect('profile' in buildLocationPayload(reg({ businessDescription: '' }))).toBe(false)
})
test('site absent', () => {
  expect('websiteUri' in buildLocationPayload(reg({ websiteUri: null }))).toBe(false)
})
test('photos', () => {
  expect(buildMediaItems({ cover: 'c', exterior: ['e'], interior: ['i'], owner: 'o', artworks: ['a'] })).toEqual([
    { sourceUrl: 'c', category: 'COVER' }, { sourceUrl: 'e', category: 'EXTERIOR' },
    { sourceUrl: 'i', category: 'INTERIOR' }, { sourceUrl: 'o', category: 'TEAMS' },
    { sourceUrl: 'a', category: 'ADDITIONAL' },
  ])
})
test('doublon', () => {
  const r = { businessName: "L'Atelier Été", addressLine: '18 rue Lafaurie', postalCode: '33000' }
  expect(isGoogleDuplicate(r, c('Atelier ete', '18 Rue Lafaurie', '33000'))).toBe(true)
  expect(isGoogleDuplicate(r, c('Autre artiste', '18 rue Lafaurie', '33000'))).toBe(false)
  expect(isGoogleDuplicate(r, c('Atelier Ete', '20 rue Lafaurie', '33000'))).toBe(false)
})
```

- [ ] **Step 2 : lancer `pnpm test` et vérifier l'échec (modules absents)**
- [ ] **Step 3 : implémenter**

Le titre normalisé enlève les accents, la casse, la ponctuation et l'article initial (`l'`, `le`, `la`, `les`, `the`). Un doublon demande un titre normalisé égal et le même code postal et numéro de rue, ce dernier étant le premier nombre de la ligne d'adresse. Le téléphone utilise `parsePhoneNumberFromString(phone, regionCode)`, puis `formatInternational()`. S'il est invalide, la valeur reçue est gardée et Google tranche.

- [ ] **Step 4 : lancer `pnpm test` et vérifier le succès**
- [ ] **Step 5 : commiter (`feat(registration): add status, tokens and Google payload mapping`)**

---

### Task 4 : Client Google et e-mails

**Files :**
- Create : `lib/gmb/api.ts`, `lib/registration/notify.ts`, `lib/turnstile.ts`
- Test : `tests/gmb/api.test.ts`, `tests/registration/notify.test.ts`, `tests/turnstile.test.ts`
- Modify : `lib/r2-client.ts`, `dictionaries/fr.json`, `dictionaries/en.json`

**Interfaces :**
- Consumes : `gmbFetch` de `lib/gmb-client.ts`, `generateGmbExcel` de `lib/gmb-excel.ts`.
- Produces :
  - `class GmbApiError extends Error { status: number; retryable: boolean; body: string }` : `retryable` vaut vrai pour 429 et 5xx ainsi que pour les erreurs réseau.
  - `searchGoogleLocations(title: string, address: PostalAddress): Promise<GoogleLocationCandidate[]>`
  - `createLocation(payload, requestId): Promise<{ name: string }>` : `name` au format `locations/{id}`.
  - `getLocationMetadata(locationName): Promise<{ mapsUri?: string }>`
  - `addMedia(locationName, item): Promise<void>` : chemin v4 `accounts/{account}/locations/{id}/media`, avec `mediaFormat: 'PHOTO'`, `locationAssociation.category` et `sourceUrl`.
  - `fetchVerificationOptions(locationName, languageCode): Promise<VerificationOption[]>`
  - `verifyLocation(locationName, request): Promise<{ name: string; state?: string }>`
  - `completeVerification(verificationName, pin): Promise<void>`
  - `hasVoiceOfMerchant(locationName): Promise<boolean>`
  - `verifyTurnstile(token: string, ip?: string): Promise<boolean>`
  - `deleteR2Prefix(prefix: string): Promise<void>`
  - `sendConfirmationEmail(reg, token)`, `sendVerificationEmail(reg, token)`, `sendReminderEmail(reg, token)`, `sendVerifiedEmail(reg, mapsUri)`, `sendPendingReviewEmail(reg)`
  - `alertTeam(kind: AlertKind, reg, detail?: string): Promise<void>`, avec `AlertKind = 'PERSISTENT_FAILURE' | 'GOOGLE_DUPLICATE' | 'NAME_MATCH' | 'CLOSED_TO_PUBLIC' | 'NO_VERIFICATION_METHOD' | 'DAILY_CAP' | 'NEVER_VERIFIED' | 'PHOTO_REJECTED' | 'GOOGLE_REJECTED'`

- [ ] **Step 1 : écrire les tests qui échouent, avec `fetch` simulé**

```ts
test('create envoie requestId et le bon hôte', async () => {
  await createLocation(payload, 'req-1')
  expect(lastUrl()).toBe('https://mybusinessbusinessinformation.googleapis.com/v1/accounts/1/locations?requestId=req-1')
})
test.each([[429, true], [503, true], [400, false], [403, false]])('statut %i', async (status, retryable) => {
  mockFetch(status)
  await expect(createLocation(payload, 'r')).rejects.toMatchObject({ status, retryable })
})
test('verify et complete', async () => {
  await verifyLocation('locations/9', { method: 'SMS', languageCode: 'fr', phoneNumber: '+33…' })
  expect(lastUrl()).toBe('https://mybusinessverifications.googleapis.com/v1/locations/9:verify')
})
test('turnstile refusé', async () => {
  mockJson({ success: false, 'error-codes': ['timeout-or-duplicate'] })
  await expect(verifyTurnstile('t')).resolves.toBe(false)
})
test('e-mail en anglais et lien', async () => {
  await sendConfirmationEmail(reg({ language: 'en' }), 'tok')
  expect(lastBody().htmlContent).toContain('/en/inscription/confirmer?token=tok')
})
test('alerte de panne avec Excel', async () => {
  await alertTeam('PERSISTENT_FAILURE', reg(), 'boom')
  expect(lastBody().attachment[0].name).toMatch(/\.xlsx$/)
})
```

- [ ] **Step 2 : lancer `pnpm test` et vérifier l'échec**
- [ ] **Step 3 : implémenter `lib/gmb/api.ts`, `lib/turnstile.ts`, `deleteR2Prefix`**
- [ ] **Step 4 : implémenter `lib/registration/notify.ts` et ajouter les textes sous `registration.emails`**

Expéditeur lu dans `BREVO_SENDER_EMAIL`, destinataire des alertes dans `ALERT_RECIPIENT_EMAIL` (par défaut `teaminrealart@gmail.com`). `sendVerifiedEmail` indique `LISTING_CONTACT_EMAIL` (même valeur par défaut) et le délai de 7 jours ouvrés pour reprendre ou retirer la fiche ; un test vérifie les deux dans le corps, en français et en anglais. Le contenu HTML passe par un `escapeHtml` partagé, déplacé depuis la route actuelle.

- [ ] **Step 5 : lancer `pnpm test` et vérifier le succès**
- [ ] **Step 6 : commiter (`feat(registration): add Google client, Turnstile and emails`)**

---

### Task 5 : Étape 1, inscription

**Files :**
- Create : `lib/registration/parse.ts`, `lib/registration/submit.ts`, `app/api/artitude/register/route.ts`, `app/api/artitude/resend-confirmation/route.ts`
- Test : `tests/registration/submit.test.ts`

**Interfaces :**
- Consumes : `isAutoCreationEnabled`, `createToken`, `verifyTurnstile`, `uploadToR2`, `sendConfirmationEmail`.
- Produces :
  - `parseRegistration(formData): { ok: true; data: RegistrationInput; photos: PhotoFile[] } | { ok: false; error: string }`
  - `submitRegistration(input, photos): Promise<{ publicId: string }>`
  - `resendConfirmation(email: string): Promise<void>`
  - `POST /api/artitude/register` : réponses `{ success: true }`, `{ error }` ou `{ error: 'TURNSTILE_FAILED' }` avec statut 403. Statut 404 si le drapeau est désactivé.
  - `POST /api/artitude/resend-confirmation` : toujours `{ success: true }`, ou 404 si le drapeau est désactivé.

- [ ] **Step 1 : écrire les tests qui échouent, avec Prisma, R2 et Brevo simulés**

```ts
test('champs obligatoires', () => {
  for (const f of ['email', 'discipline', 'publicAccess', 'termsAccepted'])
    expect(parseRegistration(form({ [f]: null })).ok).toBe(false)
  expect(parseRegistration(form({ email: 'pasunmail' })).ok).toBe(false)
})
test('description facultative', () => {
  expect(parseRegistration(form({ description: null })).ok).toBe(true)
})
test('publicAccess inconnu refusé', () => {
  expect(parseRegistration(form({ publicAccess: 'MAYBE' })).ok).toBe(false)
})
test('newsletter facultative', () => {
  expect(parseRegistration(form({ newsletterConsent: null })).ok).toBe(true)
})
test('route: drapeau off → 404', ...)
test('route: Turnstile refusé → 403 TURNSTILE_FAILED, sans envoi R2 ni écriture', ...)
test('crée la demande, photos sous ARTITUDE/<uuid>/, jeton haché, expire à 7 jours', async () => {
  await submitRegistration(input, photos)
  expect(r2Keys().every(k => k.startsWith(`ARTITUDE/${publicId}/`) || k.startsWith(`artists/${publicId}/`))).toBe(true)
  expect(created.confirmationTokenHash).not.toBe(sentToken)
  expect(created.confirmationExpiresAt).toEqual(addDays(now, 7))
})
test('même e-mail en attente: nouveau lien, données et photos inchangées', ...)
test('même e-mail déjà confirmé: aucun e-mail, aucun envoi R2, succès générique', ...)
test('aucune ligne Artist ni ArtitudeArtist créée', ...)
test('resend: même réponse pour une adresse inconnue', ...)
test('resend: pas de nouvel envoi avant 10 minutes', ...)
```

- [ ] **Step 2 : lancer `pnpm test` et vérifier l'échec**
- [ ] **Step 3 : implémenter**

`parse.ts` réutilise les contrôles de taille, de signature de fichier et d'URL de la route actuelle, déplacés dans une fonction `validatePhotos` que la route actuelle importe à son tour, sans changement de comportement. Le contrôle de l'adresse IP pour Turnstile lit `x-forwarded-for`. La conversion de la photo du propriétaire en WebP (`artists/<publicId>/<publicId>.webp`) et le géocodage Nominatim reprennent le code actuel.

- [ ] **Step 4 : lancer `pnpm test` et vérifier le succès**
- [ ] **Step 5 : commiter (`feat(registration): add submission step with Turnstile`)**

---

### Task 6 : Étape 2, confirmation

**Files :**
- Create : `lib/registration/confirm.ts`, `app/api/artitude/confirm/route.ts`, `app/[lang]/inscription/confirmer/page.tsx`, `components/registration/ConfirmRegistration.tsx`
- Test : `tests/registration/confirm.test.ts`
- Modify : dictionnaires (`registration.confirm`)

**Interfaces :**
- Consumes : `hashToken`, `alertTeam`, `addContactToBrevo`, `provisionRegistration` (tâche 7, importé dynamiquement par la route via `after()`).
- Produces :
  - `confirmRegistration(token): Promise<{ outcome: 'CONFIRMED' | 'NEEDS_REVIEW' | 'ALREADY_DONE' | 'EXPIRED' | 'INVALID'; publicId?: string }>`
  - `createArtistRecords(registrationId: number, options?: { linkArtistId?: number; forceNewArtist?: boolean }): Promise<void>` : idempotent, réutilisé par la commande d'administration.
  - `POST /api/artitude/confirm` : corps `{ token }`, durée maximale `maxDuration = 60`.

- [ ] **Step 1 : écrire les tests qui échouent**

```ts
test('GET de la page ne change rien', ...)        // Review Focus 1 : le rendu de la page n'appelle aucun service
test('jeton valide: CONFIRMED, confirmedAt, Artist et ArtitudeArtist créés, jeton effacé', ...)
test('jeton expiré: EXPIRED, aucune écriture', ...)
test('jeton inconnu: INVALID', ...)
test('second clic: ALREADY_DONE, pas de second Artist', ...)
test('publicAccess NO: Artist et ArtitudeArtist créés, NEEDS_REVIEW, alerte CLOSED_TO_PUBLIC, pas de provision', ...)
test('publicAccess APPOINTMENT: CONFIRMED', ...)
test('ArtitudeArtist créé avec googleBusinessProfileUrl vide', ...)
test('même nom qu\'un Artist: NEEDS_REVIEW, alerte NAME_MATCH, ni rattachement ni création', ...)
test('newsletter cochée: contact Brevo ajouté après le clic', ...)
test('newsletter non cochée: Brevo non appelé', ...)
test('panne Brevo: la confirmation réussit quand même', ...)
test('ArtitudeArtistImages rempli depuis photoUrls', ...)
```

- [ ] **Step 2 : lancer `pnpm test` et vérifier l'échec**
- [ ] **Step 3 : implémenter le service et la route**

La route renvoie le résultat au navigateur, puis appelle `after(() => provisionRegistration(publicId))` si le résultat est `CONFIRMED`. La recherche de nom ignore la casse, comme le code actuel. `createArtistRecords` reprend les champs du code actuel (`publicKey: randomUUID()`, `description`, `imageUrl: artistImageUrl`, `countryCode` si le pays existe, `googleBusinessProfileUrl: ''`) et rattache `artitudeArtistId`.

- [ ] **Step 4 : implémenter la page**

Elle montre le bouton « Confirmer mon inscription » puis le résultat, et, si le lien a expiré, un champ e-mail vers `/api/artitude/resend-confirmation`. Ouvrir la page ne doit rien confirmer, car certains antivirus ouvrent les liens des e-mails. Page en `noindex`.

- [ ] **Step 5 : lancer `pnpm test` et `pnpm exec tsc --noEmit`, et vérifier le succès**
- [ ] **Step 6 : commiter (`feat(registration): add email confirmation step`)**

---

### Task 7 : Étape 3, création de la fiche

**Files :**
- Create : `lib/registration/provision.ts`
- Test : `tests/registration/provision.test.ts`

**Interfaces :**
- Consumes : `lib/gmb/api.ts`, `buildLocationPayload`, `buildMediaItems`, `isGoogleDuplicate`, `alertTeam`, `sendVerificationEmail`, `sendPendingReviewEmail`, `createToken`, `DAILY_CREATION_CAP`.
- Produces :
  - `provisionRegistration(publicId: string, options?: { sleep?: (ms: number) => Promise<void> }): Promise<void>` : ne lève jamais d'erreur et consigne tout en base.
  - `uploadPendingPhotos(reg): Promise<{ failed: string[] }>`
  - `finalizeIfVerified(reg): Promise<boolean>` : si `hasVoiceOfMerchant` est vrai et que `getLocationMetadata` renvoie `mapsUri`, renseigne `ArtitudeArtist.googleBusinessProfileUrl` avec `mapsUri`, passe la demande en `VERIFIED`, envoie la dernière vague de photos (`uploadPendingPhotos`, alerte `PHOTO_REJECTED` si une photo reste refusée) puis `sendVerifiedEmail(reg, mapsUri)` ; renvoie `false` sans rien changer si l'une des deux conditions manque ; ne modifie jamais `isActive`.
  - `prepareVerification(reg): Promise<void>` : `fetchVerificationOptions` ; si `AUTO` est proposé, `verifyLocation(AUTO)` puis statut `VERIFICATION_IN_PROGRESS` (aucun e-mail à l'artiste) ; sinon `NEEDS_REVIEW`, alerte `NO_VERIFICATION_METHOD` et `sendPendingReviewEmail`.

- [ ] **Step 1 : écrire les tests qui échouent**

```ts
test('parcours nominal: recherche, création, photos, verify AUTO, VERIFICATION_IN_PROGRESS, aucun e-mail à l\'artiste', ...)
test('requestId identique à chaque tentative', ...)
test('verrou: un second appel concurrent ne fait rien', ...)   // Review Focus 2 ; updateMany sur gmbLockedUntil
test('gmbLocationName déjà présent: pas de seconde création', ...)
test('503 puis 200: réussit après 3 essais maximum, délais 1 s puis 4 s', ...)
test('503 persistant: reste CONFIRMED, gmbNextAttemptAt au lendemain, gmbLastError, pas encore d\'alerte', ...)
test('400 non réessayable: NEEDS_REVIEW, alerte GOOGLE_REJECTED', ...)
test('doublon Google: NEEDS_REVIEW, alerte GOOGLE_DUPLICATE, createLocation jamais appelé', ...)
test('skipDuplicateCheck: pas de recherche', ...)
test('plafond de 50 atteint sur 24 h: reste CONFIRMED, pas de création', ...)
test('photo refusée: fiche créée, autres photos envoyées, URL absente de gmbUploadedPhotos', ...) // Review Focus 3
test('photo déjà envoyée: pas de second envoi', ...)
test('AUTO proposé: verifyLocation(AUTO) appelé, pas d\'e-mail de choix de méthode', ...)
test('seulement OFFLINE_VIDEO ou aucune option: NEEDS_REVIEW, alerte NO_VERIFICATION_METHOD, e-mail d\'attente', ...)
test('finalizeIfVerified: hasVoiceOfMerchant et mapsUri: VERIFIED, URL écrite dans ArtitudeArtist, e-mail de fin', ...)
test('finalizeIfVerified: hasVoiceOfMerchant vrai sans mapsUri: reste en cours, rien d\'écrit', ...)
test('finalizeIfVerified: hasVoiceOfMerchant faux: reste VERIFICATION_IN_PROGRESS', ...)
test('finalizeIfVerified: isActive jamais modifié', ...)
test('finalizeIfVerified: photo encore refusée: alerte PHOTO_REJECTED, VERIFIED quand même', ...)
test('échec de sendX/alertTeam: n\'interrompt jamais la machine à états (try/catch)', ...)
```

- [ ] **Step 2 : lancer `pnpm test` et vérifier l'échec**
- [ ] **Step 3 : implémenter**

Le verrou dure 5 minutes. Le contrôle du plafond compte les lignes dont `gmbCreatedAt` date de moins de 24 h. Seule la méthode `AUTO` est utilisable (`OFFLINE_VIDEO` et les méthodes à code sont écartées : la page de saisie du code n'existe pas, tâche 8 reportée). La demande attend ensuite `hasVoiceOfMerchant` (environ 3 h) : le contrôle est fait à la création puis par le traitement quotidien (tâche 9) via `finalizeIfVerified`. Les photos sont envoyées avec `addMedia` (3 temps) ; une photo refusée (`GmbApiError` non réessayable) est notée comme refusée et n'arrête pas la création. Chaque appel `send*` ou `alertTeam` (qui lèvent une erreur en cas d'échec) est entouré d'un `try/catch`. Le `provisionRegistration` de la tâche 6 est aujourd'hui un module vide à remplacer.

- [ ] **Step 4 : lancer `pnpm test` et vérifier le succès**
- [ ] **Step 5 : commiter (`feat(registration): provision Google location after confirmation`)**

---

### Task 8 : Étape 4, vérification par l'artiste

> **REPRISE EN VERSION MINIMALE (décision du 2026-12-09, tests réels).** Google ne propose plus `AUTO` : le parcours garde `AUTO` s'il est proposé, sinon repli SMS uniquement, sans équipe. L'artiste reçoit un e-mail avec un lien vers une petite page où Google envoie le code par SMS à son téléphone, qu'il saisit ensuite (`lib/registration/verification.ts`, routes `/api/artitude/verification/{state,start,complete}`, page `/[lang]/inscription/verification`). Un rappel unique à 3 jours est envoyé par le balayage. Pas de choix de méthode (`EMAIL`, courrier, appel non gérés), plafond global de 10 opérations par demande sans migration. Les interfaces ci-dessous sont celles du plan d'origine ; l'implémentation réelle est décrite dans `docs/gmb-auto-creation-runbook.md`.

**Files :**
- Create : `lib/registration/verification.ts`, `app/api/artitude/verification/start/route.ts`, `app/api/artitude/verification/complete/route.ts`, `app/api/artitude/verification/resend/route.ts`, `app/[lang]/inscription/verification/page.tsx`, `components/registration/VerifyListing.tsx`
- Test : `tests/registration/verification.test.ts`
- Modify : dictionnaires (`registration.verification`)

**Interfaces :**
- Consumes : `fetchVerificationOptions`, `verifyLocation`, `completeVerification`, `hasVoiceOfMerchant`, `getLocationMetadata`, `uploadPendingPhotos`.
- Produces :
  - `loadVerificationContext(token): Promise<{ state: 'CHOOSE_METHOD' | 'ENTER_CODE' | 'DONE' | 'EXPIRED' | 'INVALID' | 'PENDING_REVIEW'; options?: SafeOption[]; businessName?: string; expectedDeliveryDays?: number }>`
  - `startVerification(token, choice: { method: string; phoneNumber?: string; emailAddress?: string })`
  - `submitCode(token, pin): Promise<{ outcome: 'VERIFIED' | 'PENDING' | 'WRONG_CODE' | 'TOO_MANY_ATTEMPTS' }>`
  - `requestNewCode(token)`
  - `finalizeIfVerified(reg): Promise<boolean>` : si `hasVoiceOfMerchant` et `mapsUri` sont présents, renseigne `googleBusinessProfileUrl`, passe en `VERIFIED`, envoie la dernière vague de photos et l'e-mail de fin.

- [ ] **Step 1 : écrire les tests qui échouent**

```ts
test('jeton expiré: EXPIRED, aucun appel Google', ...)
test('méthode non proposée par Google: refusée', ...)
test('numéro non proposé par Google: refusé', ...)
test('start: VERIFICATION_IN_PROGRESS, gmbVerificationName, compteur à zéro', ...)
test('bon code: outcome VERIFIED, URL écrite dans ArtitudeArtist', ...)
test('bon code sans mapsUri: PENDING, reste en cours', ...)
test('mauvais code: WRONG_CODE, compteur +1', ...)
test('6e essai: TOO_MANY_ATTEMPTS, Google non appelé', ...)
test('requestNewCode: compteur à zéro, nouvelle vérification', ...)
test('isActive jamais modifié', ...)
test('photo encore refusée à VERIFIED: alerte PHOTO_REJECTED', ...)
```

- [ ] **Step 2 : lancer `pnpm test` et vérifier l'échec**
- [ ] **Step 3 : implémenter le service et les routes**

Les routes renvoient 404 si le drapeau est désactivé et ne renvoient jamais `gmbLocationName` ni d'autre identifiant Google au navigateur. Le code à saisir n'est jamais écrit dans les journaux.

- [ ] **Step 4 : implémenter la page**

Elle affiche selon l'état : choix de la méthode (avec numéro ou adresse tels que Google les renvoie, et délai de courrier), champ de code et bouton « Recevoir un nouveau code », résultat, message d'attente. Page en `noindex`, en français et en anglais.

- [ ] **Step 5 : lancer `pnpm test` et `pnpm exec tsc --noEmit`, et vérifier le succès**
- [ ] **Step 6 : commiter (`feat(registration): add artist-led Google verification`)**

---

### Task 9 : Traitement quotidien

**Files :**
- Create : `lib/registration/sweep.ts`, `app/api/cron/registrations/route.ts`, `vercel.json`
- Test : `tests/registration/sweep.test.ts`

**Interfaces :**
- Consumes : `provisionRegistration`, `finalizeIfVerified` (qui peut lever une erreur : toujours dans un try/catch par demande), `deleteR2Prefix`, `alertTeam`. Pas de rappel à l'artiste (la page de vérification est abandonnée, tâche 8 reportée).
- Produces :
  - `runDailySweep(now?: Date): Promise<SweepReport>` : une demande en erreur ne bloque pas les autres.
  - `GET /api/cron/registrations` : exige `Authorization: Bearer ${CRON_SECRET}`, `maxDuration = 300`, ne fait rien si le drapeau est désactivé.
  - `vercel.json` : `{ "crons": [{ "path": "/api/cron/registrations", "schedule": "0 6 * * *" }] }`

- [ ] **Step 1 : écrire les tests qui échouent**

```ts
test('sans secret: 401', ...)
test('drapeau off: aucun traitement', ...)
test('CONFIRMED échu: nouvelle tentative', ...)
test('CONFIRMED depuis plus de 7 jours en échec: NEEDS_REVIEW, alerte PERSISTENT_FAILURE une seule fois', ...)
test('file bloquée par le plafond: alerte DAILY_CAP une seule par passage', ...)
test('PENDING_CONFIRMATION depuis 30 jours: ligne et photos R2 supprimées', ...)
test('PENDING_CONFIRMATION depuis 29 jours: conservé', ...)
test('VERIFICATION_IN_PROGRESS: appelle finalizeIfVerified', ...)
test('60 jours sans VERIFIED: NEEDS_REVIEW, alerte NEVER_VERIFIED, aucune suppression Google', ...)
test('finalizeIfVerified lève une erreur sur une demande: les suivantes sont traitées', ...)
test('VERIFICATION_IN_PROGRESS avec hasVoiceOfMerchant vrai et mapsUri: VERIFIED', ...)
test('erreur sur une demande: les suivantes sont traitées', ...)
```

- [ ] **Step 2 : lancer `pnpm test` et vérifier l'échec**
- [ ] **Step 3 : implémenter**
- [ ] **Step 4 : lancer `pnpm test` et vérifier le succès**
- [ ] **Step 5 : commiter (`feat(registration): add daily sweep for retries, reminders and purge`)**

---

### Task 10 : Sortie de `NEEDS_REVIEW` et carte

**Files :**
- Create : `scripts/registration-admin.ts`, `lib/registration/admin.ts`
- Modify : `app/api/gmb/locations/route.ts`, `package.json` (script `registration:admin`)
- Test : `tests/registration/admin.test.ts`, `tests/gmb/locations-route.test.ts`

**Interfaces :**
- Consumes : `createArtistRecords`, `canTransition`, `provisionRegistration`.
- Produces :
  - `retryRegistration(publicId, options?: { linkArtistId?: number; forceNewArtist?: boolean; skipDuplicateCheck?: boolean })`
  - `closeAsVerified(publicId, mapsUrl: string)`
  - `closeAsRejected(publicId, reason: string)`
  - Commande : `pnpm registration:admin list | retry <id> [--link-artist <n> | --new-artist] [--skip-duplicate-check] | close-verified <id> <url> | reject <id> <motif>`

- [ ] **Step 1 : écrire les tests qui échouent**

```ts
test('retry: CONFIRMED, compteur à zéro, puis provision', ...)
test('retry sur VERIFIED: refusé', ...)
test('retry avec --link-artist: relie cet Artist', ...)
test('retry avec --new-artist: crée un nouvel Artist', ...)
test('retry d\'un homonyme sans --link-artist ni --new-artist: refusé', ...)
test('reject: REJECTED, Artist et ArtitudeArtist conservés', ...)
test('close-verified: VERIFIED et URL dans ArtitudeArtist', ...)
test('close-verified: URL non https refusée', ...)
test('carte: 6 ateliers de démonstration, puis les fiches VERIFIED avec coordonnées', ...)
test('carte: fiche non vérifiée ou sans coordonnées absente', ...)
test('carte: panne de base → démonstration, statut 200', ...)
test('carte: plus de 3 fiches vérifiées toutes renvoyées', ...)
test('carte: aucun appel à Google', ...)
```

- [ ] **Step 2 : lancer `pnpm test` et vérifier l'échec**
- [ ] **Step 3 : implémenter**

La lecture Google actuelle vise un domaine erroné (`mybusinessinformation.googleapis.com`) ; elle est supprimée, pas corrigée. La route de la carte renvoie toujours `locations` et `source: 'fallback'` ou `source: 'mixed'`. Elle supprime `fetchGmbLocations`. Les nouvelles fiches sont converties en `GmbLocation`, avec `id: reg-<publicId>`, `category` selon le dictionnaire et `imageUrl` égal à la photo principale.

- [ ] **Step 4 : lancer `pnpm test` et vérifier le succès**
- [ ] **Step 5 : commiter (`feat(registration): add review commands and build map from verified listings`)**

---

### Task 11 : Formulaire

**Files :**
- Create : `components/ui/TurnstileWidget.tsx`
- Modify : `components/sections/RegisterSection.tsx`, `app/[lang]/page.tsx`, `dictionaries/fr.json`, `dictionaries/en.json`
- Test : `tests/registration/form-gate.test.tsx` si la configuration de Vitest le permet sans refonte, sinon contrôle manuel à l'étape 4.

**Interfaces :**
- Consumes : `isAutoCreationEnabled` côté serveur, `POST /api/artitude/register`.
- Produces :
  - `RegisterSection` reçoit la prop `autoCreationEnabled: boolean`.
  - `<TurnstileWidget siteKey onToken onExpire lang ref />`, avec `reset()` exposé par `ref`. Script chargé par `next/script` depuis `https://challenges.cloudflare.com/turnstile/v0/api.js`, rendu explicite, sans nouvelle dépendance.

- [ ] **Step 1 : écrire le test qui échoue, si possible**

Drapeau désactivé : aucun script Turnstile, envoi vers `/api/gmb/create-location`, champs identiques à aujourd'hui. Drapeau activé : envoi vers `/api/artitude/register`.

- [ ] **Step 2 : implémenter le mode activé**

Ajouter : la question « Votre atelier reçoit-il du public ? » avec les réponses « Oui, aux horaires indiqués » (`HOURS`), « Uniquement sur rendez-vous » (`APPOINTMENT`) et « Non » (`NO`), la case des conditions (obligatoire, texte provisoire, couvrant le consentement explicite à la création automatique d'une fiche Google publique avec les données et photos, la propriété par InRealArt et la restitution sous 7 jours ouvrés à `LISTING_CONTACT_EMAIL`, passée en prop `listingContactEmail`), la case newsletter (facultative), l'envoi de `discipline`, Turnstile et les étapes de progression « Validation » puis « Envoi de l'e-mail de confirmation ». Le message final invite à consulter sa boîte mail et les spams.

Sur `TURNSTILE_FAILED` ou expiration : afficher une erreur, appeler `reset()` et garder le formulaire et les photos.

- [ ] **Step 3 : faire passer la prop depuis `app/[lang]/page.tsx`**
- [ ] **Step 4 : contrôler dans le navigateur avec `pnpm dev`**

Avec les clés de test de Cloudflare (site `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`) :
- Drapeau désactivé : le formulaire est identique à la production.
- Drapeau activé : l'envoi va jusqu'au message final.
- Largeur mobile : pas de débordement.

- [ ] **Step 5 : lancer `pnpm test` et `pnpm build`, et vérifier le succès**
- [ ] **Step 6 : commiter (`feat(register): add automatic registration form behind feature flag`)**

---

### Task 12 : Documentation et recette

**Files :**
- Modify : `README.md`, `.env.local.example`
- Create : `docs/gmb-auto-creation-runbook.md`

**Interfaces :** aucune.

- [ ] **Step 1 : mettre à jour `.env.local.example` et `README.md`**

Variables : `GMB_AUTO_CREATION_ENABLED=false`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `CRON_SECRET`, `NEXT_PUBLIC_SITE_URL`, `BREVO_SENDER_EMAIL`, `ALERT_RECIPIENT_EMAIL`, `LISTING_CONTACT_EMAIL`. Le README décrit le drapeau, les deux parcours, la commande d'administration et la procédure manuelle de restitution ou de retrait d'une fiche depuis l'interface Google (un compte Google est demandé à l'artiste pour la reprise, délai de 7 jours ouvrés).

- [ ] **Step 2 : écrire le runbook**

Il contient : la liste des contrôles avant activation (immatriculation, validation par un avocat, textes définitifs, domaine Brevo, variables sur Vercel, `pnpm gmb:preflight`), la procédure d'activation et de retour arrière, et la signification de chaque alerte avec la commande correspondante.

- [ ] **Step 3 : lancer la vérification complète**

Run : `pnpm test && pnpm exec tsc --noEmit && pnpm build`
Expected : tout passe. Le build utilise le drapeau désactivé.

- [ ] **Step 4 : demander l'accord de l'utilisateur pour la recette réelle en préversion**

Avec une fiche de test, le drapeau activé en préversion seulement : formulaire, e-mail, clic, fiche créée, photos, choix de méthode, code, `VERIFIED`, URL en base, fiche visible sur la carte, puis suppression de la fiche et des lignes de test.

- [ ] **Step 5 : commiter (`docs: document automatic GMB registration and rollout`)**
