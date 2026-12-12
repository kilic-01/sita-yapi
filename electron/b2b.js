// B2B (bayi) modülü — Faz 1: bayi hesapları ve katalog.
//
// Hem masaüstü uygulaması (IPC → handlers.js) hem de API sunucusu
// (server/b2b.js → b2b.sitayapi.com) bu dosyayı kullanır; iş kuralları tek
// yerde durur.
//
// Kurallar (kullanıcı kararları, 2026-12-11 — docs/b2b/FAZ0-VERI-RAPORU.md):
//   • Yedek parçalar önce gösterilir, ama tüm ürünler listelenir.
//   • Fiyat: stockItems.price KDV HARİÇ'tir (masaüstünün her yerinde böyle,
//     KDV dahil = ×1,20). Bayiye ikisi birlikte gösterilir.
//   • Stok: bayi yalnız TOPLAM adedi görür (stockItems.quantity, masaüstü
//     tüm depoların toplamını buraya yazıyor). Depo bilgisi (depotId,
//     stockItemDepots) bayiye giden hiçbir yanıtta YER ALMAZ.
//   • Fiyatı olmayan ürünler gizlenmez; "fiyat için iletişime geçin" gösterilir.
//   • Ödeme altyapısı yok; bayiye liste fiyatı ve cari bilgisi gösterilir.
//
// Veritabanı: docs/b2b/faz0-dev.sql + faz1-dev.sql (brands, brandId,
// isSparePart, b2bDealers). Bunlar uygulanmadan bu modülün veritabanı
// fonksiyonları çalışmaz; saf yardımcılar (testli) çalışır.

import crypto from "node:crypto";
import { hashPassword, verifyPassword } from "./auth.js";
import { getSupabaseClient, requireAdmin, logActivity, deductStockItemDepotQuantity, addStockItemDepotQuantity } from "./db.js";

export const SPARE_PART_CATEGORY = "Yedek Parçalar";
export const VAT_RATE = 0.2;
export const CATALOG_PAGE_SIZE_MAX = 60;

// VitrA'nın "Image will be ready soon" yer tutucu görseli — 2026-12-11'de
// DEV'de 1.693 yedek parçada kayıtlı bulundu. Gerçek görsel sayılmaz.
const PLACEHOLDER_IMAGE_MARKERS = ["irjep3tn5cghqpgr7b1c"];

// Bayiye gönderilen ürün alanları. depotId/stockItemDepots BİLEREK yok.
const CATALOG_COLUMNS = "id,code,name,category,price,imageUrl,barcode,quantity,isSparePart,brands(name,logoUrl)";

// ---------- Saf yardımcılar (testli: electron/b2b.test.js) ----------

export function isPlaceholderImage(url) {
  if (!url) return true;
  return PLACEHOLDER_IMAGE_MARKERS.some((m) => String(url).includes(m));
}

// images.salsify.com adresleri DEV'de "http://" (https sayfada engellenir) ve
// bir kısmı ".tiff" (tarayıcılar göstermez). Görsel sunucusu (Cloudinary)
// aynı adresi https ile ve uzantı .jpg yapılınca JPEG'e çevirip veriyor
// (2026-12-11'de denendi).
export function normalizeImageUrl(url) {
  if (!url) return null;
  let u = String(url).trim();
  if (u.startsWith("http://images.salsify.com/")) u = "https://" + u.slice("http://".length);
  if (u.startsWith("https://images.salsify.com/")) u = u.replace(/\.tiff?$/i, ".jpg");
  return u.startsWith("https://") ? u : null;
}

export function roundMoney(n) {
  return Math.round(Number(n) * 100) / 100;
}

/** stockItems satırını bayiye gidecek şekle çevirir. Depo bilgisi taşımaz. */
export function toDealerProduct(row) {
  const price = Number(row.price);
  const hasPrice = row.price != null && Number.isFinite(price) && price > 0;
  const quantity = Math.max(0, Number(row.quantity) || 0);
  return {
    id: row.id,
    code: row.code,
    name: row.name || "",
    category: row.category || "",
    isSparePart: row.isSparePart ?? row.category === SPARE_PART_CATEGORY,
    brand: row.brands ? { name: row.brands.name, logoUrl: row.brands.logoUrl || null } : null,
    barcode: row.barcode || null,
    imageUrl: isPlaceholderImage(row.imageUrl) ? null : normalizeImageUrl(row.imageUrl),
    hasPrice,
    priceExVat: hasPrice ? roundMoney(price) : null,
    priceIncVat: hasPrice ? roundMoney(price * (1 + VAT_RATE)) : null,
    totalQuantity: quantity,
    inStock: quantity > 0,
  };
}

/** PostgREST or()/ilike filtresine güvenle girecek arama metni. */
export function sanitizeSearch(q) {
  return String(q || "")
    .replace(/[%_,()*\\"']/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

export function nextDealerCode(existingCodes) {
  let max = 0;
  for (const c of existingCodes || []) {
    const m = /^B-(\d+)$/.exec(String(c || "").trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `B-${String(max + 1).padStart(4, "0")}`;
}

// Karışmasın diye 0/O, 1/l/I yok. 10 karakter ≈ 56 bit.
const PASSWORD_ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function generateDealerPassword(length = 10) {
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) out += PASSWORD_ALPHABET[bytes[i] % PASSWORD_ALPHABET.length];
  return out;
}

const DEALER_EDITABLE = ["companyName", "contactName", "email", "phone", "taxOffice", "taxNumber", "notes", "active", "riskLimit", "paymentDays"];

export function cleanDealerInput(input, { requireCompany = true } = {}) {
  const out = {};
  for (const key of DEALER_EDITABLE) {
    if (input[key] === undefined) continue;
    if (key === "active") out.active = Boolean(input.active);
    else if (key === "riskLimit") {
      // Boş = limit yok. Türkçe yazım (100.000,50) kabul edilir.
      const raw = String(input.riskLimit ?? "").trim().replace(/\s|₺/g, "");
      if (raw === "") out.riskLimit = null;
      else {
        // "100.000,50" ve "100.000" (binlik nokta) Türkçe; "1000.5" ondalık nokta.
        const tr = raw.includes(",") || /^\d{1,3}(\.\d{3})+$/.test(raw);
        const n = Number(tr ? raw.replace(/\./g, "").replace(",", ".") : raw);
        if (!Number.isFinite(n) || n < 0) throw new Error("Risk limiti geçerli bir tutar olmalı.");
        out.riskLimit = Math.round(n * 100) / 100;
      }
    } else if (key === "paymentDays") {
      const n = Math.floor(Number(String(input.paymentDays ?? "").trim() || 30));
      if (!Number.isFinite(n) || n < 0 || n > 365) throw new Error("Ödeme vadesi 0–365 gün olmalı.");
      out.paymentDays = n;
    } else {
      const v = String(input[key] ?? "").trim();
      out[key] = v === "" ? null : v;
    }
  }
  if (out.email) {
    out.email = out.email.toLocaleLowerCase("tr");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw new Error("E-posta adresi geçersiz.");
  }
  if (requireCompany && !out.companyName) throw new Error("Firma adı zorunlu.");
  if (out.companyName === null) throw new Error("Firma adı boş olamaz.");
  return out;
}

export function publicDealer(row) {
  if (!row) return null;
  const { passwordHash, ...rest } = row;
  // Oturum anahtarı için şifre izi; JSON'a girmez (enumerable değil), tarayıcıya gitmez.
  Object.defineProperty(rest, "pwv", { value: passwordVersion(passwordHash), enumerable: false });
  return rest;
}

export function passwordVersion(hash) {
  return hash ? crypto.createHash("sha256").update(String(hash)).digest("base64url").slice(0, 12) : null;
}

const SORTS = {
  // Yedek parçalar önce; kendi içinde stokta olanlar (çok stoklu önce), sonra koda göre.
  spareFirst: [["isSparePart", false], ["quantity", false], ["code", true]],
  priceAsc: [["price", true], ["code", true]],
  priceDesc: [["price", false], ["code", true]],
  stock: [["quantity", false], ["code", true]],
  code: [["code", true]],
};
export function resolveSort(sort) {
  return SORTS[sort] ? sort : "spareFirst";
}

// ---------- Bayi hesapları (yalnız Sita Yapı kullanıcıları) ----------

export async function listDealers() {
  const sb = getSupabaseClient();
  const { data, error } = await sb.from("b2bDealers").select("*").order("code");
  if (error) throw new Error(error.message);
  return (data || []).map(publicDealer);
}

/** Yeni bayi açar. Dönen şifre YALNIZ BİR KEZ gösterilir, hiçbir yerde saklanmaz. */
export async function addDealer(input, actingUserId) {
  await requireAdmin(actingUserId, "Bayi hesabı açma");
  const sb = getSupabaseClient();
  const clean = cleanDealerInput(input);
  const { data: codes, error: codeErr } = await sb.from("b2bDealers").select("code");
  if (codeErr) throw new Error(codeErr.message);
  const password = generateDealerPassword();
  const row = {
    ...clean,
    active: clean.active ?? true,
    code: nextDealerCode((codes || []).map((c) => c.code)),
    passwordHash: hashPassword(password),
    createdBy: actingUserId || null,
  };
  const { data, error } = await sb.from("b2bDealers").insert(row).select().single();
  if (error) throw new Error(error.code === "23505" ? "Bu e-posta ya da bayi kodu zaten kayıtlı." : error.message);
  await logActivity(actingUserId, "b2b", `bayi hesabı açtı: ${data.code} ${data.companyName}`);
  return { dealer: publicDealer(data), password };
}

export async function updateDealer(id, patch, actingUserId) {
  await requireAdmin(actingUserId, "Bayi hesabını düzenleme");
  const sb = getSupabaseClient();
  const clean = cleanDealerInput(patch, { requireCompany: false });
  const { data, error } = await sb
    .from("b2bDealers")
    .update({ ...clean, updatedBy: actingUserId || null, updatedAt: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error(error.code === "23505" ? "Bu e-posta başka bir bayide kayıtlı." : error.message);
  const what = clean.active === false ? "pasife aldı" : clean.active === true ? "aktif etti" : "düzenledi";
  await logActivity(actingUserId, "b2b", `bayi hesabını ${what}: ${data.code} ${data.companyName}`);
  return publicDealer(data);
}

export async function resetDealerPassword(id, actingUserId) {
  await requireAdmin(actingUserId, "Bayi şifresi sıfırlama");
  const sb = getSupabaseClient();
  const password = generateDealerPassword();
  const { data, error } = await sb
    .from("b2bDealers")
    .update({ passwordHash: hashPassword(password), updatedBy: actingUserId || null, updatedAt: new Date().toISOString() })
    .eq("id", id)
    .select("code,companyName")
    .single();
  if (error) throw new Error(error.message);
  await logActivity(actingUserId, "b2b", `bayi şifresini sıfırladı: ${data.code} ${data.companyName}`);
  return { password };
}

// ---------- Bayi girişi (API sunucusu) ----------

/** Bayi kodu (B-0001) ya da e-posta + şifre. Pasif bayi giremez. */
export async function authenticateDealer(login, password) {
  const key = String(login || "").trim();
  if (!key || !password) return null;
  const sb = getSupabaseClient();
  const isCode = /^b-\d+$/i.test(key);
  const { data, error } = await sb
    .from("b2bDealers")
    .select("*")
    .eq(isCode ? "code" : "email", isCode ? key.toUpperCase() : key.toLocaleLowerCase("tr"))
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || !data.active || !verifyPassword(String(password), data.passwordHash)) return null;
  await sb.from("b2bDealers").update({ lastLoginAt: new Date().toISOString() }).eq("id", data.id);
  return publicDealer(data);
}

/**
 * ⚠️ GEÇİCİ — YAYINDAN ÖNCE KALDIRILACAK (kullanıcı kararı, 2026-12-11).
 * Yalnız DEV sunucusunda (NODE_ENV=development) şifresiz giriş: yazılan
 * kod/e-postadaki bayi, boşsa ilk aktif bayi. Canlıda (production) asla
 * çalışmaz; server/b2b.js de ayrıca NODE_ENV'i denetler.
 */
export async function devLoginDealer(login) {
  if (process.env.NODE_ENV !== "development") return null;
  const sb = getSupabaseClient();
  const key = String(login || "").trim();
  let query = sb.from("b2bDealers").select("*").eq("active", true);
  if (key) {
    const isCode = /^b-\d+$/i.test(key);
    query = query.eq(isCode ? "code" : "email", isCode ? key.toUpperCase() : key.toLocaleLowerCase("tr"));
  }
  const { data, error } = await query.order("code").limit(1);
  if (error) throw new Error(error.message);
  return data?.[0] ? publicDealer(data[0]) : null;
}

export async function getActiveDealer(id) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.from("b2bDealers").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data && data.active ? publicDealer(data) : null;
}

// ---------- Katalog ----------

let facetsCache = { at: 0, value: null };
const FACETS_TTL_MS = 5 * 60 * 1000;

/** Kategoriler (yedek parça önce) ve aktif markalar — 5 dk önbellekli. */
export async function getCatalogFacets() {
  if (facetsCache.value && Date.now() - facetsCache.at < FACETS_TTL_MS) return facetsCache.value;
  const sb = getSupabaseClient();
  const counts = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from("stockItems").select("category").range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const r of data) {
      const c = (r.category || "").normalize("NFC").trim();
      if (c) counts.set(c, (counts.get(c) || 0) + 1);
    }
    if (data.length < 1000) break;
  }
  const categories = [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => (b.name === SPARE_PART_CATEGORY) - (a.name === SPARE_PART_CATEGORY) || b.count - a.count);
  const { data: brands, error } = await sb
    .from("brands")
    .select("name,logoUrl,sortOrder")
    .eq("active", true)
    .order("sortOrder");
  if (error) throw new Error(error.message);
  facetsCache = { at: Date.now(), value: { categories, brands: brands || [] } };
  return facetsCache.value;
}

/**
 * Bayi kataloğu. Parametreler: q (kod/ad/barkod), category, brand (ad),
 * inStock (true), sort (spareFirst|priceAsc|priceDesc|stock|code), page, pageSize.
 */
export async function listCatalog(params = {}) {
  const sb = getSupabaseClient();
  const pageSize = Math.min(Math.max(Number(params.pageSize) || 24, 1), CATALOG_PAGE_SIZE_MAX);
  const page = Math.max(Number(params.page) || 1, 1);
  let query = sb.from("stockItems").select(CATALOG_COLUMNS, { count: "exact" });

  const q = sanitizeSearch(params.q);
  if (q) query = query.or(`code.ilike.%${q}%,name.ilike.%${q}%,barcode.eq.${q}`);
  if (params.category) query = query.eq("category", String(params.category));
  if (params.brand) {
    const { data: brand, error } = await sb.from("brands").select("id").eq("name", String(params.brand)).maybeSingle();
    if (error) throw new Error(error.message);
    if (!brand) return { items: [], total: 0, page, pageSize };
    query = query.eq("brandId", brand.id);
  }
  if (params.inStock === true || params.inStock === "true" || params.inStock === "1") query = query.gt("quantity", 0);

  for (const [col, asc] of SORTS[resolveSort(params.sort)]) {
    query = query.order(col, { ascending: asc, nullsFirst: false });
  }
  const from = (page - 1) * pageSize;
  const { data, error, count } = await query.range(from, from + pageSize - 1);
  if (error) throw new Error(error.message);
  return { items: (data || []).map(toDealerProduct), total: count ?? 0, page, pageSize };
}

/** Tek ürün (ürün detayı sayfası). Bulunamazsa null. */
export async function getDealerProduct(id) {
  const key = String(id ?? "").trim();
  if (!key || key.length > 64 || !/^[0-9A-Za-z_-]+$/.test(key)) return null;
  const sb = getSupabaseClient();
  const { data, error } = await sb.from("stockItems").select(CATALOG_COLUMNS).eq("id", key).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toDealerProduct(data) : null;
}

export const LOOKUP_MAX_CODES = 200;

/** Hızlı sipariş kod listesini temizler: boşluk at, büyük harf, tekrarları ayıkla, sınırla. */
export function normalizeCodes(codes) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(codes) ? codes : []) {
    const c = String(raw ?? "").replace(/\s+/g, "").toLocaleUpperCase("tr-TR").replace(/[^0-9A-ZÇĞİÖŞÜ.\-_/]/g, "").slice(0, 40);
    if (!c || seen.has(c)) continue;
    seen.add(c);
    out.push(c);
    if (out.length >= LOOKUP_MAX_CODES) break;
  }
  return out;
}

/**
 * Hızlı sipariş: kodları tam eşleşmeyle bulur. Bulunamayanlara en fazla 3
 * benzer kod önerir. Yanıt: { found: {KOD: ürün}, missing: {KOD: [öneri]} }.
 */
export async function lookupCodes(codes) {
  const list = normalizeCodes(codes);
  if (!list.length) return { found: {}, missing: {} };
  const sb = getSupabaseClient();
  const { data, error } = await sb.from("stockItems").select(CATALOG_COLUMNS).in("code", list);
  if (error) throw new Error(error.message);
  const found = {};
  for (const row of data || []) found[String(row.code).toLocaleUpperCase("tr-TR")] = toDealerProduct(row);

  const missing = {};
  const absent = list.filter((c) => !found[c]);
  // Küçük harfli kayıtlı kodlar için ikinci deneme (ilike tam eşleşme) + öneriler.
  for (const c of absent.slice(0, 20)) {
    const safe = sanitizeSearch(c);
    if (!safe) {
      missing[c] = [];
      continue;
    }
    const { data: exact } = await sb.from("stockItems").select(CATALOG_COLUMNS).ilike("code", safe).limit(1);
    if (exact?.length) {
      found[c] = toDealerProduct(exact[0]);
      continue;
    }
    const stem = safe.slice(0, Math.max(4, safe.length - 2));
    const { data: near } = await sb.from("stockItems").select("code,name").ilike("code", `${stem}%`).order("code").limit(3);
    missing[c] = (near || []).map((r) => ({ code: r.code, name: r.name || "" }));
  }
  for (const c of absent.slice(20)) if (!found[c]) missing[c] = [];
  return { found, missing };
}

// ---------- Siparişler (Faz 3) ----------
// Teklif akışı kullanıcı kararıyla KALDIRILDI (2026-12-11): bayi doğrudan sipariş verir.
// Akış: bayi sepetten sipariş gönderir (received) → yönetici paneli durumları
// ilerletir (confirmed → preparing → shipped → delivered) ya da iptal eder;
// stok hatalıysa tek kalem iptal edilebilir; ödeme "ödendi" olarak işlenir.
// Cari = iptal olmayan siparişlerin KDV dahil toplamı − alınan ödemeler.

/** Bayiye/personele aynen gösterilebilecek hata (doğrulama). Diğer hatalar gizlenir. */
export function userError(message) {
  const err = new Error(message);
  err.expose = true;
  return err;
}

export const ORDER_MAX_ITEMS = 200;
export const ORDER_STATUSES = ["received", "confirmed", "preparing", "partially_shipped", "shipped", "delivered", "cancelled"];
export const ORDER_STATUS_TR = {
  received: "Sipariş alındı",
  confirmed: "Onaylandı",
  preparing: "Hazırlanıyor",
  partially_shipped: "Kısmi sevk",
  shipped: "Sevk edildi",
  delivered: "Teslim edildi",
  cancelled: "İptal edildi",
};
const PAYMENT_METHODS = ["transfer", "cash", "card", "check", "other"];
const PAYMENT_METHOD_TR = { transfer: "Havale/EFT", cash: "Nakit", card: "Kart", check: "Çek", other: "Diğer" };

export function todayIstanbul(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul" }).format(now); // YYYY-MM-DD
}
function addDays(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const text = (v, max = 500) => String(v ?? "").trim().slice(0, max) || null;

/** Sepetten gelen kalemleri temizler: [{id, qty}] → birleştirir, sınırlar. */
export function cleanOrderItems(items) {
  const byId = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    const id = String(it?.id ?? "").trim();
    if (!/^[0-9A-Za-z_-]{1,64}$/.test(id)) continue;
    const qty = Math.floor(Number(it?.qty));
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const seen = it?.price == null || it.price === "" ? null : Number(it.price);
    const prev = byId.get(id);
    byId.set(id, { qty: Math.min(99999, (prev?.qty || 0) + qty), seen: Number.isFinite(seen) ? seen : prev?.seen ?? null });
  }
  const list = [...byId].map(([id, v]) => ({ id, qty: v.qty, seen: v.seen }));
  if (!list.length) throw userError("Sepetiniz boş.");
  if (list.length > ORDER_MAX_ITEMS) throw userError(`Bir siparişte en fazla ${ORDER_MAX_ITEMS} kalem olabilir.`);
  return list;
}

/** Sipariş başlık bilgilerini doğrular. */
// Teslimat şeklini bayi seçmez (kullanıcı kararı 2026-12-11); adres isteğe bağlı.
export function cleanOrderHeader(h = {}, today = todayIstanbul()) {
  const deliveryMethod = "address";
  const deliveryAddress = text(h.deliveryAddress, 400);
  let requestedDate = null;
  if (h.requestedDate) {
    requestedDate = String(h.requestedDate).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(requestedDate) || requestedDate < today) throw userError("İstenen teslim tarihi bugün ya da sonrası olmalı.");
  }
  return { deliveryMethod, deliveryAddress, requestedDate, customerRef: text(h.customerRef, 60), note: text(h.note, 1000) };
}

/** Kalemlerden sipariş toplamları (iptal edilenler hariç). */
export function orderTotals(items) {
  const ex = roundMoney(items.filter((i) => (i.status || "active") === "active").reduce((s, i) => s + (Number(i.lineExVat) || 0), 0));
  const vat = roundMoney(ex * VAT_RATE);
  return { totalExVat: ex, totalVat: vat, totalIncVat: roundMoney(ex + vat) };
}

export function paymentStatusFor(paid, total) {
  if (paid <= 0) return "unpaid";
  return paid >= total - 0.009 ? "paid" : "partial";
}

function stockNote(note) {
  try {
    const x = JSON.parse(note);
    return `${x.code} · ${x.parts.map((p) => `${p.depotName || "Depo"} ${p.qty}`).join(", ")}`;
  } catch {
    return "";
  }
}

function eventText(e) {
  if (e.type === "status") return ORDER_STATUS_TR[e.value] || e.value;
  if (e.type === "status_back") return `Durum geri alındı → ${ORDER_STATUS_TR[e.value] || e.value}`;
  if (e.type === "payment") return `Ödeme alındı · ${e.value}${e.note ? ` · ${e.note}` : ""}`;
  if (e.type === "item_cancel") return `${e.value} kalemi iptal edildi${e.note ? `: ${e.note}` : ""}`;
  if (e.type === "item_restore") return `${e.value} kalemi geri alındı`;
  if (e.type === "shipping") return `Kargo / irsaliye: ${e.value}`;
  if (e.type === "item_qty") return `${e.value} adedi değişti: ${e.note}`;
  if (e.type === "cancel") return `Sipariş iptal edildi${e.note ? `: ${e.note}` : ""}`;
  if (e.type === "stock_out") return `Stoktan düşüldü: ${stockNote(e.note)}`;
  if (e.type === "stock_in") return `Stoğa geri eklendi: ${stockNote(e.note)}`;
  return e.note || e.value || "";
}

/** Sipariş + kalemler + geçmiş → istemci şekli. depots yalnız personele. */
export function shapeOrder(o, items = [], events = [], { depots = null, dealer = null } = {}) {
  return {
    id: o.id,
    orderNo: o.orderNo,
    status: o.status,
    paymentStatus: o.paymentStatus,
    deliveryMethod: o.deliveryMethod,
    deliveryAddress: o.deliveryAddress || null,
    customerRef: o.customerRef || null,
    requestedDate: o.requestedDate || null,
    note: o.note || null,
    shippingNote: o.shippingNote || null,
    cancelReason: o.cancelReason || null,
    totalExVat: Number(o.totalExVat),
    totalVat: Number(o.totalVat),
    totalIncVat: Number(o.totalIncVat),
    paidAmount: Number(o.paidAmount || 0),
    dueDate: o.dueDate || null,
    createdAt: o.createdAt,
    itemCount: items.filter((i) => i.status === "active").length,
    dealer,
    items: items.map((i) => ({
      id: i.id,
      stockItemId: i.stockItemId,
      code: i.code,
      name: i.name,
      qty: i.qty,
      shippedQty: i.shippedQty,
      unitExVat: i.unitExVat == null ? null : Number(i.unitExVat),
      lineExVat: i.lineExVat == null ? null : Number(i.lineExVat),
      status: i.status,
      cancelReason: i.cancelReason || null,
      ...(depots ? { depots: depots.get(String(i.stockItemId)) || [] } : {}),
    })),
    // Stok hareketleri (hangi depodan düşüldü) yalnız personele gösterilir.
    events: events.filter((e) => depots || !String(e.type).startsWith("stock")).map((e) => ({ at: e.at, type: e.type, text: eventText(e) })),
  };
}

async function nextNo(prefix) {
  const { data, error } = await getSupabaseClient().rpc("b2b_next_no", { prefix });
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Bayinin bakiyesi = Σ (iptal olmayan sipariş tutarı) − Σ (bütün ödemeler).
 * Ekstreyle aynı hesap (inceleme #4): ödenmiş sipariş/kalem iptal edilince
 * bakiye EKSİYE düşer, bu bayinin ALACAĞIDIR (kaybolmaz).
 * overdue: vadesi geçmiş siparişlerin ödenmemiş kısmı (eksiye inmez).
 */
function balanceFrom(orders, payments) {
  const today = todayIstanbul();
  let debit = 0;
  let overdue = 0;
  for (const o of orders || []) {
    debit += Number(o.totalIncVat) || 0;
    const open = Math.max(0, Number(o.totalIncVat) - Number(o.paidAmount || 0));
    if (o.dueDate && o.dueDate < today) overdue += open;
  }
  const credit = (payments || []).reduce((t, p) => t + (Number(p.amount) || 0), 0);
  return { balance: roundMoney(debit - credit), overdue: roundMoney(overdue) };
}

/** Bütün satırları sayfalayarak çeker (Supabase tek seferde en çok 1000 satır döndürür; inceleme #10). */
async function selectAll(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}

export async function dealerBalance(dealerId) {
  const sb = getSupabaseClient();
  const [orders, pays] = await Promise.all([
    selectAll(() => sb.from("b2bOrders").select("id,totalIncVat,paidAmount,dueDate").eq("dealerId", dealerId).neq("status", "cancelled").order("id")),
    selectAll(() => sb.from("b2bPayments").select("id,amount").eq("dealerId", dealerId).order("id")),
  ]);
  return balanceFrom(orders, pays);
}

/** Bayi: sepetten sipariş ver. Fiyat, ad ve stok sunucuda veritabanından alınır. */
export async function placeOrder(dealerId, body = {}) {
  const wanted = cleanOrderItems(body.items);
  const header = cleanOrderHeader(body);
  const sb = getSupabaseClient();
  const { data: dealer, error: de } = await sb.from("b2bDealers").select("id,active,riskLimit,paymentDays").eq("id", dealerId).maybeSingle();
  if (de) throw new Error(de.message);
  if (!dealer?.active) throw userError("Bayi hesabı kapalı.");

  const { data: rows, error } = await sb.from("stockItems").select("id,code,name,price,quantity").in("id", wanted.map((w) => w.id));
  if (error) throw new Error(error.message);
  const byId = new Map((rows || []).map((r) => [String(r.id), r]));
  const problems = [];
  const priceChanged = [];
  const lines = [];
  for (const w of wanted) {
    const r = byId.get(w.id);
    if (!r) {
      problems.push("Sepetteki bir ürün artık satışta değil.");
      continue;
    }
    const stock = Math.max(0, Number(r.quantity) || 0);
    if (stock <= 0) problems.push(`${r.code} stokta kalmadı.`);
    else if (w.qty > stock) problems.push(`${r.code} için stok ${stock} adet (siz ${w.qty} istediniz).`);
    const price = Number(r.price);
    const unit = r.price != null && price > 0 ? roundMoney(price) : null;
    // Fiyatsız ürün sipariş edilemez (inceleme #5): yönetimde fiyat girilecek yer yok, 0 ₺ kalıyordu.
    if (unit == null) problems.push(`${r.code} için fiyat tanımlı değil, sepetten çıkarın.`);
    // Bayinin sepette gördüğü fiyat değiştiyse sessizce farklı tutarla sipariş açılmasın (inceleme #6).
    else if (w.seen != null && Math.abs(roundMoney(w.seen) - unit) > 0.005) priceChanged.push(r.code);
    lines.push({
      stockItemId: r.id,
      code: r.code,
      name: r.name || "",
      qty: w.qty,
      unitExVat: unit,
      lineExVat: unit == null ? null : roundMoney(unit * w.qty),
      lineIncVat: unit == null ? null : roundMoney(unit * w.qty * (1 + VAT_RATE)),
    });
  }
  if (problems.length) throw userError(`Sepetinizi güncelleyin: ${problems.join(" ")}`);
  if (priceChanged.length) throw userError(`Fiyatı değişen ürün var (${priceChanged.join(", ")}). Sepeti yeniden açıp yeni tutarı kontrol edin.`);

  const totals = orderTotals(lines);
  if (dealer.riskLimit != null) {
    const { balance } = await dealerBalance(dealerId);
    if (balance + totals.totalIncVat > Number(dealer.riskLimit) + 0.009) {
      throw userError(`Bu sipariş risk limitinizi aşıyor (açık bakiye ${balance.toLocaleString("tr-TR")} ₺, limit ${Number(dealer.riskLimit).toLocaleString("tr-TR")} ₺). Satış temsilcinizle görüşün.`);
    }
  }

  const orderNo = await nextNo("S");
  const { data: o, error: e2 } = await sb
    .from("b2bOrders")
    .insert({ orderNo, dealerId, ...header, ...totals, dueDate: addDays(todayIstanbul(), Number(dealer.paymentDays ?? 30)) })
    .select()
    .single();
  if (e2) throw new Error(e2.message);
  const { error: e3 } = await sb.from("b2bOrderItems").insert(lines.map((l) => ({ ...l, orderId: o.id })));
  if (e3) {
    await sb.from("b2bOrders").delete().eq("id", o.id);
    throw new Error(e3.message);
  }
  await sb.from("b2bOrderEvents").insert({ orderId: o.id, type: "status", value: "received" });
  return getOrder(o.id, { dealerId });
}

async function depotMap(stockItemIds) {
  const ids = [...new Set(stockItemIds.filter(Boolean).map(String))];
  const map = new Map();
  if (!ids.length) return map;
  const sb = getSupabaseClient();
  const [{ data: rows, error }, { data: depots, error: e2 }] = await Promise.all([
    sb.from("stockItemDepots").select("stockItemId,depotId,quantity").in("stockItemId", ids),
    sb.from("depots").select("id,name"),
  ]);
  if (error) throw new Error(error.message);
  if (e2) throw new Error(e2.message);
  const names = new Map((depots || []).map((d) => [String(d.id), d.name]));
  for (const r of rows || []) {
    if (!(Number(r.quantity) > 0)) continue;
    const list = map.get(String(r.stockItemId)) || [];
    list.push({ name: names.get(String(r.depotId)) || "Depo", qty: Number(r.quantity) });
    map.set(String(r.stockItemId), list);
  }
  return map;
}

/** Tek sipariş. dealerId verilirse yalnız o bayinin siparişi; staff=true ise depo + bayi bilgisi. */
export async function getOrder(id, { dealerId = null, staff = false } = {}) {
  const sb = getSupabaseClient();
  let query = sb.from("b2bOrders").select(staff ? "*, b2bDealers(code,companyName,contactName,phone,email)" : "*").eq("id", String(id));
  if (dealerId) query = query.eq("dealerId", dealerId);
  const { data: o, error } = await query.maybeSingle();
  if (error) throw new Error(error.message);
  if (!o) return null;
  const [{ data: items, error: e1 }, { data: events, error: e2 }] = await Promise.all([
    sb.from("b2bOrderItems").select("*").eq("orderId", o.id).order("code"),
    sb.from("b2bOrderEvents").select("*").eq("orderId", o.id).order("at"),
  ]);
  if (e1) throw new Error(e1.message);
  if (e2) throw new Error(e2.message);
  const depots = staff ? await depotMap((items || []).map((i) => i.stockItemId)) : null;
  return shapeOrder(o, items || [], events || [], { depots, dealer: staff ? o.b2bDealers || null : null });
}

/** Liste: bayi kendi siparişlerini, personel hepsini (bayi bilgisiyle) görür. */
export async function listOrders({ dealerId = null } = {}) {
  const sb = getSupabaseClient();
  let query = sb
    .from("b2bOrders")
    .select(`*, b2bOrderItems(status)${dealerId ? "" : ", b2bDealers(code,companyName,contactName,phone,email)"}`)
    .order("createdAt", { ascending: false })
    .limit(500);
  if (dealerId) query = query.eq("dealerId", dealerId);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data || []).map((o) => {
    const shaped = shapeOrder(o, o.b2bOrderItems || [], [], { dealer: dealerId ? null : o.b2bDealers || null });
    delete shaped.items;
    delete shaped.events;
    return shaped;
  });
}

async function loadForUpdate(id) {
  const sb = getSupabaseClient();
  const { data: o, error } = await sb.from("b2bOrders").select("*").eq("id", String(id)).maybeSingle();
  if (error) throw new Error(error.message);
  if (!o) throw userError("Sipariş bulunamadı.");
  return o;
}
async function addEvent(orderId, type, value, note, by) {
  await getSupabaseClient().from("b2bOrderEvents").insert({ orderId, type, value: value ?? null, note: note ?? null, by: by || null });
}
async function recalc(orderId, actingUserId) {
  const sb = getSupabaseClient();
  const { data: items, error } = await sb.from("b2bOrderItems").select("status,lineExVat").eq("orderId", orderId);
  if (error) throw new Error(error.message);
  const t = orderTotals(items || []);
  const { data: o } = await sb.from("b2bOrders").select("paidAmount").eq("id", orderId).single();
  const { error: e2 } = await sb
    .from("b2bOrders")
    .update({ ...t, paymentStatus: paymentStatusFor(Number(o.paidAmount || 0), t.totalIncVat), updatedAt: new Date().toISOString(), updatedBy: actingUserId || null })
    .eq("id", orderId);
  if (e2) throw new Error(e2.message);
}

// ---------- Sipariş sevk edilince stoktan düşme (kullanıcı kararı 2026-12-11) ----------
// Sipariş ilk kez "sevk edildi" (ya da "teslim edildi") olunca aktif kalemler
// depo stoğundan düşülür; ürün birden çok depodaysa önce en çok stoku olandan.
// Masaüstünün kendi depo fonksiyonları kullanılır (stockItemDepots asıl kaynak,
// stockItems.quantity toplamı oradan eşitlenir; işlem geçmişine yazılır).
// Sevkten sonra kalem/sipariş iptalinde stok AYNI depolara geri eklenir.
// Hangi depodan kaç düşüldüğü b2bOrderEvents'te (stock_out / stock_in) tutulur.

/** Depo stoklarından en çok olandan başlayarak plan çıkarır. Yetmezse null. */
export function planDepotAllocation(depotRows, qty) {
  const rows = [...depotRows].filter((r) => Number(r.quantity) > 0).sort((a, b) => Number(b.quantity) - Number(a.quantity));
  const parts = [];
  let left = qty;
  for (const r of rows) {
    if (left <= 0) break;
    const take = Math.min(left, Number(r.quantity));
    parts.push({ depotId: r.depotId, depotName: r.depotName || null, qty: take });
    left -= take;
  }
  return left > 0 ? null : parts;
}

async function orderEvents(orderId) {
  const { data, error } = await getSupabaseClient().from("b2bOrderEvents").select("*").eq("orderId", orderId).order("at");
  if (error) throw new Error(error.message);
  return data || [];
}

/** Kalem başına hâlâ düşülmüş duran miktar (depo → adet): stock_out − stock_in. */
function netDeducted(events, itemId) {
  const net = new Map();
  for (const e of events) {
    if ((e.type !== "stock_out" && e.type !== "stock_in") || e.value !== String(itemId)) continue;
    let x;
    try {
      x = JSON.parse(e.note);
    } catch {
      continue;
    }
    for (const p of x.parts || []) {
      const k = p.depotId;
      const cur = net.get(k) || { depotId: k, depotName: p.depotName, qty: 0 };
      cur.qty += e.type === "stock_out" ? p.qty : -p.qty;
      net.set(k, cur);
    }
  }
  return [...net.values()].filter((p) => p.qty > 0);
}

async function depotRowsFor(stockItemIds) {
  const sb = getSupabaseClient();
  const [{ data: rows, error }, { data: depots, error: e2 }] = await Promise.all([
    sb.from("stockItemDepots").select("stockItemId,depotId,quantity").in("stockItemId", stockItemIds.map(String)),
    sb.from("depots").select("id,name"),
  ]);
  if (error) throw new Error(error.message);
  if (e2) throw new Error(e2.message);
  const names = new Map((depots || []).map((d) => [String(d.id), d.name]));
  const by = new Map();
  for (const r of rows || []) {
    const list = by.get(String(r.stockItemId)) || [];
    list.push({ depotId: r.depotId, depotName: names.get(String(r.depotId)) || "Depo", quantity: Number(r.quantity) || 0 });
    by.set(String(r.stockItemId), list);
  }
  return by;
}

/**
 * Kalemleri hedef sevk adedine getirir: (hedef − şimdiye kadar sevk edilen) kadar
 * stoktan düşer ve shippedQty'yi günceller. targets: Map(itemId → hedef adet).
 * Önce hepsinin stoğu yettiğini denetler; yetmezse hiçbirini düşmez.
 */
async function shipItems(o, items, targets, actingUserId) {
  const work = [];
  for (const it of items) {
    const target = Math.min(it.qty, Math.max(0, Math.floor(Number(targets.get(String(it.id))) || 0)));
    const delta = target - (Number(it.shippedQty) || 0);
    if (delta > 0) work.push({ it, target, delta });
  }
  if (!work.length) return;
  const rows = await depotRowsFor(work.filter((w) => w.it.stockItemId).map((w) => w.it.stockItemId));
  const short = [];
  for (const w of work) {
    if (!w.it.stockItemId) continue;
    const depotRows = rows.get(String(w.it.stockItemId)) || [];
    w.plan = planDepotAllocation(depotRows, w.delta);
    if (!w.plan) short.push(`${w.it.code} (stok ${depotRows.reduce((s, r) => s + Math.max(0, r.quantity), 0)}, gönderilecek ${w.delta})`);
  }
  if (short.length) throw userError(`Stok yetersiz, sevk edilemedi: ${short.join(", ")}. Kalemi iptal edip tekrar deneyin.`);
  const sb = getSupabaseClient();
  for (const w of work) {
    // Aynı anda iki sevk isteği gelirse ikisi de aynı eski adedi görür; yalnız
    // shippedQty hâlâ eski değerdeyse yazılır, diğeri reddedilir (inceleme #2).
    const before = Number(w.it.shippedQty) || 0;
    const { data: claimed, error } = await sb.from("b2bOrderItems").update({ shippedQty: w.target }).eq("id", w.it.id).eq("shippedQty", before).select("id");
    if (error) throw new Error(error.message);
    if (!claimed?.length) throw userError("Sipariş bu sırada başka bir ekrandan değiştirildi. Sayfayı yenileyip tekrar deneyin.");
    const done = [];
    try {
      for (const p of w.plan || []) {
        await deductStockItemDepotQuantity(w.it.stockItemId, p.depotId, p.qty, actingUserId, { reason: `B2B sipariş ${o.orderNo}`, strict: true });
        done.push(p);
      }
    } catch (err) {
      for (const p of done) await addStockItemDepotQuantity(w.it.stockItemId, p.depotId, p.qty, actingUserId, { reason: `B2B sipariş ${o.orderNo} (sevk yapılamadı, geri)` });
      await sb.from("b2bOrderItems").update({ shippedQty: before }).eq("id", w.it.id);
      throw userError(`${w.it.code}: stok bu sırada değişti, sevk edilemedi. Sayfayı yenileyip tekrar deneyin.`);
    }
    if (w.plan) await addEvent(o.id, "stock_out", String(w.it.id), JSON.stringify({ code: w.it.code, parts: w.plan }), actingUserId);
  }
}
const fullTargets = (items) => new Map(items.map((i) => [String(i.id), i.qty]));

/** Kalemin düşülmüş stoğunu aynı depolara geri ekler ve sevk adedini sıfırlar. */
async function returnItem(o, it, events, actingUserId) {
  const parts = netDeducted(events, it.id);
  if (parts.length && it.stockItemId) {
    for (const p of parts) {
      await addStockItemDepotQuantity(it.stockItemId, p.depotId, p.qty, actingUserId, { reason: `B2B sipariş ${o.orderNo} iptal` });
    }
    await addEvent(o.id, "stock_in", String(it.id), JSON.stringify({ code: it.code, parts }), actingUserId);
  }
  if (Number(it.shippedQty) > 0) await getSupabaseClient().from("b2bOrderItems").update({ shippedQty: 0 }).eq("id", it.id);
}

// Stok SEVK EDİLİNCE düşer (kullanıcı kararı 2026-12-11): "Kısmi sevk"te gönderilen
// adet kadar, "Sevk edildi"/"Teslim edildi"de kalan adetlerin tamamı.
const FULL_SHIP_STATUSES = new Set(["shipped", "delivered"]);
const NOT_SHIPPED_STATUSES = new Set(["received", "confirmed", "preparing"]);
const STATUS_ORDER = ["received", "confirmed", "preparing", "partially_shipped", "shipped", "delivered"];

async function activeItems(orderId) {
  const { data, error } = await getSupabaseClient().from("b2bOrderItems").select("*").eq("orderId", orderId).eq("status", "active");
  if (error) throw new Error(error.message);
  return data || [];
}

/** Personel: durum değiştir. */
export async function setOrderStatus(id, status, actingUserId) {
  if (!ORDER_STATUSES.includes(status) || status === "cancelled") throw userError("Geçersiz durum.");
  if (status === "partially_shipped") throw userError("Kısmi sevk için gönderilen adetleri girin.");
  const o = await loadForUpdate(id);
  if (o.status === "cancelled") throw userError("İptal edilmiş sipariş değiştirilemez.");
  if (o.status === status) return getOrder(id, { staff: true });
  // Sevk edildi / teslim edildi: henüz gönderilmemiş adetlerin tamamı stoktan düşer.
  const back = STATUS_ORDER.indexOf(status) < STATUS_ORDER.indexOf(o.status);
  if (FULL_SHIP_STATUSES.has(status)) {
    const items = await activeItems(o.id);
    await shipItems(o, items, fullTargets(items), actingUserId);
  } else if (back && NOT_SHIPPED_STATUSES.has(status)) {
    // Geri alma (ör. Sevk edildi → Hazırlanıyor): gönderilmiş adetler stoğa döner.
    const events = await orderEvents(o.id);
    for (const it of await activeItems(o.id)) await returnItem(o, it, events, actingUserId);
  }
  const { error } = await getSupabaseClient().from("b2bOrders").update({ status, updatedAt: new Date().toISOString(), updatedBy: actingUserId || null }).eq("id", o.id);
  if (error) throw new Error(error.message);
  await addEvent(o.id, back ? "status_back" : "status", status, null, actingUserId);
  await logActivity(actingUserId, "b2b", `sipariş durumunu ${back ? "geri aldı" : "değiştirdi"}: ${o.orderNo} → ${ORDER_STATUS_TR[status]}`);
  return getOrder(id, { staff: true });
}

/**
 * Personel: kısmi sevk. shipped: [{itemId, qty}] — her kalem için ŞİMDİYE KADAR
 * toplam gönderilen adet (önceki sevkler dahil). Fark kadar stoktan düşer.
 * Bütün kalemler tamamlanırsa durum "Sevk edildi" olur.
 */
export async function shipOrderPartially(id, shipped, actingUserId) {
  const o = await loadForUpdate(id);
  if (o.status === "cancelled") throw userError("İptal edilmiş sipariş sevk edilemez.");
  const items = await activeItems(o.id);
  const targets = new Map();
  for (const s of Array.isArray(shipped) ? shipped : []) targets.set(String(s.itemId), Math.floor(Number(s.qty)) || 0);
  for (const it of items) {
    const t = targets.has(String(it.id)) ? targets.get(String(it.id)) : Number(it.shippedQty) || 0;
    if (t < (Number(it.shippedQty) || 0)) throw userError(`${it.code}: daha önce ${it.shippedQty} adet gönderildi, daha az yazılamaz.`);
    if (t > it.qty) throw userError(`${it.code}: sipariş adedi ${it.qty}.`);
    targets.set(String(it.id), t);
  }
  if (!items.some((it) => targets.get(String(it.id)) > (Number(it.shippedQty) || 0))) throw userError("Gönderilen yeni adet girmediniz.");
  await shipItems(o, items, targets, actingUserId);
  const all = items.every((it) => targets.get(String(it.id)) >= it.qty);
  const status = all ? "shipped" : "partially_shipped";
  if (o.status !== status) {
    const { error } = await getSupabaseClient().from("b2bOrders").update({ status, updatedAt: new Date().toISOString(), updatedBy: actingUserId || null }).eq("id", o.id);
    if (error) throw new Error(error.message);
    await addEvent(o.id, "status", status, null, actingUserId);
  }
  await logActivity(actingUserId, "b2b", `sipariş sevk etti (${all ? "tamamı" : "kısmi"}): ${o.orderNo}`);
  return getOrder(id, { staff: true });
}

/** Personel: kargo / irsaliye bilgisi (bayi görür). */
export async function setOrderShippingNote(id, note, actingUserId) {
  const o = await loadForUpdate(id);
  const v = text(note, 300);
  const { error } = await getSupabaseClient().from("b2bOrders").update({ shippingNote: v, updatedAt: new Date().toISOString(), updatedBy: actingUserId || null }).eq("id", o.id);
  if (error) throw new Error(error.message);
  if (v) await addEvent(o.id, "shipping", v, null, actingUserId);
  return getOrder(id, { staff: true });
}

/** Personel: siparişin tamamını iptal et. */
export async function cancelOrder(id, reason, actingUserId) {
  const o = await loadForUpdate(id);
  if (o.status === "cancelled") throw userError("Sipariş zaten iptal.");
  const why = text(reason, 300);
  const events = await orderEvents(o.id);
  for (const it of await activeItems(o.id)) await returnItem(o, it, events, actingUserId);
  const { error } = await getSupabaseClient()
    .from("b2bOrders")
    .update({ status: "cancelled", cancelReason: why, updatedAt: new Date().toISOString(), updatedBy: actingUserId || null })
    .eq("id", o.id);
  if (error) throw new Error(error.message);
  await addEvent(o.id, "cancel", null, why, actingUserId);
  await logActivity(actingUserId, "b2b", `siparişi iptal etti: ${o.orderNo}`);
  return getOrder(id, { staff: true });
}

/** Personel: tek kalemi iptal et / geri al (stok hatası). Toplamlar yeniden hesaplanır. */
export async function setOrderItemCancelled(id, itemId, cancelled, reason, actingUserId) {
  const o = await loadForUpdate(id);
  if (o.status === "cancelled") throw userError("İptal edilmiş sipariş değiştirilemez.");
  const sb = getSupabaseClient();
  const { data: it, error } = await sb.from("b2bOrderItems").select("*").eq("id", String(itemId)).eq("orderId", o.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!it) throw userError("Kalem bulunamadı.");
  if ((it.status === "cancelled") === cancelled) return getOrder(id, { staff: true });
  // İptal → sevk edilmiş adet stoğa geri eklenir. Geri alma → sipariş sevk
  // edilmiş durumdaysa kalem yeniden tam sevk sayılır ve stoktan düşer.
  if (cancelled) await returnItem(o, it, await orderEvents(o.id), actingUserId);
  else if (FULL_SHIP_STATUSES.has(o.status)) await shipItems(o, [{ ...it, shippedQty: 0 }], fullTargets([it]), actingUserId);
  const why = cancelled ? text(reason, 300) : null;
  const { error: e2 } = await sb
    .from("b2bOrderItems")
    .update(
      cancelled
        ? { status: "cancelled", cancelReason: why, cancelledAt: new Date().toISOString(), cancelledBy: actingUserId || null }
        : { status: "active", cancelReason: null, cancelledAt: null, cancelledBy: null },
    )
    .eq("id", it.id);
  if (e2) throw new Error(e2.message);
  await recalc(o.id, actingUserId);
  await addEvent(o.id, cancelled ? "item_cancel" : "item_restore", it.code, why, actingUserId);
  await logActivity(actingUserId, "b2b", `sipariş kalemini ${cancelled ? "iptal etti" : "geri aldı"}: ${o.orderNo} ${it.code}`);
  return getOrder(id, { staff: true });
}

/** Personel: ödeme işle. amount boşsa kalanın tamamı ("ödendi"). */
export async function addOrderPayment(id, { amount, method = "transfer", note } = {}, actingUserId) {
  const o = await loadForUpdate(id);
  if (o.status === "cancelled") throw userError("İptal edilmiş siparişe ödeme girilemez.");
  const remaining = roundMoney(Number(o.totalIncVat) - Number(o.paidAmount || 0));
  if (remaining <= 0) throw userError("Bu siparişin ödemesi tamamlanmış.");
  const a = amount == null || amount === "" ? remaining : roundMoney(Number(amount));
  if (!(a > 0)) throw userError("Geçerli bir tutar girin.");
  if (a > remaining + 0.009) throw userError(`Tutar kalan borçtan (${remaining.toLocaleString("tr-TR")} ₺) fazla.`);
  const m = PAYMENT_METHODS.includes(method) ? method : "transfer";
  const sb = getSupabaseClient();
  // Aynı anda iki ödeme gelirse biri kaybolmasın: paidAmount yalnız okunan
  // değerdeyse güncellenir (inceleme #2); sonra ödeme satırı eklenir.
  const paid = roundMoney(Number(o.paidAmount || 0) + a);
  const { data: claimed, error: e2 } = await sb
    .from("b2bOrders")
    .update({ paidAmount: paid, paymentStatus: paymentStatusFor(paid, Number(o.totalIncVat)), updatedAt: new Date().toISOString(), updatedBy: actingUserId || null })
    .eq("id", o.id)
    .eq("paidAmount", o.paidAmount ?? 0)
    .select("id");
  if (e2) throw new Error(e2.message);
  if (!claimed?.length) throw userError("Bu siparişe bu sırada başka bir ödeme işlendi. Sayfayı yenileyip tekrar deneyin.");
  const { error } = await sb.from("b2bPayments").insert({ dealerId: o.dealerId, orderId: o.id, amount: a, method: m, note: text(note, 300), createdBy: actingUserId || null });
  if (error) {
    await sb.from("b2bOrders").update({ paidAmount: o.paidAmount ?? 0, paymentStatus: paymentStatusFor(Number(o.paidAmount || 0), Number(o.totalIncVat)) }).eq("id", o.id);
    throw new Error(error.message);
  }
  await addEvent(o.id, "payment", `${a.toLocaleString("tr-TR", { minimumFractionDigits: 2 })} ₺`, PAYMENT_METHOD_TR[m], actingUserId);
  await logActivity(actingUserId, "b2b", `sipariş ödemesi işledi: ${o.orderNo} ${a} TL`);
  return getOrder(id, { staff: true });
}

/** Bayi cari özeti + ekstre (siparişler borç, ödemeler alacak). */
export async function dealerAccount(dealerId) {
  const sb = getSupabaseClient();
  const [{ data: dealer }, orders, pays] = await Promise.all([
    sb.from("b2bDealers").select("riskLimit,paymentDays").eq("id", dealerId).maybeSingle(),
    selectAll(() => sb.from("b2bOrders").select("id,orderNo,createdAt,totalIncVat,paidAmount,dueDate,status").eq("dealerId", dealerId).neq("status", "cancelled").order("id")),
    selectAll(() => sb.from("b2bPayments").select("id,amount,paidOn,method,createdAt,orderId").eq("dealerId", dealerId).order("id")),
  ]);
  const orderNo = new Map((orders || []).map((o) => [o.id, o.orderNo]));
  const missing = [...new Set((pays || []).map((p) => p.orderId).filter((id) => id && !orderNo.has(id)))];
  if (missing.length) {
    const { data: cancelled } = await sb.from("b2bOrders").select("id,orderNo").in("id", missing);
    for (const c of cancelled || []) orderNo.set(c.id, `${c.orderNo} (iptal)`);
  }
  const rows = [
    ...(orders || []).map((o) => ({ date: o.createdAt, kind: "Sipariş", doc: o.orderNo, debit: Number(o.totalIncVat), credit: 0, dueDate: o.dueDate })),
    ...(pays || []).map((p) => ({ date: p.createdAt, kind: "Ödeme", doc: orderNo.get(p.orderId) || "", note: PAYMENT_METHOD_TR[p.method], debit: 0, credit: Number(p.amount) })),
  ].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  let bal = 0;
  for (const r of rows) {
    bal = roundMoney(bal + r.debit - r.credit);
    r.balance = bal;
  }
  const { balance, overdue } = balanceFrom(orders, pays);
  const limit = dealer?.riskLimit == null ? null : Number(dealer.riskLimit);
  return { balance, overdue, riskLimit: limit, available: limit == null ? null : roundMoney(limit - balance), paymentDays: dealer?.paymentDays ?? 30, rows: rows.reverse() };
}

// ---------- Siparişte adet düzeltme (kullanıcı kararı 2026-12-12: "kesinlikle olsun") ----------
/**
 * Personel: kalemin adedini değiştirir. Daha önce sevk edilenden aza inemez.
 * Henüz sevk edilmemiş siparişte yeni adet mevcut stoğu aşamaz. Sipariş "Sevk
 * edildi/Teslim edildi" durumundaysa artan adet de sevk sayılır ve stoktan düşer.
 * Satır ve sipariş toplamları yeniden hesaplanır.
 */
export async function setOrderItemQty(id, itemId, qty, actingUserId) {
  const o = await loadForUpdate(id);
  if (o.status === "cancelled") throw userError("İptal edilmiş sipariş değiştirilemez.");
  const n = Math.floor(Number(qty));
  if (!Number.isFinite(n) || n < 1 || n > 99999) throw userError("Adet 1 veya daha fazla olmalı.");
  const sb = getSupabaseClient();
  const { data: it, error } = await sb.from("b2bOrderItems").select("*").eq("id", String(itemId)).eq("orderId", o.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!it) throw userError("Kalem bulunamadı.");
  if (it.status !== "active") throw userError("İptal edilmiş kalemin adedi değiştirilemez; önce geri alın.");
  if (n === it.qty) return getOrder(id, { staff: true });
  const shipped = Number(it.shippedQty) || 0;
  if (n < shipped) throw userError(`${it.code}: ${shipped} adet sevk edildi, daha az yazılamaz.`);
  const fullyShipped = FULL_SHIP_STATUSES.has(o.status);
  if (n > it.qty && !fullyShipped && it.stockItemId) {
    const { data: s } = await sb.from("stockItems").select("quantity").eq("id", it.stockItemId).maybeSingle();
    const stock = Math.max(0, Number(s?.quantity) || 0);
    if (n - shipped > stock) throw userError(`${it.code}: stokta ${stock} adet var.`);
  }
  const unit = it.unitExVat == null ? null : Number(it.unitExVat);
  // Önce stok (inceleme #3): yetmezse hata verir ve adet hiç değişmez.
  if (fullyShipped && n > it.qty) await shipItems(o, [{ ...it, qty: n }], new Map([[String(it.id), n]]), actingUserId);
  const { error: e2 } = await sb
    .from("b2bOrderItems")
    .update({ qty: n, lineExVat: unit == null ? null : roundMoney(unit * n), lineIncVat: unit == null ? null : roundMoney(unit * n * (1 + VAT_RATE)) })
    .eq("id", it.id);
  if (e2) throw new Error(e2.message);
  await recalc(o.id, actingUserId);
  await addEvent(o.id, "item_qty", it.code, `${it.qty} → ${n}`, actingUserId);
  await logActivity(actingUserId, "b2b", `sipariş adedini değiştirdi: ${o.orderNo} ${it.code} ${it.qty} → ${n}`);
  return getOrder(id, { staff: true });
}

// ---------- Ödemeler ve cari (yönetici) ----------
/** Bütün bayilerin bakiye özeti. */
export async function listDealerBalances() {
  const sb = getSupabaseClient();
  const [{ data: dealers, error: e1 }, orders, pays] = await Promise.all([
    sb.from("b2bDealers").select("id,code,companyName,contactName,phone,active,riskLimit,paymentDays").order("code"),
    selectAll(() => sb.from("b2bOrders").select("id,dealerId,totalIncVat,paidAmount,dueDate").neq("status", "cancelled").order("id")),
    selectAll(() => sb.from("b2bPayments").select("id,dealerId,amount,createdAt").order("id")),
  ]);
  if (e1) throw new Error(e1.message);
  const byDealer = (list) => {
    const m = new Map();
    for (const x of list) (m.get(x.dealerId) || m.set(x.dealerId, []).get(x.dealerId)).push(x);
    return m;
  };
  const ordersBy = byDealer(orders);
  const paysBy = byDealer(pays);
  return (dealers || []).map((d) => {
    const os = ordersBy.get(d.id) || [];
    const ps = paysBy.get(d.id) || [];
    const { balance, overdue } = balanceFrom(os, ps);
    const openOrders = os.filter((o) => Number(o.totalIncVat) - Number(o.paidAmount || 0) > 0.009).length;
    const lastPaymentAt = ps.reduce((m, p) => (!m || p.createdAt > m ? p.createdAt : m), null);
    return { ...d, riskLimit: d.riskLimit == null ? null : Number(d.riskLimit), balance, overdue, openOrders, lastPaymentAt };
  });
}

/** FIFO: tahsilatı en eski vadeli açık siparişlerden başlayarak dağıtır. */
export function allocatePayment(openOrders, amount) {
  const sorted = [...openOrders].sort((a, b) => String(a.dueDate || a.createdAt).localeCompare(String(b.dueDate || b.createdAt)) || String(a.createdAt).localeCompare(String(b.createdAt)));
  const parts = [];
  let left = roundMoney(amount);
  for (const o of sorted) {
    if (left <= 0.009) break;
    const open = roundMoney(Number(o.totalIncVat) - Number(o.paidAmount || 0));
    if (open <= 0.009) continue;
    const take = roundMoney(Math.min(open, left));
    parts.push({ orderId: o.id, orderNo: o.orderNo, amount: take });
    left = roundMoney(left - take);
  }
  return { parts, left };
}

/** Personel: siparişe bağlı olmayan tahsilat (ör. birden çok siparişi tek havaleyle). */
export async function addDealerPayment(dealerId, { amount, method = "transfer", note } = {}, actingUserId) {
  const a = roundMoney(Number(String(amount ?? "").replace(/\s|₺/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".")));
  if (!(a > 0)) throw userError("Geçerli bir tutar girin.");
  const sb = getSupabaseClient();
  const { data: orders, error } = await sb.from("b2bOrders").select("id,orderNo,totalIncVat,paidAmount,dueDate,createdAt").eq("dealerId", dealerId).neq("status", "cancelled");
  if (error) throw new Error(error.message);
  const { parts, left } = allocatePayment(orders || [], a);
  if (!parts.length) throw userError("Bu bayinin açık borcu yok.");
  if (left > 0.009) throw userError(`Tutar açık bakiyeden ${left.toLocaleString("tr-TR")} ₺ fazla.`);
  for (const p of parts) await addOrderPayment(p.orderId, { amount: p.amount, method, note }, actingUserId);
  return dealerAccount(dealerId);
}

// ---------- Bayi: şifre değiştirme ----------
export async function changeDealerPassword(dealerId, current, next) {
  const pw = String(next || "");
  if (pw.length < 8) throw userError("Yeni şifre en az 8 karakter olmalı.");
  if (!/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(pw) || !/\d/.test(pw)) throw userError("Yeni şifrede en az bir harf ve bir rakam olmalı.");
  const sb = getSupabaseClient();
  const { data, error } = await sb.from("b2bDealers").select("id,passwordHash,active").eq("id", dealerId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data?.active) throw userError("Bayi hesabı kapalı.");
  if (!verifyPassword(String(current || ""), data.passwordHash)) throw userError("Mevcut şifre hatalı.");
  const { error: e2 } = await sb.from("b2bDealers").update({ passwordHash: hashPassword(pw), updatedAt: new Date().toISOString() }).eq("id", dealerId);
  if (e2) throw new Error(e2.message);
  return { ok: true };
}
