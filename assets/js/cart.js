/**
 * Gilcups — Cart Library
 * Vanilla JS cart with localStorage persistence.
 * Automatically injects a cart icon into the site header.
 *
 * Usage (add to any page):
 *   <script src="assets/js/cart.js"></script>
 *
 * To add an item:
 *   Cart.addItem({ id, name, priceNumeric, price, note })
 */

/**
 * Captures ?gclid= from the landing URL into localStorage so a later order
 * submission can carry it — the only way to link a real order back to the ad
 * click that produced it, since Google Ads reporting is aggregate-only and
 * never exposes who clicked. Runs on every page that loads this file; the
 * main ad landing page (lp-paper-cups.html) doesn't load cart.js, so it has
 * its own copy of this same snippet.
 */
(function () {
  "use strict";
  var GCLID_KEY = "gilcups-gclid";
  var GCLID_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000; // Google Ads' own click-through conversion window ceiling
  try {
    var gclid = new URLSearchParams(window.location.search).get("gclid");
    if (gclid) {
      localStorage.setItem(GCLID_KEY, JSON.stringify({ value: gclid, ts: Date.now() }));
    }
  } catch (e) {}

  window.getGclid = function () {
    try {
      var raw = localStorage.getItem(GCLID_KEY);
      if (!raw) return undefined;
      var parsed = JSON.parse(raw);
      if (!parsed.value || Date.now() - parsed.ts > GCLID_MAX_AGE_MS) return undefined;
      return parsed.value;
    } catch (e) {
      return undefined;
    }
  };
})();

(function () {
  "use strict";

  const STORAGE_KEY = "gilcups-cart-v1";

  /* ─── Shipping tiers (by total unit count in cart) ───
   * 500–1,000 יח' → 60 ש"ח | 2,000 → 120 ש"ח | 3,000 → 180 ש"ח | 5,000 → 250 ש"ח
   * מעל 5,000 יח' — עלות המשלוח מתואמת בנפרד מול הלקוח.
   */
  const SHIPPING_TIERS = [
    { maxUnits: 1000, cost: 60 },
    { maxUnits: 2000, cost: 120 },
    { maxUnits: 3000, cost: 180 },
    { maxUnits: 5000, cost: 250 },
  ];

  function parseUnits(item) {
    // Lids (id "lids-N") don't count toward the shipping tier.
    if (/^lids-/.test(item.id || "")) return 0;
    // Units are embedded in the item's note (e.g. "1,000 יח׳") or id (e.g. "9oz-1000").
    const fromNote = (item.note || "").replace(/[^\d]/g, "");
    if (fromNote) return parseInt(fromNote, 10);
    const fromId = (item.id || "").match(/(\d+)\s*$/);
    return fromId ? parseInt(fromId[1], 10) : 0;
  }

  /* ─── State ─── */
  let items = [];

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        // Every product is sold as one package — quantity is always 1.
        if (Array.isArray(parsed)) items = parsed.map(i => ({ ...i, qty: 1 }));
      }
    } catch (e) { /* ignore */ }
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch (e) { /* ignore */ }
  }

  function emit() {
    document.dispatchEvent(new CustomEvent("cart:updated", { detail: { items } }));
    updateBadge();
  }

  /* ─── Public API ─── */
  const Cart = {
    getItems: () => items.slice(),

    totalQty: () => items.reduce((s, i) => s + i.qty, 0),

    totalPrice: () => items.reduce((s, i) => s + (i.priceNumeric ? i.priceNumeric * i.qty : 0), 0),

    // Strictly "no catalog price", not "priced at 0" — a falsy check here
    // would treat a legitimately free (₪0) item as unpriced and hide the
    // online-payment option for the whole cart.
    hasUnpricedItems: () => items.some(i => i.priceNumeric === undefined || i.priceNumeric === null),

    totalUnits: () => items.reduce((s, i) => s + parseUnits(i) * i.qty, 0),

    // Lids shipping: 60 ₪ per 1,000 lids (500 lids ship free with the order).
    lidsShipping: () => items.reduce((s, i) => {
      const m = /^lids-(\d+)$/.exec(i.id || "");
      return m ? s + Math.floor(parseInt(m[1], 10) / 1000) * 60 * i.qty : s;
    }, 0),

    // Returns { units, cost, label, needsArrangement }
    shippingInfo() {
      const units = Cart.totalUnits();
      if (units <= 0) return { units, cost: 0, label: "", needsArrangement: false };
      const tier = SHIPPING_TIERS.find(t => units <= t.maxUnits);
      if (tier) {
        const cost = tier.cost + Cart.lidsShipping();
        return { units, cost, label: cost.toLocaleString("he-IL") + ' ש"ח', needsArrangement: false };
      }
      return { units, cost: 0, label: "לפי תיאום מול נציג", needsArrangement: true };
    },

    // Quantity is always 1: adding the same product again (e.g. the customer
    // pressed "order" twice, or came back from the payment page) must never
    // multiply the price.
    addItem(item) {
      const existing = items.find(p => p.id === item.id);
      if (existing) {
        Object.assign(existing, item, { qty: 1 });
      } else {
        items.push({ ...item, qty: 1 });
      }
      save();
      emit();
    },

    removeItem(id) {
      items = items.filter(i => i.id !== id);
      save();
      emit();
    },

    updateQty(id, qty) {
      if (qty <= 0) { Cart.removeItem(id); return; }
      const item = items.find(i => i.id === id);
      if (item) { item.qty = 1; save(); emit(); }
    },

    clear() {
      items = [];
      save();
      emit();
    }
  };

  /* ─── Badge ─── */
  function updateBadge() {
    const qty = Cart.totalQty();
    document.querySelectorAll(".cart-badge").forEach(el => {
      el.textContent = qty;
      el.style.display = qty > 0 ? "flex" : "none";
    });
  }

  /* ─── Inject cart icon into header ─── */
  function injectCartIcon() {
    // Don't inject on the checkout/order-success pages
    const path = window.location.pathname;
    if (/\/(checkout|order-success)(\.html)?\/?$/.test(path)) {
      updateBadge();
      return;
    }

    // Cart icon is intentionally NOT shown (Ronen, Dec 10 2026): customers
    // order through /order, so a header basket only leads to an empty page.
    // The Cart itself still works behind the scenes. Remove any stray icon.
    document.querySelectorAll(".cart-icon-link").forEach(el => el.remove());
    return;

    const cta = document.querySelector(".header-cta");
    if (!cta || cta.querySelector(".cart-icon-link")) return;

    const qty = Cart.totalQty();
    const link = document.createElement("a");
    link.href = "/checkout";
    link.className = "cart-icon-link";
    link.setAttribute("aria-label", "עגלת קניות");
    link.title = "עגלת קניות";
    link.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" d="M2.25 3h1.386c.51 0 .955.343 1.087.835l.383 1.437M7.5 14.25a3 3 0 0 0-3 3h15.75m-12.75-3h11.218c1.121-2.3 2.1-4.684 2.924-7.138a60.114 60.114 0 0 0-16.536-1.84M7.5 14.25 5.106 5.272M6 20.25a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0Zm12.75 0a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0Z" />
      </svg>
      <span class="cart-badge" style="display:${qty > 0 ? "flex" : "none"}">${qty}</span>
    `;

    // Insert before the first button/link in .header-cta
    const firstBtn = cta.querySelector(".btn");
    if (firstBtn) {
      cta.insertBefore(link, firstBtn);
    } else {
      cta.appendChild(link);
    }
  }

  /* ─── Init ─── */
  load();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", injectCartIcon);
  } else {
    injectCartIcon();
  }

  /* Expose globally */
  window.Cart = Cart;
})();
