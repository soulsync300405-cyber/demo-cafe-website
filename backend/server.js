"use strict";
/* Pahadi Cup Café demo order backend — bina kisi dependency ke Node server.
   Order website se seedha yahan aata hai, cafe panel (cafe.html) yahin se
   live order dekhta hai. Orders abhi memory mein hain: server restart par
   mit sakte hain. Asal client ke liye database jodna hoga (README dekhein). */
const http = require("http");
const crypto = require("crypto");

const PORT = process.env.PORT || 8080;
const CAFE_PIN = process.env.CAFE_PIN || "";

/* Menu ke asal daam — kul hamesha server yahin se gin kar verify karta hai,
   customer ke bheje kul par bharosa nahi hota. */
const MENU = {
  "Cappuccino": 149,
  "Café Latte": 169,
  "Cold Coffee": 179,
  "Hazelnut Latte": 199,
  "Café Mocha": 219,
  "Espresso": 120,
  "Kulhad Masala Chai": 99,
  "Veg Grilled Sandwich": 129,
  "Paneer Tikka Sandwich": 179,
  "Peri Peri Fries": 149,
  "Cheese Garlic Bread": 139,
  "White Sauce Pasta": 229,
  "Pahadi Maggi": 99,
  "Brownie with Ice Cream": 199,
  "Butter Croissant": 119,
  "Choco Chip Muffin": 99
};
const STATUSES = ["naya", "ban-raha-hai", "taiyaar", "de-diya", "radd"];
const ALLOWED_ORIGINS = ["https://soulsync300405-cyber.github.io"];

const orders = []; /* memory mein — restart par saaf */
const rate = new Map(); /* ip -> [timestamps] */
const RATE_MAX = 12, RATE_WINDOW_MS = 5 * 60 * 1000;

function corsOrigin(req) {
  const origin = req.headers.origin || "";
  if (ALLOWED_ORIGINS.includes(origin)) return origin;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return null;
}
function send(req, res, code, obj) {
  const body = JSON.stringify(obj);
  const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  const origin = corsOrigin(req);
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  }
  res.writeHead(code, headers);
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => {
      size += c.length;
      if (size > 32768) { reject(new Error("body-bahut-bada")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); }
      catch (e) { reject(new Error("galat-json")); }
    });
    req.on("error", reject);
  });
}
function pinOk(req) {
  if (!CAFE_PIN) return false;
  const given = String(req.headers["x-cafe-pin"] || "");
  const a = Buffer.from(given), b = Buffer.from(CAFE_PIN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function makeOrderPin() {
  /* Customer wala 4-number PIN — counter par batane aur status dekhne ke liye.
     Cafe panel wala CAFE_PIN isse alag hai. */
  return String(crypto.randomInt(1000, 10000));
}
function pinMatches(given, actual) {
  const a = Buffer.from(String(given || "")), b = Buffer.from(String(actual || ""));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}
function publicOrder(order, includePin) {
  /* Order PIN sirf customer ko order banne ke jawab mein milta hai (receipt).
     Cafe panel ki list/status jawab mein PIN kabhi nahi jayega — cafe wala
     customer se PIN poochh kar daalega, milan yahin peeche hoga. */
  const copy = { ...order };
  if (!includePin) delete copy.pin;
  return copy;
}
/* Cafe ka samay Bharat (Asia/Kolkata) ke hisaab se subah 9 – raat 10.
   Server kahin bhi ho (Render UTC hota hai), jaanch hamesha IST mein hogi. */
function istParts(date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false
  }).formatToParts(date);
  const get = t => Number(parts.find(x => x.type === t).value);
  return { hour: get("hour") % 24, minute: get("minute") };
}
function validateWantedAt(body) {
  const raw = cleanText(body.wantedAt, 40);
  if (!raw) return { error: "Order kab chahiye, woh samay zaroori hai — bina samay order nahi banega" };
  const when = new Date(raw);
  if (isNaN(when.getTime())) return { error: "Samay sahi nahi hai — dobara chunein" };
  const now = Date.now();
  if (when.getTime() < now - 5 * 60 * 1000)
    return { error: "Woh samay beet gaya hai — aane wala samay chunein" };
  if (when.getTime() > now + 36 * 60 * 60 * 1000)
    return { error: "Samay bahut door ka hai — aaj ya kal ka samay chunein" };
  const ist = istParts(when);
  const mins = ist.hour * 60 + ist.minute;
  if (mins < 9 * 60 || mins > 22 * 60)
    return { error: "Cafe subah 9 se raat 10 tak khula hai — usi beech ka samay chunein" };
  return { wantedAt: when.toISOString() };
}
function cleanText(v, max) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
function makeOrderNumber() {
  const d = new Date();
  const stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0");
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let suffix;
  do {
    suffix = "";
    for (let i = 0; i < 4; i++) suffix += chars[crypto.randomInt(chars.length)];
  } while (orders.some(o => o.number === "PC-" + stamp + "-" + suffix));
  return "PC-" + stamp + "-" + suffix;
}
function validateOrder(body) {
  const name = cleanText(body.name, 60);
  if (!name) return { error: "Naam zaroori hai" };
  let phone = cleanText(body.phone, 20).replace(/\D/g, "");
  if (phone.length === 12 && phone.startsWith("91")) phone = phone.slice(2);
  if (phone && (phone.length !== 10 || !"6789".includes(phone[0])))
    return { error: "Sahi 10 ank ka mobile number dein, ya khaali chhodein" };
  const type = body.type;
  if (type !== "dinein" && type !== "pickup")
    return { error: "Order type sirf dinein ya pickup ho sakta hai — delivery yahan nahi hai" };
  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 30)
    return { error: "Order mein kam se kam ek cheez honi chahiye" };
  const items = [];
  let total = 0;
  for (const it of body.items) {
    const itemName = it && typeof it.name === "string" ? it.name : "";
    const qty = it ? it.qty : 0;
    if (!Object.prototype.hasOwnProperty.call(MENU, itemName))
      return { error: "Menu mein ye cheez nahi hai: " + (itemName || "(khaali)") };
    if (!Number.isInteger(qty) || qty < 1 || qty > 50)
      return { error: itemName + " ki quantity 1 se 50 ke beech honi chahiye" };
    const price = MENU[itemName];
    items.push({ name: itemName, price, qty });
    total += price * qty;
  }
  const wanted = validateWantedAt(body);
  if (wanted.error) return { error: wanted.error };
  if (body.total !== undefined && body.total !== total)
    return { error: "Kul yog menu ke daam se mel nahi khata — sahi kul ₹" + total + " hai" };
  return {
    order: {
      name, phone, type, items, total,
      table: type === "dinein" ? cleanText(body.table, 10) : "",
      people: type === "dinein" ? cleanText(String(body.people || ""), 4) : "",
      time: cleanText(body.time, 10),
      wantedAt: wanted.wantedAt,
      note: cleanText(body.note, 200)
    }
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const path = url.pathname;

  if (req.method === "OPTIONS") {
    const origin = corsOrigin(req);
    if (!origin) return send(req, res, 403, { error: "Ye origin allowed nahi hai" });
    res.writeHead(204, {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Cafe-Pin",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin"
    });
    return res.end();
  }

  try {
    if (req.method === "GET" && path === "/api/health") {
      return send(req, res, 200, { ok: true, service: "pahadi-cup-order-backend", orders: orders.length });
    }

    if (req.method === "POST" && path === "/api/orders") {
      const ip = req.socket.remoteAddress || "unknown";
      const now = Date.now();
      const hits = (rate.get(ip) || []).filter(t => now - t < RATE_WINDOW_MS);
      if (hits.length >= RATE_MAX)
        return send(req, res, 429, { error: "Bahut tez order aa rahe hain — thodi der baad koshish karein" });
      hits.push(now); rate.set(ip, hits);

      const body = await readBody(req);
      const v = validateOrder(body);
      if (v.error) return send(req, res, 400, { error: v.error });
      const order = {
        id: makeOrderNumber(),
        number: null,
        pin: makeOrderPin(),
        status: "naya",
        createdAt: new Date().toISOString(),
        ...v.order
      };
      order.number = order.id;
      orders.unshift(order);
      return send(req, res, 201, { ok: true, order: publicOrder(order, true) });
    }

    if (req.method === "GET" && path === "/api/orders") {
      if (!CAFE_PIN) return send(req, res, 503, { error: "Server par CAFE_PIN set nahi hai" });
      if (!pinOk(req)) return send(req, res, 401, { error: "Sahi cafe PIN dein" });
      return send(req, res, 200, { ok: true, orders: orders.map(o => publicOrder(o, false)) });
    }

    const statusMatch = path.match(/^\/api\/orders\/([^/]+)\/status$/);
    if (req.method === "GET" && statusMatch) {
      /* Customer apna status sirf apne order PIN se dekh sakta hai.
         Galat PIN ya galat number — dono par ek hi 403, dusre ka order nahi dikhta. */
      const ip = req.socket.remoteAddress || "unknown";
      const now = Date.now();
      const hits = (rate.get("status:" + ip) || []).filter(t => now - t < RATE_WINDOW_MS);
      if (hits.length >= 30)
        return send(req, res, 429, { error: "Bahut baar koshish ho gayi — thodi der baad dekhein" });
      hits.push(now); rate.set("status:" + ip, hits);
      const order = orders.find(o => o.id === decodeURIComponent(statusMatch[1]));
      if (!order || !pinMatches(url.searchParams.get("pin"), order.pin))
        return send(req, res, 403, { error: "Order number ya PIN sahi nahi hai" });
      return send(req, res, 200, { ok: true, number: order.number, status: order.status, wantedAt: order.wantedAt });
    }
    if (req.method === "PATCH" && statusMatch) {
      if (!CAFE_PIN) return send(req, res, 503, { error: "Server par CAFE_PIN set nahi hai" });
      if (!pinOk(req)) return send(req, res, 401, { error: "Sahi cafe PIN dein" });
      const body = await readBody(req);
      if (!STATUSES.includes(body.status))
        return send(req, res, 400, { error: "Status inmein se ek ho: " + STATUSES.join(", ") });
      const order = orders.find(o => o.id === decodeURIComponent(statusMatch[1]));
      if (!order) return send(req, res, 404, { error: "Ye order nahi mila" });
      if (body.status === "de-diya" && !pinMatches(body.orderPin, order.pin))
        return send(req, res, 403, { error: "Customer ka order PIN sahi nahi hai — PIN milan ho tabhi order de diya hoga" });
      order.status = body.status;
      order.updatedAt = new Date().toISOString();
      return send(req, res, 200, { ok: true, order: publicOrder(order, false) });
    }

    return send(req, res, 404, { error: "Ye raasta nahi hai" });
  } catch (e) {
    if (e.message === "galat-json") return send(req, res, 400, { error: "Galat data bheja gaya" });
    if (e.message === "body-bahut-bada") return send(req, res, 413, { error: "Data bahut bada hai" });
    return send(req, res, 500, { error: "Server par kuch gadbad hui" });
  }
});

server.listen(PORT, () => {
  console.log("Pahadi Cup order backend chal raha hai, port " + PORT);
  if (!CAFE_PIN) console.log("Dhyaan: CAFE_PIN set nahi hai — cafe panel order nahi dekh payega.");
});
