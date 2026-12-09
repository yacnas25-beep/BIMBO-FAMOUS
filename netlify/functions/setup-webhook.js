import { timingSafeEqual } from "node:crypto";

// Служебная функция: подключает вебхук Telegram и показывает его состояние.
// Защищена ключом SETUP_SECRET. Токен бота нигде не показывается.
// Когда вебхук настроен, эту функцию можно оставить (она закрыта ключом) или удалить из репозитория.

const headers = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && timingSafeEqual(x, y);
}

export default async (request) => {
  if (request.method !== "GET") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers });
  }

  const url = new URL(request.url);
  const key = url.searchParams.get("key");

  if (!process.env.SETUP_SECRET || !safeEqual(key, process.env.SETUP_SECRET)) {
    return new Response(JSON.stringify({ error: "Access denied" }), { status: 403, headers });
  }

  const token = process.env.BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const siteUrl = process.env.URL;

  if (!token || !secret || !siteUrl) {
    return new Response(JSON.stringify({ error: "Missing environment variables" }), { status: 500, headers });
  }

  // ?action=info — показать состояние вебхука (адрес, число ожидающих сообщений, последняя ошибка)
  if (url.searchParams.get("action") === "info") {
    const info = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`, {
      signal: AbortSignal.timeout(7000)
    });
    const data = await info.json();
    return new Response(JSON.stringify(data), { status: info.ok ? 200 : 500, headers });
  }

  const webhookUrl = `${siteUrl}/.netlify/functions/telegram-webhook`;

  const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: secret,
      allowed_updates: ["message"]
    }),
    signal: AbortSignal.timeout(7000)
  });

  const result = await response.json();

  return new Response(JSON.stringify(result), {
    status: response.ok ? 200 : 500,
    headers
  });
};
