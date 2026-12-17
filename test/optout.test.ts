import { describe, expect, it } from "vitest";
import { isOptOutKeyword } from "../src/core/engine.js";

describe("pedido para parar as promoções", () => {
  it.each(["SAIR", "parar.", "não quero mais receber mensagem", "Nao quero receber mais mensagens!", "não quero mais receber promoções"])("vale: %s", (t) => {
    expect(isOptOutKeyword(t)).toBe(true);
  });
  it.each(["quero cancelar minha festa", "que horas posso sair?", "não quero festa", "quero receber as promoções"])("não vale: %s", (t) => {
    expect(isOptOutKeyword(t)).toBe(false);
  });
});
