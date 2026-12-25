import { defineConfig } from "drizzle-kit";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL, ensure the database is provisioned");
}

// Caminho RELATIVO (não path.join(__dirname,...)) de propósito: no Windows o
// path.join gera barra invertida ("C:\...\schema\index.ts"), e o buscador de
// arquivos do drizzle-kit não reconhece esse formato — resultado era "No
// schema files found" mesmo com o arquivo existindo. Caminho relativo (resolvido
// a partir de onde `pnpm push` roda, aqui dentro de lib/db) evita o bug.
export default defineConfig({
  schema: "./src/schema/index.ts",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
});
