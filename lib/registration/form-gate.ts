// Logique pure du formulaire d'inscription (choix de l'endpoint selon le drapeau, messages d'erreur),
// extraite de RegisterSection pour être testable sous Vitest (environnement node, sans jsdom).

export const LEGACY_REGISTER_ENDPOINT = '/api/gmb/create-location'
export const AUTO_REGISTER_ENDPOINT = '/api/artitude/register'

/** Drapeau serveur GMB_AUTO_CREATION_ENABLED (passé en prop) : choisit l'endpoint d'envoi. */
export function registerEndpoint(autoCreationEnabled: boolean): string {
  return autoCreationEnabled ? AUTO_REGISTER_ENDPOINT : LEGACY_REGISTER_ENDPOINT
}

/** Le script Turnstile n'est chargé que si le nouveau flux est actif ET qu'une clé de site est configurée. */
export function shouldLoadTurnstile(autoCreationEnabled: boolean, siteKey: string | undefined): boolean {
  return autoCreationEnabled && Boolean(siteKey)
}

export type RegisterErrorMessages = { generic: string; turnstile: string; emailFailed: string }

/** Traduit une réponse d'erreur de POST /api/artitude/register en message affichable. */
export function mapRegisterError(status: number, body: unknown, msgs: RegisterErrorMessages): string {
  const error = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined
  if (status === 403 && error === 'TURNSTILE_FAILED') return msgs.turnstile
  if (status === 502 && error === 'EMAIL_FAILED') return msgs.emailFailed
  if (status === 400 && typeof error === 'string' && error) return error
  return msgs.generic
}
