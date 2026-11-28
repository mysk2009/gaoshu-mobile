const CACHE_NAME = 'gaoshu-mobile-v3'
const ROOT_URL = new URL('./', self.location.href)
const INDEX_URL = new URL('index.html', ROOT_URL).href
const SEED_URL = new URL('seed-questions.json', ROOT_URL).href
const APP_SHELL_URLS = [
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
].map((path) => new URL(path, ROOT_URL).href)
const ASSET_PATTERN =
  /["']([^"']+\.(?:js|css|svg|png|webp|woff2?|ttf|otf))["']/g
const CSS_URL_PATTERN = /url\(\s*(?:["']?)([^"')]+)(?:["']?)\s*\)/g

async function cacheBuildAssets(cache) {
  const response = await fetch(INDEX_URL, { cache: 'reload' })
  if (!response.ok) throw new Error(`首页缓存失败：HTTP ${response.status}`)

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

    const assetResponse = await fetch(url, { cache: 'reload' })
    if (!assetResponse.ok) {
      throw new Error(`静态资源缓存失败：${url}（HTTP ${assetResponse.status}）`)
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
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME)
      await Promise.all([
        cacheBuildAssets(cache),
        cache.add(new Request(SEED_URL, { cache: 'reload' })),
        ...APP_SHELL_URLS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })),
        ),
      ])
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys()
      await Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name)),
      )
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const requestUrl = new URL(request.url)
  if (requestUrl.origin !== self.location.origin) return

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (response.ok) {
            const cache = await caches.open(CACHE_NAME)
            await cache.put(INDEX_URL, response.clone())
          }
          return response
        })
        .catch(async () => {
          const cachedIndex = await caches.match(INDEX_URL)
          return cachedIndex || Response.error()
        }),
    )
    return
  }

  event.respondWith(
    (async () => {
      const cached = await caches.match(request)
      if (cached) return cached

      const response = await fetch(request)
      if (response.ok) {
        const cache = await caches.open(CACHE_NAME)
        await cache.put(request, response.clone())
      }
      return response
    })(),
  )
})
