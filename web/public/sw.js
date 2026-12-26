// 手写 Service Worker：只缓存应用外壳与静态资源，接口和同步一律走网络。
// 更新策略（保证部署新版后用户能拿到新版，不永久卡旧版）：
// - 导航 network-first：在线永远拿最新 index.html（只缓存成功响应），断网回退缓存。
// - /assets/ 下带哈希的构建产物 cache-first（内容变哈希就变，旧文件自然淘汰）。
// - 其余同源静态文件（manifest、图标等无哈希）network-first，断网回退缓存。
// - install 时 skipWaiting、activate 时删旧缓存并 claim；页面侧还会主动
//   registration.update() 并在 controllerchange 时刷新（见 main.tsx）。
// 发新版时改 CACHE 版本号，旧缓存会在 activate 时清掉。
var CACHE = 'notes-shell-v2'
var PRECACHE = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png']

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(PRECACHE)
    }).then(function () {
      return self.skipWaiting()
    })
  )
})

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        return key === CACHE ? null : caches.delete(key)
      }))
    }).then(function () {
      return self.clients.claim()
    })
  )
})

function cachePut(event, request, response) {
  var copy = response.clone()
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.put(request, copy)
    }).catch(function () { /* 缓存写入失败不影响响应 */ })
  )
}

self.addEventListener('fetch', function (event) {
  var request = event.request
  if (request.method !== 'GET') return
  var url = new URL(request.url)
  // 接口与同步连接网络直通，不缓存（图片接口也在 /api 下）
  if (url.pathname.indexOf('/api/') === 0 || url.pathname.indexOf('/collab') === 0) return
  if (url.origin !== self.location.origin) return

  if (request.mode === 'navigate') {
    // 页面导航 network-first，断网回退缓存的 index.html（离线打开应用）
    event.respondWith(
      fetch(request).then(function (response) {
        // 只缓存成功响应，避免把服务器错误页存成离线外壳
        if (response.ok) cachePut(event, '/index.html', response)
        return response
      }).catch(function () {
        return caches.match('/index.html')
      })
    )
    return
  }

  if (url.pathname.indexOf('/assets/') === 0) {
    // 带哈希的构建产物 cache-first，首次访问后写入运行时缓存
    event.respondWith(
      caches.match(request).then(function (cached) {
        if (cached) return cached
        return fetch(request).then(function (response) {
          if (response.ok) cachePut(event, request, response)
          return response
        })
      })
    )
    return
  }

  // 其余同源静态文件 network-first：新版图标/manifest 立即生效，断网用缓存
  event.respondWith(
    fetch(request).then(function (response) {
      if (response.ok) cachePut(event, request, response)
      return response
    }).catch(function () {
      return caches.match(request)
    })
  )
})
