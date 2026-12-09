import { getStore } from "@netlify/blobs";

// Каталог. Цены считаются ТОЛЬКО здесь, на сервере: суммы из браузера игнорируются.
const PRODUCTS = {
  9:  { name: "Майка «That’s hot» pink", price: 2990 },
  10: { name: "Майка «That’s hot» black", price: 2990 },
  11: { name: "Футболка «Swag Princess» white", price: 2490 },
  12: { name: "Футболка «Swag Princess» black", price: 2490 },
  13: { name: "Icon dress black", price: 6990 },
  14: { name: "Icon dress pink", price: 6990 },
  15: { name: "Gam set (Leopard)", price: 4490 }
};

const SIZES = ["S", "M"];
const BOT_USERNAME = "BIMBO_Famous_Bot";
const ORDER_TTL_MS = 48 * 60 * 60 * 1000; // ссылка на заказ живёт 48 часов
const MAX_LINES = 30;
const MAX_QTY = 20;
const MAX_BODY = 10000;
const MAX_ORDERS_PER_HOUR = 15; // с одного адреса

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });

// Запросы принимаем только с нашего же сайта (браузер присылает заголовок Origin).
function sameOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const host = new URL(origin).host;
    const allowed = [new URL(request.url).host];
    if (process.env.URL) allowed.push(new URL(process.env.URL).host);
    return allowed.includes(host);
  } catch {
    return false;
  }
}

// Мягкое ограничение частоты: не больше MAX_ORDERS_PER_HOUR заказов в час с одного адреса.
// Адрес хранится только в виде короткого хеша.
async function allowOrder(request, context) {
  try {
    const ip =
      (context && context.ip) ||
      request.headers.get("x-nf-client-connection-ip") ||
      (request.headers.get("x-forwarded-for") || "").split(",")[0].trim();

    // Если адрес определить не удалось, ограничение не применяем (чтобы не задеть всех покупателей сразу).
    if (!ip) return true;

    const bytes = new TextEncoder().encode(ip + ":bimbo");
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hash = [...new Uint8Array(digest)]
      .map(b => b.toString(16).padStart(2, "0"))
      .join("")
      .slice(0, 16);
    const key = `${hash}-${new Date().toISOString().slice(0, 13)}`;
    const store = getStore({ name: "bimbo-ratelimit", consistency: "strong" });
    const count = Number(await store.get(key)) || 0;
    if (count >= MAX_ORDERS_PER_HOUR) return false;
    await store.set(key, String(count + 1));
    return true;
  } catch (error) {
    console.error("Rate limit check failed:", error && error.message);
    return true; // сбой счётчика не должен ломать покупки
  }
}

export default async (request, context) => {
  if (request.method !== "POST") {
    return json({ error: "Используйте POST" }, 405);
  }

  if (!sameOrigin(request)) {
    return json({ error: "Запрос отклонён" }, 403);
  }

  let body;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY) {
      return json({ error: "Слишком большой запрос" }, 413);
    }
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Некорректный запрос" }, 400);
  }

  try {
    const cart = body && body.cart;

    if (!Array.isArray(cart) || cart.length === 0 || cart.length > MAX_LINES) {
      return json({ error: "Корзина пуста или содержит слишком много позиций" }, 400);
    }

    // Проверяем позиции и объединяем одинаковые (тот же товар и размер).
    const lines = new Map();

    for (const item of cart) {
      if (!item || typeof item !== "object") {
        return json({ error: "Некорректные данные товара" }, 400);
      }

      const id = Number(item.id);
      const quantity = Number(item.q);
      const size = String(item.s || "");
      const product = PRODUCTS[id];

      if (
        !product ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > MAX_QTY ||
        !SIZES.includes(size)
      ) {
        return json({ error: "Некорректные данные товара" }, 400);
      }

      const key = `${id}-${size}`;
      const prev = lines.get(key);
      const total = (prev ? prev.quantity : 0) + quantity;

      if (total > MAX_QTY) {
        return json({ error: "Слишком большое количество одного товара" }, 400);
      }

      lines.set(key, {
        id,
        name: product.name,
        price: product.price,
        size,
        quantity: total
      });
    }

    const items = [...lines.values()];
    const total = items.reduce((sum, i) => sum + i.price * i.quantity, 0);

    if (!(await allowOrder(request, context))) {
      return json({ error: "Слишком много заказов. Попробуйте чуть позже." }, 429);
    }

    const orderId = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
    const now = Date.now();

    const order = {
      orderId,
      items,
      total,
      status: "awaiting_customer",
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ORDER_TTL_MS).toISOString()
    };

    const store = getStore({ name: "bimbo-orders", consistency: "strong" });
    await store.setJSON(orderId, order);

    return json({
      success: true,
      orderId,
      telegramUrl: `https://t.me/${BOT_USERNAME}?start=${orderId}`,
      total,
      expiresAt: order.expiresAt
    });
  } catch (error) {
    console.error("Create order error:", error && error.message);
    return json({ error: "Не удалось создать заказ. Попробуйте ещё раз." }, 500);
  }
};
