import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { InstagramConnection, WhatsAppConnection } from "../store/types.js";

/**
 * Cadastro incorporado (Embedded Signup) da Meta: o jeito oficial de o cliente ligar o WhatsApp
 * dele no robô. A página /conectar abre a janela da Meta; quando o cliente termina, a página manda
 * para cá o `code` e os ids do número, e aqui o servidor:
 *   1. troca o `code` pelo token do negócio do cliente;
 *   2. inscreve o app do Zind na conta do WhatsApp dele (para os webhooks chegarem aqui);
 *   3. registra o número na Cloud API (menos no modo coexistência, em que o número segue no app).
 */
export interface SignupOptions {
  appId: string;
  appSecret: string;
  apiVersion: string;
  /** Padrão: https://graph.facebook.com (troque só em testes locais). */
  apiBase?: string;
  fetchFn?: typeof fetch;
}

export interface SignupInput {
  code: string;
  wabaId: string;
  /** Pode vir vazio no modo coexistência: aí pegamos o primeiro número da conta. */
  phoneNumberId?: string | null;
  coexistence: boolean;
  /** PIN para registrar o número (6 dígitos). Vazio = sorteia um. */
  pin?: string | null;
}

/** Chamada à Graph API da Meta; erro vira mensagem legível. */
function graph(opts: SignupOptions) {
  const fetchFn = opts.fetchFn ?? fetch;
  const base = `${opts.apiBase ?? "https://graph.facebook.com"}/${opts.apiVersion}`;
  return async (path: string, init: { method?: string; token?: string; body?: unknown } = {}) => {
    const res = await fetchFn(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Meta ${res.status} em ${path.split("?")[0]}: ${JSON.stringify(json?.error?.message ?? json)}`);
    return json;
  };
}

/** Troca o `code` do login da Meta pelo token. */
async function exchangeCode(call: ReturnType<typeof graph>, opts: SignupOptions, code: string, redirectUri?: string): Promise<string> {
  const q = new URLSearchParams({ client_id: opts.appId, client_secret: opts.appSecret, code, ...(redirectUri ? { redirect_uri: redirectUri } : {}) });
  const { access_token: token } = await call(`/oauth/access_token?${q}`);
  if (!token) throw new Error("a Meta não devolveu o token");
  return token;
}

export async function finishSignup(input: SignupInput, opts: SignupOptions): Promise<WhatsAppConnection> {
  const call = graph(opts);
  const token = await exchangeCode(call, opts, input.code);

  await call(`/${input.wabaId}/subscribed_apps`, { method: "POST", token });

  let phoneNumberId = input.phoneNumberId || null;
  if (!phoneNumberId) {
    const list = await call(`/${input.wabaId}/phone_numbers?fields=id`, { token });
    phoneNumberId = list?.data?.[0]?.id ?? null;
    if (!phoneNumberId) throw new Error("a conta do WhatsApp não tem número");
  }

  let pin: string | null = null;
  if (!input.coexistence) {
    pin = input.pin && /^\d{6}$/.test(input.pin) ? input.pin : String(randomInt(0, 1e6)).padStart(6, "0");
    await call(`/${phoneNumberId}/register`, { method: "POST", token, body: { messaging_product: "whatsapp", pin } });
  }

  const info = await call(`/${phoneNumberId}?fields=display_phone_number,verified_name`, { token }).catch(() => ({}));

  return {
    phoneNumberId,
    wabaId: input.wabaId,
    token,
    displayPhone: info?.display_phone_number ?? null,
    verifiedName: info?.verified_name ?? null,
    coexistence: input.coexistence,
    pin,
    connectedAt: new Date(),
  };
}

/** Endereço do login oficial da Meta para o Instagram ("login unificado": entra com o Instagram ou com o Facebook). */
export function instagramLoginUrl(o: { appId: string; configId: string; redirectUri: string; state: string; apiVersion: string }): string {
  const q = new URLSearchParams({
    client_id: o.appId,
    config_id: o.configId,
    redirect_uri: o.redirectUri,
    response_type: "code",
    // Sempre mostra a opção do Instagram, mesmo com um Facebook já aberto no navegador.
    prompt: "login",
    state: o.state,
  });
  return `https://www.facebook.com/${o.apiVersion}/dialog/oauth?${q}`;
}

const STATE_TTL_MS = 30 * 60_000;
const stateSignature = (issuedAt: string, secret: string) =>
  createHmac("sha256", secret).update(`instagram:${issuedAt}`).digest("hex");

/** Selo do pedido de login: na volta, prova que ele saiu da página /conectar há pouco tempo. */
export function makeLoginState(secret: string, now = Date.now()): string {
  return `${now}.${stateSignature(String(now), secret)}`;
}

export function loginStateOk(state: unknown, secret: string, now = Date.now()): boolean {
  if (typeof state !== "string") return false;
  const [issuedAt, signature] = state.split(".");
  if (!/^\d+$/.test(issuedAt) || !signature) return false;
  const age = now - Number(issuedAt);
  if (age < 0 || age > STATE_TTL_MS) return false;
  const a = Buffer.from(signature);
  const b = Buffer.from(stateSignature(issuedAt, secret));
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Instagram: o cliente entra com o Instagram (ou o Facebook) no login da Meta e escolhe a conta
 * profissional. Não precisa de Página do Facebook. Aqui o servidor troca o `code` pelo token (que não
 * vence), acha a conta autorizada e inscreve o app nela (para as mensagens do Direct chegarem no webhook).
 */
export async function finishInstagramSignup(code: string, opts: SignupOptions, redirectUri: string): Promise<InstagramConnection> {
  const call = graph(opts);
  const token = await exchangeCode(call, opts, code, redirectUri);
  const accounts = await call(`/me/assigned_instagram_accounts?fields=id,username`, { token });
  const account = accounts?.data?.[0];
  if (!account?.id) throw new Error("nenhuma conta profissional do Instagram foi autorizada");
  await call(`/${account.id}/subscribed_apps?subscribed_fields=messages,messaging_postbacks,comments`, { method: "POST", token });
  return {
    // Neste login as mensagens saem pela própria conta do Instagram, no lugar da Página.
    pageId: account.id,
    pageName: null,
    pageToken: token,
    accountId: account.id,
    username: account.username ?? null,
    connectedAt: new Date(),
  };
}
