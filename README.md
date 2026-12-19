# 💬 Chat Web + Terminal

Chat simples com **interface web (PWA) + cliente de terminal**, falando **na mesma sala**.
As mensagens **não são salvas** em banco de dados algum: vivem apenas **enquanto a sessão
estiver aberta** — fechou a aba, encerrou o servidor ou desconectou, acabou.

## Arquitetura

```
┌──────────────────────────── Seu computador ────────────────────────────┐
│  server/server.js  (Node.js, porta 8787)                               │
│    ├── serve a interface web (PWA)                                     │
│    └── WebSocket /ws com as salas em memória                           │
└───────────▲──────────────────────────────▲─────────────────────────────┘
            │ HTTP + WS                    │ WS (terminal)
   navegador (PC/celular)        terminal em outro PC
            └──── mesma VPN / mesma rede ──┘
```

- **Servidor local** (`server/server.js`): Node.js puro + `ws`. Serve os arquivos da
  interface e mantém as salas **só na memória**.
- **Web** (`index.html`, `app.js`, `style.css`, `sw.js`, `manifest.webmanifest`): PWA
  instalável, com notificações de mensagens recebidas enquanto a aba/PWA está aberta
  **em segundo plano**.
- **Terminal** (`cli/chat.js`): cliente Node.js que entra na mesma sala via WebSocket.

> **Modo público opcional:** se a página for hospedada fora do servidor local
> (GitHub Pages/Vercel/Cloudflare Pages), o navegador não tem WebSocket próprio para
> conectar, então `app.js` usa automaticamente um broker MQTT público e efêmero
> (EMQX/mosquitto, QoS 0, sem retenção). Esse modo é **público** — qualquer pessoa que
> souber o nome da sala entra. Para privacidade, use o servidor local + VPN.

## Como rodar (no seu computador)

Pré-requisito: **Node.js 18+**.

```powershell
cd chat-app
npm install
npm start
```

O servidor imprime os endereços, por exemplo:

```
💬 Chat Web + Terminal — servidor local no ar
   Web:      http://127.0.0.1:8787
   Web:      http://192.168.0.10:8787   (rede/VPN)
```

- **No PC:** abra `http://127.0.0.1:8787`, digite nome e sala, entrar.
- **No celular:** o aparelho precisa alcançar o PC (mesma rede Wi-Fi **ou** conectado
  à sua VPN). Abra `http://<IP-do-PC-nessa-rede>:8787`, entre na mesma sala e, se o
  navegador oferecer, instale o app (PWA) e ative as notificações pelo sino 🔔.

### Limitação do PWA em HTTP (importante)

Service Worker, instalação como app e notificações exigem **contexto seguro**:
`localhost` ou **HTTPS**. Acessando pelo IP da VPN em `http://`, o **chat funciona
normalmente**, mas o navegador pode não liberar instalar/notificar.

Para ter PWA completo no celular pela VPN, rode o servidor com HTTPS:

```powershell
# Opção A — Tailscale: aponte para o nome mágico da máquina (.ts.net), que já é HTTPS.
# Opção B — mkcert (certificado local confiável):
mkcert -install
mkcert 10.8.0.2 localhost   # troque pelo IP/nome acessado do celular
$env:CHAT_HTTPS_KEY = "10.8.0.2-key.pem"
$env:CHAT_HTTPS_CERT = "10.8.0.2.pem"
npm start
```

Depois acesse `https://<IP-DA-VPN>:8787` (aceite o certificado na primeira vez, se for
autoassinado). Com HTTPS, o sino 🔔 pede permissão e as notificações chegam com o PWA
aberto em segundo plano.

> Limite honesto: mesmo com HTTPS, **não há push com o app totalmente fechado** —
> isso exigiria um servidor de Web Push guardando inscrições. Aqui, a notificação
> dispara quando chega mensagem de outra pessoa com o PWA aberto em segundo plano.

## A outra ponta pelo terminal (via VPN)

Na máquina da outra pessoa (precisa de Node.js 18+ e do projeto):

```bash
git clone https://github.com/MaiconWesley/chat-app.git
cd chat-app
npm install
node cli/chat.js --servidor ws://IP-DO-SEU-PC-NA-VPN:8787/ws --nome NOME --sala geral
```

Exemplo com IP de VPN (WireGuard/Tailscale):

```bash
node cli/chat.js --servidor ws://10.8.0.2:8787/ws --nome Maria --sala geral
# ou, sem --servidor:
node cli/chat.js --host 10.8.0.2 --porta 8787 --nome Maria --sala geral
# sem args, ele pergunta nome e sala (padrão ws://127.0.0.1:8787/ws)
```

Comandos dentro do terminal: `/ajuda`, `/online`, `/limpar`, `/sair` (ou `Ctrl+C`).

Dicas de VPN:
- O servidor escuta em `0.0.0.0:8787`. Libere a porta **somente** na interface da VPN
  (firewall do Windows: permita `node.exe` na rede privada/VPN).
- **Não faça port-forward** dessa porta direto para a internet no roteador — a ideia é
  só quem está na sua VPN acessar. Não há senha: quem alcança o servidor entra.

## GitHub Pages (demo pública opcional)

O repositório tem workflow (`.github/workflows/deploy-pages.yml`) que publica apenas a
interface web. Serve como demo rápida no navegador, mas nesse modo vale a ressalva do
broker público acima — **não use para conversas privadas**.

Cloudflare Workers/Pages e Vercel também servem esses arquivos estáticos sem ajustes
(importar o repo); sem um backend próprio, o comportamento é o mesmo do modo público.

## Estrutura

```
chat-app/
├── server/server.js      servidor local (HTTP estático + WebSocket /ws, salas em memória)
├── cli/chat.js           cliente de terminal
├── index.html            interface web (PWA)
├── app.js                lógica do chat no navegador (WS local / MQTT público)
├── style.css
├── sw.js                 service worker (cache só da interface, nunca de mensagens)
├── manifest.webmanifest
├── icons/                ícones PWA 192/512 e apple-touch
└── .github/workflows/deploy-pages.yml
```

## Privacidade / o que NÃO é salvo

- Sem banco de dados, sem `localStorage` de mensagens, sem retenção no servidor.
- Nome/sala ficam só no `sessionStorage` da aba (some ao fechar).
- O service worker guarda **apenas** HTML/CSS/JS/ícones para abrir rápido/offline a casca;
  mensagens nunca passam pelo cache.
