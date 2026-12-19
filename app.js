"use strict";
/*
 * Chat Web + Terminal — cliente web (PWA)
 *
 * Dois modos de transporte, conforme onde a página está hospedada:
 *
 * 1) LOCAL (padrão): página servida pelo server/server.js rodando no seu PC.
 *    WebSocket nativo na mesma origem (ws(s)://<host>/ws). Painel privado:
 *    só quem alcança o PC (mesma rede ou VPN) participa.
 *
 * 2) ESTÁTICO PÚBLICO: GitHub Pages / Vercel / Cloudflare Pages — o browser
 *    não tem servidor WebSocket próprio, então usa broker MQTT público
 *    efêmero (EMQX/mosquitto), QoS 0 e retain=false.
 *
 * Em ambos: nada é salvo (sem banco, sem localStorage de mensagens).
 * Nome/sala ficam apenas no sessionStorage (morrem ao fechar a aba).
 */

var BROKERS_MQTT = [
  "wss://broker.emqx.io:8084/mqtt",
  "wss://test.mosquitto.org:8081/mqtt"
];
var PREFIXO_TOPIC = "chat-web-terminal/v1";

var HOST_ESTATICO_PUBLICO = /\.(github\.io|vercel\.app|workers\.dev|pages\.dev)$/i.test(location.hostname);
var MODO_LOCAL = !HOST_ESTATICO_PUBLICO;

var els = {
  telaEntrada: document.getElementById("tela-entrada"),
  telaChat: document.getElementById("tela-chat"),
  formEntrada: document.getElementById("form-entrada"),
  inputNome: document.getElementById("input-nome"),
  inputSala: document.getElementById("input-sala"),
  tituloSala: document.getElementById("titulo-sala"),
  pontoStatus: document.getElementById("ponto-status"),
  textoStatus: document.getElementById("texto-status"),
  textoOnline: document.getElementById("texto-online"),
  mensagens: document.getElementById("mensagens"),
  digitando: document.getElementById("digitando"),
  formMensagem: document.getElementById("form-mensagem"),
  inputMensagem: document.getElementById("input-mensagem"),
  btnSair: document.getElementById("btn-sair"),
  btnNotificacao: document.getElementById("btn-notificacao"),
  btnInstalar: document.getElementById("btn-instalar")
};

var nome = "";
var sala = "";
var topico = "";
var idCliente = "web-" + Math.random().toString(36).slice(2, 10);
var presencas = new Map();    // idCliente -> { nome, vistoEm } (modo MQTT)
var digitandoMap = new Map(); // idCliente -> { nome, ate }
var timerPresenca = null;
var timerLimpeza = null;
var timerReconexao = null;
var ultimoAvisoDigitando = 0;
var saindo = false;
var jaConectou = false;

/* Transporte */
var socket = null;   // modo local (WebSocket nativo)
var clientMqtt = null; // modo estático público (MQTT)

/* Mesma normalização usada pelo servidor e pelo CLI — manter igual. */
function normalizarSala(valor) {
  var s = (valor || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s || "geral";
}

function corDoNome(n) {
  var h = 0;
  for (var i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) % 360;
  return "hsl(" + h + ", 65%, 45%)";
}

function iniciais(n) {
  var partes = n.trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return "?";
  return (partes[0][0] + (partes[1] ? partes[1][0] : "")).toUpperCase();
}

function hora(ts) {
  return new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

/* ---------------- Status / presença / digitando ---------------- */
function definirStatus(texto, classe) {
  els.textoStatus.textContent = texto;
  els.pontoStatus.className = "ponto " + classe;
}

function atualizarOnline() {
  var agora = Date.now();
  var total = 0;
  presencas.forEach(function (p) {
    if (agora - p.vistoEm < 25000) total++;
  });
  els.textoOnline.textContent = total
    ? total + (total === 1 ? " pessoa online" : " pessoas online")
    : "";
}

function atualizarDigitando() {
  var agora = Date.now();
  var nomes = [];
  digitandoMap.forEach(function (d, id) {
    if (id !== idCliente && d.ate > agora) nomes.push(d.nome);
  });
  if (!nomes.length) {
    els.digitando.hidden = true;
    return;
  }
  els.digitando.hidden = false;
  els.digitando.textContent = nomes.join(", ") + (nomes.length === 1 ? " está digitando…" : " estão digitando…");
}

/* ---------------- Mensagens na tela ---------------- */
function adicionarMensagemSistema(texto) {
  var div = document.createElement("div");
  div.className = "msg-sistema";
  div.textContent = texto;
  els.mensagens.appendChild(div);
  rolarParaFim();
}

function adicionarMensagem(dados) {
  var propria = dados.idCliente === idCliente;
  var linha = document.createElement("div");
  linha.className = "linha-msg" + (propria ? " propria" : "");

  var avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.style.backgroundColor = corDoNome(dados.nome);
  avatar.textContent = iniciais(dados.nome);
  avatar.setAttribute("aria-hidden", "true");

  var balao = document.createElement("div");
  balao.className = "balao";

  var autor = document.createElement("div");
  autor.className = "autor";
  autor.textContent = propria ? dados.nome + " (você)" : dados.nome;

  var texto = document.createElement("div");
  texto.className = "texto";
  texto.textContent = dados.texto;

  var horaEl = document.createElement("div");
  horaEl.className = "hora";
  horaEl.textContent = hora(dados.ts);

  balao.appendChild(autor);
  balao.appendChild(texto);
  balao.appendChild(horaEl);
  linha.appendChild(avatar);
  linha.appendChild(balao);
  els.mensagens.appendChild(linha);
  rolarParaFim();
}

function rolarParaFim() {
  els.mensagens.scrollTop = els.mensagens.scrollHeight;
}

/* ---------------- Notificações ----------------
 * Com o servidor local, a notificação dispara quando chega mensagem de
 * outro usuário enquanto o PWA está aberto (mesmo em segundo plano).
 * Exige contexto seguro (HTTPS ou localhost) — restrição do navegador.
 */
function atualizarBotaoNotificacao() {
  if (!("Notification" in window)) { els.btnNotificacao.hidden = true; return; }
  els.btnNotificacao.hidden = false;
  els.btnNotificacao.textContent = Notification.permission === "granted" ? "🔔" : "🔕";
  els.btnNotificacao.title = Notification.permission === "granted"
    ? "Notificações ativadas — toque para testar"
    : "Ativar notificações";
}

async function pedirOuTestarNotificacao() {
  if (!("Notification" in window)) return;
  if (Notification.permission === "default") {
    var permissao = await Notification.requestPermission();
    if (permissao !== "granted") return;
  }
  mostrarNotificacao("Notificações ativadas 🔔", "Você receberá avisos de novas mensagens nesta sala.");
}

async function mostrarNotificacao(titulo, corpo) {
  try {
    var reg = await navigator.serviceWorker.ready;
    await reg.showNotification(titulo, {
      body: corpo,
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
      tag: "chat-" + sala,
      data: { url: location.href }
    });
  } catch (e) {
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification(titulo, { body: corpo });
    }
  }
}

function notificarSeFora(dados) {
  if (dados.idCliente === idCliente) return;
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  var emSegundoPlano = document.hidden || !document.hasFocus();
  if (!emSegundoPlano) return;
  mostrarNotificacao(dados.nome + " · #" + sala, dados.texto);
}

/* ---------------- Recepção (comum aos dois modos) ---------------- */
function aoReceberDados(dados) {
  if (!dados || !dados.tipo) return;

  if (dados.tipo === "chat" && dados.texto && dados.nome) {
    digitandoMap.delete(dados.idCliente);
    atualizarDigitando();
    adicionarMensagem({
      idCliente: dados.idCliente, nome: String(dados.nome),
      texto: String(dados.texto).slice(0, 500), ts: dados.ts || Date.now()
    });
    notificarSeFora(dados);
    return;
  }

  if (dados.tipo === "digitando" && dados.idCliente && dados.nome) {
    digitandoMap.set(dados.idCliente, { nome: dados.nome, ate: Date.now() + 3500 });
    atualizarDigitando();
    return;
  }

  if (dados.tipo === "sistema" && dados.texto) {
    adicionarMensagemSistema(String(dados.texto));
    return;
  }

  if (dados.tipo === "lista" && Array.isArray(dados.usuarios)) {
    presencas.clear();
    dados.usuarios.forEach(function (n, i) {
      presencas.set("lista-" + i, { nome: String(n), vistoEm: Date.now() });
    });
    var total = dados.total != null ? dados.total : dados.usuarios.length;
    els.textoOnline.textContent = total
      ? total + (total === 1 ? " pessoa online" : " pessoas online")
      : "";
    return;
  }

  /* Presença — apenas no modo MQTT público (no modo local quem manda é o servidor via "lista"). */
  if (dados.tipo === "presenca" && dados.idCliente && dados.nome) {
    if (dados.aviso === "saiu") {
      if (dados.idCliente !== idCliente && presencas.has(dados.idCliente)) {
        presencas.delete(dados.idCliente);
        digitandoMap.delete(dados.idCliente);
        adicionarMensagemSistema(dados.nome + " saiu da sala");
      }
      atualizarOnline();
      atualizarDigitando();
      return;
    }
    var novo = !presencas.has(dados.idCliente);
    presencas.set(dados.idCliente, { nome: dados.nome, vistoEm: Date.now() });
    atualizarOnline();
    if (novo && dados.idCliente !== idCliente && dados.aviso === "entrou") {
      adicionarMensagemSistema(dados.nome + " entrou na sala");
    }
  }
}

/* ---------------- Envio (comum aos dois modos) ---------------- */
function enviarUniversal(payload) {
  if (MODO_LOCAL) {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
    return;
  }
  if (!clientMqtt || !clientMqtt.connected) return;

  function pub(destino, dados) {
    clientMqtt.publish(destino, JSON.stringify(dados), { qos: 0, retain: false });
  }
  if (payload.tipo === "chat") {
    pub(topico, payload);
  } else if (payload.tipo === "digitando") {
    pub(topico + "/digitando", payload);
  } else if (payload.tipo === "entrar" || payload.tipo === "presenca") {
    var presenca = { tipo: "presenca", idCliente: idCliente, nome: nome, ts: Date.now() };
    if (payload.tipo === "entrar") presenca.aviso = "entrou";
    pub(topico + "/presenca", presenca);
  } else if (payload.tipo === "sair") {
    pub(topico + "/presenca", { tipo: "presenca", idCliente: idCliente, nome: nome, ts: Date.now(), aviso: "saiu" });
  }
}

function publicarDigitando() {
  var agora = Date.now();
  if (agora - ultimoAvisoDigitando < 2500) return;
  ultimoAvisoDigitando = agora;
  enviarUniversal({ tipo: "digitando", idCliente: idCliente, nome: nome, ts: agora });
}

/* ---------------- Conexão: modo local (servidor no seu PC) ---------------- */
function conectarLocal() {
  var protocolo = location.protocol === "https:" ? "wss:" : "ws:";
  var url = protocolo + "//" + location.host + "/ws";
  definirStatus("Conectando…", "ponto-conectando");

  socket = new WebSocket(url);

  socket.onopen = function () {
    definirStatus("Conectado", "ponto-conectado");
    enviarUniversal({ tipo: "entrar", idCliente: idCliente, nome: nome, sala: sala, ts: Date.now() });
    if (!jaConectou) {
      adicionarMensagemSistema("Você entrou na sala #" + sala + " como " + nome);
      jaConectou = true;
    } else {
      adicionarMensagemSistema("Reconectado à sala #" + sala);
    }
  };

  socket.onmessage = function (evento) {
    try { aoReceberDados(JSON.parse(evento.data)); } catch (e) { /* ignora */ }
  };

  socket.onclose = function () {
    definirStatus("Desconectado", "ponto-desconectado");
    socket = null;
    if (!saindo) {
      definirStatus("Reconectando…", "ponto-conectando");
      timerReconexao = setTimeout(conectarLocal, 3000);
    }
  };

  socket.onerror = function () {
    definirStatus("Erro de conexão — tentando de novo…", "ponto-desconectado");
  };
}

/* ---------------- Conexão: modo estático público (MQTT) ---------------- */
function conectarMqtt() {
  if (typeof mqtt === "undefined") {
    definirStatus("Biblioteca de chat não carregou — verifique a conexão e recarregue.", "ponto-desconectado");
    return;
  }
  topico = PREFIXO_TOPIC + "/" + sala;
  definirStatus("Conectando…", "ponto-conectando");

  clientMqtt = mqtt.connect(BROKERS_MQTT, {
    clientId: idCliente,
    clean: true,
    reconnectPeriod: 3000,
    connectTimeout: 10000,
    keepalive: 60
  });

  clientMqtt.on("connect", function () {
    clientMqtt.subscribe([topico, topico + "/presenca", topico + "/digitando"], { qos: 0 }, function (erro) {
      if (erro) return;
      definirStatus("Conectado", "ponto-conectado");
      enviarUniversal({ tipo: "entrar", idCliente: idCliente, nome: nome, sala: sala, ts: Date.now() });
      adicionarMensagemSistema("Você entrou na sala #" + sala + " como " + nome);
    });
  });

  clientMqtt.on("message", function (destino, payloadBruto) {
    try { aoReceberDados(JSON.parse(payloadBruto.toString())); } catch (e) { /* ignora */ }
  });
  clientMqtt.on("reconnect", function () { definirStatus("Reconectando…", "ponto-conectando"); });
  clientMqtt.on("offline", function () { definirStatus("Sem conexão", "ponto-desconectado"); });
  clientMqtt.on("close", function () { definirStatus("Desconectado", "ponto-desconectado"); });
  clientMqtt.on("error", function () { definirStatus("Erro de conexão — tentando de novo…", "ponto-desconectado"); });
}

function conectar() {
  if (MODO_LOCAL) conectarLocal();
  else conectarMqtt();
}

function desconectar() {
  if (timerPresenca) { clearInterval(timerPresenca); timerPresenca = null; }
  if (timerLimpeza) { clearInterval(timerLimpeza); timerLimpeza = null; }
  if (timerReconexao) { clearTimeout(timerReconexao); timerReconexao = null; }

  enviarUniversal({ tipo: "sair", idCliente: idCliente, nome: nome, sala: sala });

  if (socket) {
    try { socket.close(); } catch (e) { /* ignora */ }
    socket = null;
  }
  if (clientMqtt) {
    clientMqtt.end(true);
    clientMqtt = null;
  }
  presencas.clear();
  digitandoMap.clear();
  els.textoOnline.textContent = "";
  atualizarDigitando();
}

/* ---------------- Entrar / sair ---------------- */
function entrar() {
  var nomeDigitado = els.inputNome.value.trim().slice(0, 30);
  if (!nomeDigitado) { els.inputNome.focus(); return; }
  nome = nomeDigitado;
  sala = normalizarSala(els.inputSala.value);
  saindo = false;
  jaConectou = false;

  try {
    sessionStorage.setItem("chat:nome", nome);
    sessionStorage.setItem("chat:sala", sala);
  } catch (e) { /* sessão privada pode bloquear — segue sem salvar */ }

  els.tituloSala.textContent = "#" + sala;
  els.mensagens.textContent = "";
  els.telaEntrada.hidden = true;
  els.telaChat.hidden = false;
  document.title = "#" + sala + " · Chat";

  conectar();

  if (timerPresenca) clearInterval(timerPresenca);
  timerPresenca = setInterval(function () {
    enviarUniversal({ tipo: "presenca", idCliente: idCliente, nome: nome, sala: sala, ts: Date.now() });
  }, 10000);

  if (timerLimpeza) clearInterval(timerLimpeza);
  timerLimpeza = setInterval(function () {
    var agora = Date.now();
    var mudou = false;
    if (!MODO_LOCAL) {
      presencas.forEach(function (p, id) {
        if (agora - p.vistoEm >= 25000) { presencas.delete(id); mudou = true; }
      });
    }
    digitandoMap.forEach(function (d, id) {
      if (d.ate <= agora) { digitandoMap.delete(id); mudou = true; }
    });
    if (mudou) { if (!MODO_LOCAL) atualizarOnline(); atualizarDigitando(); }
  }, 5000);

  atualizarBotaoNotificacao();
  els.inputMensagem.focus();
}

function sair() {
  saindo = true;
  desconectar();
  try {
    sessionStorage.removeItem("chat:nome");
    sessionStorage.removeItem("chat:sala");
  } catch (e) { /* ignora */ }
  els.telaChat.hidden = true;
  els.telaEntrada.hidden = false;
  document.title = "Chat Web + Terminal";
  els.inputMensagem.value = "";
}

/* ---------------- Eventos ---------------- */
els.formEntrada.addEventListener("submit", function (evento) {
  evento.preventDefault();
  entrar();
});

els.formMensagem.addEventListener("submit", function (evento) {
  evento.preventDefault();
  var texto = els.inputMensagem.value.trim();
  if (!texto) return;
  var conectado = MODO_LOCAL
    ? (socket && socket.readyState === WebSocket.OPEN)
    : (clientMqtt && clientMqtt.connected);
  if (!conectado) return;
  enviarUniversal({
    tipo: "chat", idCliente: idCliente, nome: nome, texto: texto.slice(0, 500), ts: Date.now()
  });
  els.inputMensagem.value = "";
  els.inputMensagem.focus();
});

els.inputMensagem.addEventListener("input", publicarDigitando);
els.btnSair.addEventListener("click", sair);
els.btnNotificacao.addEventListener("click", pedirOuTestarNotificacao);

/* Aviso de saída ao fechar/recarregar (best effort). */
window.addEventListener("pagehide", function () {
  if (!saindo) enviarUniversal({ tipo: "sair", idCliente: idCliente, nome: nome, sala: sala });
});

/* ---------- PWA: service worker + instalação ---------- */
if ("serviceWorker" in navigator) {
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("sw.js").catch(function () { /* offline opcional */ });
  });
}

var eventoInstalacao = null;
window.addEventListener("beforeinstallprompt", function (evento) {
  evento.preventDefault();
  eventoInstalacao = evento;
  els.btnInstalar.hidden = false;
});
els.btnInstalar.addEventListener("click", async function () {
  if (!eventoInstalacao) return;
  eventoInstalacao.prompt();
  await eventoInstalacao.userChoice;
  eventoInstalacao = null;
  els.btnInstalar.hidden = true;
});
window.addEventListener("appinstalled", function () { els.btnInstalar.hidden = true; });

/* Restaura nome/sala da sessão (não restaura mensagens — elas são efêmeras). */
try {
  var nomeSalvo = sessionStorage.getItem("chat:nome");
  var salaSalva = sessionStorage.getItem("chat:sala");
  if (nomeSalvo) els.inputNome.value = nomeSalvo;
  if (salaSalva) els.inputSala.value = salaSalva;
  if (nomeSalvo) entrar();
} catch (e) { /* sessionStorage indisponível */ }

atualizarBotaoNotificacao();
