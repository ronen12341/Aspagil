/**
 * Shared helper — ties the customer's artwork file to its order.
 *
 * The order page uploads the file to Cloudinary and adds one line to the
 * order notes: "קובץ גרפיקה: <file name> — <url>". The line also survives a
 * failed payment (notes are pre-filled on /checkout), so it is the single
 * source for the artwork of an order.
 */

const URL_RE = /https:\/\/res\.cloudinary\.com\/ddqog3qb8\/[^\s"'<>]+/;
const LINE_RE = /^קובץ גרפיקה: (.*) — (https:\/\/res\.cloudinary\.com\/ddqog3qb8\/[^\s"'<>]+)\s*$/;
const MAX_BYTES = 12 * 1024 * 1024;

/** Splits the notes into the artwork (last one wins) and the remaining text. */
export function extractArtwork(notes) {
  let artwork = null;
  const rest = [];
  for (const line of String(notes || "").split(/\r?\n/)) {
    const m = line.trim().match(LINE_RE);
    if (m) { artwork = { name: m[1].trim(), url: m[2] }; continue; }
    const u = !artwork && line.match(URL_RE);
    if (u) artwork = { name: "", url: u[0] };
    rest.push(line);
  }
  return { artwork, notes: rest.join("\n").trim() };
}

/** "ORD-20261231-1234_ישראל ישראלי_500.pdf" */
export function artworkFileName(orderId, customerName, items, artwork) {
  const clean = (s) => String(s || "").replace(/[^\p{L}\p{N} ._-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 60);
  const cups = (items || []).find((i) => /^cups-/.test(String(i.id || "")));
  const qty = cups ? clean(String(cups.id).slice(5)) : "";
  const extOf = (s) => (String(s || "").split(/[?#]/)[0].match(/\.([a-z0-9]{2,5})$/i) || [])[1];
  const ext = (extOf(artwork.name) || extOf(artwork.url) || "").toLowerCase();
  return [orderId, clean(customerName), qty].filter(Boolean).join("_") + (ext ? `.${ext}` : "");
}

/** Small JPG preview (first page for PDF/AI). Empty when Cloudinary can't render it. */
export function artworkPreviewUrl(artwork) {
  if (!/\/image\/upload\//.test(artwork.url)) return "";
  return artwork.url
    .replace("/image/upload/", "/image/upload/w_560,h_560,c_limit,pg_1,b_white/")
    .replace(/\.[a-z0-9]{2,5}$/i, "") + ".jpg";
}

/** The file as a Resend attachment, or null (the email still has the link). */
export async function fetchArtworkAttachment(artwork, filename) {
  try {
    const r = await fetch(artwork.url, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`status ${r.status}`);
    if (Number(r.headers.get("content-length") || 0) > MAX_BYTES) throw new Error("too large");
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > MAX_BYTES) throw new Error("bad size");
    return { filename, content: buf.toString("base64") };
  } catch (err) {
    console.error("artwork attachment skipped:", err.message);
    return null;
  }
}
