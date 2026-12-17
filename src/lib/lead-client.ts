// Клиентская отправка заявки на /api/lead.
//
// Эндпоинт отвечает не только 200: 429 — превышен лимит заявок с адреса,
// 400/422 — некорректное тело. Формы обязаны показывать экран «успешно»
// ТОЛЬКО при ok-ответе, поэтому отправка вынесена сюда: один разбор ответа
// и один набор текстов ошибок на все формы сайта.

import { CONTACTS } from "@/lib/site";
import { typo } from "@/lib/typo";

export type LeadError = "rate_limited" | "failed";

export type LeadPayload = {
  name: string;
  phone: string;
  comment?: string;
  source: string;
  /** honeypot: у человека всегда пустой */
  company?: string;
};

export const LEAD_ERROR_TEXT: Record<LeadError, string> = {
  rate_limited: typo(
    `Слишком много заявок с вашего адреса. Попробуйте позже или позвоните нам: ${CONTACTS.phones[0]}.`,
  ),
  failed: typo(
    `Не удалось отправить заявку. Попробуйте ещё раз или позвоните: ${CONTACTS.phones[0]}.`,
  ),
};

const LEAD_EVENTS: ReadonlyMap<string, string> = new Map([
  ["Заявка «Заказать звонок» (модалка)", "mayak_lead_callback"],
  ["Заявка «Получить расчёт» (модалка КП)", "mayak_lead_quote"],
  ["Заявка из Конструктора (бытовка)", "mayak_lead_configurator"],
  ["Заявка «Подобрать решение» (модалка)", "mayak_lead_solution"],
]);

function trackAcceptedLead(source: string) {
  const analytics = window as Window & {
    ym?: (id: number, method: "reachGoal", goal: string) => void;
    gtag?: (command: "event", event: string, params: { lead_type: string }) => void;
  };
  const id = Number(document.getElementById("yandex-metrika")?.dataset.counterId);
  const event = LEAD_EVENTS.get(source) ?? "mayak_lead_other";
  try {
    if (Number.isSafeInteger(id) && id > 0) {
      analytics.ym?.(id, "reachGoal", event);
    }
    analytics.gtag?.("event", "generate_lead", { lead_type: event });
  } catch {
    // Аналитика не влияет на результат отправки формы.
  }
}

/** Отправляет заявку. Возвращает null при успехе или код ошибки. */
export async function sendLead(payload: LeadPayload): Promise<LeadError | null> {
  try {
    const response = await fetch("/api/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        page: typeof window !== "undefined" ? window.location.pathname : "",
        utm: typeof window !== "undefined" ? window.location.search : "",
      }),
    });

    if (response.ok) {
      if (!payload.company) trackAcceptedLead(payload.source);
      return null;
    }
    return response.status === 429 ? "rate_limited" : "failed";
  } catch {
    // Сеть недоступна / запрос заблокирован.
    return "failed";
  }
}
