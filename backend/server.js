"use strict";
/* Pahadi Cup Café demo order backend — chhota sa Node server.
   Order website se seedha yahan aata hai, cafe panel (cafe.html) yahin se
   live order dekhta hai.

   Save ka tareeka:
   - DATABASE_URL set ho toh Postgres mein pakka save (orders + daily_stats
     table server khud banata hai) — restart/redeploy par order aur stats
     bache rehte hain.
   - DATABASE_URL na ho toh memory mode: server restart par order mit
     jayenge. /api/health mein storage saaf dikhta hai (database/memory).
   - DATABASE_URL set hai par database jud nahi pa raha, toh order lena band
     (503) — jhootha "save ho gaya" kabhi nahi bolenge. */
const http = require("http");
const crypto = require("crypto");

const PORT = process.env.PORT || 8080;
const CAFE_PIN = process.env.CAFE_PIN || "";
const DATABASE_URL = process.env.DATABASE_URL || "";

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
const PERSONAL_KEEP_MS = 30 * 24 * 60 * 60 * 1000; /* ho gaye order ki personal jaankari 30 din */

const orders = []; /* cache — database mode mein boot par wahan se bharta hai */
const rate = new Map(); /* ip -> [timestamps] */
const RATE_MAX = 12, RATE_WINDOW_MS = 5 * 60 * 1000;

/* ---------------- Storage: Postgres ya memory ---------------- */
let pool = null;
let storage = DATABASE_URL ? "database" : "memory";
let dbReady = !DATABASE_URL; /* memory mode hamesha taiyaar */
let dbError = "";

async function initDb() {
  if (!DATABASE_URL) return;
  let Pool;
  try {
    Pool = require("pg").Pool;
  } catch (e) {
    dbError = "pg package nahi mila — backend mein npm install karein";
    console.error("Database:", dbError);
    return;
  }
  const hostMatch = DATABASE_URL.match(/@([^/:?]+)/);
  const host = hostMatch ? hostMatch[1] : "";
  const noSsl = host === "localhost" || host === "127.0.0.1" || !host.includes(".");
  const cleanUrl = DATABASE_URL.replace(/([?&])sslmode=[^&]*/g, "$1").replace(/[?&]$/, "");
  pool = new Pool({
    connectionString: cleanUrl,
    ssl: noSsl ? false : { rejectUnauthorized: false },
    max: 5
  });
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        number TEXT UNIQUE NOT NULL,
        pin TEXT NOT NULL,
        status TEXT NOT NULL,
        paid BOOLEAN NOT NULL DEFAULT FALSE,
        total INTEGER NOT NULL,
        data JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS daily_stats (
        day DATE PRIMARY KEY,
        orders_count INTEGER NOT NULL DEFAULT 0,
        paid_orders INTEGER NOT NULL DEFAULT 0,
        collection INTEGER NOT NULL DEFAULT 0,
        cancelled INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );`);
    const res = await pool.query("SELECT data FROM orders ORDER BY created_at DESC");
    orders.length = 0;
    for (const row of res.rows) orders.push(normalizeOrder(row.data));
    dbReady = true;
    console.log("Database jud gaya — " + orders.length + " purane order mile.");
    await refreshDailyStats(allStatDays());
  } catch (e) {
    dbError = "Database se jud nahi paya";
    console.error("Database error:", e.message);
  }
}

function normalizeOrder(o) {
  /* Purane order mein paid/completedAt nahi hota tha — sachhai se bharo:
     de-diya par payment pata nahi, isliye paid=false (Payment baki dikhega). */
  if (typeof o.paid !== "boolean") o.paid = false;
  if (!o.paidAt) o.paidAt = null;
  if (!o.completedAt && (o.status === "de-diya" || o.status === "radd"))
    o.completedAt = o.updatedAt || o.createdAt || null;
  if (!o.personalClearedAt) o.personalClearedAt = null;
  return o;
}

async function persistOrder(order) {
  if (!DATABASE_URL) return;
  await pool.query(
    `INSERT INTO orders (id, number, pin, status, paid, total, data, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())
     ON CONFLICT (id) DO UPDATE SET status=$4, paid=$5, total=$6, data=$7, updated_at=now()`,
    [order.id, order.number, order.pin, order.status, !!order.paid, order.total,
     JSON.stringify(order), order.createdAt]
  );
}

/* Din hamesha IST (Asia/Kolkata) se gina jata hai, server kahin bhi ho. */
function istDay(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(date instanceof Date ? date : new Date(date));
}
function dayStats(day) {
  let ordersCount = 0, paidOrders = 0, collection = 0, cancelled = 0;
  for (const o of orders) {
    if (o.createdAt && istDay(o.createdAt) === day) {
      if (o.status === "radd") cancelled++;
      else ordersCount++;
    }
    if (o.paid && o.paidAt && istDay(o.paidAt) === day) {
      paidOrders++;
      collection += o.total || 0;
    }
  }
  return { ordersCount, paidOrders, collection, cancelled };
}
function allStatDays() {
  const days = new Set();
  for (const o of orders) {
    if (o.createdAt) days.add(istDay(o.createdAt));
    if (o.paidAt) days.add(istDay(o.paidAt));
  }
  return days;
}
async function refreshDailyStats(days) {
  if (!DATABASE_URL || !dbReady) return;
  for (const day of days) {
    const s = dayStats(day);
    await pool.query(
      `INSERT INTO daily_stats (day, orders_count, paid_orders, collection, cancelled, updated_at)
       VALUES ($1,$2,$3,$4,$5,now())
       ON CONFLICT (day) DO UPDATE SET orders_count=$2, paid_orders=$3,
         collection=$4, cancelled=$5, updated_at=now()`,
      [day, s.ordersCount, s.paidOrders, s.collection, s.cancelled]
    );
  }
}
function affectedDays(order) {
  const days = new Set();
  if (order.createdAt) days.add(istDay(order.createdAt));
  if (order.paidAt) days.add(istDay(order.paidAt));
  days.add(istDay(new Date()));
  return days;
}

/* Ho gaye (paid+de-diya ya radd) order ki personal jaankari 30 din baad
   apne aap saaf — naam/mobile/note mit jata hai, order aur stats bache
   rehte hain. */
async function cleanupPersonal() {
  const cutoff = Date.now() - PERSONAL_KEEP_MS;
  for (const o of orders) {
    const done = o.status === "radd" || (o.status === "de-diya" && o.paid);
    const doneAt = o.completedAt ? new Date(o.completedAt).getTime() : 0;
    if (done && doneAt && doneAt < cutoff && !o.personalClearedAt) {
      o.name = ""; o.phone = ""; o.note = "";
      o.personalClearedAt = new Date().toISOString();
      try { await persistOrder(o); } catch (e) { console.error("Cleanup save nahi hua:", e.message); }
    }
  }
}

/* ---------------- Stats ---------------- */
function computeStats() {
  const today = istDay(new Date());
  const paid = orders.filter(o => o.paid && o.status === "de-diya");
  const totalCollection = paid.reduce((s, o) => s + (o.total || 0), 0);
  const itemQty = {};
  for (const o of paid)
    for (const it of o.items || [])
      itemQty[it.name] = (itemQty[it.name] || 0) + it.qty;
  let topItem = null;
  for (const name of Object.keys(itemQty))
    if (!topItem || itemQty[name] > topItem.qty) topItem = { name, qty: itemQty[name] };
  const last7Days = [];
  const [y, m, d] = today.split("-").map(Number);
  for (let i = 6; i >= 0; i--) {
    const day = new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10);
    const s = dayStats(day);
    last7Days.push({ day, orders: s.ordersCount, paidOrders: s.paidOrders, collection: s.collection });
  }
  const pending = orders.filter(o => o.status === "de-diya" && !o.paid);
  const todayS = dayStats(today);
  return {
    storage,
    today: {
      day: today,
      orders: todayS.ordersCount,
      paidOrders: todayS.paidOrders,
      collection: todayS.collection,
      cancelled: todayS.cancelled
    },
    total: {
      orders: orders.filter(o => o.status !== "radd").length,
      paidOrders: paid.length,
      collection: totalCollection,
      cancelled: orders.filter(o => o.status === "radd").length
    },
    averagePaidOrder: paid.length ? Math.round(totalCollection / paid.length) : 0,
    topItem,
    paymentPending: {
      orders: pending.length,
      amount: pending.reduce((s, o) => s + (o.total || 0), 0)
    },
    activeOrders: orders.filter(o =>
      ["naya", "ban-raha-hai", "taiyaar"].includes(o.status) ||
      (o.status === "de-diya" && !o.paid)).length,
    last7Days
  };
}

/* ---------------- HTTP madadgar ---------------- */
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
     Cafe panel ki list/status/stats jawab mein PIN kabhi nahi jayega — cafe
     wala customer se PIN poochh kar daalega, milan yahin peeche hoga. */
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
function cafeGate(req, res) {
  if (!CAFE_PIN) { send(req, res, 503, { error: "Server par CAFE_PIN set nahi hai" }); return false; }
  if (!pinOk(req)) { send(req, res, 401, { error: "Sahi cafe PIN dein" }); return false; }
  return true;
}
function dbGate(req, res) {
  if (dbReady) return true;
  send(req, res, 503, { error: "Database se jud nahi pa raha — order save nahi hoga, thodi der mein koshish karein" });
  return false;
}
/* Badlav pehle cache mein, phir database mein; database fail ho toh
   badlav wapas — panel ko jhoothi safalta kabhi nahi. */
async function saveMutation(order, before) {
  try {
    await persistOrder(order);
    await refreshDailyStats(affectedDays(order));
    return true;
  } catch (e) {
    Object.assign(order, before);
    console.error("Save nahi hua:", e.message);
    return false;
  }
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
      return send(req, res, dbReady ? 200 : 503, {
        ok: dbReady,
        service: "pahadi-cup-order-backend",
        storage: dbReady ? storage : "database-error",
        orders: orders.length,
        activeOrders: computeStats().activeOrders
      });
    }

    if (req.method === "POST" && path === "/api/orders") {
      if (!dbGate(req, res)) return;
      const ip = req.socket.remoteAddress || "unknown";
      const now = Date.now();
      const hits = (rate.get(ip) || []).filter(t => now - t < RATE_WINDOW_MS);
      if (hits.length >= RATE_MAX)
        return send(req, res, 429, { error: "Bahut tez order aa rahe hain — thodi der baad koshish karein" });
      hits.push(now); rate.set(ip, hits);

      const body = await readBody(req);
      const v = validateOrder(body);
      if (v.error) return send(req, res, 400, { error: v.error });
      const order = normalizeOrder({
        id: makeOrderNumber(),
        number: null,
        pin: makeOrderPin(),
        status: "naya",
        paid: false,
        createdAt: new Date().toISOString(),
        ...v.order
      });
      order.number = order.id;
      orders.unshift(order);
      try {
        await persistOrder(order);
        await refreshDailyStats(affectedDays(order));
      } catch (e) {
        orders.splice(orders.indexOf(order), 1);
        console.error("Order save nahi hua:", e.message);
        return send(req, res, 503, { error: "Order save nahi ho paya — thodi der mein dobara koshish karein" });
      }
      return send(req, res, 201, { ok: true, order: publicOrder(order, true) });
    }

    if (req.method === "GET" && path === "/api/orders") {
      if (!cafeGate(req, res)) return;
      return send(req, res, 200, { ok: true, orders: orders.map(o => publicOrder(o, false)) });
    }

    if (req.method === "GET" && path === "/api/stats") {
      if (!cafeGate(req, res)) return;
      return send(req, res, 200, { ok: true, stats: computeStats() });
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
      return send(req, res, 200, {
        ok: true, number: order.number, status: order.status,
        paid: !!order.paid, wantedAt: order.wantedAt
      });
    }
    if (req.method === "PATCH" && statusMatch) {
      if (!cafeGate(req, res)) return;
      if (!dbGate(req, res)) return;
      const body = await readBody(req);
      if (!STATUSES.includes(body.status))
        return send(req, res, 400, { error: "Status inmein se ek ho: " + STATUSES.join(", ") });
      const order = orders.find(o => o.id === decodeURIComponent(statusMatch[1]));
      if (!order) return send(req, res, 404, { error: "Ye order nahi mila" });
      if (order.status === "radd" || (order.status === "de-diya" && order.paid))
        return send(req, res, 409, { error: "Ye order ho gaya hai — ab status nahi badlega" });
      if (order.status === "de-diya" && body.status !== "de-diya")
        return send(req, res, 409, { error: "Order de diya gaya hai — sirf payment baki hai" });
      if (body.status === "de-diya") {
        if (order.status !== "de-diya" && !pinMatches(body.orderPin, order.pin))
          return send(req, res, 403, { error: "Customer ka order PIN sahi nahi hai — PIN milan ho tabhi order de diya hoga" });
      }
      const before = { ...order };
      const nowIso = new Date().toISOString();
      order.status = body.status;
      order.updatedAt = nowIso;
      if (body.status === "de-diya") {
        if (!order.completedAt) order.completedAt = nowIso;
        /* Payment tick: panel PIN box se paid:true/false aata hai. Paid ho
           toh order active kataar se hat kar Ho gaye mein; na ho toh
           Payment baki bankar kataar mein rehta hai. */
        if (body.paid === true && !order.paid) {
          order.paid = true;
          order.paidAt = nowIso;
        }
      }
      if (body.status === "radd") {
        order.paid = false;
        order.paidAt = null;
        order.completedAt = nowIso;
      }
      if (!(await saveMutation(order, before)))
        return send(req, res, 503, { error: "Status save nahi ho paya — thodi der mein dobara koshish karein" });
      return send(req, res, 200, { ok: true, order: publicOrder(order, false) });
    }

    const paymentMatch = path.match(/^\/api\/orders\/([^/]+)\/payment$/);
    if (req.method === "PATCH" && paymentMatch) {
      /* Payment baki wale order ka payment baad mein mila — cafe PIN hi
         kaafi hai, customer PIN dobara nahi maangte (order mil chuka hai). */
      if (!cafeGate(req, res)) return;
      if (!dbGate(req, res)) return;
      const body = await readBody(req);
      const order = orders.find(o => o.id === decodeURIComponent(paymentMatch[1]));
      if (!order) return send(req, res, 404, { error: "Ye order nahi mila" });
      if (order.status !== "de-diya")
        return send(req, res, 409, { error: "Payment sirf de diye gaye order ka mil sakta hai" });
      if (body.paid !== true)
        return send(req, res, 400, { error: "paid:true bhejein jab payment mil jaye" });
      if (!order.paid) {
        const before = { ...order };
        order.paid = true;
        order.paidAt = new Date().toISOString();
        order.updatedAt = order.paidAt;
        if (!(await saveMutation(order, before)))
          return send(req, res, 503, { error: "Payment save nahi ho paya — thodi der mein dobara koshish karein" });
      }
      return send(req, res, 200, { ok: true, order: publicOrder(order, false) });
    }

    return send(req, res, 404, { error: "Ye raasta nahi hai" });
  } catch (e) {
    if (e.message === "galat-json") return send(req, res, 400, { error: "Galat data bheja gaya" });
    if (e.message === "body-bahut-bada") return send(req, res, 413, { error: "Data bahut bada hai" });
    console.error(e);
    return send(req, res, 500, { error: "Server par kuch gadbad hui" });
  }
});

(async () => {
  await initDb();
  await cleanupPersonal();
  setInterval(() => { cleanupPersonal().catch(e => console.error(e)); }, 60 * 60 * 1000).unref();
  server.listen(PORT, () => {
    console.log("Pahadi Cup order backend chal raha hai, port " + PORT +
      " (storage: " + (dbReady ? storage : "database-error") + ")");
    if (!CAFE_PIN) console.log("Dhyaan: CAFE_PIN set nahi hai — cafe panel order nahi dekh payega.");
    if (!DATABASE_URL) console.log("Dhyaan: DATABASE_URL set nahi hai — memory mode, restart par order mit jayenge.");
  });
})();
