// Service worker leggero: cache dell'app shell per apertura rapida/offline.
// I dati dei gruppi NON stanno qui: arrivano da Supabase (o dal localStorage
// in modalità locale). Le chiamate a Supabase non vengono mai messe in cache.
const CACHE = "conti-in-comune-v13";
const SHELL = ["./", "index.html", "app.js", "config.js", "manifest.webmanifest",
               "logo.svg", "push-config.js"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  // Solo file del nostro sito: Supabase e tutto il resto vanno in rete.
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  event.respondWith(
    fetch(event.request)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(event.request, copy));
        return res;
      })
      .catch(() => caches.match(event.request).then(hit => hit || caches.match("index.html")))
  );
});

/* Notifiche push: la Edge Function cic-push manda titolo/testo/link.
   Toccando la notifica si apre l'app sul gruppo (?code=...). */
self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) {
    data = { title: "Conti in Comune", body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "Conti in Comune";
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || "Nuova attività in un gruppo",
    icon: "logo.svg",
    badge: "logo.svg",
    tag: data.tag || "conti-in-comune",
    data: { url: data.url || "./" }
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "./", self.location.href).href;
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
      for (const client of list) {
        if (new URL(client.url).origin === self.location.origin && "focus" in client) {
          if ("navigate" in client) client.navigate(target).catch(() => {});
          return client.focus();
        }
      }
      return clients.openWindow(target);
    })
  );
});
