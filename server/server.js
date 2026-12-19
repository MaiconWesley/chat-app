#!/usr/bin/env node
"use strict";
/*
 * Servidor local do Chat Web + Terminal.
 *
 * Roda no SEU computador e serve duas coisas na mesma porta:
 *   1. A interface web (PWA) — arquivos estáticos.
 *   2. O WebSocket /ws — salas de chat em memória.
 *
 * Nada é salvo em disco ou banco de dados: as salas vivem apenas enquanto
 * o servidor estiver rodando e as pessoas estiverem conectadas.
 * Quem acessa pela VPN entra pelo IP da interface VPN desta máquina.
 *
 * Uso:  node server/server.js            (porta padrão 8787)
 *       PORT=9000 node server/server.js
 */

const fs = require("fs");
const http = require("http");
const https = require("https");
const os = require("os");
const path = require("path");
const { WebSocketServer } = require("ws");

const PORTA = Number(process.env.PORT || 8787);
const RAIZ = path.join(__dirname, "..");

// HTTPS opcional (necessário para PWA/notificações fora do localhost):
// defina CHAT_HTTPS_KEY e CHAT_HTTPS_CERT com os caminhos do .pem/.key
// (por exemplo, gerados com mkcert — ver README).
const chaveHttps = process.env.CHAT_HTTPS_KEY;
const certHttps = process.env.CHAT_HTTPS_CERT;
const usarHttps = Boolean(chaveHttps && certHttps && fs.existsSync(chaveHttps) && fs.existsSync(certHttps));

/* ---------------- Arquivos estáticos (lista fechada) ---------------- */
const ARQUIVOS = {
  "/": "index.html",
  "/index.html": "index.html",
  "/style.css": "style.css",
  "/app.js": "app.js",
  "/sw.js": "sw.js",
  "/manifest.webmanifest": "manifest.webmanifest",
  "/icons/icon-192.png": path.join("icons", "icon-192.png"),
  "/icons/icon-512.png": path.join("icons", "icon-512.png"),
  "/icons/apple-touch-icon.png": path.join("icons", "apple-touch-icon.png"),
  "/favicon.ico": path.join("icons", "icon-192.png")
};

const TIPOS = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json; charset=utf-8"
};

function servirEstatico(req, res) {
  let caminho;
  try {
    caminho = new URL(req.url, "http://localhost").pathname;
  } catch {
    res.writeHead(400).end("Requisição inválida");
    return;
  }

  if (caminho === "/health") {
    let online = 0;
    for (const sala of salas.values()) online += sala.size;
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true, salas: salas.size, online }));
    return;
  }

  const arquivo = ARQUIVOS[caminho];
  if (!arquivo || req.method !== "GET") {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Não encontrado");
    return;
  }

  fs.readFile(path.join(RAIZ, arquivo), (erro, conteudo) => {
    if (erro) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Não encontrado");
      return;
    }
    const semCache = ["/", "/index.html", "/sw.js", "/manifest.webmanifest"].includes(caminho);
    res.writeHead(200, {
      "Content-Type": TIPOS[path.extname(arquivo)] || "application/octet-stream",
      "Cache-Control": semCache ? "no-cache" : "public, max-age=3600",
      "Service-Worker-Allowed": "/"
    });
    res.end(conteudo);
  });
}

/* ---------------- Salas (só em memória) ---------------- */
// sala -> Map(idCliente -> { id, nome, ws, vistoEm })
const salas = new Map();

function normalizarSala(valor) {
  const s = String(valor || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s || "geral";
}

function nomeValido(valor) {
  const n = String(valor || "").trim().slice(0, 30);
  return n || "Anônimo";
}

function enviar(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
}

function transmitir(sala, payload, excetoId) {
  const membros = salas.get(sala);
  if (!membros) return;
  for (const [id, membro] of membros) {
    if (id !== excetoId) enviar(membro.ws, payload);
  }
}

function transmitirLista(sala) {
  const membros = salas.get(sala);
  if (!membros) return;
  const lista = [...membros.values()].map((m) => m.nome);
  transmitir(sala, { tipo: "lista", usuarios: lista, total: lista.length });
}

function removerMembro(sala, id, wsEsperado) {
  const membros = salas.get(sala);
  if (!membros) return;
  const membro = membros.get(id);
  if (!membro) return;
  if (wsEsperado && membro.ws !== wsEsperado) return; // já reconectou com outro socket
  membros.delete(id);
  if (membros.size === 0) salas.delete(sala);
  transmitir(sala, { tipo: "sistema", texto: `${membro.nome} saiu da sala` });
  transmitirLista(sala);
}

function processarMensagem(ws, membro, dados) {
  const sala = membro.sala;

  if (dados.tipo === "chat") {
    const texto = String(dados.texto || "").trim().slice(0, 500);
    if (!texto) return;
    transmitir(sala, {
      tipo: "chat",
      idCliente: membro.id,
      nome: membro.nome,
      texto,
      ts: Date.now()
    });
    return;
  }

  if (dados.tipo === "digitando") {
    transmitir(sala, { tipo: "digitando", idCliente: membro.id, nome: membro.nome }, membro.id);
    return;
  }

  if (dados.tipo === "sair") {
    removerMembro(sala, membro.id, ws);
    return;
  }
}

/* ---------------- Servidor ---------------- */
const manipulador = servirEstatico;
const servidorHttp = usarHttps
  ? https.createServer({ key: fs.readFileSync(chaveHttps), cert: fs.readFileSync(certHttps) }, manipulador)
  : http.createServer(manipulador);

const wss = new WebSocketServer({ server: servidorHttp, path: "/ws" });

wss.on("connection", (ws) => {
  let membro = null; // definido na primeira mensagem (entrar/presenca)

  ws.on("message", (bruto) => {
    let dados;
    try { dados = JSON.parse(bruto.toString()); } catch { return; }

    if (dados.tipo === "entrar" || dados.tipo === "presenca") {
      const id = String(dados.idCliente || "").slice(0, 64);
      if (!id) return;
      const sala = normalizarSala(dados.sala || (membro && membro.sala) || "geral");
      const nome = nomeValido(dados.nome);

      if (!salas.has(sala)) salas.set(sala, new Map());
      const membros = salas.get(sala);
      const jaExistia = membros.has(id);
      const anterior = membros.get(id);

      if (anterior && anterior.ws !== ws) {
        try { anterior.ws.terminate(); } catch { /* socket antigo já caiu */ }
      }

      membro = { id, nome, sala, ws, vistoEm: Date.now() };
      membros.set(id, membro);
      ws._membro = membro;

      if (!jaExistia && dados.tipo === "entrar") {
        transmitir(sala, { tipo: "sistema", texto: `${nome} entrou na sala` }, id);
      }
      transmitirLista(sala);
      return;
    }

    if (!membro) return; // exige "entrar" antes de falar
    membro.vistoEm = Date.now();
    processarMensagem(ws, membro, dados);
  });

  ws.on("close", () => {
    if (membro) removerMembro(membro.sala, membro.id, ws);
  });
  ws.on("error", () => {
    if (membro) removerMembro(membro.sala, membro.id, ws);
  });
});

// Limpeza de conexões fantasmas (ex.: VPN caiu sem fechar o socket).
setInterval(() => {
  const agora = Date.now();
  for (const [sala, membros] of [...salas.entries()]) {
    for (const [id, membro] of [...membros.entries()]) {
      if (agora - membro.vistoEm > 30000) {
        try { membro.ws.terminate(); } catch { /* ignora */ }
        removerMembro(sala, id);
      }
    }
  }
}, 5000).unref();

function ipsLocais() {
  const ips = [];
  for (const lista of Object.values(os.networkInterfaces())) {
    for (const item of lista || []) {
      if (item.family === "IPv4" && !item.internal) ips.push(item.address);
    }
  }
  return ips;
}

servidorHttp.listen(PORTA, "0.0.0.0", () => {
  const esquema = usarHttps ? "https" : "http";
  console.log("💬 Chat Web + Terminal — servidor local no ar");
  console.log(`   Web:      ${esquema}://127.0.0.1:${PORTA}`);
  for (const ip of ipsLocais()) {
    console.log(`   Web:      ${esquema}://${ip}:${PORTA}   (rede/VPN)`);
  }
  console.log("   Terminal (outra ponta, pela VPN):");
  console.log(`     node cli/chat.js --servidor ws://<IP-DA-VPN>:${PORTA}/ws --nome SEU_NOME --sala geral`);
  console.log("   Ctrl+C encerra o servidor. Mensagens não são salvas.");
  if (!usarHttps) {
    console.log("   Obs.: PWA/notificação no celular exigem HTTPS (ou localhost). Ver README (mkcert/Tailscale).");
  }
});

for (const sinal of ["SIGINT", "SIGTERM"]) {
  process.on(sinal, () => {
    console.log("\nEncerrando servidor…");
    wss.close();
    servidorHttp.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
