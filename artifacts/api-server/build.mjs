import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import esbuildPluginPino from "esbuild-plugin-pino";
import { rm, cp, readdir, readFile, writeFile } from "node:fs/promises";

// Plugins (e.g. 'esbuild-plugin-pino') may use `require` to resolve dependencies
globalThis.require = createRequire(import.meta.url);

const artifactDir = path.dirname(fileURLToPath(import.meta.url));

async function buildAll() {
  const distDir = path.resolve(artifactDir, "dist");
  await rm(distDir, { recursive: true, force: true });

  await esbuild({
    entryPoints: [path.resolve(artifactDir, "src/index.ts")],
    platform: "node",
    bundle: true,
    format: "esm",
    // Melhorias-127: a Hostinger (LiteSpeed) carrega o server.js com require(), e require() não aceita
    // um bundle com await no topo do módulo (ERR_REQUIRE_ASYNC_MODULE: o site não liga). Com isto,
    // um await no topo de qualquer arquivo quebra o BUILD, antes de chegar ao hPanel.
    supported: { "top-level-await": false },
    outdir: distDir,
    outExtension: { ".js": ".mjs" },
    logLevel: "info",
    // Some packages may not be bundleable, so we externalize them, we can add more here as needed.
    // Some of the packages below may not be imported or installed, but we're adding them in case they are in the future.
    // Examples of unbundleable packages:
    // - uses native modules and loads them dynamically (e.g. sharp)
    // - use path traversal to read files (e.g. @google-cloud/secret-manager loads sibling .proto files)
    external: [
      "*.node",
      "@whiskeysockets/baileys",
      "jimp",
      "link-preview-js",
      "sharp",
      "better-sqlite3",
      "sqlite3",
      "canvas",
      "bcrypt",
      "argon2",
      "fsevents",
      "re2",
      "farmhash",
      "xxhash-addon",
      "bufferutil",
      "utf-8-validate",
      "ssh2",
      "cpu-features",
      "dtrace-provider",
      "isolated-vm",
      "lightningcss",
      "pg-native",
      "oracledb",
      "mongodb-client-encryption",
      "nodemailer",
      "handlebars",
      "knex",
      "typeorm",
      "protobufjs",
      "onnxruntime-node",
      "@tensorflow/*",
      "@prisma/client",
      "@mikro-orm/*",
      "@grpc/*",
      "@swc/*",
      "@aws-sdk/*",
      "@azure/*",
      "@opentelemetry/*",
      "@google-cloud/*",
      "@google/*",
      "googleapis",
      "firebase-admin",
      "@parcel/watcher",
      "@sentry/profiling-node",
      "@tree-sitter/*",
      "aws-sdk",
      "classic-level",
      "dd-trace",
      "ffi-napi",
      "grpc",
      "hiredis",
      "kerberos",
      "leveldown",
      "miniflare",
      "mysql2",
      "newrelic",
      "odbc",
      "piscina",
      "realm",
      "ref-napi",
      "rocksdb",
      "sass-embedded",
      "sequelize",
      "serialport",
      "snappy",
      "tinypool",
      "usb",
      "workerd",
      "wrangler",
      "zeromq",
      "zeromq-prebuilt",
      "playwright",
      "puppeteer",
      "puppeteer-core",
      "electron",
    ],
    // O instante desta compilação é a "versão" que a eleição do dono do
    // WhatsApp compara (src/lib/processos.ts): no deploy, a versão nova pede a
    // vez ao processo antigo, que fecha o WhatsApp com calma e passa.
    define: {
      "process.env.JOE_CONSTRUIDO_EM": JSON.stringify(new Date().toISOString()),
    },
    sourcemap: "linked",
    plugins: [
      // pino relies on workers to handle logging, instead of externalizing it we use a plugin to handle it
      esbuildPluginPino({ transports: ["pino-pretty"] })
    ],
    // Make sure packages that are cjs only (e.g. express) but are bundled continue to work in our esm output file
    banner: {
      js: `import { createRequire as __bannerCrReq } from 'node:module';
import __bannerPath from 'node:path';
import __bannerUrl from 'node:url';

globalThis.require = __bannerCrReq(import.meta.url);
globalThis.__filename = __bannerUrl.fileURLToPath(import.meta.url);
globalThis.__dirname = __bannerPath.dirname(globalThis.__filename);
    `,
    },
  });

  // O esbuild-plugin-pino grava no bundle o caminho ABSOLUTO da pasta dist da
  // máquina que compilou (const outputDir = "C:\\Users\\...\\dist"). Usado em
  // outra máquina — compilado na nuvem e rodado no PC, ou o contrário — o
  // worker de log (pino-pretty) aponta para uma pasta que não existe e os logs
  // somem do terminal em silêncio, sem erro nenhum. Troca o caminho gravado
  // pelo __dirname de execução, que o banner acima define em todo arquivo do
  // dist: o pacote passa a funcionar em qualquer pasta, de qualquer máquina.
  const caminhoGravado = `"${distDir.replace(/\\/g, "\\\\")}"`;
  for (const nome of await readdir(distDir)) {
    if (!nome.endsWith(".mjs")) continue;
    const arquivo = path.join(distDir, nome);
    const js = await readFile(arquivo, "utf8");
    if (js.includes(caminhoGravado)) {
      await writeFile(arquivo, js.split(caminhoGravado).join("globalThis.__dirname"));
    }
  }

  // O socket.io serve seu próprio client bundle (GET /socket.io/socket.io.js)
  // lendo de um arquivo em disco com `path.join(__dirname, "../client-dist/", ...)`
  // — mas depois que o esbuild empacota tudo num único dist/index.mjs, o
  // `__dirname` (redefinido no banner acima pra apontar pra dist/) não é mais
  // a pasta do PACOTE socket.io, então esse caminho nunca existe. Resultado:
  // a rota respondia 200 mas com corpo vazio (o read stream falhava e o
  // handler só dava res.end() sem dado nenhum) — ERR_EMPTY_RESPONSE no
  // navegador, e o `io` do client nunca carregava, quebrando TODO o tempo
  // real do app (Modo Sombra, digitando, handoffs). Copiamos a pasta certa
  // pro lugar que esse __dirname synthetic vai procurar (dist/../client-dist
  // = artifacts/api-server/client-dist).
  const socketIoClientDist = path.resolve(
    artifactDir,
    "node_modules/socket.io/client-dist",
  );
  await cp(socketIoClientDist, path.resolve(artifactDir, "client-dist"), {
    recursive: true,
  });
}

buildAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
