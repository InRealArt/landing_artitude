/**
 * Échec du renouvellement du jeton OAuth Google (invalid_grant, client révoqué, serveur de jetons indisponible).
 * Un refus 4xx est définitif tant que la configuration n'est pas corrigée ; 429 et 5xx sont passagers.
 */
export class TokenRefreshError extends Error {
  status: number
  retryable: boolean

  constructor(status: number, detail = '') {
    super(`GMB token refresh failed: ${detail}`)
    this.name = 'TokenRefreshError'
    this.status = status
    this.retryable = status === 429 || status >= 500
  }
}
