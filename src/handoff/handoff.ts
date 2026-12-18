import { formatPrice, type PartyPackage } from "../agent/knowledge.js";
import type { StaffAlertKind, StaffNotifier } from "../channels/types.js";
import type { Lead, PartyData } from "../store/types.js";

/** Dados que o agente com IA precisa coletar antes de repassar a festa. */
export const REQUIRED_FIELDS: { key: keyof PartyData; label: string }[] = [
  { key: "customerName", label: "nome" },
  { key: "customerContact", label: "contato" },
  { key: "desiredDate", label: "data desejada" },
  { key: "desiredTime", label: "horário" },
  { key: "birthdayAge", label: "idade do aniversariante" },
  { key: "guests", label: "número de convidados" },
  { key: "space", label: "espaço" },
  { key: "theme", label: "tema" },
];

/** Com os pacotes cadastrados: data, convidados e tema (pacote e valores a equipe de festas apresenta). */
export const REQUIRED_WITH_PACKAGES: { key: keyof PartyData; label: string }[] = [
  { key: "customerName", label: "nome" },
  { key: "customerContact", label: "contato" },
  { key: "desiredDate", label: "data desejada" },
  { key: "guests", label: "número de convidados" },
  { key: "theme", label: "tema" },
];

export function missingFields(lead: PartyData | null, hasPackages = false): string[] {
  const required = hasPackages ? REQUIRED_WITH_PACKAGES : REQUIRED_FIELDS;
  return required.filter((f) => !lead || lead[f.key] === null || lead[f.key] === undefined || lead[f.key] === "").map((f) => f.label);
}

/** "30 (menores de 4 anos: 5)": a Zind pediu os convidados separados por idade. */
const guestsText = (guests: number | null, under4?: string) =>
  under4 === undefined ? show(guests) : `${show(guests)} (${/^\d+$/.test(under4) ? `menores de 4 anos: ${under4}` : under4})`;

const show = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? "não informado" : String(v));

/** Mensagem que a organizadora recebe quando uma festa é repassada. */
export function formatLeadForOrganizer(lead: Lead, pkg: PartyPackage | undefined, channelLabel: string, under4?: string): string {
  const lines = [
    "🎉 Novo lead de festa (Zind)",
    "",
    `Cliente: ${show(lead.customerName)}`,
    `Contato: ${show(lead.customerContact)}`,
    `Data desejada: ${show(lead.desiredDate)}`,
    // Horário e espaço a equipe combina com o cliente: só aparecem se ele já tiver dito.
    ...(lead.desiredTime ? [`Horário: ${lead.desiredTime}`] : []),
    `Aniversariante: ${show(lead.birthdayAge)}`,
    `Convidados: ${guestsText(lead.guests, under4)}`,
    ...(lead.space ? [`Espaço: ${lead.space}`] : []),
    `Tema: ${show(lead.theme)}`,
  ];
  if (pkg || lead.packageId) {
    lines.push(`Pacote: ${pkg?.name ?? lead.packageId}`, `Valor: ${formatPrice(pkg?.price)}`);
  }
  lines.push(`Canal: ${channelLabel}`, "", "O cliente já foi avisado que você vai entrar em contato.");
  return lines.join("\n");
}

/** Parâmetros na ordem do template `novo_lead_festa` (ver docs/templates-meta.md). */
export function leadTemplateParams(lead: Lead, pkg: PartyPackage | undefined, under4?: string): string[] {
  return [
    show(lead.customerName),
    show(lead.customerContact),
    show(lead.desiredDate),
    show(lead.desiredTime),
    show(lead.birthdayAge),
    guestsText(lead.guests, under4),
    show(lead.space),
    show(lead.theme),
    pkg ? `${pkg.name} (${formatPrice(pkg.price)})` : "a definir",
  ];
}

export function formatHumanRequest(reason: string, customerName: string | null, contact: string): string {
  return [
    "❓ Cliente precisa de ajuda (Zind)",
    "",
    `Cliente: ${customerName ?? "sem nome"}`,
    `Contato: ${contact}`,
    `Motivo: ${reason}`,
    "",
    "O cliente foi avisado que a equipe vai responder. Fale com ele direto, por favor.",
  ].join("\n");
}

export function humanRequestTemplateParams(reason: string, customerName: string | null, contact: string): string[] {
  return [customerName ?? "sem nome", contact, reason];
}

export async function notifySafely(
  notifier: StaffNotifier,
  kind: StaffAlertKind,
  message: string,
  params: string[],
) {
  try {
    await notifier.notifyOrganizer(kind, message, params);
    return true;
  } catch (err) {
    console.error("[handoff] falha ao avisar a organizadora:", err);
    return false;
  }
}
