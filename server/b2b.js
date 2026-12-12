// B2B bayi API'si — b2b.sitayapi.com web uygulaması bunu kullanır.
//
// /b2b-api altında, çalışan API'sinden (/api) tamamen ayrı:
//   • Ayrı oturum anahtarı türü (server/auth.js issueDealerToken): bayi
//     anahtarı /api'ye, çalışan anahtarı buraya giremez.
//   • Bayiye giden hiçbir yanıtta depo bilgisi yok (electron/b2b.js
//     toDealerProduct). Yalnız toplam adet.
//   • Giriş denemesi sınırı çalışan girişindekiyle aynı (IP 10, ad 5 / 15 dk).

import express from "express";
import * as b2b from "../electron/b2b.js";
import { issueDealerToken, verifyDealerToken, dealerTokenVersion, loginBlocked, recordLoginResult, issueToken } from "./auth.js";
import { getUsers } from "../electron/db.js";

const DEALER_CACHE_MS = 60 * 1000;
const dealerCache = new Map(); // id → { at, dealer|null }

async function activeDealer(id) {
  const hit = dealerCache.get(id);
  if (hit && Date.now() - hit.at < DEALER_CACHE_MS) return hit.dealer;
  const dealer = await b2b.getActiveDealer(id);
  dealerCache.set(id, { at: Date.now(), dealer });
  return dealer;
}

/** Masaüstünden bayi pasife alınınca/şifresi sıfırlanınca önbelleği boşaltmak için. */
export function forgetDealer(id) {
  dealerCache.delete(id);
}

async function requireDealer(req, res, next) {
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : null;
  const did = verifyDealerToken(token);
  if (!did) return res.status(401).json({ message: "Oturum süresi doldu, lütfen tekrar giriş yapın." });
  try {
    const dealer = await activeDealer(did);
    if (!dealer) return res.status(401).json({ message: "Bayi hesabı kapalı. Satış temsilcinizle görüşün." });
    // Şifre değiştiyse/sıfırlandıysa eski oturum geçersiz (inceleme #18).
    const pv = dealerTokenVersion(token);
    if (pv && dealer.pwv && pv !== dealer.pwv) return res.status(401).json({ message: "Şifreniz değişti, lütfen tekrar giriş yapın." });
    req.dealer = dealer;
    next();
  } catch (err) {
    next(err);
  }
}

// Bayi tarayıcısına yalnız gereken alanlar.
function dealerProfile(d) {
  return { id: d.id, code: d.code, companyName: d.companyName, contactName: d.contactName, email: d.email };
}

export function createB2bRouter() {
  const router = express.Router();
  router.use(express.json({ limit: "32kb" }));
  // Bayi verisi önbelleğe alınmasın (paylaşılan bilgisayar / vekil sunucu).
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.post("/login", async (req, res, next) => {
    try {
      const { login, password } = req.body || {};
      // ⚠️ GEÇİCİ — YAYINDAN ÖNCE KALDIRILACAK: DEV'de şifresiz giriş
      // (docs/b2b/FAZ1.md "Yayın öncesi"). Canlıda NODE_ENV=production olduğu için çalışmaz.
      if (process.env.NODE_ENV === "development") {
        const dealer = await b2b.devLoginDealer(login);
        if (!dealer) return res.status(401).json({ message: "DEV: aktif bayi bulunamadı." });
        dealerCache.set(dealer.id, { at: Date.now(), dealer });
        return res.json({ token: issueDealerToken(dealer.id, dealer.pwv), dealer: dealerProfile(dealer) });
      }
      // Büyük/küçük harf ya da boşlukla ad başına deneme sınırı aşılamasın (inceleme #18).
      const key = `b2b:${String(login || "").trim().toLocaleLowerCase("tr-TR")}`;
      if (loginBlocked(req, key)) {
        return res.status(429).json({ message: "Çok fazla hatalı deneme. Lütfen 15 dakika sonra tekrar deneyin." });
      }
      const dealer = await b2b.authenticateDealer(login, password);
      recordLoginResult(req, key, Boolean(dealer));
      if (!dealer) return res.status(401).json({ message: "Firma kodu/e-posta ya da şifre hatalı." });
      dealerCache.set(dealer.id, { at: Date.now(), dealer });
      res.json({ token: issueDealerToken(dealer.id, dealer.pwv), dealer: dealerProfile(dealer) });
    } catch (err) {
      next(err);
    }
  });

  // ⚠️ GEÇİCİ — YAYINDAN ÖNCE KALDIRILACAK (2026-12-11): yönetici panelinde
  // şifresiz personel girişi. Yalnız NODE_ENV=development; canlıda 404.
  // Yazılan kullanıcı adı, boşsa ilk yönetici (admin) hesabı.
  router.post("/dev-staff-login", async (req, res, next) => {
    if (process.env.NODE_ENV !== "development") return res.status(404).json({ message: "Bulunamadı." });
    try {
      const name = String(req.body?.name || "").trim().toLocaleLowerCase("tr");
      const users = await getUsers();
      const user = (name && users.find((u) => u.name.toLocaleLowerCase("tr") === name)) || users.find((u) => u.role === "admin");
      if (!user) return res.status(401).json({ message: "DEV: kullanıcı bulunamadı." });
      res.json({ token: issueToken(user.id), id: user.id, name: user.name, role: user.role });
    } catch (err) {
      next(err);
    }
  });

  router.use(requireDealer);

  router.get("/me", (req, res) => res.json(dealerProfile(req.dealer)));

  router.get("/facets", async (_req, res, next) => {
    try {
      res.json(await b2b.getCatalogFacets());
    } catch (err) {
      next(err);
    }
  });

  router.get("/catalog", async (req, res, next) => {
    try {
      const { q, category, brand, inStock, sort, page, pageSize } = req.query;
      res.json(await b2b.listCatalog({ q, category, brand, inStock, sort, page, pageSize }));
    } catch (err) {
      next(err);
    }
  });

  router.get("/product/:id", async (req, res, next) => {
    try {
      const product = await b2b.getDealerProduct(req.params.id);
      if (!product) return res.status(404).json({ message: "Ürün bulunamadı." });
      res.json(product);
    } catch (err) {
      next(err);
    }
  });

  // Hızlı sipariş: { codes: ["A20644YP", ...] } → bulunan ürünler + öneriler.
  router.post("/lookup", async (req, res, next) => {
    try {
      const codes = req.body?.codes;
      if (!Array.isArray(codes)) return res.status(400).json({ message: "Kod listesi gerekli." });
      res.json(await b2b.lookupCodes(codes));
    } catch (err) {
      next(err);
    }
  });

  // ---------- Siparişler (Faz 3) ----------
  router.get("/orders", async (req, res, next) => {
    try {
      res.json(await b2b.listOrders({ dealerId: req.dealer.id }));
    } catch (err) {
      next(err);
    }
  });
  router.get("/orders/:id", async (req, res, next) => {
    try {
      const o = await b2b.getOrder(req.params.id, { dealerId: req.dealer.id });
      if (!o) return res.status(404).json({ message: "Sipariş bulunamadı." });
      res.json(o);
    } catch (err) {
      next(err);
    }
  });
  router.post("/orders", async (req, res, next) => {
    try {
      res.json(await b2b.placeOrder(req.dealer.id, req.body || {}));
    } catch (err) {
      next(err);
    }
  });
  router.post("/password", async (req, res, next) => {
    try {
      const { current, next: pw } = req.body || {};
      const key = `b2b-pw:${req.dealer.id}`;
      if (loginBlocked(req, key)) return res.status(429).json({ message: "Çok fazla hatalı deneme. 15 dakika sonra tekrar deneyin." });
      try {
        await b2b.changeDealerPassword(req.dealer.id, current, pw);
        recordLoginResult(req, key, true);
        forgetDealer(req.dealer.id);
        const fresh = await activeDealer(req.dealer.id);
        res.json({ ok: true, token: issueDealerToken(req.dealer.id, fresh?.pwv) });
      } catch (err) {
        if (err.expose && /Mevcut şifre/.test(err.message)) recordLoginResult(req, key, false);
        throw err;
      }
    } catch (err) {
      next(err);
    }
  });
  router.get("/account", async (req, res, next) => {
    try {
      res.json(await b2b.dealerAccount(req.dealer.id));
    } catch (err) {
      next(err);
    }
  });

  // Bayiye iç hata ayrıntısı gösterilmez.
  router.use((err, _req, res, _next) => {
    if (err.expose) return res.status(400).json({ message: err.message });
    console.error("[b2b]", err);
    res.status(500).json({ message: "Bir hata oluştu, lütfen tekrar deneyin." });
  });

  return router;
}
