/**
 * Config do Tailwind pra gerar um CSS compilado local (via `pnpm run build`),
 * substituindo o <script src="https://cdn.tailwindcss.com"> — aquele "modo
 * rascunho" que processa tudo no navegador do visitante e imprime o aviso
 * "cdn.tailwindcss.com should not be used in production" no Console.
 *
 * Cobre as páginas públicas que carregam /tailwind.css: o site (landing.html),
 * a Política de Privacidade, os Termos de Uso e a página de exclusão de conta.
 * O app principal (public/index.html, onde fica o CRM) tem CSS próprio, sem
 * Tailwind, e não é afetado por isso.
 *
 * As fontes são as MESMAS do app (index.html): Inter no texto, JetBrains Mono
 * nos números e rótulos, Orbitron só na marca "JOE". Site, apresentação e
 * software com a mesma identidade.
 *
 * .cjs (em vez de .js) porque o package.json deste pacote tem "type":"module"
 * — o Tailwind CLI lê config CommonJS (module.exports) sem problema com essa
 * extensão, sem precisar reescrever tudo em ESM.
 */
module.exports = {
  darkMode: "class",
  content: ["./public/landing.html", "./public/privacidade.html", "./public/termos.html", "./public/excluir-conta.html"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "system-ui", "-apple-system", "Segoe UI", "sans-serif"],
        mono: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
        brand: ["JetBrains Mono", "Inter", "monospace"],
        logo: ["Orbitron", "Inter", "system-ui", "sans-serif"],
      },
      colors: {
        "joe-cyan": "#00e5ff",
        "joe-magenta": "#7c3aed",
        "joe-navy": "#0a0a0a",
        // O site novo (grafite/preto, com o ciano do app como cor de ação)
        "joe-ink": "#05070b",
        "joe-grafite": "#0a0e14",
        "joe-painel": "#0e141c",
        "joe-texto": "#e7edf5",
        "joe-suave": "#a3b0bf",
        "joe-mudo": "#6e7b8b",
        "joe-verde": "#2fe08a",
        "joe-teal": "#2dd4bf",
      },
    },
  },
  plugins: [],
};
