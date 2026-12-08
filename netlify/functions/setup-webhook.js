export default async (request) => {
  const headers = { "Content-Type": "application/json" };

  if (request.method !== "GET") {
    return new Response(
      JSON.stringify({ error: "Method not allowed" }),
      { status: 405, headers }
    );
  }

  const url = new URL(request.url);
  const key = url.searchParams.get("key");

  if (!process.env.SETUP_SECRET || key !== process.env.SETUP_SECRET) {
    return new Response(
      JSON.stringify({ error: "Access denied" }),
      { status: 403, headers }
    );
  }

  const token = process.env.BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const siteUrl = process.env.URL;

  if (!token || !secret || !siteUrl) {
    return new Response(
      JSON.stringify({ error: "Missing environment variables" }),
      { status: 500, headers }
    );
  }

  const webhookUrl = `${siteUrl}/.netlify/functions/telegram-webhook`;

  const response = await fetch(
    `https://api.telegram.org/bot${token}/setWebhook`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: webhookUrl,
        secret_token: secret,
        allowed_updates: ["message"]
      })
    }
  );

  const result = await response.json();

  return new Response(JSON.stringify(result), {
    status: response.ok ? 200 : 500,
    headers
  });
};
