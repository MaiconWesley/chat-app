#!/usr/bin/env node
"use strict";
/*
 * Chat Web + Terminal — cliente de terminal.
 *
 * Conecta no servidor que roda no PC do anfitrião (server/server.js),
 * por WebSocket — ideal para acesso pela VPN. Entra na mesma sala do
 * app web. Nada é salvo: o servidor guarda as salas só em memória.
 *
 * Uso:
 *   node cli/chat.js --servidor ws://10.8.0.2:8787/ws --nome Maria --sala geral
 *   node cli/chat.js --host 10.8.0.2 --nome Maria
 *   node cli/chat.js                        (pergunta no terminal; padrão 127.0.0.1)
 *
 * Comandos no chat: /ajuda  /online  /limpar  /sair
 */

const readline = require("readline");
const WebSocket = require("ws");

const ANSI = { reset: "\x1b[0m", cyan: "\x1b[36m", green: "\x1b[32m", gray: "\x1b[90m", bold: "\x1b[1m", red: "\x1b[31m" };

function normalizarSala(valor) {
  const s = String(valor || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s || "geral";
}

function analisarArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--nome" || a === "-n") args.nome = argv[++i];
    else if (a === "--sala" || a === "-s") args.sala = argv[++i];
    else if (a === "--servidor") args.servidor = argv[++i];
    else if (a === "--host") args.host = argv[++i];
    else if (a === "--porta") args.porta = argv[++i];
    else if (a.startsWith("--nome=")) args.nome = a.slice("--nome=".length);
    else if (a.startsWith("--sala=")) args.sala = a.slice("--sala=".length);
    else if (a.startsWith("--servidor=")) args.servidor = a.slice("--servidor=".length);
    else if (a.startsWith("--host=")) args.host = a.slice("--host=".length);
    else if (a.startsWith("--porta=")) args.porta = a.slice("--porta=".length);
    else if (a === "--ajuda" || a === "-h") args.ajuda = true;
  }
  return args;
}

function montarUrl(args) {
  let bruto = (args.servidor || "").trim();
  if (bruto) {
    if (!/^wss?:\/\//i.test(bruto)) bruto = "ws://" + bruto;
    const url = new URL(bruto);
    if (url.pathname === "/" || url.pathname === "") url.pathname = "/ws";
    return url.toString();
  }
  const host = args.host || "127.0.0.1";
  const porta = args.porta || "8787";
  return `ws://${host}:${porta}/ws`;
}

const AJUDA = `
Chat Web + Terminal (cliente de terminal)

Uso:
  node cli/chat.js --servidor ws://IP-DA-VPN:8787/ws --nome SEU_NOME --sala geral
  node cli/chat.js --host IP-DA-VPN --porta 8787 --nome SEU_NOME --sala geral
  node cli/chat.js                     (perguntas interativas, padrão 127.0.0.1:8787)

Opções:
  --servidor    URL do servidor (ex.: ws://10.8.0.2:8787/ws)
  --host        IP/host do servidor quando ele roda em outro PC (pela VPN)
  --porta       Porta do servidor (padrão: 8787)
  --nome, -n    Seu nome no chat
  --sala, -s    Sala (padrão: geral) — a mesma sala do app web
  --ajuda, -h   Mostra esta ajuda

Comandos durante o chat:
  /ajuda    /online    /limpar    /sair

As mensagens não são salvas: quem não está na sala agora não as recebe.
`;

async function main() {
  const args = analisarArgs(process.argv.slice(2));
  if (args.ajuda) { console.log(AJUDA); return; }

  const url = montarUrl(args);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdout.isTTY });
  const perguntar = (p) => new Promise((resolve) => rl.question(p, (r) => resolve((r || "").trim())));

  let nome = (args.nome || "").trim().slice(0, 30);
  if (!nome) nome = (await perguntar("Seu nome: ")).slice(0, 30);
  if (!nome) nome = "Terminal-" + Math.random().toString(36).slice(2, 6);

  const sala = normalizarSala(args.sala || (await perguntar("Sala [geral]: ")));
  const idCliente = "cli-" + Math.random().toString(36).slice(2, 10);

  console.log(`${ANSI.gray}Conectando em ${url} — sala #${sala} como ${nome}… (Ctrl+C ou /sair para sair)${ANSI.reset}`);

  let socket = null;
  let saindo = false;
  let timerPresenca = null;
  let timerReconectar = null;
  let ultimaLista = [];

  function enviar(payload) {
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
  }

  function conectar() {
    socket = new WebSocket(url);

    socket.on("open", () => {
      console.log(`${ANSI.green}${ANSI.bold}Conectado à sala #${sala}.${ANSI.reset}${ANSI.gray} Digite /ajuda para os comandos.${ANSI.reset}`);
      enviar({ tipo: "entrar", idCliente, nome, sala, ts: Date.now() });
      if (timerPresenca) clearInterval(timerPresenca);
      timerPresenca = setInterval(() => enviar({ tipo: "presenca", idCliente, nome, sala, ts: Date.now() }), 10000);
    });

    socket.on("message", (bruto) => {
      let dados;
      try { dados = JSON.parse(bruto.toString()); } catch { return; }

      if (dados.tipo === "chat" && dados.texto && dados.nome) {
        const quando = new Date(dados.ts || Date.now()).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
        if (dados.idCliente === idCliente) {
          console.log(`${ANSI.gray}[${quando}]${ANSI.reset} ${ANSI.green}${nome} (você):${ANSI.reset} ${dados.texto}`);
        } else {
          console.log(`${ANSI.gray}[${quando}]${ANSI.reset} ${ANSI.cyan}${dados.nome}:${ANSI.reset} ${dados.texto}`);
        }
        return;
      }
      if (dados.tipo === "sistema" && dados.texto) {
        console.log(`${ANSI.gray}— ${dados.texto} —${ANSI.reset}`);
        return;
      }
      if (dados.tipo === "lista" && Array.isArray(dados.usuarios)) {
        ultimaLista = dados.usuarios;
        return;
      }
      // "digitando" é ignorado no terminal.
    });

    socket.on("close", () => {
      if (timerPresenca) { clearInterval(timerPresenca); timerPresenca = null; }
      if (!saindo) {
        console.log(`${ANSI.red}Conexão caiu — tentando reconectar em 3s…${ANSI.reset}`);
        timerReconectar = setTimeout(conectar, 3000);
      }
    });

    socket.on("error", () => { /* o evento close trata a reconexão */ });
  }

  function sair() {
    if (saindo) return;
    saindo = true;
    if (timerReconectar) clearTimeout(timerReconectar);
    if (timerPresenca) clearInterval(timerPresenca);
    enviar({ tipo: "sair", idCliente, nome, sala });
    console.log(`${ANSI.gray}Você saiu da sala #${sala}. Até logo!${ANSI.reset}`);
    try { if (socket) socket.close(); } catch { /* ignora */ }
    setTimeout(() => process.exit(0), 100).unref();
    process.exit(0);
  }

  process.on("SIGINT", sair);
  process.on("SIGTERM", sair);

  conectar();

  rl.on("line", (linhaBruta) => {
    const linha = linhaBruta.trim();
    if (!linha) return;

    if (linha === "/sair") { sair(); return; }
    if (linha === "/ajuda") { console.log(AJUDA); return; }
    if (linha === "/limpar") { process.stdout.write("\x1b[2J\x1b[H"); return; }
    if (linha === "/online") {
      console.log(`${ANSI.gray}Na sala agora: ${ultimaLista.length ? [...new Set(ultimaLista)].join(", ") : "(ninguém além de você)"}${ANSI.reset}`);
      return;
    }
    if (linha.startsWith("/")) { console.log(`${ANSI.gray}Comando desconhecido. Digite /ajuda${ANSI.reset}`); return; }

    if (!socket || socket.readyState !== WebSocket.OPEN) {
      console.log(`${ANSI.red}Ainda conectando… tente de novo em alguns segundos.${ANSI.reset}`);
      return;
    }
    enviar({ tipo: "chat", idCliente, nome, sala, texto: linha.slice(0, 500), ts: Date.now() });
  });

  rl.on("close", () => { if (!saindo) sair(); });
}

main().catch((e) => { console.error(e); process.exit(1); });
