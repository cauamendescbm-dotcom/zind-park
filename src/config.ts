import "dotenv/config";
import { z } from "zod";

const optional = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== "" ? v.trim() : undefined));

const schema = z.object({
  PORT: z.coerce.number().default(3000),

  // Como o atendimento responde:
  //   intents = só o chatbot de intenções (respostas oficiais, sem custo de IA)
  //   hibrido = chatbot primeiro; o que ele não entender vai para o Claude
  //   ia      = tudo pelo Claude
  //   auto    = hibrido se houver ANTHROPIC_API_KEY, senão intents
  BOT_MODE: z.enum(["auto", "intents", "hibrido", "ia"]).default("auto"),
  ANTHROPIC_API_KEY: optional,

  // Claude
  // Haiku: o modelo mais barato. As respostas fixas do chatbot não gastam IA nenhuma.
  CLAUDE_MODEL: z.string().default("claude-haiku-5-5"),
  // Quantas mensagens do histórico vão para a IA e o tamanho máximo da resposta (custo).
  AI_HISTORY_LIMIT: z.coerce.number().int().min(1).default(10),
  AI_MAX_TOKENS: z.coerce.number().int().min(100).default(1500),
  CLAUDE_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("low"),

  // Persona
  AGENT_NAME: z.string().default("Ju"),

  // WhatsApp Cloud API
  WHATSAPP_TOKEN: optional,
  WHATSAPP_PHONE_NUMBER_ID: optional,
  WHATSAPP_VERIFY_TOKEN: optional,
  WHATSAPP_API_VERSION: z.string().default("v23.0"),
  // Só para testes locais (um servidor falso no lugar da Meta).
  WHATSAPP_API_BASE: z.string().default("https://graph.facebook.com"),
  META_APP_SECRET: optional,
  // Página /conectar (o cliente liga o próprio WhatsApp no robô; docs/conectar-whatsapp.md)
  META_APP_ID: optional,
  // Facebook Login para Empresas > Configurações > id da configuração do "Cadastro incorporado do WhatsApp"
  WHATSAPP_CONFIG_ID: optional,
  // Login para Empresas > Configurações > id da configuração com as permissões do Instagram (opcional)
  INSTAGRAM_CONFIG_ID: optional,
  // Endereço público do robô (a Meta devolve a pessoa para cá depois do login do Instagram)
  PUBLIC_URL: z.string().default("https://zind-park-production.up.railway.app"),
  // Senha do link: a página só abre em /conectar?chave=ESTA_SENHA (sem ela, a página fica desligada)
  CONECTAR_CHAVE: optional,

  // Instagram (Messenger API para Instagram, conta profissional)
  INSTAGRAM_PAGE_ID: optional,
  INSTAGRAM_PAGE_TOKEN: optional,
  INSTAGRAM_ACCOUNT_ID: optional,
  INSTAGRAM_VERIFY_TOKEN: optional,
  // O login do Instagram sem Página do Facebook é da versão nova da API
  INSTAGRAM_API_VERSION: z.string().default("v27.0"),
  INSTAGRAM_API_BASE: z.string().default("https://graph.facebook.com"),
  // Link para onde o Instagram manda quem quer festa, ex.: https://wa.me/5541999999999
  ZIND_WHATSAPP_LINK: z.string().default("[PREENCHER link do WhatsApp do Zind]"),
  // Página /qr (QR Codes para o cliente): @ do Instagram do Zind e a mensagem que já vem escrita no WhatsApp
  ZIND_INSTAGRAM_LINK: optional,
  QR_MENSAGEM_WHATSAPP: z.string().default("Oi! Vim pelo QR Code 😊"),

  // "Comente PROMO": palavras que disparam resposta no Direct (ver o arquivo)
  COMMENT_TRIGGERS_FILE: z.string().default("campanhas/comentarios-instagram.json"),
  // Quando alguém da equipe responde o cliente direto, o agente fica quieto por estas horas
  HUMAN_PAUSE_HOURS: z.coerce.number().min(0).default(12),

  // Disparos: mensagens por segundo (a Meta aceita 80/s por número no começo)
  CAMPAIGN_RATE_PER_SECOND: z.coerce.number().positive().default(50),

  // Organizadora de festas (recebe leads e dúvidas sem resposta)
  ORGANIZADORA_WHATSAPP: optional,
  // Templates aprovados na Meta (ver docs/templates-meta.md). Sem eles, vai texto livre,
  // que só chega se a organizadora tiver falado com o número do Zind nas últimas 24h.
  ORGANIZADORA_TEMPLATE_LEAD: optional,
  ORGANIZADORA_TEMPLATE_DUVIDA: optional,
  ORGANIZADORA_TEMPLATE_LANG: z.string().default("pt_BR"),
  // Outros números da equipe que podem mandar #pausar / #voltar (separados por vírgula)
  EQUIPE_WHATSAPP: optional,
  // Por quantas horas o #pausar deixa o bot quieto, se a pessoa não disser
  PAUSA_HORAS_PADRAO: z.coerce.number().positive().default(24),

  // Retorno para quem diz "vou pensar" / "depois te falo" (só WhatsApp). 0 = desligado.
  // Menos de 24h: o bot retoma a conversa sozinho, sem modelo e sem custo.
  // 24h ou mais: o bot pergunta se pode chamar depois e precisa do modelo FOLLOWUP_TEMPLATE aprovado.
  FOLLOWUP_HORAS: z.coerce.number().min(0).default(20),
  FOLLOWUP_TEMPLATE: optional,
  // Só manda retorno entre estas horas (horário de Brasília)
  FOLLOWUP_HORA_INICIO: z.coerce.number().int().min(0).max(23).default(9),
  FOLLOWUP_HORA_FIM: z.coerce.number().int().min(1).max(24).default(21),

  // Banco (sem DATABASE_URL usa memória, bom para testes)
  DATABASE_URL: optional,

  // Humanização
  TYPO_RATE: z.coerce.number().min(0).max(1).default(1 / 15),
  DEBOUNCE_MS: z.coerce.number().default(4000),
  HUMAN_DELAYS: z
    .string()
    .default("true")
    .transform((v) => v !== "false"),

  KNOWLEDGE_DIR: z.string().default("knowledge"),
  PROMPT_FILE: z.string().default("prompts/system-prompt.md"),
});

export type Config = z.infer<typeof schema>;

/**
 * Nomes curtos aceitos no .env (os da especificação) → nomes usados no código.
 * Se os dois existirem, vale o nome longo.
 */
const ALIASES: Record<string, string[]> = {
  PHONE_NUMBER_ID: ["WHATSAPP_PHONE_NUMBER_ID"],
  VERIFY_TOKEN: ["WHATSAPP_VERIFY_TOKEN", "INSTAGRAM_VERIFY_TOKEN"],
  APP_SECRET: ["META_APP_SECRET"],
  APP_ID: ["META_APP_ID"],
  INSTAGRAM_TOKEN: ["INSTAGRAM_PAGE_TOKEN"],
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const merged: NodeJS.ProcessEnv = { ...env };
  for (const [short, longs] of Object.entries(ALIASES)) {
    const value = env[short]?.trim();
    if (!value) continue;
    for (const long of longs) if (!env[long]?.trim()) merged[long] = value;
  }
  return schema.parse(merged);
}

export const staffNumbers = (c: Config) =>
  [c.ORGANIZADORA_WHATSAPP, ...(c.EQUIPE_WHATSAPP?.split(",") ?? [])]
    .map((n) => n?.replace(/\D/g, ""))
    .filter((n): n is string => !!n);

export type BotMode = "intents" | "hibrido" | "ia";

export function resolveBotMode(config: Pick<Config, "BOT_MODE" | "ANTHROPIC_API_KEY">): BotMode {
  if (config.BOT_MODE !== "auto") return config.BOT_MODE;
  return config.ANTHROPIC_API_KEY ? "hibrido" : "intents";
}
