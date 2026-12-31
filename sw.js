// Offline support: the app shell is cached; GitHub API calls always go to the network.
const VERSION = "bq-v16";
const SHELL = [
  "./", "index.html", "app.css", "app.js", "mascot.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  // Network first so updates arrive when online. If the network fails, or is so slow that
  // the app would sit on a blank screen, use the saved copy instead.
  const saved = () => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match("index.html"));
  const fresh = fetch(e.request).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(e.request, copy));
    }
    return res;
  });
  const slow = new Promise((resolve) => setTimeout(resolve, 3000)).then(saved).then((r) => r || fresh);
  e.respondWith(Promise.race([fresh.catch(saved), slow]));
});

// A notification from the private repo's sender: {title, body, url}. Always show something, because phones
// withdraw permission from an app that receives messages silently.
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch (err) { /* empty or unreadable: fall back to the plain message */ }
  e.waitUntil(self.registration.showNotification(String(m.title || "Blog Quest"), {
    body: String(m.body || "Pip has news for you."), icon: "icons/icon-192.png", badge: "icons/icon-192.png", tag: String(m.tag || "blog-quest"), data: { url: String(m.url || "./") },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  let url = new URL(e.notification.data?.url || "./", self.registration.scope);
  if (!url.href.startsWith(self.registration.scope)) url = new URL(self.registration.scope);      // only ever opens this app
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((open) => (open[0] ? open[0].focus() : self.clients.openWindow(url.href))));
});
