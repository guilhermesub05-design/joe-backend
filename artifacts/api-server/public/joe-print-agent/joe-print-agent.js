#!/usr/bin/env node
// JOE Print Bridge — roda no PC/mini-PC do caixa do restaurante, liga no JOE (joeapp.com.br) e manda os tickets
// para as impressoras térmicas da rede local (ESC/POS pela porta 9100) ou para uma impressora compartilhada (USB).
//
// Como usar (uma vez): instale o Node.js 18+ → nesta pasta rode  npm install  → depois:
//   node joe-print-agent.js --token jpa_XXXXXXXX        (o token sai em Serviços › Restaurantes & Impressão)
// O token fica salvo em joe-print-agent.json; das próximas vezes basta  node joe-print-agent.js
"use strict";
const fs = require("fs"), path = require("path"), net = require("net"), os = require("os");
const { spawnSync } = require("child_process");
const { io } = require("socket.io-client");

const VERSAO = "1.0.0";
const ARQ = path.join(__dirname, "joe-print-agent.json");
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(ARQ, "utf8")); } catch (_) {}
if (arg("--token")) cfg.token = arg("--token");
if (arg("--url")) cfg.url = arg("--url");
cfg.url = cfg.url || process.env.JOE_URL || "https://joeapp.com.br";
cfg.token = cfg.token || process.env.JOE_TOKEN;
if (!cfg.token) { console.error("Falta o token. Rode: node joe-print-agent.js --token jpa_... (gere em Serviços › Restaurantes & Impressão)"); process.exit(1); }
try { fs.writeFileSync(ARQ, JSON.stringify({ url: cfg.url, token: cfg.token }, null, 2)); } catch (_) {}

const feitos = new Set();         // ids já impressos (o JOE pode reenviar se a resposta se perder)
const fila = [];                  // tickets esperando a impressora (Wi-Fi oscilou, impressora desligada)
const log = (...a) => console.log(new Date().toLocaleTimeString("pt-BR"), ...a);

function imprimirTcp(ip, porta, bytes) {
  return new Promise((ok, falha) => {
    const s = net.connect({ host: ip, port: porta || 9100 });
    const t = setTimeout(() => { s.destroy(); falha(new Error("impressora sem resposta (8 s)")); }, 8000);
    s.on("connect", () => s.end(bytes));
    s.on("close", (erro) => { clearTimeout(t); if (!erro) ok(); });
    s.on("error", (e) => { clearTimeout(t); falha(e); });
  });
}
function imprimirSpooler(nome, bytes) {
  const tmp = path.join(os.tmpdir(), `joe-ticket-${Date.now()}.bin`);
  fs.writeFileSync(tmp, bytes);
  try {
    const r = process.platform === "win32"
      ? spawnSync("cmd", ["/c", "copy", "/b", tmp, `\\\\localhost\\${nome}`], { encoding: "utf8" })
      : spawnSync("lp", ["-d", nome, "-o", "raw", tmp], { encoding: "utf8" });
    if (r.status !== 0) throw new Error((r.stderr || r.stdout || "falhou").trim().slice(0, 160));
  } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
}

let socket;
async function processar() {
  while (fila.length) {
    const j = fila[0];
    try {
      const bytes = Buffer.from(j.escpos, "base64");
      if (j.conexao === "LOCAL_USB_SPOOLER") imprimirSpooler(j.ip, bytes); else await imprimirTcp(j.ip, j.porta, bytes);
      feitos.add(j.id); fila.shift();
      socket.emit("job:resultado", { id: j.id, ok: true });
      log(`✔ impresso #${j.id} (${j.praca})`);
    } catch (e) {
      j.tentativas = (j.tentativas || 0) + 1;
      log(`✖ #${j.id} (${j.praca}): ${e.message} — tentativa ${j.tentativas}`);
      if (j.tentativas >= 6) { fila.shift(); socket.emit("job:resultado", { id: j.id, ok: false, erro: e.message }); }
      else { await new Promise((r) => setTimeout(r, 3000 * j.tentativas)); }
    }
  }
}
let rodando = false;
const acordar = () => { if (rodando) return; rodando = true; processar().finally(() => { rodando = false; }); };

socket = io(cfg.url.replace(/\/+$/, "") + "/print-agent", { auth: { token: cfg.token, versao: VERSAO }, transports: ["websocket", "polling"], reconnection: true, reconnectionDelayMax: 10000 });
socket.on("connect", () => log("🟢 conectado ao JOE"));
socket.on("disconnect", (m) => {
  log("🔴 desconectado:", m, "— tentando de novo…");
  // O JOE derrubou a conexão (token novo gerado, por exemplo): tenta de novo; se o token não vale mais, o aviso aparece.
  if (m === "io server disconnect") setTimeout(() => socket.connect(), 3000);
});
socket.on("connect_error", (e) => {
  const semToken = e.message === "unauthorized";
  log("⚠ não conectou:", semToken ? "token inválido (gere outro no JOE e rode com --token)" : e.message);
  if (semToken) setTimeout(() => socket.connect(), 60000);
});
socket.on("ping_joe", (t) => socket.emit("pong_joe", t));
socket.on("job", (j) => {
  if (!j || feitos.has(j.id)) { if (j) socket.emit("job:resultado", { id: j.id, ok: true }); return; }
  if (fila.some((x) => x.id === j.id)) return;
  fila.push(j); acordar();
});
log(`JOE Print Bridge ${VERSAO} — ${cfg.url}`);
