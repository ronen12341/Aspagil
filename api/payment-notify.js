/**
 * Vercel Serverless Function — "payment received" notification.
 *
 * Called after a customer pays on Sumit's hosted page:
 *   1. by Sumit itself (IPNURL set in create-payment.js), and
 *   2. by order-success.html when the customer lands back on the site.
 * Both carry ?oid=<order id>&t=<token>. The token is an HMAC of the order id
 * (see notifyToken), so the endpoint can't be used to probe arbitrary orders.
 *
 * It looks the charge up in Sumit (read-only) and emails the business the
 * full payment details. A charge is only ever emailed once (Resend
 * idempotency key per charge id), and nothing is sent if no valid charge
 * exists for the order — so opening the success URL without paying is a no-op.
 *
 * Env vars: SUMIT_API_KEY, SUMIT_COMPANY_ID (optional), RESEND_API_KEY
 */

import {
  tokenMatches, findChargesByOrderId, loadChargeDetails, buildPaymentEmail, sendPaymentEmail,
  getChargeById, findRecentCharges, hookToken, chargeIdFromHook,
} from "./_payment-details.js";

const BUSINESS_EMAIL = "salesaspagil@gmail.com";
const RESEND_FROM = "Aspagil <noreply@aspagil.com>";
const SITE_LABEL = "אספגיל כוסות";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function handler(req, res) {
  const apiKey = process.env.SUMIT_API_KEY;
  const resendKey = process.env.RESEND_API_KEY;
  const creds = { CompanyID: Number(process.env.SUMIT_COMPANY_ID || "1947861983"), APIKey: apiKey };

  const q = req.query || {};
  const orderId = String(q.oid || "").trim();
  const token = String(q.t || "").trim();

  if (!apiKey || !resendKey) return res.status(500).json({ ok: false, error: "not_configured" });

  // 3. Sumit trigger webhook ("new card in the סליקות אשראי folder"): covers
  // every charge, including direct payment-page links and manual charges
  // that never pass through the site. Authorised by ?hook=<secret>.
  if (q.hook) {
    const expected = hookToken(apiKey);
    const given = String(q.hook);
    if (given.length !== expected.length || given !== expected) {
      return res.status(403).json({ ok: false, error: "forbidden" });
    }
    try {
      let body = req.body;
      if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
      console.log("sumit trigger payload keys:", body && typeof body === "object" ? Object.keys(body).join(",") : typeof body);
      const id = q.pid && /^\d{6,12}$/.test(String(q.pid)) ? Number(q.pid) : chargeIdFromHook(body);
      let charges = [];
      if (id) {
        const one = await getChargeById(id, creds).catch(() => null);
        if (one) charges = [one];
      }
      // No usable id (or it wasn't a valid charge, e.g. a failed attempt):
      // sweep the last hours instead — already-emailed charges are skipped
      // by the idempotency key.
      if (!charges.length && !q.pid) charges = await findRecentCharges(creds);
      let sent = 0;
      for (const payment of charges) {
        const details = await loadChargeDetails(payment, creds);
        const { subject, html } = buildPaymentEmail(details, "SUMIT");
        const result = await sendPaymentEmail({
          resendKey, from: RESEND_FROM, to: [BUSINESS_EMAIL], subject, html,
          // &test=1 (with an explicit pid) re-sends a charge that was already
          // emailed, for checking the email layout.
          chargeId: q.test && q.pid ? `${payment.ID}-test-${Date.now()}` : payment.ID,
        });
        if (result.ok) sent++;
        else console.error("payment-notify (hook) email failed:", result.error);
      }
      return res.status(200).json({ ok: true, sent });
    } catch (err) {
      console.error("payment-notify hook error:", err);
      return res.status(200).json({ ok: false, error: "lookup_failed" });
    }
  }

  if (!/^ORD-\d{8}-\d{3,6}$/.test(orderId) || !tokenMatches(orderId, token, apiKey)) {
    return res.status(403).json({ ok: false, error: "forbidden" });
  }

  try {
    // Sumit may call the IPN a moment before the charge is listed.
    let charges = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      charges = await findChargesByOrderId(orderId, creds);
      if (charges.length) break;
      if (attempt < 1) await sleep(4000);
    }
    if (!charges.length) return res.status(200).json({ ok: true, sent: 0, reason: "no_valid_charge" });

    let sent = 0;
    for (const payment of charges) {
      const details = await loadChargeDetails(payment, creds);
      const { subject, html } = buildPaymentEmail(details, SITE_LABEL);
      const result = await sendPaymentEmail({
        resendKey, from: RESEND_FROM, to: [BUSINESS_EMAIL], subject, html, chargeId: payment.ID,
      });
      if (result.ok) sent++;
      else console.error("payment-notify email failed:", result.error);
    }
    return res.status(200).json({ ok: true, sent });
  } catch (err) {
    console.error("payment-notify error:", err);
    // 200 so Sumit doesn't keep retrying an IPN we can't serve; the Sumit
    // charge email still reaches the business regardless.
    return res.status(200).json({ ok: false, error: "lookup_failed" });
  }
}
