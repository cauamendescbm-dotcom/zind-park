export type Channel = "whatsapp" | "instagram";
export type ConversationState = "aberta" | "coletando_festa" | "repassada" | "humano";
export type LeadStatus = "novo" | "fechado";
export type MessageAuthor = "cliente" | "agente" | "humano" | "sistema";

export interface Contact {
  id: string;
  name: string | null;
  whatsappId: string | null;
  instagramId: string | null;
  /** Deu permissão para receber campanhas no WhatsApp. */
  waOptIn: boolean;
  /** Pediu para não receber mais campanhas (vale para os dois canais). */
  optOutAt: Date | null;
  tags: string[];
}

export interface Conversation {
  id: string;
  contactId: string;
  channel: Channel;
  state: ConversationState;
  lastInboundAt: Date | null;
  typoUsed: boolean;
  /** Alguém da equipe respondeu direto: o agente fica quieto até este horário. */
  pausedUntil: Date | null;
  /** Contexto do chatbot de intenções (src/bot), guardado como JSON. */
  botState: unknown | null;
}

export interface StoredMessage {
  id: string;
  conversationId: string;
  direction: "in" | "out";
  author: MessageAuthor;
  /** O que foi realmente enviado/recebido (pode conter o errinho). */
  body: string;
  /** O que o agente quis dizer; usado no histórico do modelo. */
  intendedBody: string | null;
  isTypoFix: boolean;
  externalId: string | null;
  createdAt: Date;
}

export interface PartyData {
  customerName: string | null;
  customerContact: string | null;
  desiredDate: string | null;
  desiredTime: string | null;
  /** Idade que o aniversariante vai fazer, como texto ("5 anos", "não é aniversário"). */
  birthdayAge: string | null;
  guests: number | null;
  /** Lounge Térreo, Salão VIP ou "a definir". */
  space: string | null;
  theme: string | null;
  /** Pacote de interesse (só depois que o PDF dos pacotes for cadastrado). */
  packageId: string | null;
}

export interface Lead extends PartyData {
  id: string;
  contactId: string;
  conversationId: string;
  status: LeadStatus;
  packagePrice: number | null;
  source: string;
  handedOffAt: Date | null;
}

export interface Campaign {
  id: string;
  name: string;
  channel: Channel;
  /** WhatsApp: template aprovado na Meta. */
  templateName: string | null;
  templateLang: string | null;
  templateParams: string[];
  /** Foto da promoção (URL pública). */
  imageUrl: string | null;
  /** Instagram: texto enviado. WhatsApp: resumo do template, para o agente saber o que foi enviado. */
  text: string | null;
  tags: string[];
  createdAt: Date;
}

export interface CampaignMetrics {
  alvo: number;
  enviados: number;
  entregues: number;
  lidos: number;
  responderam: number;
  leads: number;
  falhas: number;
}

export interface ImportedContact {
  whatsappId: string;
  name: string | null;
  tags: string[];
  optIn: boolean;
  optInSource: string;
}

export interface AiUsageRecord {
  conversationId: string;
  contactId: string;
  channel: Channel;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  calls: number;
  costUsd: number | null;
}

/**
 * Retorno para quem deu uma desculpa ("vou pensar", "depois te falo").
 * perguntado: o bot perguntou se pode chamar depois. aguardando: o cliente aceitou (ou o retorno é em menos de 24h).
 * recusado: disse que não. respondeu: voltou a conversar antes do retorno. enviado: o retorno saiu.
 * cancelado: pediu para sair das mensagens.
 */
export type FollowupStatus = "perguntado" | "aguardando" | "recusado" | "respondeu" | "enviado" | "cancelado";

export interface Followup {
  contactId: string;
  conversationId: string;
  /** A mensagem do cliente com a desculpa. */
  excuse: string;
  status: FollowupStatus;
  askedAt: Date;
  acceptedAt: Date | null;
  sentAt: Date | null;
}

export type DeliveryStatus = "delivered" | "read" | "failed";

/** Número de WhatsApp conectado pela página /conectar (Embedded Signup da Meta). */
export interface WhatsAppConnection {
  phoneNumberId: string;
  wabaId: string;
  /** Token de integração do negócio que a Meta devolve ao conectar. */
  token: string;
  /** Ex.: +55 41 99999-9999 */
  displayPhone: string | null;
  verifiedName: string | null;
  /** O número continua no app WhatsApp Business (conectado pelo QR Code). */
  coexistence: boolean;
  /** PIN de 6 dígitos da confirmação em duas etapas, usado ao registrar o número. */
  pin: string | null;
  connectedAt: Date;
}

/** Instagram conectado pela página /conectar (login da Meta, sem Página do Facebook). */
export interface InstagramConnection {
  /** Por onde as mensagens saem: a conta do Instagram ou, nas conexões antigas, a Página do Facebook. */
  pageId: string;
  pageName: string | null;
  pageToken: string;
  /** Id da conta do Instagram (para ignorar o que o próprio negócio manda). */
  accountId: string;
  username: string | null;
  connectedAt: Date;
}

export interface Store {
  /** Confere se o banco responde (só o Postgres tem). */
  ping?(): Promise<void>;
  findOrCreateContact(channel: Channel, externalId: string, name?: string | null): Promise<Contact>;
  getContact(id: string): Promise<Contact | null>;
  findOrCreateConversation(contactId: string, channel: Channel): Promise<Conversation>;
  getConversation(id: string): Promise<Conversation | null>;
  updateConversation(
    id: string,
    patch: Partial<Pick<Conversation, "state" | "lastInboundAt" | "typoUsed" | "pausedUntil" | "botState">>,
  ): Promise<void>;
  addMessage(msg: Omit<StoredMessage, "id" | "createdAt">): Promise<StoredMessage>;
  /** Mensagem já processada? (idempotência dos webhooks da Meta) */
  hasExternalMessage(externalId: string): Promise<boolean>;
  recentMessages(conversationId: string, limit: number): Promise<StoredMessage[]>;
  /** Lead aberto (status novo) da conversa, se houver. */
  getOpenLead(conversationId: string): Promise<Lead | null>;
  upsertOpenLead(conversationId: string, contactId: string, source: string, data: Partial<PartyData>): Promise<Lead>;
  closeLead(leadId: string, packagePrice: number | null): Promise<void>;
  addHumanRequest(conversationId: string, reason: string): Promise<void>;
  /** Tokens da IA gastos numa resposta (custo por cliente). */
  recordAiUsage(u: AiUsageRecord): Promise<void>;
  setOptOut(contactId: string): Promise<void>;
  /** Retorno do cliente (um por contato; o novo substitui o antigo). */
  getFollowup(contactId: string): Promise<Followup | null>;
  saveFollowup(f: Followup): Promise<void>;
  /** Retornos aceitos até `acceptedBefore` que ainda não saíram. */
  dueFollowups(acceptedBefore: Date): Promise<Followup[]>;
  /** Número conectado pela página /conectar (o mais recente). */
  getWhatsAppConnection(): Promise<WhatsAppConnection | null>;
  saveWhatsAppConnection(c: WhatsAppConnection): Promise<void>;
  /** Instagram conectado pela página /conectar (o mais recente). */
  getInstagramConnection(): Promise<InstagramConnection | null>;
  saveInstagramConnection(c: InstagramConnection): Promise<void>;

  // Campanhas
  importContact(c: ImportedContact): Promise<Contact>;
  /** WhatsApp: opt-in e sem opt-out. Instagram: falou com o Zind nas últimas 24h e sem opt-out. */
  listAudience(channel: Channel, tagsAny: string[], now: Date): Promise<Contact[]>;
  createCampaign(c: Omit<Campaign, "id" | "createdAt">): Promise<Campaign>;
  recordCampaignSend(s: { campaignId: string; contactId: string; externalId: string | null; error: string | null }): Promise<void>;
  updateDeliveryStatus(externalId: string, status: DeliveryStatus, at: Date): Promise<void>;
  /** Cliente respondeu: marca a campanha mais recente (até 7 dias) que ele recebeu. */
  markCampaignReply(contactId: string, at: Date): Promise<void>;
  markCampaignLead(contactId: string, leadId: string): Promise<void>;
  campaignMetrics(campaignId: string): Promise<CampaignMetrics>;
}

export const emptyPartyData = (): PartyData => ({
  customerName: null,
  customerContact: null,
  desiredDate: null,
  desiredTime: null,
  birthdayAge: null,
  guests: null,
  space: null,
  theme: null,
  packageId: null,
});
