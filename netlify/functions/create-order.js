import { getStore } from "@netlify/blobs";

const PRODUCTS = {
  9:  { name: "Майка «That’s hot» pink", price: 2990 },
  10: { name: "Майка «That’s hot» black", price: 2990 },
  11: { name: "Футболка «Swag Princess» white", price: 2490 },
  12: { name: "Футболка «Swag Princess» black", price: 2490 },
  13: { name: "Icon dress black", price: 6990 },
  14: { name: "Icon dress pink", price: 6990 },
  15: { name: "Gam set (Leopard)", price: 4490 }
};

export default async (request) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json"
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }

  if (request.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Используйте POST" }),
      { status: 405, headers }
    );
  }

  try {
    const body = await request.json();
    const cart = body.cart;

    if (!Array.isArray(cart) || cart.length === 0 || cart.length > 30) {
      return new Response(
        JSON.stringify({ error: "Корзина пуста или содержит слишком много позиций" }),
        { status: 400, headers }
      );
    }

    const items = [];
    let total = 0;

    for (const item of cart) {
      const product = PRODUCTS[Number(item.id)];
      const quantity = Number(item.q);
      const size = String(item.s || "");

      if (
        !product ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > 20 ||
        !["S", "M"].includes(size)
      ) {
        return new Response(
          JSON.stringify({ error: "Некорректные данные товара" }),
          { status: 400, headers }
        );
      }

      items.push({
        id: Number(item.id),
        name: product.name,
        price: product.price,
        size,
        quantity
      });

      total += product.price * quantity;
    }

    const orderId = crypto.randomUUID().replace(/-/g, "").slice(0, 20);

    const order = {
      orderId,
      items,
      total,
      status: "awaiting_customer",
      createdAt: new Date().toISOString()
    };

    const store = getStore("bimbo-orders");
    await store.setJSON(orderId, order);

    const botUsername = "BIMBO_Famous_Bot";
    const telegramUrl =
      `https://t.me/${botUsername}?start=${orderId}`;

    return new Response(
      JSON.stringify({ success: true, orderId, telegramUrl, total }),
      { status: 200, headers }
    );

  } catch (error) {
    console.error("Create order error:", error);

    return new Response(
      JSON.stringify({ error: "Не удалось создать заказ. Попробуйте ещё раз." }),
      { status: 500, headers }
    );
  }
};
