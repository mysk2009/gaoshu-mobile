const CACHE_NAME = 'gaoshu-mobile-v9'
const CACHE_PREFIX = 'gaoshu-mobile-'
const SKIP_WAITING_MESSAGE = 'SKIP_WAITING'
const ROOT_URL = new URL('./', self.location.href)
const INDEX_URL = new URL('index.html', ROOT_URL).href
const SEED_URL = new URL('seed-questions.json', ROOT_URL).href
const SEED_VERSION_URL = new URL('seed-version.json', ROOT_URL).href
const APP_SHELL_URLS = [
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
].map((path) => new URL(path, ROOT_URL).href)
const APP_SHELL_URL_SET = new Set(APP_SHELL_URLS)
const ASSET_PATTERN =
  /["']([^"']+\.(?:js|css|svg|png|webp|woff2?|ttf|otf))["']/g
const CSS_URL_PATTERN = /url\(\s*(?:["']?)([^"')]+)(?:["']?)\s*\)/g
const INSTALL_CACHE_BUDGET_MS = 1800

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function settleWithin(promise, timeoutMs) {
  return Promise.race([
    Promise.resolve(promise).catch(() => undefined),
    delay(timeoutMs),
  ])
}

async function cacheOne(cache, url) {
  try {
    const response = await fetch(new Request(url, { cache: 'reload' }))
    if (response.ok) await cache.put(url, response)
  } catch (error) {
    // Optional install assets must never keep the worker stuck installing.
    console.warn('Service Worker cache skipped', url, error)
  }
}

async function cacheBuildAssets(cache) {
  const response = await fetch(INDEX_URL, { cache: 'reload' })
  if (!response.ok) {
    console.warn('Service Worker index cache skipped', response.status)
    return
  }

  const html = await response.clone().text()
  await cache.put(INDEX_URL, response)

  const assetUrls = []
  const seen = new Set()
  let match

  while ((match = ASSET_PATTERN.exec(html)) !== null) {
    const url = new URL(match[1], ROOT_URL)
    if (url.origin === self.location.origin) assetUrls.push(url.href)
  }

  while (assetUrls.length > 0) {
    const url = assetUrls.shift()
    if (seen.has(url)) continue
    seen.add(url)

    try {
      const assetResponse = await fetch(url, { cache: 'reload' })
      if (!assetResponse.ok) {
        console.warn('Service Worker asset cache skipped', url, assetResponse.status)
        continue
      }

      if (new URL(url).pathname.endsWith('.css')) {
        const css = await assetResponse.clone().text()
        let cssMatch

        while ((cssMatch = CSS_URL_PATTERN.exec(css)) !== null) {
          if (cssMatch[1].startsWith('data:')) continue
          const nestedUrl = new URL(cssMatch[1], url)
          if (nestedUrl.origin === self.location.origin) {
            assetUrls.push(nestedUrl.href)
          }
        }
      }
      await cache.put(url, assetResponse)
    } catch (error) {
      console.warn('Service Worker asset cache skipped', url, error)
    }
  }
}

async function prepareInstallCache() {
  try {
    const cache = await caches.open(CACHE_NAME)
    await Promise.allSettled([
      cacheBuildAssets(cache),
      ...APP_SHELL_URLS.map((url) => cacheOne(cache, url)),
    ])
  } catch (error) {
    console.warn('Service Worker precache skipped', error)
  }
}

async function networkFirst(
  request,
  cacheKey = request,
  {
    fallbackOnErrorStatus = false,
    fallbackOnNetworkError = true,
    cacheSuccessful = true,
  } = {},
) {
  try {
    const networkRequest = new Request(request, { cache: 'no-store' })
    const response = await fetch(networkRequest)

    if (response.ok && cacheSuccessful) {
      const cache = await caches.open(CACHE_NAME)
      await cache.put(cacheKey, response.clone())
    } else if (fallbackOnErrorStatus) {
      const cached = await caches.match(cacheKey)
      if (cached) return cached
    }

    return response
  } catch {
    if (!fallbackOnNetworkError) return Response.error()
    const cached = await caches.match(cacheKey)
    return cached || Response.error()
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request)
  if (cached) return cached

  const response = await fetch(request)
  if (response.ok) {
    const cache = await caches.open(CACHE_NAME)
    await cache.put(request, response.clone())
  }
  return response
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await Promise.allSettled([
        self.skipWaiting(),
        settleWithin(prepareInstallCache(), INSTALL_CACHE_BUDGET_MS),
      ])
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cleanup = (async () => {
        try {
          const cacheNames = await caches.keys()
          await Promise.allSettled(
            cacheNames
              .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
              .map((name) => caches.delete(name)),
          )
        } catch (error) {
          console.warn('Service Worker old cache cleanup skipped', error)
        }
      })()
      await Promise.allSettled([
        self.clients.claim(),
        cleanup,
      ])
    })(),
  )
})

self.addEventListener('message', (event) => {
  if (event.data?.type === SKIP_WAITING_MESSAGE) {
    event.waitUntil(self.skipWaiting())
  }
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const requestUrl = new URL(request.url)
  if (requestUrl.origin !== self.location.origin) return

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, INDEX_URL, {
      fallbackOnErrorStatus: false,
      fallbackOnNetworkError: false,
    }))
    return
  }

  if (requestUrl.href === SEED_VERSION_URL) {
    event.respondWith(networkFirst(request, request, {
      fallbackOnErrorStatus: false,
      fallbackOnNetworkError: false,
      cacheSuccessful: false,
    }))
    return
  }

  if (requestUrl.href === SEED_URL) {
    event.respondWith(networkFirst(request))
    return
  }

  const isJavaScript =
    request.destination === 'script' || requestUrl.pathname.endsWith('.js')
  const isCss =
    request.destination === 'style' || requestUrl.pathname.endsWith('.css')
  if (isJavaScript || isCss) {
    event.respondWith(networkFirst(request))
    return
  }

  const isCacheFirst =
    APP_SHELL_URL_SET.has(requestUrl.href) ||
    ['font', 'image'].includes(request.destination)
  if (isCacheFirst) {
    event.respondWith(cacheFirst(request))
    return
  }

  event.respondWith(networkFirst(request))
})
