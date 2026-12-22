import Fastify from "fastify";
import { buildAgent, buildBotSettings, loadKnowledgeWithWarnings, openStore, usesClaude } from "./app.js";
import { ConsoleStaffNotifier } from "./channels/console.js";
import {
  InstagramClient,
  parseInstagramComments,
  parseInstagramEchoes,
  parseInstagramWebhook,
} from "./channels/instagram.js";
import { handleComment, loadCommentTriggers } from "./campaigns/comment-triggers.js";
import type { ChannelAdapter, StaffNotifier } from "./channels/types.js";
import { channelOfWebhook } from "./channels/webhook.js";
import { finishInstagramSignup, finishSignup, instagramLoginUrl, loginStateOk, makeLoginState } from "./channels/embeddedSignup.js";
import {
  onlyForPhoneNumber,
  parseWhatsAppEchoes,
  parseWhatsAppStatuses,
  parseWhatsAppWebhook,
  verifyMetaSignature,
  WhatsAppClient,
  WhatsAppStaffNotifier,
} from "./channels/whatsapp.js";
import { buildQrCodes, keyMatches, renderConnectPage, renderResultPage } from "./connectPage.js";
import { loadConfig, resolveBotMode, staffNumbers } from "./config.js";
import { ConversationEngine } from "./core/engine.js";
import { followupOptions, runFollowups } from "./core/followup.js";
import type { AgentRunner } from "./agent/agent.js";
import type { Channel } from "./store/types.js";
import { instagramQrLink, renderQrPage, whatsappQrLink } from "./qrPage.js";
import { privacyPage } from "./privacidade.js";
import { sitePage } from "./sitePage.js";
import { pendenciasDeEntrega } from "./pendencias.js";
import { parkConfig } from "./bot/data/parkConfig.js";

const config = loadConfig();
const knowledge = loadKnowledgeWithWarnings(config);
const { store, bancoFora } = await openStore(config);
const withClaude = usesClaude(config);
console.log(`[server] modo do atendimento: ${resolveBotMode(config)}`);
if (withClaude && !config.ANTHROPIC_API_KEY) {
  throw new Error("BOT_MODE pede o Claude, mas ANTHROPIC_API_KEY está vazio (use BOT_MODE=intents para rodar sem IA)");
}

const channels: Partial<Record<Channel, ChannelAdapter>> = {};
const agents: Partial<Record<Channel, AgentRunner>> = {};

// O número conectado pela página /conectar vale mais que o do .env (é o pedido mais recente).
const connected = await store.getWhatsAppConnection().catch((err) => {
  console.error("[server] não deu para ler o número conectado pela página /conectar:", err);
  return null;
});
const waToken = connected?.token ?? config.WHATSAPP_TOKEN;
const waPhoneId = connected?.phoneNumberId ?? config.WHATSAPP_PHONE_NUMBER_ID;
if (connected) console.log(`[server] WhatsApp pelo número conectado na página: ${connected.displayPhone ?? connected.phoneNumberId}`);

const newWhatsApp = (token: string, phoneNumberId: string) =>
  new WhatsAppClient({ token, phoneNumberId, apiVersion: config.WHATSAPP_API_VERSION, apiBase: config.WHATSAPP_API_BASE });

/** Liga o canal (o agente com IA do WhatsApp é criado uma vez só). */
function enableWhatsApp(wa: WhatsAppClient) {
  channels.whatsapp = wa;
  if (withClaude && !agents.whatsapp) agents.whatsapp = buildAgent(config, knowledge, "whatsapp");
}

let whatsapp: WhatsAppClient | undefined;
if (waToken && waPhoneId) {
  whatsapp = newWhatsApp(waToken, waPhoneId);
  enableWhatsApp(whatsapp);
} else {
  console.warn("[server] WhatsApp desligado (falta WHATSAPP_TOKEN ou PHONE_NUMBER_ID, ou conectar pela página /conectar)");
}

// Mesma regra do WhatsApp: o Instagram conectado pela página vale mais que o do .env.
const igConnected = await store.getInstagramConnection().catch((err) => {
  console.error("[server] não deu para ler o Instagram conectado pela página /conectar:", err);
  return null;
});
const igPageId = igConnected?.pageId ?? config.INSTAGRAM_PAGE_ID;
const igPageToken = igConnected?.pageToken ?? config.INSTAGRAM_PAGE_TOKEN;
// Id da conta do próprio negócio (o que ela manda não é cliente).
let igAccountId = igConnected?.accountId ?? config.INSTAGRAM_ACCOUNT_ID;
if (igConnected) console.log(`[server] Instagram pela conta conectada na página: @${igConnected.username ?? igConnected.accountId}`);

const newInstagram = (pageId: string, pageToken: string) =>
  new InstagramClient({ pageId, pageToken, apiVersion: config.INSTAGRAM_API_VERSION, apiBase: config.INSTAGRAM_API_BASE });

function enableInstagram(ig: InstagramClient) {
  channels.instagram = ig;
  if (withClaude && !agents.instagram) agents.instagram = buildAgent(config, knowledge, "instagram");
}

if (igPageId && igPageToken) {
  enableInstagram(newInstagram(igPageId, igPageToken));
} else {
  console.warn("[server] Instagram desligado (falta INSTAGRAM_PAGE_ID ou INSTAGRAM_TOKEN, ou conectar pela página /conectar)");
}

if (channels.instagram && config.ZIND_WHATSAPP_LINK.includes("PREENCHER")) {
  console.warn("[server] ZIND_WHATSAPP_LINK vazio: no Instagram, quem perguntar de festa não recebe o link do WhatsApp");
}

if (!channels.whatsapp && !channels.instagram) {
  // Sobe mesmo assim: o /health responde e dá para configurar os canais depois (ex.: primeiro deploy no Railway).
  console.warn("[server] nenhum canal configurado: o servidor está no ar, mas não atende ninguém até configurar WhatsApp ou Instagram");
}
if (!config.META_APP_SECRET) {
  console.warn("[server] APP_SECRET vazio: a assinatura dos webhooks NÃO será verificada (só aceitável em teste local)");
}

let notifier: StaffNotifier;
if (whatsapp && config.ORGANIZADORA_WHATSAPP) {
  notifier = new WhatsAppStaffNotifier(
    whatsapp,
    config.ORGANIZADORA_WHATSAPP,
    { lead: config.ORGANIZADORA_TEMPLATE_LEAD, duvida: config.ORGANIZADORA_TEMPLATE_DUVIDA },
    config.ORGANIZADORA_TEMPLATE_LANG,
  );
} else {
  console.warn("[server] ORGANIZADORA_WHATSAPP vazio: avisos da organizadora vão só para o log");
  notifier = new ConsoleStaffNotifier();
}

const engine = new ConversationEngine({
  store,
  channels,
  notifier,
  agents,
  bot: buildBotSettings(config),
  knowledge,
  typoRate: config.TYPO_RATE,
  debounceMs: config.DEBOUNCE_MS,
  humanDelays: config.HUMAN_DELAYS,
  // A organizadora recebe avisos neste número; se ela responder, não é cliente.
  ignoreFrom: staffNumbers(config),
  staffNumbers: staffNumbers(config),
  pauseDefaultHours: config.PAUSA_HORAS_PADRAO,
  humanPauseHours: config.HUMAN_PAUSE_HOURS,
  aiHistoryLimit: config.AI_HISTORY_LIMIT,
  followupHours: whatsapp ? config.FOLLOWUP_HORAS : 0,
});

// Retorno para quem disse "vou pensar": confere a cada 15 minutos (src/core/followup.ts).
let followupTimer: NodeJS.Timeout | undefined;
if (whatsapp && config.FOLLOWUP_HORAS > 0) {
  const wa = whatsapp;
  console.log(`[server] retorno para "vou pensar" ligado: ${config.FOLLOWUP_HORAS}h depois, entre ${config.FOLLOWUP_HORA_INICIO}h e ${config.FOLLOWUP_HORA_FIM}h`);
  if (config.FOLLOWUP_HORAS >= 24 && !config.FOLLOWUP_TEMPLATE) {
    console.warn("[server] FOLLOWUP_HORAS de 24 ou mais precisa do modelo FOLLOWUP_TEMPLATE aprovado na Meta; sem ele, nada sai");
  }
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await runFollowups(followupOptions(config, store, wa));
    } catch (err) {
      console.error("[retorno] erro:", err);
    } finally {
      busy = false;
    }
  };
  followupTimer = setInterval(tick, 15 * 60e3);
  setTimeout(tick, 60e3);
}

const commentTriggers = loadCommentTriggers(config.COMMENT_TRIGGERS_FILE);
if (channels.instagram && commentTriggers.length) {
  console.log(`[server] respostas a comentários ativas: ${commentTriggers.map((t) => t.palavra).join(", ")}`);
}

/**
 * Uma mensagem que saiu do número/conta do Zind mas não foi o agente que mandou
 * = alguém da equipe respondeu direto. Espera um pouco porque o eco pode chegar
 * antes de o agente terminar de registrar o próprio envio.
 */
function onEcho(channel: Channel, customerId: string, externalId: string, log: { error: (...a: any[]) => void }) {
  setTimeout(async () => {
    try {
      if (!(await store.hasExternalMessage(externalId))) await engine.pauseForHuman(channel, customerId);
    } catch (err) {
      log.error(err, "falha ao processar eco");
    }
  }, 5000);
}

const igNames = new Map<string, string | null>();

const app = Fastify({ logger: true });

// Guardamos o corpo cru para conferir a assinatura da Meta.
app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
  (req as any).rawBody = body;
  try {
    done(null, JSON.parse(body as string));
  } catch (err) {
    done(err as Error, undefined);
  }
});

const signatureOk = (req: any) =>
  !config.META_APP_SECRET ||
  verifyMetaSignature(req.rawBody ?? "", req.headers["x-hub-signature-256"], config.META_APP_SECRET);

// "banco": "ok" (Supabase respondeu), "memoria" (sem DATABASE_URL), "memoria (banco fora: ...)" quando o banco
// não respondeu na partida e o robô seguiu atendendo em memória, ou o erro da conexão.
// "faltando": o que ainda falta configurar para o robô atender sozinho (vazio = tudo certo).
app.get("/health", async (_req, reply) => {
  let banco = bancoFora ? `memoria (banco fora: ${bancoFora})` : "memoria";
  if (store.ping) {
    try {
      await Promise.race([store.ping(), new Promise((_, fail) => setTimeout(() => fail(new Error("sem resposta em 5s")), 5000))]);
      banco = "ok";
    } catch (err) {
      banco = `erro: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200);
    }
  }
  const ok = !banco.startsWith("erro");
  const canais = Object.keys(channels) as Channel[];
  const faltando = pendenciasDeEntrega({ config, knowledge, canais, banco });
  return reply.code(ok ? 200 : 503).send({ ok, banco, canais, faltando });
});

// Página com os QR Codes do WhatsApp e do Instagram, para imprimir ou mandar para o cliente.
const qrPage = renderQrPage({
  name: parkConfig.name,
  whatsapp: whatsappQrLink(config.ZIND_WHATSAPP_LINK, config.QR_MENSAGEM_WHATSAPP),
  instagram: instagramQrLink(config.ZIND_INSTAGRAM_LINK),
  address: parkConfig.addressFull,
  hours: [
    `Terça a sexta ${parkConfig.openingHours.tuesdayToFriday}`,
    `Sábado e domingo ${parkConfig.openingHours.saturdaySunday}`,
    `Segunda ${parkConfig.openingHours.monday}`,
  ],
});
app.get("/qr", async (_req, reply) => reply.type("text/html; charset=utf-8").send(await qrPage));
// Site do parque: a Meta confere na verificação da empresa.
const siteHtml = sitePage();
app.get("/", async (_req, reply) => reply.type("text/html; charset=utf-8").send(siteHtml));
// Política de privacidade: a Meta pede essa URL para deixar o app "Ativo".
const privacyHtml = privacyPage(parkConfig.name);
app.get("/privacidade", async (_req, reply) => reply.type("text/html; charset=utf-8").send(privacyHtml));

// Verificação do webhook (a Meta chama uma vez, ao salvar a URL no painel).
// /webhook é o endereço único dos dois canais; os antigos continuam funcionando.
const verifyTokens = [config.WHATSAPP_VERIFY_TOKEN, config.INSTAGRAM_VERIFY_TOKEN].filter(Boolean);
for (const path of ["/webhook", "/webhooks/whatsapp", "/webhooks/instagram"]) {
  app.get(path, async (req, reply) => {
    const q = req.query as Record<string, string>;
    if (q["hub.mode"] === "subscribe" && verifyTokens.includes(q["hub.verify_token"])) {
      return reply.type("text/plain").send(q["hub.challenge"]);
    }
    return reply.code(403).send();
  });
}

type Log = { error: (...a: any[]) => void; warn: (...a: any[]) => void };

/** WhatsApp: mensagens, status de entrega e ecos (equipe respondendo pelo app). */
function onWhatsApp(body: unknown, log: Log) {
  if (!whatsapp) return log.warn("webhook do WhatsApp recebido, mas o WhatsApp não está configurado");
  body = onlyForPhoneNumber(body, whatsapp.phoneNumberId);
  for (const msg of parseWhatsAppWebhook(body)) {
    engine.receive(msg).catch((err) => log.error(err, "falha ao receber mensagem"));
  }
  for (const st of parseWhatsAppStatuses(body)) {
    if (st.error) log.warn({ para: st.to, mensagem: st.externalId }, `mensagem do WhatsApp não entregue: ${st.error}`);
    store.updateDeliveryStatus(st.externalId, st.status, st.at).catch((err) => log.error(err));
  }
  for (const echo of parseWhatsAppEchoes(body)) onEcho("whatsapp", echo.customerId, echo.externalId, log);
}

/** Instagram: mensagens do Direct, ecos e comentários. */
function onInstagram(body: unknown, log: Log) {
  if (!channels.instagram) return log.warn("webhook do Instagram recebido, mas o Instagram não está configurado");
  const ig = channels.instagram as InstagramClient;
  for (const msg of parseInstagramWebhook(body, igAccountId)) {
    const name = igNames.has(msg.from)
      ? Promise.resolve(igNames.get(msg.from) ?? null)
      : ig
          .getProfile(msg.from)
          .catch(() => ({ name: null, username: null }))
          .then((p) => {
            const n = p.name ?? p.username;
            igNames.set(msg.from, n);
            return n;
          });
    name
      .then((n) => engine.receive({ ...msg, name: n }))
      .catch((err) => log.error(err, "falha ao receber mensagem"));
  }
  for (const echo of parseInstagramEchoes(body)) onEcho("instagram", echo.customerId, echo.externalId, log);
  for (const comment of parseInstagramComments(body, igAccountId)) {
    handleComment(comment, commentTriggers, { store, instagram: ig }).catch((err) => log.error(err, "falha ao responder comentário"));
  }
}

// Responde 200 na hora (a Meta reenvia se demorar) e processa em segundo plano:
// o servidor fica sempre ligado, então o trabalho continua depois da resposta.
app.post("/webhook", async (req, reply) => {
  if (!signatureOk(req)) return reply.code(401).send();
  reply.code(200).send();
  const channel = channelOfWebhook(req.body);
  if (channel === "whatsapp") onWhatsApp(req.body, req.log);
  else if (channel === "instagram") onInstagram(req.body, req.log);
  else req.log.warn({ object: (req.body as any)?.object }, "webhook de um produto desconhecido ignorado");
});
app.post("/webhooks/whatsapp", async (req, reply) => {
  if (!signatureOk(req)) return reply.code(401).send();
  reply.code(200).send();
  onWhatsApp(req.body, req.log);
});
app.post("/webhooks/instagram", async (req, reply) => {
  if (!signatureOk(req)) return reply.code(401).send();
  reply.code(200).send();
  onInstagram(req.body, req.log);
});

// Página para o cliente ligar o próprio WhatsApp no robô (docs/conectar-whatsapp.md).
const connectReady = () =>
  !!(config.META_APP_ID && config.META_APP_SECRET && config.CONECTAR_CHAVE && (config.WHATSAPP_CONFIG_ID || config.INSTAGRAM_CONFIG_ID));
const signupOptions = () => ({
  appId: config.META_APP_ID!,
  appSecret: config.META_APP_SECRET!,
  apiVersion: config.WHATSAPP_API_VERSION,
  apiBase: config.WHATSAPP_API_BASE,
});

app.get("/conectar", async (req, reply) => {
  if (!connectReady()) {
    return reply.code(503).type("text/plain; charset=utf-8").send("Página desligada: faltam APP_ID, APP_SECRET, CONECTAR_CHAVE e WHATSAPP_CONFIG_ID ou INSTAGRAM_CONFIG_ID no servidor.");
  }
  const { chave } = req.query as Record<string, string>;
  if (!keyMatches(chave, config.CONECTAR_CHAVE)) {
    return reply.code(403).type("text/plain; charset=utf-8").send("Link inválido. Peça o link certo para quem te mandou.");
  }
  const [atual, igAtual] = await Promise.all([
    store.getWhatsAppConnection().catch(() => null),
    store.getInstagramConnection().catch(() => null),
  ]);
  return reply.type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(
    renderConnectPage({
      appId: config.META_APP_ID!,
      whatsappConfigId: config.WHATSAPP_CONFIG_ID ?? null,
      instagramConfigId: config.INSTAGRAM_CONFIG_ID ?? null,
      apiVersion: config.WHATSAPP_API_VERSION,
      key: chave,
      agentName: config.AGENT_NAME,
      connected: atual && { displayPhone: atual.displayPhone, verifiedName: atual.verifiedName },
      instagram: igAtual && { username: igAtual.username, pageName: igAtual.pageName },
      qr: await buildQrCodes(atual?.displayPhone, igAtual?.username),
    }),
  );
});

app.post("/conectar/finalizar", async (req, reply) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (!connectReady() || !config.WHATSAPP_CONFIG_ID || !keyMatches(b.chave, config.CONECTAR_CHAVE)) {
    return reply.code(403).send({ erro: "link inválido" });
  }
  if (typeof b.code !== "string" || typeof b.waba_id !== "string") return reply.code(400).send({ erro: "faltou o retorno da Meta" });
  try {
    const conn = await finishSignup(
      {
        code: b.code,
        wabaId: b.waba_id,
        phoneNumberId: typeof b.phone_number_id === "string" ? b.phone_number_id : null,
        coexistence: b.coexistencia === true,
      },
      signupOptions(),
    );
    await store.saveWhatsAppConnection(conn);
    if (whatsapp) {
      whatsapp.setCredentials(conn.token, conn.phoneNumberId);
    } else {
      whatsapp = newWhatsApp(conn.token, conn.phoneNumberId);
      enableWhatsApp(whatsapp);
      req.log.warn("WhatsApp ligado agora: reinicie o servidor para ligar também os avisos da organizadora e o retorno do \"vou pensar\"");
    }
    req.log.info({ phoneNumberId: conn.phoneNumberId, numero: conn.displayPhone, coexistencia: conn.coexistence }, "WhatsApp conectado pela página");
    return reply.send({ ok: true, numero: conn.displayPhone });
  } catch (err) {
    req.log.error(err, "falha ao conectar o WhatsApp");
    return reply.code(502).send({ erro: `a Meta recusou a conexão (${err instanceof Error ? err.message : String(err)})`.slice(0, 300) });
  }
});

// Instagram: a página manda para o login da Meta, e a Meta devolve a pessoa em /conectar/instagram/retorno.
const instagramRedirectUri = () => `${config.PUBLIC_URL.replace(/\/$/, "")}/conectar/instagram/retorno`;

app.get("/conectar/instagram", async (req, reply) => {
  const { chave } = req.query as Record<string, string>;
  if (!connectReady() || !config.INSTAGRAM_CONFIG_ID || !keyMatches(chave, config.CONECTAR_CHAVE)) {
    return reply.code(403).type("text/plain; charset=utf-8").send("Link inválido. Peça o link certo para quem te mandou.");
  }
  return reply.header("Cache-Control", "no-store").redirect(
    instagramLoginUrl({
      appId: config.META_APP_ID!,
      configId: config.INSTAGRAM_CONFIG_ID,
      redirectUri: instagramRedirectUri(),
      state: makeLoginState(config.CONECTAR_CHAVE!),
      apiVersion: config.INSTAGRAM_API_VERSION,
    }),
  );
});

app.get("/conectar/instagram/retorno", async (req, reply) => {
  const q = req.query as Record<string, string>;
  const page = (status: number, title: string, text: string) =>
    reply.code(status).header("Cache-Control", "no-store").type("text/html; charset=utf-8").send(renderResultPage(title, text));
  if (!connectReady() || !config.INSTAGRAM_CONFIG_ID || !loginStateOk(q.state, config.CONECTAR_CHAVE!)) {
    return page(403, "Link vencido", "Abra de novo a página de conexão e clique em Conectar Instagram.");
  }
  if (typeof q.code !== "string" || !q.code) {
    req.log.warn({ erro: q.error, motivo: q.error_reason, detalhe: q.error_description }, "login do Instagram não foi concluído");
    return page(400, "A conexão não foi concluída", "Abra de novo a página de conexão e tente outra vez.");
  }
  try {
    const conn = await finishInstagramSignup(
      q.code,
      { ...signupOptions(), apiVersion: config.INSTAGRAM_API_VERSION, apiBase: config.INSTAGRAM_API_BASE },
      instagramRedirectUri(),
    );
    await store.saveInstagramConnection(conn);
    igAccountId = conn.accountId;
    const ig = channels.instagram as InstagramClient | undefined;
    if (ig) ig.setCredentials(conn.pageId, conn.pageToken);
    else enableInstagram(newInstagram(conn.pageId, conn.pageToken));
    req.log.info({ conta: conn.accountId, usuario: conn.username }, "Instagram conectado pela página");
    return page(200, "Instagram conectado!", `${conn.username ? `O @${conn.username} está` : "Seu Instagram está"} ligado no atendente. Pode fechar esta página.`);
  } catch (err) {
    req.log.error(err, "falha ao conectar o Instagram");
    return page(502, "A Meta recusou a conexão", (err instanceof Error ? err.message : String(err)).slice(0, 300));
  }
});

const shutdown = async () => {
  clearInterval(followupTimer);
  await app.close();
  await engine.idle();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await app.listen({ port: config.PORT, host: "0.0.0.0" });
