/**
 * Mensagens que precisam de uma pessoa, mesmo quando alguma palavra lembra outro assunto.
 * Sem esta lista, "tem desconto pra gêmeos?" recebia o desconto de PCD e "abre dia 25 de dezembro?"
 * recebia o horário normal. Aqui o robô não inventa: avisa a equipe.
 */
const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9/\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Reclamação, dinheiro de volta ou mudança em algo já marcado: chama alguém. */
const NEEDS_PERSON =
  /\b(pessim[oa]|horrivel|absurdo|vergonha|descaso|reembolso|estorno)\b|\bdinheiro de volta\b|\b(cancelar|desmarcar|remarcar|reagendar|adiar)\b|\bmudar (a data|o dia|o horario)\b/;

/** Assuntos que a Zind ainda não informou ao robô. */
const NOT_INFORMED = [
  /\bgemeos?\b|\bgemeas?\b/,
  /\bbanheiros?\b/,
  /\bar condicionado\b|\bclimatizad[oa]\b/,
  /\b(qual|quais|tem|manda|passa|me da)\b.{0,12}\b(instagram|insta|telefone|cnpj|site)\b/,
  /\bcontratando\b|\bparceria\b|\bpermuta\b|\binfluencer\b|\binfluenciadora?\b/,
  /\bamamentar\b|\bvegetarian[oa]s?\b|\bvegan[oa]s?\b|\bsem (gluten|lactose)\b|\balergi(a|co|ca)\b/,
  /\bhora do silencio\b|\bsala sensorial\b/,
  /\bcadeirantes?\b.{0,25}\b(entra|entrar|consegue|acessa|acesso|sobe|subir)\b|\bcadeira de rodas\b/,
  /\bescorregador(es)?\b|\bcama elastica\b|\bpiscina de bolinhas?\b|\btirolesa\b|\b(quais|que) (os )?brinquedos\b/,
  /\bday ?use\b/,
];

const MONTHS = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
/** Feriados nacionais de data fixa, mais 24 e 31/12: o horário depende da Zind (knowledge/feriados.json). */
const FIXED_HOLIDAYS = new Set(["1/1", "21/4", "1/5", "7/9", "12/10", "2/11", "15/11", "20/11", "24/12", "25/12", "31/12"]);

function mentionsHoliday(text: string): boolean {
  for (const [, d, m] of text.matchAll(/\b(\d{1,2}) ?\/ ?(\d{1,2})\b/g)) if (FIXED_HOLIDAYS.has(`${Number(d)}/${Number(m)}`)) return true;
  for (const [, d, m] of text.matchAll(/\b(\d{1,2}|primeiro) de ([a-z]+)\b/g)) {
    const month = MONTHS.indexOf(m) + 1;
    if (month && FIXED_HOLIDAYS.has(`${d === "primeiro" ? 1 : Number(d)}/${month}`)) return true;
  }
  return false;
}

export type TeamOnly = "person" | "info" | null;

export function teamOnly(raw: string, aboutParty: boolean): TeamOnly {
  const text = plain(raw);
  if (NEEDS_PERSON.test(text)) return "person";
  // Festa tem resposta própria (salão com banheiro, data da festa em feriado...).
  if (aboutParty) return null;
  return NOT_INFORMED.some((r) => r.test(text)) || mentionsHoliday(text) ? "info" : null;
}
