import { getStore } from "@netlify/blobs";

const orders = getStore("bimbo-orders");
const sessions = getStore("bimbo-telegram-sessions");
const processed = getStore("bimbo-telegram-updates");

async function telegram(method, data) {
  const response = await fetch(
    `https://api.telegram.org/bot${process.env.BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }
  );

  const result = await response.json();

  if (!result.ok) {
    throw new Error(result.description || "Telegram API error");
  }

  return result;
}

function safe(value) {
  return String(value || "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

async function reply(chatId, text) {
  return telegram("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML"
  });
}

function normalizeCity(city) {
  return String(city || "")
    .toLowerCase()
    .replace(/^г(?:ород)?\.?\s*/, "")
    .trim()
    .replace(/\s+/g, " ");
}

export default async (request) => {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const token = process.env.BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const owner = process.env.OWNER_CHAT_ID;
  const payment = process.env.PAYMENT_DETAILS;

  if (!token || !secret || !owner || !payment) {
    console.error("BIMBO: не настроены переменные Netlify");
    return new Response("Bot settings incomplete", { status: 500 });
  }

  if (
    request.headers.get("x-telegram-bot-api-secret-token") !== secret
  ) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const update = await request.json();

    if (!update.message) {
      return new Response("OK");
    }

    const updateKey = String(update.update_id);

    if (await processed.get(updateKey)) {
      return new Response("OK");
    }

    const message = update.message;
    const chatId = message.chat.id;
    const user = message.from;
    const text = (message.text || "").trim();

    if (message.chat.type !== "private") {
      return new Response("OK");
    }

    const sessionKey = String(chatId);

    // Начало оформления заказа
    if (text.startsWith("/start")) {
      const orderId = text.split(/\s+/)[1];

      if (!orderId || !/^[a-f0-9]{20}$/i.test(orderId)) {
        await reply(
          chatId,
          "Привет, кисунь! 💗\n\nЧтобы оформить заказ, выбери понравившиеся вещи на сайте BIMBO и нажми кнопку заказа в Telegram. 🐆"
        );

        await processed.set(updateKey, "1");
        return new Response("OK");
      }

      const order = await orders.get(orderId, { type: "json" });

      if (!order) {
        await reply(
          chatId,
          "Кисунь, не получилось найти твою корзину. 💌\n\nВернись, пожалуйста, на сайт BIMBO и попробуй оформить заказ ещё раз."
        );

        await processed.set(updateKey, "1");
        return new Response("OK");
      }

      if (order.telegramChatId && order.telegramChatId !== chatId) {
        await reply(
          chatId,
          "Кисунь, этот заказ уже привязан к другому чату. Если это ошибка, вернись на сайт и создай новый заказ. 💗"
        );

        await processed.set(updateKey, "1");
        return new Response("OK");
      }

      order.telegramChatId = chatId;
      order.customerTelegramId = user.id;
      order.status = "collecting_customer_data";

      await orders.setJSON(orderId, order);

      await sessions.setJSON(sessionKey, {
        orderId,
        userId: user.id,
        step: "name"
      });

      await reply(
        chatId,
        "Для начала познакомимся поближе! 🐆\n\nНапиши, пожалуйста, своё имя и фамилию, кисунь. ❤️"
      );

      await processed.set(updateKey, "1");
      return new Response("OK");
    }

    const session = await sessions.get(sessionKey, {
      type: "json"
    });

    if (!session || session.userId !== user.id) {
      await reply(
        chatId,
        "Кисунь, чтобы оформить заказ, сначала выбери товары на сайте BIMBO и перейди в нашего бота по кнопке заказа. 💗"
      );

      await processed.set(updateKey, "1");
      return new Response("OK");
    }

    if (session.step === "done") {
      await reply(
        chatId,
        "Кисунь, твой чек уже получен и передан менеджеру! ❤️ Скоро с тобой свяжутся."
      );

      await processed.set(updateKey, "1");
      return new Response("OK");
    }

    const order = await orders.get(session.orderId, {
      type: "json"
    });

    if (!order) {
      await reply(
        chatId,
        "Кисунь, не удалось найти заказ. Давай попробуем оформить его заново на сайте BIMBO. 💗"
      );

      await processed.set(updateKey, "1");
      return new Response("OK");
    }

    // Имя
    if (session.step === "name" && text.length >= 2) {
      session.name = text.slice(0, 100);
      session.step = "phone";

      await sessions.setJSON(sessionKey, session);

      await reply(
        chatId,
        "Кисунь, а теперь оставь, пожалуйста, свой номер телефона 💌\n\nОн понадобится нам, чтобы менеджер могла связаться с тобой по поводу твоей посылочки."
      );
    }

    // Телефон
    else if (session.step === "phone" && text.length >= 5) {
      session.phone = text.slice(0, 40);
      session.step = "city";

      await sessions.setJSON(sessionKey, session);

      await reply(
        chatId,
        "Спасибо, красотка! 💗\n\nНапиши, пожалуйста, свой город полностью. Например: Калининград, Советск, Зеленоградск или Москва. 🐆"
      );
    }

    // Город
    else if (session.step === "city" && text.length >= 2) {
      session.city = text.slice(0, 100);
      session.step = "address";

      await sessions.setJSON(sessionKey, session);

      await reply(
        chatId,
        "И последний штрих, кисунь! 💗\n\nНапиши, пожалуйста, название улицы и номер дома, чтобы мы знали, куда отправить твою посылочку. 📦🐆"
      );
    }

    // Улица и номер дома
    else if (session.step === "address" && text.length >= 3) {
      session.address = text.slice(0, 200);

      const city = normalizeCity(session.city);

      const isKaliningrad = city === "калининград";
      const freeDelivery = isKaliningrad || order.total >= 5000;

      order.customer = {
        name: session.name,
        phone: session.phone,
        city: session.city,
        address: session.address,
        telegramId: user.id,
        username: user.username || ""
      };

      order.delivery = freeDelivery
        ? "Бесплатно"
        : "От 300 ₽. Точную стоимость сообщит менеджер отдельно.";

      order.status = "awaiting_payment";

      await orders.setJSON(session.orderId, order);

      session.step = "receipt";
      await sessions.setJSON(sessionKey, session);

      await reply(
        chatId,
        `Кисунь, к оплате сумма: <b>${order.total} ₽</b> 💗\n\n` +
        `Твоя посылочка уже собирается и готова улететь к тебе! 📦\n\n` +
        `<b>Реквизиты для оплаты:</b>\n\n` +
        `${safe(payment)}\n\n` +
        `После оплаты пришли, пожалуйста, скриншот чека прямо сюда, в чат с ботом.\n\n` +
        `Как только увидим оплату и проверим её — передадим твой заказ в сборку. 🐆`
      );
    }

    // Получение чека
    else if (
      session.step === "receipt" &&
      (
        message.photo ||
        (
          message.document &&
          message.document.mime_type &&
          message.document.mime_type.startsWith("image/")
        )
      )
    ) {
      const photo = message.photo
        ? message.photo[message.photo.length - 1]
        : null;

      const username = user.username
        ? "@" + safe(user.username)
        : "Не указан";

      const profile = `tg://user?id=${user.id}`;

      const items = order.items.map(item =>
        `• ${safe(item.name)}, размер ${safe(item.size)}, ` +
        `${item.quantity} шт. × ${item.price} ₽`
      ).join("\n");

      const managerMessage =
        `🐆 <b>НОВЫЙ ЗАКАЗ BIMBO</b>\n\n` +
        `<b>Номер заказа:</b> ${safe(session.orderId)}\n` +
        `<b>Имя:</b> ${safe(session.name)}\n` +
        `<b>Телефон:</b> ${safe(session.phone)}\n` +
        `<b>Город:</b> ${safe(session.city)}\n` +
        `<b>Адрес:</b> ${safe(session.address)}\n` +
        `<b>Telegram:</b> ${username}\n` +
        `<b>Профиль:</b> <a href="${profile}">Открыть профиль</a>\n\n` +
        `<b>Товары:</b>\n${items}\n\n` +
        `<b>Сумма товаров:</b> ${order.total} ₽\n` +
        `<b>Доставка:</b> ${safe(order.delivery)}\n\n` +
        `📸 Покупатель прислал скриншот оплаты.\n` +
        `Пожалуйста, проверь поступление денег вручную.`;

      await telegram("sendMessage", {
        chat_id: owner,
        text: managerMessage,
        parse_mode: "HTML"
      });

      if (photo) {
        await telegram("sendPhoto", {
          chat_id: owner,
          photo: photo.file_id,
          caption: "Скриншот оплаты BIMBO 🐆"
        });
      } else {
        await telegram("sendDocument", {
          chat_id: owner,
          document: message.document.file_id,
          caption: "Скриншот оплаты BIMBO 🐆"
        });
      }

      order.status = "awaiting_manager_review";
      order.receiptFileId = photo
        ? photo.file_id
        : message.document.file_id;

      await orders.setJSON(session.orderId, order);

      session.step = "done";
      await sessions.setJSON(sessionKey, session);

      await reply(
        chatId,
        "Спасибо, кисунь! 💗\n\nСкриншот получила и передала менеджеру. Она проверит оплату и свяжется с тобой. Твоя посылочка уже совсем близко! 📦🐆"
      );
    }

    else if (session.step === "receipt") {
      await reply(
        chatId,
        "Кисунь, пришли, пожалуйста, именно скриншот или фотографию чека об оплате. 💗"
      );
    }

    else {
      await reply(
        chatId,
        "Кисунь, кажется, я не совсем поняла ответ. Давай попробуем ещё раз! ❤️"
      );
    }

    await processed.set(updateKey, "1");
    return new Response("OK");

  } catch (error) {
    console.error("BIMBO webhook error:", error);
    return new Response("Temporary error", { status: 500 });
  }
};
