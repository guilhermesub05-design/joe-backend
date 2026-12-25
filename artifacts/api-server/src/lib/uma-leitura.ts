// ─────────────────────────────────────────────────────────────────────────────
// Leituras iguais ao mesmo tempo viram uma ida só ao banco
//
// A tela abre disparando uma dúzia de pedidos juntos, e cada um passa pelas
// mesmas portas (licença da empresa, chave de IA…). Com o cache curto vencido,
// cada pedido fazia a sua leitura — doze consultas iguais disputando as
// conexões, cada uma custando um vaivém ao banco. Aqui, quem chega com uma
// leitura igual já a caminho espera a mesma.
//
// `esquecer` acompanha o "esqueça" do cache: a leitura em curso é descartada
// (quem chegar depois lê de novo) e `geracao` muda — a leitura antiga confere
// a geração antes de guardar o que leu, para não gravar no cache um valor que
// alguém acabou de mandar esquecer.
// ─────────────────────────────────────────────────────────────────────────────

export type UmaLeituraPorVez<K, V> = {
  ler(chave: K, fazer: () => Promise<V>): Promise<V>;
  esquecer(chave?: K): void;
  geracao(): number;
};

export function umaLeituraPorVez<K, V>(): UmaLeituraPorVez<K, V> {
  const emCurso = new Map<K, Promise<V>>();
  let geracao = 0;
  return {
    ler(chave, fazer) {
      const atual = emCurso.get(chave);
      if (atual) return atual;
      const p: Promise<V> = fazer().finally(() => { if (emCurso.get(chave) === p) emCurso.delete(chave); });
      emCurso.set(chave, p);
      return p;
    },
    esquecer(chave) {
      geracao++;
      if (chave === undefined) emCurso.clear();
      else emCurso.delete(chave);
    },
    geracao: () => geracao,
  };
}
