/**
 * Vercel Serverless Function — Order handler for Gilcups / Aspagil.
 * Receives cart + customer data, sends notification email via Resend.
 *
 * Env vars required:
 *   RESEND_API_KEY — from resend.com dashboard
 *
 * POST /api/order
 * Body: { customer, items, totalPrice, hasUnpricedItems, paymentMethod }
 */

import { getCatalogPrice, computeShipping } from "./_pricing.js";
import { attributionHtml, shortSource, normalizeAttribution } from "./_attribution.js";
import { extractArtwork, artworkFileName, artworkPreviewUrl, fetchArtworkAttachment } from "./_artwork.js";

const BUSINESS_EMAIL = "salesaspagil@gmail.com";
// Send from aspagil.com, verified in this Resend account (gilcups.com is
// being retired and must not be used as a sender). A "from"
// on any other domain (including the shared onboarding@resend.dev sender)
// gets rejected with 403.
const RESEND_FROM    = "Aspagil <noreply@aspagil.com>";
const RESEND_FROM_CUSTOMER = "אספגיל <orders@aspagil.com>";

function toIsraeliE164(raw) {
  const digits = (raw || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("972")) return digits;
  if (digits.startsWith("0")) return "972" + digits.slice(1);
  return "972" + digits;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function generateOrderId() {
  const now = new Date();
  const ymd = now.toISOString().slice(0, 10).replace(/-/g, "");
  const rand = Math.floor(Math.random() * 9000) + 1000;
  return `ORD-${ymd}-${rand}`;
}

// The artwork that belongs to this order — or a clear warning that it's missing.
function artworkHtml(art) {
  if (!art.file) {
    return art.expected ? `<div style="background:#fef2f2;border:2px solid #dc2626;color:#991b1b;padding:14px 16px;border-radius:8px;margin:12px 0;font-size:15px;font-weight:bold;">
    ⚠️ חסרה גרפיקה — הלקוח הזמין בלי לצרף קובץ
  </div>` : "";
  }
  const url = escapeHtml(art.file.url);
  const preview = artworkPreviewUrl(art.file);
  return `<div style="background:#E6F4EA;border:2px solid #1F6638;color:#14532d;padding:14px 16px;border-radius:8px;margin:12px 0;">
    <div style="font-size:16px;font-weight:bold;">📎 הגרפיקה של ההזמנה הזו</div>
    <div style="margin:4px 0;word-break:break-word;">${escapeHtml(art.fileName)}</div>
    ${art.file.name ? `<div style="font-size:12px;color:#5a7a64;word-break:break-word;">שם הקובץ אצל הלקוח: ${escapeHtml(art.file.name)}</div>` : ""}
    ${preview ? `<a href="${url}"><img src="${escapeHtml(preview)}" alt="תצוגת הגרפיקה" style="display:block;max-width:280px;width:100%;margin:10px 0;border:1px solid #cfe3d5;background:#fff;"></a>` : ""}
    <a href="${url}" style="display:inline-block;background:#1F6638;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold;margin-top:6px;">⬇ הורדת הקובץ</a>
  </div>`;
}

function buildEmailHtml(orderId, body, art) {
  const { customer, items, totalPrice, hasUnpricedItems, paymentMethod, shipping, fulfillmentMethod } = body;
  const waLink = `https://wa.me/${toIsraeliE164(customer.phone)}`;
  const isPickup = fulfillmentMethod === "pickup";

  const gclid = body.gclid;
  const paymentBadge = paymentMethod === "online"
    ? `<span style="display:inline-block;background:#16a34a;color:#fff;padding:4px 10px;border-radius:12px;font-size:12px;font-weight:bold;">💳 תשלום אונליין — הלקוח מועבר לסומיט</span>`
    : paymentMethod === "bank"
    ? `<span style="display:inline-block;background:#0e7490;color:#fff;padding:4px 10px;border-radius:12px;font-size:12px;font-weight:bold;">🏦 העברה בנקאית (פועלים) — ממתין להעברה, לא להתחיל ייצור לפני שהכסף נכנס</span>`
    : `<span style="display:inline-block;background:#C8922A;color:#fff;padding:4px 10px;border-radius:12px;font-size:12px;font-weight:bold;">📞 הצעת מחיר — יש ליצור קשר עם הלקוח</span>`;

  const fulfillmentBadge = isPickup
    ? `<span style="display:inline-block;background:#7A4E00;color:#fff;padding:4px 10px;border-radius:12px;font-size:12px;font-weight:bold;">🏭 איסוף עצמי מהמפעל</span>`
    : `<span style="display:inline-block;background:#2563eb;color:#fff;padding:4px 10px;border-radius:12px;font-size:12px;font-weight:bold;">🚚 משלוח עד הבית</span>`;

  const itemRows = (items || []).map(i => {
    const lineTotal = i.priceNumeric
      ? `${(i.priceNumeric * i.qty).toLocaleString("he-IL")} ש"ח`
      : "לפי הצעה";
    return `<tr style="border-bottom:1px solid #eee;">
      <td style="padding:10px 8px;color:#3B1F0A;"><strong>${escapeHtml(i.name)}</strong>${i.note ? `<div style="font-size:11px;color:#888">${escapeHtml(i.note)}</div>` : ""}</td>
      <td style="padding:10px 8px;color:#3B1F0A;text-align:center;">${i.qty}</td>
      <td style="padding:10px 8px;color:#3B1F0A;text-align:end;">${escapeHtml(i.price || "—")}</td>
      <td style="padding:10px 8px;color:#3B1F0A;text-align:end;font-weight:bold;">${lineTotal}</td>
    </tr>`;
  }).join("");

  return `
<div dir="rtl" style="font-family:Arial,sans-serif;max-width:700px;margin:0 auto;background:#F4F4F4;padding:24px;border-radius:8px;">
  <h2 style="color:#3B1F0A;border-bottom:2px solid #C8922A;padding-bottom:8px;margin-top:0;">🛒 הזמנה חדשה מאתר אספגיל</h2>
  <p style="color:#666;margin:4px 0;">מספר הזמנה: <strong style="color:#3B1F0A;">${orderId}</strong></p>
  <p style="color:#666;margin:4px 0;">${new Date().toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" })}</p>
  <p style="margin:12px 0;">${paymentBadge} ${fulfillmentBadge}</p>
  ${artworkHtml(art)}
  ${attributionHtml(normalizeAttribution(body.attribution, gclid), escapeHtml)}

  ${isPickup ? `<div style="background:#7A4E00;color:#fff;padding:14px 16px;border-radius:8px;margin:12px 0;font-size:15px;font-weight:bold;">
    ⚠️ איסוף עצמי — יש ליצור קשר עם הלקוח ולתאם מראש מועד איסוף מהמפעל. אין לאפשר הגעה ללא תיאום.
  </div>` : ""}

  <h3 style="color:#A87520;margin-top:24px;">פרטי לקוח</h3>
  <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;">
    <tr><td style="padding:10px;color:#A87520;font-weight:bold;width:140px;">שם</td><td style="padding:10px;">${escapeHtml(customer.name)}</td></tr>
    ${customer.business ? `<tr style="background:#FAF7F2;"><td style="padding:10px;color:#A87520;font-weight:bold;">עסק</td><td style="padding:10px;">${escapeHtml(customer.business)}</td></tr>` : ""}
    <tr style="background:#FAF7F2;"><td style="padding:10px;color:#A87520;font-weight:bold;">טלפון</td><td style="padding:10px;direction:ltr;"><a href="tel:${escapeHtml(customer.phone)}" style="color:#C8922A;">${escapeHtml(customer.phone)}</a> · <a href="${waLink}" style="color:#25D366;">וואטסאפ ↗</a></td></tr>
    ${customer.email ? `<tr><td style="padding:10px;color:#A87520;font-weight:bold;">אימייל</td><td style="padding:10px;direction:ltr;">${escapeHtml(customer.email)}</td></tr>` : ""}
    ${customer.taxId ? `<tr style="background:#FAF7F2;"><td style="padding:10px;color:#A87520;font-weight:bold;">ח.פ / ת.ז</td><td style="padding:10px;direction:ltr;">${escapeHtml(customer.taxId)}</td></tr>` : ""}
    ${customer.invoiceName ? `<tr><td style="padding:10px;color:#A87520;font-weight:bold;">שם לחשבונית</td><td style="padding:10px;">${escapeHtml(customer.invoiceName)}</td></tr>` : ""}
    ${customer.address || customer.city ? `<tr style="background:#FAF7F2;"><td style="padding:10px;color:#A87520;font-weight:bold;">כתובת</td><td style="padding:10px;">${escapeHtml([customer.address, customer.city].filter(Boolean).join(", "))}</td></tr>` : ""}
    ${customer.notes ? `<tr><td style="padding:10px;color:#A87520;font-weight:bold;vertical-align:top;">הערות</td><td style="padding:10px;white-space:pre-wrap;">${escapeHtml(customer.notes)}</td></tr>` : ""}
  </table>

  <h3 style="color:#A87520;margin-top:24px;">פריטי הזמנה</h3>
  <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;">
    <thead>
      <tr style="background:#C8922A;color:#fff;">
        <th style="padding:10px 8px;text-align:start;">מוצר</th>
        <th style="padding:10px 8px;text-align:center;">כמות</th>
        <th style="padding:10px 8px;text-align:end;">מחיר ליח׳</th>
        <th style="padding:10px 8px;text-align:end;">סה"כ</th>
      </tr>
    </thead>
    <tbody>${itemRows}
      ${shipping && shipping.units > 0 ? `<tr style="border-bottom:1px solid #eee;">
        <td style="padding:10px 8px;color:#3B1F0A;"><strong>${isPickup ? "איסוף עצמי" : "משלוח"}</strong><div style="font-size:11px;color:#888">${shipping.units.toLocaleString("he-IL")} יח' בהזמנה</div></td>
        <td style="padding:10px 8px;color:#3B1F0A;text-align:center;">—</td>
        <td style="padding:10px 8px;color:#3B1F0A;text-align:end;">—</td>
        <td style="padding:10px 8px;color:#3B1F0A;text-align:end;font-weight:bold;">${isPickup ? "ללא עלות" : (shipping.needsArrangement ? "לפי תיאום" : Number(shipping.cost).toLocaleString("he-IL") + ' ש"ח')}</td>
      </tr>` : ""}
    </tbody>
    ${totalPrice > 0 ? `
    <tfoot>
      <tr style="background:#C8922A;color:#fff;">
        <td colspan="3" style="padding:12px 8px;text-align:end;font-weight:bold;">סה"כ:</td>
        <td style="padding:12px 8px;text-align:end;font-weight:bold;font-size:16px;">${Number(totalPrice).toLocaleString("he-IL")} ש"ח</td>
      </tr>
    </tfoot>` : ""}
  </table>

  ${hasUnpricedItems ? `<p style="background:#FFF4D6;border-right:4px solid #C8922A;padding:12px;margin-top:16px;color:#7A4E00;">⚠️ יש פריטים ללא מחיר — צריך לקבוע מחיר בשיחה עם הלקוח.</p>` : ""}
  ${shipping && shipping.needsArrangement ? `<p style="background:#FFF4D6;border-right:4px solid #C8922A;padding:12px;margin-top:16px;color:#7A4E00;">🚚 הזמנה מעל 5,000 יח' — צריך לתאם עלות משלוח מול הלקוח בנפרד.</p>` : ""}

  <div style="margin-top:24px;padding:16px;background:#fff;border-radius:8px;text-align:center;">
    <p style="margin:0 0 8px;color:#A87520;font-weight:bold;">פעולות מהירות:</p>
    <a href="tel:${escapeHtml(customer.phone)}" style="display:inline-block;background:#A87520;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;margin:4px;">📞 התקשר ללקוח</a>
    <a href="${waLink}" style="display:inline-block;background:#25D366;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;margin:4px;">💬 וואטסאפ</a>
  </div>

  <p style="margin-top:24px;font-size:12px;color:#999;text-align:center;">נשלח מאתר אספגיל · aspagil.com</p>
</div>`;
}

async function sendViaResend(apiKey, payload) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    const t = await r.text();
    return { ok: false, error: t.slice(0, 500) };
  }
  const j = await r.json();
  return { ok: true, id: j.id };
}

// WhatsApp notification to the owner via CallMeBot (free). Needs CALLMEBOT_PHONE
// (e.g. 972501234567) and CALLMEBOT_APIKEY env vars; silently skipped if missing.
async function sendWhatsApp(text) {
  // Preferred: WhatsMCP (linked device). Needs WHATSMCP_KEY, WHATSMCP_ACCOUNT_ID, WHATSMCP_TO.
  const key = process.env.WHATSMCP_KEY;
  const account = process.env.WHATSMCP_ACCOUNT_ID;
  const to = process.env.WHATSMCP_TO;
  if (key && account && to) {
    try {
      await fetch("https://api.whatsmcp.com/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "wa_send_message", arguments: { account_id: account, to, text } },
        }),
      });
      return;
    } catch (err) {
      console.error("WhatsMCP send failed:", err);
    }
  }
  await sendWhatsAppViaCallMeBot(text);
}

async function sendWhatsAppViaCallMeBot(text) {
  const phone = process.env.CALLMEBOT_PHONE;
  const apikey = process.env.CALLMEBOT_APIKEY;
  if (!phone || !apikey) return;
  const url = `https://api.callmebot.com/whatsapp.php?phone=${phone}&text=${encodeURIComponent(text)}&apikey=${apikey}`;
  try {
    await fetch(url, { method: "GET" });
  } catch (err) {
    console.error("CallMeBot WhatsApp send failed:", err);
  }
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return res.status(500).json({ error: "RESEND_API_KEY missing" });

  try {
    const body = req.body || {};

    // Honeypot — a real visitor never sees or checks this field, so a
    // filled-in value means a bot is posting straight to the API. Return a
    // normal-looking success so it doesn't notice and keep retrying, but
    // never send the notification email.
    if (body.botcheck) {
      return res.status(200).json({ ok: true, orderId: "ORD-" + Date.now() });
    }

    const { customer, items, paymentMethod } = body;

    if (!customer?.name || !customer?.phone) {
      return res.status(400).json({ error: "missing fields" });
    }
    // Israeli phone numbers: 9-10 digits starting with 0 (mobile 05X, or a
    // landline area code) — also accepts a +972 international prefix.
    // Catches the garbage-data bot spam that's been hitting this endpoint
    // directly with non-Israeli-looking numbers.
    let phoneDigits = String(customer.phone).replace(/\D/g, "");
    if (phoneDigits.startsWith("972")) phoneDigits = "0" + phoneDigits.slice(3);
    if (!/^0\d{8,9}$/.test(phoneDigits)) {
      return res.status(400).json({ error: "invalid phone", message: "מספר טלפון לא תקין. אנא הזינו מספר טלפון ישראלי תקני." });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: "empty cart" });
    }

    // Re-price from the catalog wherever possible — the cart's priceNumeric
    // is only a client-side snapshot (stale cache, or an edited request),
    // and this email is what drives fulfillment/charging the order. An item
    // whose id isn't in the catalog is a legitimate custom-quote line (no
    // preset price) as often as it's a tampered request — either way its
    // client-supplied priceNumeric is never trustworthy, so it's dropped
    // rather than kept: the item still appears in the email ("לפי הצעה")
    // but no longer contributes a fabricated number to the total.
    body.items = items.map((item) => {
      const catalogPrice = getCatalogPrice(item.id);
      return catalogPrice !== undefined
        ? { ...item, qty: 1, priceNumeric: catalogPrice }
        : { ...item, qty: 1, priceNumeric: undefined };
    });
    const itemsTotal = body.items.reduce(
      (sum, i) => sum + (i.priceNumeric ? i.priceNumeric * i.qty : 0),
      0
    );
    // Shipping cost isn't a cart item — fold it in separately, matching the
    // Sumit charge and the checkout page's displayed total. Recomputed from
    // the actual items server-side (like priceNumeric above) rather than
    // trusting body.shipping.cost, which is just a client-computed number
    // that travels as plain JSON. Skipped when it still needs manual
    // arrangement (not a fixed fee yet).
    body.shipping = computeShipping(body.items, body.fulfillmentMethod);
    const shippingCost = body.shipping.needsArrangement ? 0 : body.shipping.cost;
    body.totalPrice = itemsTotal + shippingCost;
    // Recomputed server-side rather than trusting the client's own flag —
    // matching cart.js's own definition (an item with no priceNumeric,
    // strictly — not "priced at 0", which is a real price, not falsy-zero).
    // Otherwise a request could pair a fabricated priceNumeric with
    // hasUnpricedItems:false and land in the business's inbox looking like
    // a normal, price-verified order.
    body.hasUnpricedItems = body.items.some((i) => i.priceNumeric === undefined || i.priceNumeric === null);

    // Bank transfer only makes sense for a fully-priced order; anything else
    // falls back to the normal quote handling.
    const isBank = paymentMethod === "bank" && !body.hasUnpricedItems && body.totalPrice > 0;
    body.paymentMethod = isBank ? "bank" : paymentMethod;

    const orderId = generateOrderId();
    // Same order number on the order, the email and the artwork file.
    const { artwork, notes } = extractArtwork(customer.notes);
    if (artwork) customer.notes = notes;
    const art = {
      file: artwork,
      expected: body.items.some((i) => /^cups-/.test(String(i.id || ""))),
      fileName: artwork ? artworkFileName(orderId, customer.name, body.items, artwork) : "",
    };
    const attachment = artwork ? await fetchArtworkAttachment(artwork, art.fileName) : null;
    const artTag = artwork ? " 📎" : art.expected ? " ⚠️ חסרה גרפיקה" : "";
    const html = buildEmailHtml(orderId, body, art);
    const subject = `🛒 הזמנה חדשה ${orderId} — ${customer.name} [${shortSource(normalizeAttribution(body.attribution, body.gclid))}]${artTag}`;

    const mail = {
      from: RESEND_FROM,
      to: [BUSINESS_EMAIL],
      reply_to: (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(customer.email || "").trim()) ? String(customer.email).trim() : undefined),
      subject,
      html,
    };
    let result = await sendViaResend(apiKey, attachment ? { ...mail, attachments: [attachment] } : mail);
    // Never lose an order notification because of its attachment.
    if (!result.ok && attachment) {
      console.error("Email with artwork failed, retrying without it:", result.error);
      result = await sendViaResend(apiKey, mail);
    }

    if (!result.ok) {
      console.error("Email send failed:", result.error);
      return res.status(500).json({ error: "email failed", detail: result.error });
    }

    // Auto-reply to customer
    if (customer.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) {
      const replyHtml = `<!DOCTYPE html><html dir="rtl" lang="he"><head><meta charset="utf-8"></head><body style="font-family:Arial,sans-serif;direction:rtl;padding:24px;background:#f5f5f5;">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:8px;padding:24px;">
<h2 style="color:#C8922A;margin-top:0;">תודה על הזמנתכם — אספגיל</h2>
<p>שלום ${escapeHtml(customer.name)},</p>
<p>קיבלנו את ההזמנה שלכם בהצלחה (מספר הזמנה: <strong>${orderId}</strong>).</p>
${isBank ? `<div style="border:2px solid #0e7490;border-radius:10px;padding:14px 16px;margin:14px 0;background:#ecfeff;">
<p style="margin:0 0 6px;font-weight:bold;">לתשלום בהעברה בנקאית — סכום להעברה: ${body.totalPrice.toLocaleString("he-IL")} ש"ח</p>
<p style="margin:0;line-height:1.8;">בנק הפועלים (12) · סניף 532 · חשבון 556666<br>על שם: <strong>אספגיל בע"מ</strong><br>בהערות ההעברה יש לציין את מספר ההזמנה <strong>${orderId}</strong>.<br><strong>לא נתחיל בייצור לפני קבלת התשלום.</strong></p>
</div>` : `<p>נחזור אליכם תוך יום עסקים עם אישור סופי ופרטי משלוח.</p>`}
<p>לשאלות: <a href="tel:039600550" style="color:#C8922A;">03-9600550</a></p>
<p style="margin-top:24px;">בברכה,<br><strong>צוות אספגיל</strong></p>
</div></body></html>`;
      // Awaited (not fire-and-forget) — on Vercel's serverless runtime, the
      // function can be frozen the instant the response is sent, which was
      // cutting this request off mid-flight before it ever reached Resend.
      try {
        const replyResult = await sendViaResend(apiKey, {
          from: RESEND_FROM_CUSTOMER,
          to: [customer.email],
          subject: `תודה על הזמנתכם — אספגיל (${orderId})`,
          html: replyHtml,
        });
        if (!replyResult.ok) console.error("auto-reply failed:", replyResult.error);
      } catch (err) {
        console.error("auto-reply failed:", err);
      }
    }

    try {
      const itemsTxt = (items || []).map((it) => `• ${it.name || it.title || it.product || "פריט"}${it.quantity || it.qty ? " x" + (it.quantity || it.qty) : ""}`).join("\n");
      const waText = `🛒 הזמנה חדשה באספגיל (כוסות)\nמספר: ${orderId}\nשם: ${customer.name}\nטלפון: ${customer.phone}\n${itemsTxt}\n${artwork ? `📎 גרפיקה: ${artwork.url}\n` : art.expected ? "⚠️ חסרה גרפיקה\n" : ""}${isBank ? "🏦 העברה בנקאית — ממתין להעברה\n" : ""}סה"כ: ${body.totalPrice ? body.totalPrice + " ש\"ח" : "לפי הצעה"}`;
      // await so the serverless function isn't frozen before the request leaves
      await sendWhatsApp(waText);
    } catch (err) {
      console.error("whatsapp notify failed:", err);
    }

    return res.status(200).json({ ok: true, orderId, totalPrice: body.totalPrice, paymentMethod: body.paymentMethod });
  } catch (err) {
    console.error("order handler error:", err);
    return res.status(500).json({ error: "internal server error", message: err.message });
  }
}
