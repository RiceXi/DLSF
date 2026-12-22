const CACHE_NAME = "dlsf-static-v3"
const ASSETS = [
    "/",
    "/manifest.json",
    "/lib/mdui.global.js",
    "/lib/mdui.css",
    "/lib/axios.min.js",
    "/lib/particles.min.js",
    "/lib/pinyin-pro.min.js",
    "/css/main.css",
    "/css/material-icons.css",
    "/js/display.js",
    "/js/api.js",
    "/js/logs.js",
    "/js/main.js",
    "/js/query.js",
    "/js/arrange.js",
    "/js/misc.js",
    "/js/darkside.js",
    "/font/YUYUKO.otf",
    "/font/UbuntuMono-Regular.ttf",
    "/font/material-icons.ttf",
    "/font/material-icons-outlined.otf",
    "/font/material-icons-round.otf",
    "/font/material-icons-sharp.otf",
    "/font/material-icons-two-tone.otf",
    "/icon_192.png",
    "/icon_512.png"
]

self.addEventListener("install", event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(ASSETS))
            .then(() => self.skipWaiting())
    )
})

self.addEventListener("activate", event => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
            .then(() => self.clients.claim())
    )
})

self.addEventListener("fetch", event => {
    if (event.request.method !== "GET") return

    const url = new URL(event.request.url)
    if (url.origin !== self.location.origin) return
    if (url.pathname.startsWith("/api/") || url.pathname === "/healthz") return

    event.respondWith(
        fetch(event.request)
            .then(response => {
                if (response.ok) {
                    const copy = response.clone()
                    caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy))
                }
                return response
            })
            .catch(async () => {
                const cached = await caches.match(event.request)
                if (cached) return cached
                if (event.request.mode === "navigate") {
                    return (await caches.match("/")) || Response.error()
                }
                return Response.error()
            })
    )
})
