const TOKEN_KEY = 'token'
const listeners = new Set()

export const getToken = () => localStorage.getItem(TOKEN_KEY)

export const setToken = (token) => {
  localStorage.setItem(TOKEN_KEY, token)
}

export const clearToken = () => {
  localStorage.removeItem(TOKEN_KEY)
}

/**
 * Notifica una sesión caducada una sola vez por token.
 * Si el token cambió mientras tanto, no se borra ni se notifica.
 */
export const notifyUnauthorized = (token) => {
  if (!token || getToken() !== token) return

  clearToken()

  for (const listener of listeners) {
    try {
      listener()
    } catch (error) {
      console.error('[session] unauthorized listener', error)
    }
  }
}

export const onUnauthorized = (listener) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
