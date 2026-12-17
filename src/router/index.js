import { createRouter, createWebHistory } from 'vue-router'

import MainLayout from '../layouts/MainLayout.vue'
import { apiFetch } from '../services/api'
import { clearToken, getToken, onUnauthorized } from '../services/session'

const routes = [
  {
    path: '/',
    name: 'login',
    meta: { public: true },
    component: () => import('../views/LoginView.vue')
  },
  // TV / kiosk mode (no layout)
  {
    path: '/display/:id',
    name: 'display',
    meta: { public: true },
    component: () => import('../views/DisplayView.vue')
  },
  {
    path: '/',
    component: MainLayout,
    meta: { requiresAuth: true },
    children: [
      {
        path: 'workouts',
        name: 'workouts',
        component: () => import('../views/WorkoutsView.vue')
      },
      {
        path: 'exercises',
        name: 'exercises',
        component: () => import('../views/ExercisesView.vue')
      },
      {
        path: 'categories',
        name: 'categories',
        component: () => import('../views/CategoriesView.vue')
      },
      {
        path: 'workouts/:id/edit',
        name: 'workouts.edit',
        component: () => import('../views/EditWorkoutView.vue')
      },
      {
        path: 'exercises/create',
        name: 'exercises.create',
        component: () => import('../views/ExerciseFormView.vue')
      },
      {
        path: 'exercises/:id/edit',
        name: 'exercises.edit',
        component: () => import('../views/ExerciseFormView.vue')
      },
      {
        path: 'workouts/create',
        name: 'workouts.create',
        component: () => import('../views/EditWorkoutView.vue')
      }
    ]
  }
]

const router = createRouter({
  history: createWebHistory(),
  routes
})

let validatedToken = null
let validationInFlight = null
let unauthorizedRedirectToken = null

const validateToken = async (token) => {
  if (validationInFlight?.token === token) return validationInFlight.promise

  const promise = (async () => {
    try {
      const data = await apiFetch('/categories', { notify: false })

      if (getToken() !== token) return { status: 'stale' }
      if (!Array.isArray(data)) return { status: 'unexpected' }

      validatedToken = token
      return { status: 'valid' }
    } catch (error) {
      if (getToken() !== token) return { status: 'stale' }

      if (error?.status === 401) {
        clearToken()
        validatedToken = null
        return { status: 'unauthorized' }
      }

      return { status: 'transient' }
    } finally {
      if (validationInFlight?.promise === promise) {
        validationInFlight = null
      }
    }
  })()

  validationInFlight = { token, promise }
  return promise
}

const validateNavigationToken = async (to, initialToken) => {
  let token = initialToken

  for (let attempt = 0; token && attempt < 3; attempt += 1) {
    const result = await validateToken(token)

    if (result.status === 'unauthorized') {
      if (unauthorizedRedirectToken === token) return false
      unauthorizedRedirectToken = token
      return { name: 'login', query: { redirect: to.fullPath } }
    }

    if (result.status !== 'stale') return

    const current = getToken()
    if (!current) {
      validatedToken = null
      unauthorizedRedirectToken = null
      return { name: 'login', query: { redirect: to.fullPath } }
    }

    token = current
  }

  return token ? false : undefined
}

router.beforeEach(async (to) => {
  const isPublic = to.matched.some((r) => r.meta?.public)
  const requiresAuth = to.matched.some((r) => r.meta?.requiresAuth)
  const token = getToken()
  const isAuthed = Boolean(token)

  if (unauthorizedRedirectToken && unauthorizedRedirectToken !== token) unauthorizedRedirectToken = null

  if (requiresAuth && !isAuthed) {
    validatedToken = null
    unauthorizedRedirectToken = null
    return { name: 'login', query: { redirect: to.fullPath } }
  }

  if (to.name === 'login' && isAuthed) {
    return { name: 'workouts' }
  }

  if (!isPublic && !requiresAuth) {
    // Safety net: if a future route forgets meta, require auth by default.
    if (!isAuthed) {
      validatedToken = null
      unauthorizedRedirectToken = null
      return { name: 'login', query: { redirect: to.fullPath } }
    }
  }

  if (!isAuthed || !requiresAuth || validatedToken === token) return

  const outcome = await validateNavigationToken(to, token)
  if (outcome !== undefined) return outcome
})

onUnauthorized(() => {
  validatedToken = null
  validationInFlight = null
  unauthorizedRedirectToken = null

  const current = router.currentRoute.value
  if (current.name === 'login') return

  router.replace({ name: 'login', query: { redirect: current.fullPath } })
})

export default router