import { getStore } from "@netlify/blobs";
import { timingSafeEqual } from "node:crypto";

const FREE_DELIVERY_FROM = 5000; // бесплатная доставка от этой суммы товаров
const DELIVERY_FROM = 300;       // иначе доставка «от 300 ₽»
const ORDER_TTL_MS = 48 * 60 * 60 * 1000;

// ---------- вспомогательные функции ----------

function stores() {
  // Хранилища открываем внутри обработчика, режим strong — чтобы бот сразу видел свежие данные.
  return {
    orders: getStore({ name: "bimbo-orders", consistency: "strong" }),
    sessions: getStore({ name: "bimbo-telegram-sessions", consistency: "strong" })
  };
}

function safe(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

function money(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " ₽";
}

async function telegram(method, data) {
  let response;
  try {
    response = await fetch(
      `https://api.telegram.org/bot${process.env.BOT_TOKEN}/${method}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(7000)
      }
    );
  } catch (error) {
    throw new Error(`${method}: ${error && error.name === "TimeoutError" ? "timeout" : "network error"}`);
  }

  let result = {};
  try {
    result = await response.json();
  } catch {
    // ответ не JSON
  }

  if (!result.ok) {
    throw new Error(`${method}: ${result.description || "Telegram API error"}`);
  }

  return result;
}

const reply = (chatId, text) =>
  telegram("sendMessage", { chat_id: chatId, text, parse_mode: "HTML" });

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && timingSafeEqual(x, y);
}

// ---------- город и доставка ----------

function cleanCity(city) {
  return String(city || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .trim()
    // убираем «г.», «г », «гор.», «город » в начале (но «Гусев» остаётся «Гусев»)
    .replace(/^(?:город\s+|гор\.\s*|г\.\s*|г\s+)/, "")
    .replace(/[^a-zа-я0-9\- ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Бесплатно только по городу Калининграду.
function isKaliningrad(city) {
  const c = cleanCity(city);
  return c === "калининград" || c === "kaliningrad";
}

// «Калининград, центр» / «Калининградская область» — просим указать только город.
function needsCityClarification(city) {
  const c = cleanCity(city);
  return (
    (c.startsWith("калининград") && c !== "калининград") ||
    (c.startsWith("kaliningrad") && c !== "kaliningrad")
  );
}

function calcDelivery(order, city) {
  const kaliningrad = isKaliningrad(city);
  const free = kaliningrad || order.total >= FREE_DELIVERY_FROM;
  return {
    free,
    reason: kaliningrad ? "kaliningrad" : order.total >= FREE_DELIVERY_FROM ? "sum" : "",
    text: free
      ? "бесплатно"
      : `от ${DELIVERY_FROM} ₽ — окончательную стоимость уточнит менеджер`
  };
}

// ---------- проверка ответов ----------

function validName(text) {
  const words = text.split(/\s+/).filter(Boolean);
  return text.length >= 3 && text.length <= 100 && words.length >= 2 && /[a-zа-яё]/i.test(text);
}

function normalizePhone(text) {
  let digits = String(text || "").replace(/\D/g, "");
  if (digits.length === 11 && digits[0] === "8") digits = "7" + digits.slice(1);
  if (digits.length === 10) digits = "7" + digits;
  return digits.length >= 11 && digits.length <= 15 ? "+" + digits : null;
}

// ---------- тексты ----------

const PROMPTS = {
  name: "Напиши, пожалуйста, своё имя и фамилию, кисунь. ❤️",
  phone:
    "Кисунь, а теперь оставь, пожалуйста, свой номер телефона 💌\n\nОн понадобится нам, чтобы менеджер могла связаться с тобой по поводу твоей посылочки.",
  city:
    "Напиши, пожалуйста, свой город — только название. Например: Калининград, Светлогорск или Москва. 🐆",
  address:
    "И последний штрих, кисунь! 💗\n\nНапиши, пожалуйста, название улицы и номер дома, чтобы мы знали, куда отправить твою посылочку. 📦🐆"
};

const RETRY = {
  name: "Кисунь, напиши, пожалуйста, имя и фамилию полностью, например: Анна Иванова. 💗",
  phone: "Кисунь, не получилось распознать номер. Напиши его, пожалуйста, в формате +7 900 000 00 00. 📱",
  city: "Кисунь, напиши, пожалуйста, название города. 💗",
  address: "Кисунь, напиши, пожалуйста, улицу и номер дома. 💗"
};

function itemLines(order) {
  return order.items
    .map(i =>
      `• ${safe(i.name)}, размер ${safe(i.size)} × ${i.quantity} — ${money(i.price * i.quantity)}`
    )
    .join("\n");
}

function paymentMessage(order, payment, delivery) {
  const deliveryLine = delivery.free
    ? "бесплатно 🎁"
    : `${safe(delivery.text)}. Доставка оплачивается отдельно, после того как менеджер свяжется с тобой.`;

  return (
    `Кисунь, вот итог твоего заказа: 💗\n\n` +
    `${itemLines(order)}\n\n` +
    `<b>Сумма товаров:</b> ${money(order.total)}\n` +
    `<b>Доставка:</b> ${deliveryLine}\n\n` +
    `<b>К оплате сейчас:</b> ${money(order.total)} (только товары)\n\n` +
    `<b>Реквизиты для оплаты:</b>\n\n${safe(payment)}\n\n` +
    `После оплаты пришли, пожалуйста, скриншот или PDF чека прямо сюда, в чат с ботом. ` +
    `Менеджер проверит оплату и свяжется с тобой, а заказ уйдёт в сборку. 🐆`
  );
}

function managerOrderMessage(order, session, user, title) {
  const d = order.delivery;
  const username = user && user.username ? "@" + safe(user.username) : "не указан";
  const note = d && !d.free
    ? `\n\n⚠️ Свяжись с покупателем: уточни стоимость доставки (от ${DELIVERY_FROM} ₽). Доставка оплачивается отдельно.`
    : "";

  return (
    `🐆 <b>${title}</b>\n\n` +
    `<b>Номер заказа:</b> ${safe(order.orderId)}\n` +
    `<b>Имя:</b> ${safe(session.name)}\n` +
    `<b>Телефон:</b> ${safe(session.phone)}\n` +
    `<b>Город:</b> ${safe(session.city)}\n` +
    `<b>Адрес:</b> ${safe(session.address)}\n` +
    `<b>Telegram:</b> ${username}\n` +
    `<b>Профиль:</b> <a href="tg://user?id=${Number(order.customerTelegramId) || 0}">Открыть профиль</a>\n\n` +
    `<b>Товары:</b>\n${itemLines(order)}\n\n` +
    `<b>Сумма товаров:</b> ${money(order.total)}\n` +
    `<b>Доставка:</b> ${safe(d ? d.text : "не рассчитана")}` +
    note
  );
}

// ---------- сообщения менеджеру ----------

async function notifyManager(text) {
  try {
    await telegram("sendMessage", {
      chat_id: process.env.OWNER_CHAT_ID,
      text,
      parse_mode: "HTML"
    });
    return true;
  } catch (error) {
    console.error("BIMBO: не удалось написать менеджеру:", error.message);
    return false;
  }
}

async function forwardReceipt(chatId, message, caption) {
  const owner = process.env.OWNER_CHAT_ID;

  try {
    await telegram("copyMessage", {
      chat_id: owner,
      from_chat_id: chatId,
      message_id: message.message_id,
      caption,
      parse_mode: "HTML"
    });
    return true;
  } catch (error) {
    console.error("BIMBO: copyMessage не сработал:", error.message);
  }

  try {
    if (message.photo) {
      await telegram("sendPhoto", {
        chat_id: owner,
        photo: message.photo[message.photo.length - 1].file_id,
        caption,
        parse_mode: "HTML"
      });
    } else {
      await telegram("sendDocument", {
        chat_id: owner,
        document: message.document.file_id,
        caption,
        parse_mode: "HTML"
      });
    }
    return true;
  } catch (error) {
    console.error("BIMBO: не удалось переслать чек:", error.message);
    return false;
  }
}

function receiptKind(message) {
  if (message.photo && message.photo.length) return "photo";
  const doc = message.document;
  if (doc) {
    const mime = String(doc.mime_type || "").toLowerCase();
    const name = String(doc.file_name || "").toLowerCase();
    if (mime.startsWith("image/") || mime === "application/pdf" || name.endsWith(".pdf")) {
      return "document";
    }
  }
  return null;
}

// ---------- шаги диалога ----------

async function handleStart(ctx, payload) {
  const { chatId, user, updateId, orders, sessions } = ctx;

  if (!payload || !/^[a-f0-9]{20}$/i.test(payload)) {
    await reply(
      chatId,
      "Привет, кисунь! 💗\n\nЧтобы оформить заказ, выбери понравившиеся вещи на сайте BIMBO и нажми кнопку «заказать в telegram». 🐆"
    );
    return;
  }

  const orderId = payload.toLowerCase();
  const order = await orders.get(orderId, { type: "json" });

  if (!order) {
    await reply(
      chatId,
      "Кисунь, не получилось найти твою корзину. 💌\n\nВернись, пожалуйста, на сайт BIMBO и попробуй оформить заказ ещё раз."
    );
    return;
  }

  const owner = order.telegramChatId;

  if (owner && owner !== chatId) {
    await reply(
      chatId,
      "Кисунь, этот заказ уже привязан к другому чату. Если это ошибка, вернись на сайт и создай новый заказ. 💗"
    );
    return;
  }

  // Срок действия ссылки — 48 часов (только пока заказ ещё никто не открыл).
  if (!owner) {
    const created = Date.parse(order.createdAt) || 0;
    const expires = Date.parse(order.expiresAt) || created + ORDER_TTL_MS;
    if (Date.now() > expires) {
      await reply(
        chatId,
        "Кисунь, срок действия этой ссылки закончился (она работает 48 часов). 💌\n\nВернись на сайт BIMBO и оформи заказ заново — это быстро. 💗"
      );
      return;
    }
  }

  // Заказ уже в работе — не сбрасываем его.
  if (order.status === "awaiting_manager_review") {
    await reply(
      chatId,
      "Кисунь, этот заказ уже передан менеджеру. 💗 Она скоро свяжется с тобой. Чтобы оформить новый заказ, вернись на сайт BIMBO."
    );
    return;
  }

  if (order.status === "cancelled") {
    await reply(
      chatId,
      "Кисунь, этот заказ был отменён. Вернись на сайт BIMBO и оформи новый. 💗"
    );
    return;
  }

  if (order.status === "awaiting_payment" && order.customer && order.delivery) {
    await sessions.setJSON(String(chatId), {
      orderId,
      userId: user.id,
      step: "receipt",
      name: order.customer.name,
      phone: order.customer.phone,
      city: order.customer.city,
      address: order.customer.address,
      lastUpdateId: updateId
    });
    await reply(chatId, paymentMessage(order, process.env.PAYMENT_DETAILS, order.delivery));
    return;
  }

  order.telegramChatId = chatId;
  order.customerTelegramId = user.id;
  order.status = "collecting_customer_data";
  await orders.setJSON(orderId, order);

  await sessions.setJSON(String(chatId), {
    orderId,
    userId: user.id,
    step: "name",
    lastUpdateId: updateId
  });

  await reply(
    chatId,
    `Привет, кисунь! 💗 Вот твой заказ:\n\n${itemLines(order)}\n\n` +
    `<b>Сумма товаров:</b> ${money(order.total)}\n\n` +
    `Сейчас задам несколько вопросов, чтобы оформить доставку. ` +
    `Продолжая, ты соглашаешься на обработку персональных данных (имя, телефон, адрес) только для оформления этого заказа. 💌\n\n` +
    `Для начала познакомимся поближе! 🐆\n${PROMPTS.name}`
  );
}

async function handleCancel(ctx) {
  const { chatId, session, orders, sessions } = ctx;

  if (!session || !session.orderId || session.step === "cancelled") {
    await reply(chatId, "Кисунь, сейчас нет заказа, который можно отменить. 💗");
    return;
  }

  if (session.step === "done") {
    await reply(
      chatId,
      "Кисунь, твой заказ уже передан менеджеру. Напиши ей, пожалуйста, если нужно что-то изменить. 💗"
    );
    return;
  }

  const order = await orders.get(session.orderId, { type: "json" });

  if (order && order.status !== "awaiting_manager_review") {
    const wasNotified = Boolean(order.managerNotifiedAt);
    order.status = "cancelled";
    await orders.setJSON(session.orderId, order);

    if (wasNotified) {
      await notifyManager(
        `❌ Покупатель отменил заказ <b>${safe(session.orderId)}</b> (${safe(session.name)}).`
      );
    }
  }

  session.step = "cancelled";
  await sessions.setJSON(String(chatId), session);

  await reply(
    chatId,
    "Хорошо, кисунь, заказ отменён. 💗 Если передумаешь, вернись на сайт BIMBO и оформи его заново."
  );
}

async function handleStep(ctx) {
  const { chatId, user, message, text, session, orders, sessions } = ctx;

  if (!session || session.userId !== user.id || session.step === "cancelled") {
    await reply(
      chatId,
      "Кисунь, чтобы оформить заказ, сначала выбери товары на сайте BIMBO и перейди в нашего бота по кнопке заказа. 💗"
    );
    return;
  }

  const order = await orders.get(session.orderId, { type: "json" });

  if (!order) {
    await reply(
      chatId,
      "Кисунь, не удалось найти заказ. Давай попробуем оформить его заново на сайте BIMBO. 💗"
    );
    return;
  }

  const save = () => sessions.setJSON(String(chatId), session);

  // Чек уже получен
  if (session.step === "done") {
    // Остальные страницы одного альбома тоже передаём менеджеру, без лишних ответов.
    if (
      message.media_group_id &&
      session.receiptGroupId === message.media_group_id &&
      receiptKind(message)
    ) {
      await forwardReceipt(chatId, message, `Продолжение чека по заказу <code>${safe(order.orderId)}</code>`);
      return;
    }

    await reply(
      chatId,
      "Кисунь, твой чек уже получен и передан менеджеру! ❤️ Скоро с тобой свяжутся."
    );
    return;
  }

  // Имя
  if (session.step === "name") {
    if (!validName(text)) {
      await reply(chatId, RETRY.name);
      return;
    }
    session.name = text.slice(0, 100);
    session.step = "phone";
    await save();
    await reply(chatId, PROMPTS.phone);
    return;
  }

  // Телефон (текстом или контактом из Telegram)
  if (session.step === "phone") {
    const phone = normalizePhone(message.contact ? message.contact.phone_number : text);
    if (!phone) {
      await reply(chatId, RETRY.phone);
      return;
    }
    session.phone = phone;
    session.step = "city";
    await save();
    await reply(chatId, `Спасибо, красотка! 💗\n\n${PROMPTS.city}`);
    return;
  }

  // Город
  if (session.step === "city") {
    if (text.length < 2 || text.length > 60) {
      await reply(chatId, RETRY.city);
      return;
    }
    if (needsCityClarification(text)) {
      await reply(
        chatId,
        "Кисунь, напиши, пожалуйста, только название города без района и области. Например: Калининград или Светлогорск. 💗"
      );
      return;
    }
    session.city = text.slice(0, 60);
    session.step = "address";
    await save();
    await reply(chatId, PROMPTS.address);
    return;
  }

  // Улица и номер дома
  if (session.step === "address") {
    if (text.length < 5) {
      await reply(chatId, RETRY.address);
      return;
    }

    session.address = text.slice(0, 200);

    const delivery = calcDelivery(order, session.city);

    order.customer = {
      name: session.name,
      phone: session.phone,
      city: session.city,
      address: session.address,
      telegramId: user.id,
      username: user.username || ""
    };
    order.delivery = delivery;
    order.status = "awaiting_payment";
    await orders.setJSON(session.orderId, order);

    session.step = "receipt";
    await save();

    // Менеджеру — данные заказа сразу после адреса
    const notified = await notifyManager(
      managerOrderMessage(order, session, user, "НОВЫЙ ЗАКАЗ BIMBO — ждёт оплату")
    );
    if (notified) {
      order.managerNotifiedAt = new Date().toISOString();
      await orders.setJSON(session.orderId, order);
    }

    await reply(chatId, paymentMessage(order, process.env.PAYMENT_DETAILS, delivery));
    return;
  }

  // Чек (фото, изображение-файл или PDF)
  if (session.step === "receipt") {
    if (!receiptKind(message)) {
      await reply(
        chatId,
        "Кисунь, пришли, пожалуйста, скриншот, фотографию или PDF чека об оплате. 💗"
      );
      return;
    }

    // Если данные заказа не дошли до менеджера раньше — отправляем их сейчас.
    if (!order.managerNotifiedAt) {
      const notified = await notifyManager(
        managerOrderMessage(order, session, user, "НОВЫЙ ЗАКАЗ BIMBO")
      );
      if (notified) order.managerNotifiedAt = new Date().toISOString();
    }

    const caption =
      `💳 <b>Чек по заказу</b> <code>${safe(order.orderId)}</code>\n` +
      `${safe(session.name)}, ${safe(session.phone)}\n` +
      `Сумма товаров: ${money(order.total)}\n` +
      `Проверь поступление денег вручную.`;

    const forwarded = await forwardReceipt(chatId, message, caption);

    order.status = "awaiting_manager_review";
    order.receiptReceivedAt = new Date().toISOString();
    order.receiptForwarded = forwarded;
    await orders.setJSON(session.orderId, order);

    session.step = "done";
    if (message.media_group_id) session.receiptGroupId = message.media_group_id;
    await save();

    const deliveryNote =
      order.delivery && !order.delivery.free
        ? " и уточнит стоимость доставки"
        : "";

    await reply(
      chatId,
      forwarded
        ? `Спасибо, кисунь! 💗\n\nЧек получила и передала менеджеру. Она проверит оплату и свяжется с тобой${deliveryNote}. Твоя посылочка уже совсем близко! 📦🐆`
        : `Спасибо, кисунь! 💗\n\nЧек получила, но передать его менеджеру автоматически не получилось. Не переживай: она свяжется с тобой${deliveryNote}, а пока можешь написать ей сама. 🐆`
    );
    return;
  }

  await reply(chatId, "Кисунь, кажется, я не совсем поняла ответ. Давай попробуем ещё раз! ❤️");
}

async function handleUpdate(update) {
  const message = update.message;

  if (!message || !message.from || !message.chat || message.chat.type !== "private") {
    return;
  }

  const { orders, sessions } = stores();
  const chatId = message.chat.id;
  const user = message.from;
  const text = String(message.text || "").trim();
  const updateId = Number(update.update_id);

  const session = await sessions.get(String(chatId), { type: "json" });

  // Повторная доставка того же обновления — игнорируем.
  if (session && Number.isFinite(session.lastUpdateId) && updateId <= session.lastUpdateId) {
    return;
  }

  // Запоминаем номер обработанного обновления ДО отправки ответов.
  if (session) {
    session.lastUpdateId = updateId;
    await sessions.setJSON(String(chatId), session);
  }

  const ctx = { chatId, user, message, text, updateId, session, orders, sessions };

  const start = text.match(/^\/start(?:@\w+)?(?:\s+(\S+))?$/i);
  if (start) {
    return handleStart(ctx, start[1]);
  }

  if (/^\/cancel(?:@\w+)?$/i.test(text)) {
    return handleCancel(ctx);
  }

  if (/^\/help(?:@\w+)?$/i.test(text)) {
    await reply(
      chatId,
      "Кисунь, я помогаю оформить заказ из магазина BIMBO. 💗\n\nВыбери вещи на сайте, нажми «заказать в telegram» и отвечай на мои вопросы. Если передумала, напиши /cancel. 🐆"
    );
    return;
  }

  return handleStep(ctx);
}

// ---------- точка входа ----------

export default async (request) => {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const required = ["BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "OWNER_CHAT_ID", "PAYMENT_DETAILS"];
  if (required.some(name => !process.env[name])) {
    console.error("BIMBO: не настроены переменные Netlify");
    return new Response("Bot settings incomplete", { status: 500 });
  }

  if (!safeEqual(request.headers.get("x-telegram-bot-api-secret-token"), process.env.TELEGRAM_WEBHOOK_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }

  let update;
  try {
    update = await request.json();
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  try {
    await handleUpdate(update);
  } catch (error) {
    // Ответ 200, чтобы Telegram не присылал то же обновление снова и менеджеру не приходили дубли.
    console.error("BIMBO webhook error:", error && error.message);
  }

  return new Response("OK");
};
