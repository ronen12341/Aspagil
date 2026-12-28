/**
 * Shared helper — looks up a completed Sumit charge by our order id and
 * builds the "payment received" notification email for the business.
 *
 * Sumit's own "charge completed" email only shows amount + last 4 digits.
 * The full detail (Apple Pay / Google Pay, card brand, issuer, cardholder
 * ID, expiry, 3DS/ECI, foreign card, bot-detection IP...) is only available
 * through the CRM API: the charge is an entity in the "סליקות אשראי" folder
 * and links to a terminal transaction entity in the "עסקאות" folder.
 *
 * Read-only against Sumit: this file never creates, charges or changes
 * anything there.
 */

import crypto from "node:crypto";

const SUMIT_API = "https://api.sumit.co.il";

// Code → name tables, verified against the names Sumit's own UI shows for
// real transactions in this account (Dec 2026). Unknown codes are shown as
// "קוד N" rather than guessed.
const BRAND = { 21: "מאסטרקארד", 22: "ויזה" };
const ISSUER = { 10: "תייר (כרטיס חו\"ל)", 11: "ישראכרט", 12: "כאל", 16: "מקס" };
const ACQUIRER = { 6: "מקס" };
const PAN_SOURCE = { 1: "הקלדת פרטי כרטיס (טלפוני)", 3: "אינטרנט מאומת" };
const CREDIT_TERMS = { 1: "אשראי רגיל" };
const PAYMENT_SOURCE = { 1: "חיוב ידני במערכת", 3: "דף תשלום", 7: "אתר (Redirect)" };
// Billing_Flags ("פרטי העסקה" in Sumit's UI). Empty = plain card entry.
const WALLET = { 1: "Apple Pay", 2: "Google Pay", 8: "ביט" };

function named(table, code) {
  if (code === null || code === undefined || code === "") return "";
  return table[code] || `קוד ${code}`;
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Token that authorises a notify call for one order id (no secret in URLs). */
export function notifyToken(orderId, apiKey) {
  return crypto.createHmac("sha256", String(apiKey)).update(String(orderId)).digest("hex").slice(0, 32);
}

export function tokenMatches(orderId, token, apiKey) {
  const expected = notifyToken(orderId, apiKey);
  const given = String(token || "");
  if (given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

async function sumitPost(path, body, creds) {
  const res = await fetch(`${SUMIT_API}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ Credentials: creds, ...body }),
  });
  const data = await res.json();
  if (data.Status !== 0) throw new Error(data.UserErrorMessage || `Sumit ${path} failed`);
  return data.Data;
}

async function getEntity(id, creds) {
  const data = await sumitPost("/crm/data/getentity/", { EntityID: id, IncludeFields: true }, creds);
  return data?.Entity || {};
}

// Entity fields come back as single-item arrays.
const first = (entity, key) => {
  const v = entity?.[key];
  return Array.isArray(v) ? v[0] : v;
};

function israelDate(d) {
  // Sumit wants an ISO date; a 4-day window around "now" is plenty.
  return d.toISOString();
}

/**
 * Find valid charges whose ExternalIdentifier is our order id.
 * Returns [] when the customer has not (yet) paid.
 */
export async function findChargesByOrderId(orderId, creds) {
  const now = Date.now();
  const data = await sumitPost("/billing/payments/list/", {
    Date_From: israelDate(new Date(now - 3 * 86400000)),
    Date_To: israelDate(new Date(now + 86400000)),
    Valid: true,
    StartIndex: 0,
  }, creds);
  return (data?.Payments || []).filter((p) => p.ExternalIdentifier === orderId && p.ValidPayment && p.Amount > 0);
}

/** One charge by its Sumit id (used by the Sumit trigger webhook). */
export async function getChargeById(id, creds) {
  const data = await sumitPost("/billing/payments/get/", { PaymentID: Number(id) }, creds);
  const p = data?.Payment;
  return p && p.ValidPayment && p.Amount > 0 ? p : null;
}

/** Valid charges from the last few hours (webhook fallback when no id was sent). */
export async function findRecentCharges(creds, hours = 3) {
  const now = Date.now();
  const data = await sumitPost("/billing/payments/list/", {
    Date_From: israelDate(new Date(now - 86400000)),
    Date_To: israelDate(new Date(now + 86400000)),
    Valid: true,
    StartIndex: 0,
  }, creds);
  const cutoff = now - hours * 3600000;
  return (data?.Payments || []).filter((p) => p.ValidPayment && p.Amount > 0 && new Date(p.Date).getTime() >= cutoff);
}

/** Secret for the Sumit trigger webhook URL (derived, never stored in the repo). */
export function hookToken(apiKey) {
  return notifyToken("sumit-trigger-webhook", apiKey);
}

/**
 * Pull the charge entity id out of a Sumit trigger payload. The payload
 * shape isn't documented, so look in the usual places and fall back to any
 * top-level/nested "ID"/"EntityID" that looks like a Sumit entity id.
 */
export function chargeIdFromHook(body) {
  const ok = (v) => /^\d{6,12}$/.test(String(v ?? ""));
  if (!body || typeof body !== "object") return null;
  const candidates = [body.EntityID, body.entityId, body.ID, body.Id, body.id,
    body.Entity?.ID, body.Entity?.EntityID, body.Data?.Entity?.ID, body.Data?.EntityID, body.Data?.ID,
    body.Card?.ID, body.Properties?.ID];
  for (const c of candidates) if (ok(c)) return Number(c);
  return null;
}

function ddmmyyyyHHMM(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("he-IL", { timeZone: "Asia/Jerusalem", dateStyle: "short", timeStyle: "short" });
  } catch { return String(iso); }
}

function expiry(iso) {
  if (!iso) return "";
  const m = String(iso).match(/^(\d{4})-(\d{2})/);
  return m ? `${m[2]}/${m[1]}` : String(iso);
}

function describe3ds(walletName, eci, brandCode) {
  if (walletName) return eci ? `אימות דרך ${walletName} (ECI ${eci})` : `אימות דרך ${walletName}`;
  if (eci === null || eci === undefined || eci === "") return "ללא 3DS";
  const e = String(eci).padStart(2, "0");
  // Visa: 05 full / 06 attempted / 07 none. Mastercard: 02 full / 01 attempted / 00 none.
  const full = (brandCode === 22 && e === "05") || (brandCode === 21 && e === "02");
  const attempted = (brandCode === 22 && e === "06") || (brandCode === 21 && e === "01");
  if (full) return `3DS מלא — הלקוח אומת (ECI ${eci})`;
  if (attempted) return `3DS — ניסיון אימות (ECI ${eci})`;
  return `ECI ${eci}`;
}

/** Collect every detail Sumit holds for one charge into a flat object. */
export async function loadChargeDetails(payment, creds) {
  const charge = await getEntity(payment.ID, creds);
  const txRef = first(charge, "Billing_Transaction");
  const custRef = first(charge, "Billing_Customer");
  const [tx, customer] = await Promise.all([
    txRef?.ID ? getEntity(txRef.ID, creds).catch(() => ({})) : {},
    custRef?.ID ? getEntity(custRef.ID, creds).catch(() => ({})) : {},
  ]);

  const flag = first(charge, "Billing_Flags");
  const walletName = flag ? (WALLET[flag] || `לא מזוהה (קוד ${flag})`) : "";
  const brandCode = first(tx, "CreditGuy_ResultBrand");
  const eci = first(tx, "CreditGuy_Eci");

  let bot = null;
  try { bot = JSON.parse(first(charge, "PurchasePages_BotDetection") || "null"); } catch { bot = null; }

  const methodCard = first(charge, "Billing_PaymentMethod");
  const cardLast4 = (methodCard?.Name || "").match(/\((\d{4})\)/)?.[1] || payment.PaymentMethod?.CreditCard_LastDigits || "";
  const terminalLast4 = String(first(tx, "CreditGuy_CardPattern") || "").slice(-4);

  return {
    chargeId: payment.ID,
    orderId: payment.ExternalIdentifier || first(charge, "Billing_ExternalIdentifier") || "",
    date: ddmmyyyyHHMM(first(charge, "Billing_Date") || payment.Date),
    amount: payment.Amount,
    method: walletName || "כרטיס אשראי (הקלדה)",
    walletName,
    paymentSource: named(PAYMENT_SOURCE, first(charge, "Billing_PaymentSource")),
    items: (charge.Billing_Items || []).map((i) => i?.Name).filter(Boolean),
    document: first(charge, "Billing_Document")?.Name || "",
    paymentsCount: first(charge, "Billing_PaymentsCount") || 1,
    firstPayment: first(tx, "CreditGuy_PaymentsFirstAmount") || 0,
    otherPayments: first(tx, "CreditGuy_PaymentsNonFirstAmount") || 0,
    creditTerms: named(CREDIT_TERMS, first(tx, "CreditGuy_CreditTerms")),
    cardLast4,
    // With Apple/Google Pay the terminal sees the wallet's device number,
    // which differs from the real card's last 4.
    terminalLast4: terminalLast4 && terminalLast4 !== cardLast4 ? terminalLast4 : "",
    expiry: expiry(first(tx, "CreditGuy_Expiration")),
    citizenId: first(tx, "CreditGuy_CitizenID") || payment.PaymentMethod?.CreditCard_CitizenID || "",
    brand: named(BRAND, brandCode),
    issuer: named(ISSUER, first(tx, "CreditGuy_ResultIssuer")),
    acquirer: named(ACQUIRER, first(tx, "CreditGuy_ResultAcquirer")),
    foreign: first(tx, "CreditGuy_ResultForeignCard") === true,
    debit: first(tx, "CreditGuy_ResultDebitCard") === true,
    rechargeable: first(tx, "CreditGuy_ResultRechargeableCard") === true,
    panSource: named(PAN_SOURCE, first(tx, "CreditGuy_PanSource")),
    threeDs: describe3ds(walletName, eci, brandCode),
    eci: eci ?? "",
    authNumber: first(charge, "Billing_AuthNumber") || first(tx, "CreditGuy_ResultAuthNumber") || "",
    voucher: first(tx, "CreditGuy_VoucherNumber") || first(charge, "Billing_ShovarNumber") || "",
    upayId: first(charge, "Billing_UpayCashierID") || first(tx, "CreditGuy_UPayCashierID") || "",
    status: first(charge, "Billing_PaymentStatusDescription") || "",
    coupon: first(charge, "PurchasePages_Coupon")?.Name || "",
    ip: bot?.IPAddress || "",
    ipIsrael: bot ? bot.IPAddressIsrael === true : null,
    recaptcha: bot && typeof bot.RecaptchaScore === "number" ? bot.RecaptchaScore : null,
    ipAlerts: bot ? (bot.IPAddressAlerts || 0) + (bot.CompanyAlerts || 0) : null,
    customerName: first(customer, "Customers_FullName") || custRef?.Name || "",
    customerPhone: first(customer, "Customers_Phone") || "",
    customerEmail: first(customer, "Customers_EmailAddress") || "",
    customerAddress: [first(customer, "Customers_Address"), first(customer, "Customers_City")].filter(Boolean).join(", "),
    customerTaxId: first(customer, "Customers_CompanyNumber") || "",
  };
}

function warnings(d) {
  const w = [];
  if (d.foreign) w.push("כרטיס תייר (חו\"ל)");
  if (d.rechargeable) w.push("כרטיס נטען");
  if (d.ipIsrael === false) w.push("כתובת IP מחוץ לישראל");
  if (d.recaptcha !== null && d.recaptcha < 0.5) w.push(`ציון reCAPTCHA נמוך (${d.recaptcha})`);
  if (d.ipAlerts) w.push(`התרעות על ה-IP/העסק: ${d.ipAlerts}`);
  if (!d.walletName && d.threeDs === "ללא 3DS" && d.amount >= 500) w.push("עסקה מעל 500 ₪ ללא אימות 3DS");
  return w;
}

export function buildPaymentEmail(d, siteLabel) {
  const yn = (b) => (b ? "כן" : "לא");
  const rows = [
    ["מספר הזמנה", d.orderId],
    ["תאריך חיוב", d.date],
    ["סכום", `${Number(d.amount).toLocaleString("he-IL")} ₪`],
    ["שולם באמצעות", d.method],
    ["אימות (3DS)", d.threeDs],
    ["מקור התשלום", d.paymentSource],
    ["מוצרים", d.items.join(", ")],
    ["— כרטיס —", null],
    ["4 ספרות אחרונות", d.cardLast4],
    ["מספר וירטואלי בארנק", d.terminalLast4],
    ["תוקף", d.expiry],
    ["ת\"ז בעל/ת הכרטיס", d.citizenId || (d.walletName && d.walletName !== WALLET[8] ? "לא נמסרת בתשלום בארנק" : "")],
    ["מותג", d.brand],
    ["מנפיק", d.issuer],
    ["סולק", d.acquirer],
    ["כרטיס תייר (חו\"ל)", yn(d.foreign)],
    ["חיוב מיידי (דביט)", yn(d.debit)],
    ["כרטיס נטען", yn(d.rechargeable)],
    ["אופן קבלת פרטי הכרטיס", d.panSource],
    ["— תשלומים —", null],
    ["סוג אשראי", d.creditTerms],
    ["מספר תשלומים", d.paymentsCount],
    ["תשלום ראשון", d.firstPayment ? `${d.firstPayment} ₪` : ""],
    ["כל תשלום נוסף", d.otherPayments ? `${d.otherPayments} ₪` : ""],
    ["קופון", d.coupon],
    ["— לקוח —", null],
    ["שם", d.customerName],
    ["טלפון", d.customerPhone],
    ["אימייל", d.customerEmail],
    ["כתובת", d.customerAddress],
    ["ח.פ / ת.ז לחשבונית", d.customerTaxId],
    ["— זיהוי הונאות —", null],
    ["כתובת IP", d.ip],
    ["IP מישראל", d.ipIsrael === null ? "" : yn(d.ipIsrael)],
    ["ציון reCAPTCHA", d.recaptcha === null ? "" : d.recaptcha],
    ["— מזהים —", null],
    ["מספר אישור", d.authNumber],
    ["מספר שובר", d.voucher],
    ["מזהה עסקה ב-Upay", d.upayId],
    ["מסמך ב-Sumit", d.document],
    ["סטטוס", d.status],
  ];

  // Drop a section header when none of its rows has a value.
  const shown = rows.filter(([, value], i) => {
    if (value !== null) return true;
    for (let j = i + 1; j < rows.length && rows[j][1] !== null; j++) {
      if (rows[j][1] !== "" && rows[j][1] !== undefined) return true;
    }
    return false;
  });

  // One column, label above value: a two-column table gets cut off on a
  // phone (Gmail enlarges the text and the value column slides off-screen).
  const body = shown.map(([label, value]) => {
    if (value === null) {
      return `<div style="margin:16px 0 6px;padding-bottom:4px;font-weight:bold;color:#0e7490;border-bottom:2px solid #e5e7eb;">${esc(label.replace(/—/g, "").trim())}</div>`;
    }
    if (value === "" || value === undefined) return "";
    return `<div style="padding:6px 0;border-bottom:1px solid #f0f0f0;"><div style="font-size:12px;color:#666;">${esc(label)}</div><div style="font-size:15px;font-weight:bold;word-break:break-word;overflow-wrap:anywhere;">${esc(value)}</div></div>`;
  }).join("");

  const warn = warnings(d);
  const warnHtml = warn.length
    ? `<div style="border:2px solid #dc2626;background:#fef2f2;border-radius:8px;padding:10px 14px;margin:0 0 14px;color:#991b1b;"><strong>⚠️ לתשומת לב:</strong> ${warn.map(esc).join(" · ")}</div>`
    : "";

  const html = `<!DOCTYPE html><html dir="rtl" lang="he"><head><meta charset="utf-8"></head><body style="font-family:Arial,sans-serif;direction:rtl;text-align:right;margin:0;padding:8px;background:#f5f5f5;">
<div style="max-width:600px;margin:0 auto;background:#fff;border-radius:8px;padding:14px;">
<h2 style="margin:0 0 4px;color:#16a34a;font-size:18px;">💳 התקבל תשלום — ${esc(siteLabel)}</h2>
<p style="margin:0 0 14px;color:#555;">${esc(d.customerName)} · ${esc(Number(d.amount).toLocaleString("he-IL"))} ₪ · ${esc(d.method)}</p>
${warnHtml}
<div>${body}</div>
<p style="margin:16px 0 0;font-size:12px;color:#888;">הנתונים נשלפו מ-Sumit (לקריאה בלבד). CVV ומספר כרטיס מלא אינם נשמרים ואינם זמינים.</p>
</div></body></html>`;

  const subject = `💳 התקבל תשלום ${d.orderId || ""} — ${d.customerName} — ${Number(d.amount).toLocaleString("he-IL")} ₪ [${d.method}]${warn.length ? " ⚠️" : ""}`;
  return { subject, html };
}

/**
 * Send through Resend. The Idempotency-Key makes a second call for the same
 * charge (IPN + success page, or a retried IPN) a no-op instead of a
 * duplicate email.
 */
export async function sendPaymentEmail({ resendKey, from, to, subject, html, chargeId }) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `payment-received-${chargeId}`,
    },
    body: JSON.stringify({ from, to, subject, html }),
  });
  if (!res.ok) return { ok: false, error: await res.text() };
  return { ok: true };
}
