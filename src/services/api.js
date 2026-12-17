import { getToken, notifyUnauthorized } from './session'

const API_URL = (import.meta?.env?.VITE_API_URL || '/api').replace(/\/$/, '')

const MAX_MESSAGE_LENGTH = 180
const MAX_VALIDATION_FIELDS = 20
const TECHNICAL_PATTERN =
  /(sqlstate|illuminate|stack\s*trace|exception|\.php\b|vendor\/|laravel|fatal\s*error|warning:|traceback|internal\s*server\s*error|syntax\s*error|#\d+\s+\/|method\s+is\s+not\s+supported|supported\s+methods|upload_max_filesize|post_max_size|php\.ini|ini_get|UPLOAD_ERR)/i
const HTML_PATTERN = /<[^>]*>|&[a-z]+;|&#\d+;|<!doctype|<\?xml/i

export class ApiError extends Error {
  constructor({ status = null, publicMessage = 'No se pudo completar la solicitud.', validationErrors = null, tokenSent = false } = {}) {
    super(publicMessage)
    this.name = 'ApiError'
    this.status = status ?? null
    this.validationErrors = validationErrors
    this.tokenSent = Boolean(tokenSent)
  }
}

const parseBody = (text) => {
  if (typeof text !== 'string') return null
  const value = text.replace(/^\uFEFF/, '').trim()
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

const normalizeMessage = (value) => {
  if (typeof value !== 'string') return ''
  if (/[\r\n]/.test(value)) return ''
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, ' ').trim()
  if (!cleaned || cleaned.length > MAX_MESSAGE_LENGTH) return ''
  if (HTML_PATTERN.test(cleaned) || TECHNICAL_PATTERN.test(cleaned)) return ''
  return cleaned
}

const safeKnownMessage = (payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  return normalizeMessage(payload.message ?? payload.error) || null
}

const extractValidationErrors = (payload) => {
  const errors = payload && typeof payload === 'object' ? payload.errors : null
  if (!errors || typeof errors !== 'object' || Array.isArray(errors)) return null

  const out = {}
  for (const [field, messages] of Object.entries(errors)) {
    if (Object.keys(out).length >= MAX_VALIDATION_FIELDS) break

    const key = String(field).replace(/[^A-Za-z0-9_.[\]-]/g, '')
    if (!key || Object.prototype.hasOwnProperty.call(out, key)) continue

    const list = Array.isArray(messages) ? messages : [messages]
    const joined = list.map(normalizeMessage).filter(Boolean).join(' ')
    if (!joined || joined.length > MAX_MESSAGE_LENGTH) continue

    out[key] = joined
  }

  return Object.keys(out).length ? out : null
}

const messageFor = ({ status, payload, authToken, fromUpload }) => {
  switch (status) {
    case 401:
      return authToken
        ? 'Tu sesión ha caducado. Vuelve a iniciar sesión.'
        : 'No se pudo completar la solicitud (código 401).'
    case 403:
      return 'No tienes permisos para realizar esta acción.'
    case 404:
      return 'No se encontró el recurso solicitado.'
    case 422:
      return safeKnownMessage(payload) || 'Revisa los datos introducidos.'
    default:
      if (!status) return 'No se pudo conectar con el servidor.'
      if (status >= 500) return 'No se pudo completar la operación. Inténtalo de nuevo más tarde.'
      if (status >= 400) {
        return safeKnownMessage(payload) || `No se pudo completar la solicitud (código ${status}).`
      }
      if (fromUpload) return 'La respuesta del servidor no es JSON válido.'
      return `HTTP ${status}`
  }
}

const buildApiError = ({ status, text, authToken = null, fromUpload = false, notify = true }) => {
  const payload = parseBody(text)
  const safeStatus = status || null

  if (safeStatus === 401 && authToken && notify) notifyUnauthorized(authToken)

  return new ApiError({
    status: safeStatus,
    publicMessage: messageFor({ status: safeStatus, payload, authToken, fromUpload }),
    validationErrors: safeStatus === 422 ? extractValidationErrors(payload) : null,
    tokenSent: Boolean(authToken),
  })
}

export const apiFetch = async (endpoint, options = {}) => {
  const authToken = options.auth === false ? null : getToken()
  let response = null
  let text = ''

  try {
    response = await fetch(`${API_URL}${endpoint}`, {
      method: options.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...options.headers
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    })
    text = await response.text()
  } catch {
    throw new ApiError({
      status: response?.status ?? null,
      publicMessage: 'No se pudo conectar con el servidor.'
    })
  }

  if (!response.ok) {
    throw buildApiError({ status: response.status, text, authToken, notify: options.notify !== false })
  }

  return parseBody(text)
}

/**
 * Un solo ejercicio puede venir plano (`{ id, name, ... }`) o envuelto (`{ data: { id, ... } }`, `exercise`, JSON:API).
 */
export function unwrapExerciseResponse(body) {
  if (body == null || typeof body !== 'object') return null
  if (body.id != null) return body
  const d = body.data
  if (d != null && typeof d === 'object' && d.id != null) {
    if (d.attributes != null && typeof d.attributes === 'object') {
      return { id: d.id, ...d.attributes, categories: d.categories }
    }
    return d
  }
  const ex = body.exercise
  if (ex != null && typeof ex === 'object' && ex.id != null) return ex
  return null
}

/**
 * GET /workouts/:id (o /display) puede devolver el recurso plano o envuelto en `data` / `workout` (Laravel).
 * No confundir con el índice paginado `{ data: [], meta }`.
 */
export function unwrapWorkoutResponse(body) {
  if (body == null || typeof body !== 'object') return null
  const inner = body.data
  if (Array.isArray(inner) && body.meta != null) return null
  if (body.id != null) return body
  if (inner != null && typeof inner === 'object' && !Array.isArray(inner)) {
    if (inner.attributes != null && typeof inner.attributes === 'object') {
      return { id: inner.id, ...inner.attributes, blocks: inner.blocks }
    }
    if (inner.id != null || inner.name !== undefined || Array.isArray(inner.blocks)) return inner
  }
  const w = body.workout
  if (w != null && typeof w === 'object' && w.id != null) return w
  return null
}

/**
 * Multipart upload with progress (XMLHttpRequest). Do not set Content-Type; the browser sets the boundary.
 * @param {{ endpoint: string, method?: string, formData: FormData, onProgress?: (pct: number) => void, auth?: boolean }} opts
 */
export const apiUploadForm = ({ endpoint, method = 'POST', formData, onProgress, auth }) => {
  const authToken = auth === false ? null : getToken()
  const url = `${API_URL}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(method, url, true)
    xhr.responseType = 'text'
    xhr.setRequestHeader('Accept', 'application/json')
    if (authToken) xhr.setRequestHeader('Authorization', `Bearer ${authToken}`)

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && typeof onProgress === 'function') {
        const pct = Math.min(100, Math.round((e.loaded / e.total) * 100))
        onProgress(pct)
      }
    }

    xhr.onload = () => {
      const text = xhr.responseText ?? ''
      const ok = xhr.status >= 200 && xhr.status < 300

      if (!ok) {
        reject(buildApiError({ status: xhr.status, text, authToken, fromUpload: true }))
        return
      }

      const data = parseBody(text)
      if (data === null) {
        resolve(null)
        return
      }
      if (typeof data === 'string') {
        reject(new ApiError({
          status: xhr.status,
          publicMessage: 'La respuesta del servidor no es JSON válido.',
          tokenSent: Boolean(authToken),
        }))
        return
      }

      resolve(data)
    }

    xhr.onerror = () => reject(new ApiError({
      status: null,
      publicMessage: 'Error de red al subir el archivo.'
    }))
    xhr.send(formData)
  })
}