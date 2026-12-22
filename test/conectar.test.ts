import { describe, expect, it, vi } from "vitest";
import { finishInstagramSignup, finishSignup, instagramLoginUrl, loginStateOk, makeLoginState } from "../src/channels/embeddedSignup.js";
import { onlyForPhoneNumber, parseWhatsAppWebhook } from "../src/channels/whatsapp.js";
import { buildQrCodes, keyMatches, renderConnectPage, renderResultPage } from "../src/connectPage.js";
import { MemoryStore } from "../src/store/memory.js";

const opts = { appId: "app1", appSecret: "segredo", apiVersion: "v23.0" };

/** Meta falsa: responde por caminho e guarda as chamadas. */
function fakeMeta(routes: Record<string, unknown>) {
  return vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
    const path = new URL(String(url)).pathname.replace("/v23.0", "");
    if (!(path in routes)) return new Response(JSON.stringify({ error: { message: "não existe" } }), { status: 404 });
    return new Response(JSON.stringify(routes[path]));
  });
}
const calls = (f: ReturnType<typeof fakeMeta>) =>
  f.mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${new URL(String(url)).pathname.replace("/v23.0", "")}`);

describe("finishSignup", () => {
  it("número novo: troca o code, inscreve o app e registra o número", async () => {
    const fetchFn = fakeMeta({
      "/oauth/access_token": { access_token: "tok-cliente" },
      "/waba1/subscribed_apps": { success: true },
      "/pn1/register": { success: true },
      "/pn1": { display_phone_number: "+55 41 99999-0000", verified_name: "Zind" },
    });
    const conn = await finishSignup({ code: "c1", wabaId: "waba1", phoneNumberId: "pn1", coexistence: false, pin: "123456" }, { ...opts, fetchFn });
    expect(calls(fetchFn)).toEqual(["GET /oauth/access_token", "POST /waba1/subscribed_apps", "POST /pn1/register", "GET /pn1"]);
    expect(String(fetchFn.mock.calls[0][0])).toContain("client_id=app1&client_secret=segredo&code=c1");
    const reg = fetchFn.mock.calls[2][1]!;
    expect((reg.headers as Record<string, string>).Authorization).toBe("Bearer tok-cliente");
    expect(JSON.parse(reg.body as string)).toEqual({ messaging_product: "whatsapp", pin: "123456" });
    expect(conn).toMatchObject({ phoneNumberId: "pn1", wabaId: "waba1", token: "tok-cliente", displayPhone: "+55 41 99999-0000", coexistence: false, pin: "123456" });
  });

  it("número no app (QR Code): não registra e acha o número pela conta", async () => {
    const fetchFn = fakeMeta({
      "/oauth/access_token": { access_token: "tok" },
      "/waba1/subscribed_apps": { success: true },
      "/waba1/phone_numbers": { data: [{ id: "pn9" }] },
      "/pn9": { display_phone_number: "+55 41 98888-0000" },
    });
    const conn = await finishSignup({ code: "c", wabaId: "waba1", coexistence: true }, { ...opts, fetchFn });
    expect(calls(fetchFn)).not.toContain("POST /pn9/register");
    expect(conn).toMatchObject({ phoneNumberId: "pn9", coexistence: true, pin: null });
  });

  it("sorteia um PIN de 6 dígitos quando não vem um", async () => {
    const fetchFn = fakeMeta({ "/oauth/access_token": { access_token: "t" }, "/w/subscribed_apps": {}, "/p/register": {}, "/p": {} });
    const conn = await finishSignup({ code: "c", wabaId: "w", phoneNumberId: "p", coexistence: false }, { ...opts, fetchFn });
    expect(conn.pin).toMatch(/^\d{6}$/);
  });

  it("para e avisa quando a Meta recusa", async () => {
    const fetchFn = fakeMeta({});
    await expect(finishSignup({ code: "c", wabaId: "w", phoneNumberId: "p", coexistence: false }, { ...opts, fetchFn })).rejects.toThrow(/Meta 404/);
  });
});

describe("onlyForPhoneNumber", () => {
  it("ignora mensagens que chegaram para outro número", () => {
    const change = (id: string, msgId: string) => ({
      value: { metadata: { phone_number_id: id }, messages: [{ from: "5541", id: msgId, timestamp: "1700000000", type: "text", text: { body: "oi" } }] },
    });
    const body = { object: "whatsapp_business_account", entry: [{ changes: [change("pn1", "a"), change("teste", "b")] }] };
    expect(parseWhatsAppWebhook(onlyForPhoneNumber(body, "pn1")).map((m) => m.externalId)).toEqual(["a"]);
  });
});

describe("página /conectar", () => {
  it("só abre com a chave certa", () => {
    expect(keyMatches("abc", "abc")).toBe(true);
    expect(keyMatches("abd", "abc")).toBe(false);
    expect(keyMatches(undefined, "abc")).toBe(false);
    expect(keyMatches("abc", undefined)).toBe(false);
  });

  const base = { appId: "app1", apiVersion: "v23.0", key: "k", agentName: "Ju", connected: null, instagram: null, qr: { whatsapp: null, instagram: null } };

  it("monta o botão oficial da Meta com o app e as configurações", () => {
    const html = renderConnectPage({ ...base, whatsappConfigId: "cfg1", instagramConfigId: "cfg2", connected: { displayPhone: "+55 41 9", verifiedName: "<Zind>" } });
    expect(html).toContain('"waConfigId":"cfg1"');
    expect(html).toContain('"igConfigId":"cfg2"');
    expect(html).toContain("whatsapp_business_app_onboarding");
    expect(html).toContain('id="btn-ig"');
    expect(html).toContain("connect.facebook.net");
    expect(html).toContain("&lt;Zind&gt;");
    expect(html).not.toContain("<Zind>");
    expect(html).toContain("Como funciona");
    expect(html).toContain("O que o robô faz");
    expect(html).toContain("Aparece aqui quando você conectar");
  });

  it("sem configuração do Instagram, não mostra o botão dele", () => {
    const html = renderConnectPage({ ...base, whatsappConfigId: "cfg1", instagramConfigId: null });
    expect(html).not.toContain('id="btn-ig"');
    expect(html).toContain('id="btn-app"');
  });

  it("depois de conectar, mostra os QR Codes do WhatsApp e do Direct", async () => {
    const qr = await buildQrCodes("+55 41 99999-0000", "zindparque");
    expect(qr.whatsapp?.link).toBe("https://wa.me/5541999990000");
    expect(qr.instagram?.link).toBe("https://ig.me/m/zindparque");
    expect(qr.whatsapp?.svg).toContain("<svg");
    const html = renderConnectPage({ ...base, whatsappConfigId: "c", instagramConfigId: "c", qr, instagram: { username: "zindparque", pageName: "Zind" } });
    expect(html).toContain("wa.me/5541999990000");
    expect(html).toContain("@zindparque");
    expect(html).toContain("Imprimir os QR Codes");
    expect(await buildQrCodes(null, null)).toEqual({ whatsapp: null, instagram: null });
  });
});

describe("finishInstagramSignup", () => {
  const volta = "https://robo/conectar/instagram/retorno";

  it("acha a conta do Instagram sem Página do Facebook e inscreve o app nela", async () => {
    const fetchFn = fakeMeta({
      "/oauth/access_token": { access_token: "tok-negocio" },
      "/me/assigned_instagram_accounts": { data: [{ id: "ig1", username: "zindparque" }] },
      "/ig1/subscribed_apps": { success: true },
    });
    const conn = await finishInstagramSignup("c1", { ...opts, fetchFn }, volta);
    expect(calls(fetchFn)).toEqual(["GET /oauth/access_token", "GET /me/assigned_instagram_accounts", "POST /ig1/subscribed_apps"]);
    expect(new URL(String(fetchFn.mock.calls[0][0])).searchParams.get("redirect_uri")).toBe(volta);
    expect((fetchFn.mock.calls[2][1]!.headers as Record<string, string>).Authorization).toBe("Bearer tok-negocio");
    expect(String(fetchFn.mock.calls[2][0])).toContain("subscribed_fields=messages");
    expect(conn).toMatchObject({ pageId: "ig1", pageToken: "tok-negocio", accountId: "ig1", username: "zindparque" });
  });

  it("avisa quando nenhuma conta do Instagram foi autorizada", async () => {
    const fetchFn = fakeMeta({ "/oauth/access_token": { access_token: "t" }, "/me/assigned_instagram_accounts": { data: [] } });
    await expect(finishInstagramSignup("c", { ...opts, fetchFn }, volta)).rejects.toThrow(/Instagram/);
  });
});

describe("login do Instagram", () => {
  it("monta o endereço oficial da Meta e sempre oferece entrar com o Instagram", () => {
    const u = new URL(instagramLoginUrl({ appId: "app1", configId: "cfg2", redirectUri: "https://robo/volta", state: "s1", apiVersion: "v23.0" }));
    expect(u.origin + u.pathname).toBe("https://www.facebook.com/v23.0/dialog/oauth");
    expect(Object.fromEntries(u.searchParams)).toEqual({ client_id: "app1", config_id: "cfg2", redirect_uri: "https://robo/volta", response_type: "code", prompt: "login", state: "s1" });
  });

  it("só aceita a volta de um login que saiu da página há pouco tempo", () => {
    const agora = 1_800_000_000_000;
    const state = makeLoginState("chave", agora);
    expect(loginStateOk(state, "chave", agora + 60_000)).toBe(true);
    expect(loginStateOk(state, "outra", agora + 60_000)).toBe(false);
    expect(loginStateOk(state, "chave", agora + 31 * 60_000)).toBe(false);
    expect(loginStateOk(state.replace(/^\d+/, String(agora + 1)), "chave", agora + 60_000)).toBe(false);
    for (const ruim of [undefined, "", "abc", "123", "123."]) expect(loginStateOk(ruim, "chave", agora)).toBe(false);
  });

  it("a página de resultado não deixa passar HTML", () => {
    expect(renderResultPage("Erro", "<script>x</script>")).not.toContain("<script>");
  });
});

describe("MemoryStore", () => {
  it("guarda o número e o Instagram conectados", async () => {
    const store = new MemoryStore();
    expect(await store.getWhatsAppConnection()).toBeNull();
    const conn = { phoneNumberId: "p", wabaId: "w", token: "t", displayPhone: null, verifiedName: null, coexistence: true, pin: null, connectedAt: new Date() };
    await store.saveWhatsAppConnection(conn);
    expect(await store.getWhatsAppConnection()).toEqual(conn);
    const ig = { pageId: "pg", pageName: null, pageToken: "t", accountId: "ig", username: "z", connectedAt: new Date() };
    await store.saveInstagramConnection(ig);
    expect(await store.getInstagramConnection()).toEqual(ig);
  });
});
