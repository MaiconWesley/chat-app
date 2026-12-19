/* Service worker do Chat Web + Terminal.
 * Cacheia SOMENTE os arquivos da interface (HTML/CSS/JS/ícones).
 * Mensagens nunca passam pelo cache: elas vivem apenas na conexão MQTT
 * da sessão aberta e são descartadas ao fechar.
 */
var CACHE = "chat-web-terminal-v1";
var ARQUIVOS = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png"
];

self.addEventListener("install", function (evento) {
  evento.waitUntil(
    caches.open(CACHE)
      .then(function (cache) { return cache.addAll(ARQUIVOS); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (evento) {
  evento.waitUntil(
    caches.keys()
      .then(function (nomes) {
        return Promise.all(nomes.map(function (nome) {
          if (nome !== CACHE) return caches.delete(nome);
        }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (evento) {
  var requisicao = evento.request;
  if (requisicao.method !== "GET") return;

  var url = new URL(requisicao.url);
  if (url.origin !== self.location.origin) return; // CDN do MQTT etc.: rede direta

  evento.respondWith(
    caches.match(requisicao, { ignoreSearch: true }).then(function (emCache) {
      if (emCache) return emCache;
      return fetch(requisicao).then(function (resposta) {
        if (resposta.ok) {
          var copia = resposta.clone();
          caches.open(CACHE).then(function (cache) { cache.put(requisicao, copia); });
        }
        return resposta;
      }).catch(function () {
        if (requisicao.mode === "navigate") return caches.match("./index.html");
        return Response.error();
      });
    })
  );
});

/* Toque na notificação: foca a janela do chat ou abre uma nova. */
self.addEventListener("notificationclick", function (evento) {
  evento.notification.close();
  var url = (evento.notification.data && evento.notification.data.url) || "./";
  evento.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (janelas) {
      for (var i = 0; i < janelas.length; i++) {
        if (janelas[i].url.indexOf(url) !== -1 && "focus" in janelas[i]) return janelas[i].focus();
      }
      if (janelas.length) return janelas[0].focus();
      return clients.openWindow(url);
    })
  );
});
