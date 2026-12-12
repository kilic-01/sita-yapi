import { test } from "node:test";
import assert from "node:assert/strict";
import {
  toDealerProduct,
  isPlaceholderImage,
  normalizeImageUrl,
  sanitizeSearch,
  nextDealerCode,
  generateDealerPassword,
  cleanDealerInput,
  publicDealer,
  resolveSort,
} from "./b2b.js";

test("bayi ürünü: KDV hariç ve dahil fiyat, toplam stok", () => {
  const p = toDealerProduct({
    id: "1", code: "A20644YP", name: "O-Ring", category: "Yedek Parçalar", price: 300, quantity: 7,
    imageUrl: "https://x/y.jpg", brands: { name: "Artema", logoUrl: "/a.svg" },
  });
  assert.equal(p.priceExVat, 300);
  assert.equal(p.priceIncVat, 360);
  assert.equal(p.totalQuantity, 7);
  assert.equal(p.inStock, true);
  assert.equal(p.isSparePart, true);
  assert.deepEqual(p.brand, { name: "Artema", logoUrl: "/a.svg" });
});

test("bayi ürününde depo bilgisi YOK", () => {
  const p = toDealerProduct({ id: "1", code: "X", price: 10, quantity: 3, depotId: "depo-1", stockItemDepots: [{ depotId: "d", quantity: 3 }] });
  assert.equal("depotId" in p, false);
  assert.equal("stockItemDepots" in p, false);
  assert.equal(JSON.stringify(p).includes("depo"), false);
});

test("fiyatsız ürün gizlenmez, fiyatı null döner", () => {
  for (const price of [null, 0, "", undefined]) {
    const p = toDealerProduct({ id: "1", code: "X", price, quantity: 0 });
    assert.equal(p.hasPrice, false);
    assert.equal(p.priceExVat, null);
    assert.equal(p.priceIncVat, null);
  }
});

test("KDV dahil fiyat kuruşa yuvarlanır", () => {
  assert.equal(toDealerProduct({ id: "1", code: "X", price: 25619, quantity: 0 }).priceIncVat, 30742.8);
  assert.equal(toDealerProduct({ id: "1", code: "X", price: 0.35, quantity: 0 }).priceIncVat, 0.42);
});

test("VitrA yer tutucu görseli gerçek görsel sayılmaz", () => {
  const ph = "http://images.salsify.com/image/upload/s--ciATC78B--/irjep3tn5cghqpgr7b1c.jpg";
  assert.equal(isPlaceholderImage(ph), true);
  assert.equal(isPlaceholderImage(null), true);
  assert.equal(isPlaceholderImage("https://img/gercek.jpg"), false);
  assert.equal(toDealerProduct({ id: "1", code: "X", imageUrl: ph }).imageUrl, null);
});

test("görsel adresi https ve tarayıcının gösterebileceği biçime çevrilir", () => {
  assert.equal(
    normalizeImageUrl("http://images.salsify.com/image/upload/s--7toIENP9--/9d0a.tiff"),
    "https://images.salsify.com/image/upload/s--7toIENP9--/9d0a.jpg"
  );
  assert.equal(normalizeImageUrl("http://images.salsify.com/image/upload/s--x--/a.png"), "https://images.salsify.com/image/upload/s--x--/a.png");
  const mn = "https://img-salsify.mncdn.com/mnresize/1000/1000/images/q_auto:good/a/b.jpg";
  assert.equal(normalizeImageUrl(mn), mn);
  assert.equal(normalizeImageUrl("http://baska-site.com/a.jpg"), null);
  assert.equal(normalizeImageUrl(""), null);
});

test("arama metni PostgREST filtresini bozamaz", () => {
  assert.equal(sanitizeSearch("a,b.eq.1)or(x"), "a b.eq.1 or x");
  assert.equal(sanitizeSearch("%_*\"'"), "");
  assert.equal(sanitizeSearch("  A20644YP  "), "A20644YP");
  assert.equal(sanitizeSearch("x".repeat(100)).length, 60);
});

test("bayi kodu sıradaki numarayı alır", () => {
  assert.equal(nextDealerCode([]), "B-0001");
  assert.equal(nextDealerCode(["B-0001", "B-0014", "X-9", null]), "B-0015");
});

test("bayi şifresi karışan karakter içermez", () => {
  const p = generateDealerPassword();
  assert.equal(p.length, 10);
  assert.match(p, /^[a-km-np-zA-HJ-NP-Z2-9]+$/);
  assert.notEqual(generateDealerPassword(), generateDealerPassword());
});

test("bayi bilgisi temizlenir ve doğrulanır", () => {
  assert.deepEqual(cleanDealerInput({ companyName: "  Örnek Yapı ", email: "Ali@Ornek.COM", phone: "", passwordHash: "x" }), {
    companyName: "Örnek Yapı", email: "ali@ornek.com", phone: null,
  });
  assert.throws(() => cleanDealerInput({ companyName: "" }), /Firma adı/);
  assert.throws(() => cleanDealerInput({ companyName: "A", email: "yok" }), /E-posta/);
  assert.deepEqual(cleanDealerInput({ active: 0 }, { requireCompany: false }), { active: false });
});

test("bayi bilgisinden şifre özeti çıkarılır", () => {
  assert.deepEqual(publicDealer({ id: "1", passwordHash: "s:h", code: "B-0001" }), { id: "1", code: "B-0001" });
});

test("bilinmeyen sıralama yedek parça önceye döner", () => {
  assert.equal(resolveSort("priceAsc"), "priceAsc");
  assert.equal(resolveSort("drop table"), "spareFirst");
  assert.equal(resolveSort(undefined), "spareFirst");
});

test("normalizeCodes: boşluk, büyük harf, tekrar, sınır", async () => {
  const { normalizeCodes, LOOKUP_MAX_CODES } = await import("./b2b.js");
  assert.deepEqual(normalizeCodes([" a20644yp ", "A20644YP", "", null, "310-2601", "x'; drop"]), ["A20644YP", "310-2601", "XDROP"]);
  const many = Array.from({ length: LOOKUP_MAX_CODES + 50 }, (_, i) => `K${i}`);
  assert.equal(normalizeCodes(many).length, LOOKUP_MAX_CODES);
  assert.deepEqual(normalizeCodes("A1"), []);
});

test("sipariş kalemleri: aynı ürün birleşir, geçersizler atılır, boş sepet reddedilir", async () => {
  const { cleanOrderItems } = await import("./b2b.js");
  assert.deepEqual(cleanOrderItems([{ id: "a1", qty: 2 }, { id: "a1", qty: 3 }, { id: "b'2", qty: 1 }, { id: "c3", qty: 0 }, { id: "d4", qty: 1.7 }]), [
    { id: "a1", qty: 5, seen: null },
    { id: "d4", qty: 1, seen: null },
  ]);
  // Bayinin sepette gördüğü fiyat sunucuya gider (fiyat değiştiyse sipariş reddedilir).
  assert.deepEqual(cleanOrderItems([{ id: "a1", qty: 1, price: 100.5 }]), [{ id: "a1", qty: 1, seen: 100.5 }]);
  assert.throws(() => cleanOrderItems([]), /boş/);
});

test("sipariş başlığı: teslimat şeklini bayi seçemez, adres isteğe bağlı, geçmiş tarih reddedilir", async () => {
  const { cleanOrderHeader } = await import("./b2b.js");
  assert.equal(cleanOrderHeader({ deliveryMethod: "pickup" }, "2026-12-11").deliveryMethod, "address");
  assert.equal(cleanOrderHeader({}, "2026-12-11").deliveryAddress, null);
  assert.equal(cleanOrderHeader({ deliveryAddress: " Adres " }, "2026-12-11").deliveryAddress, "Adres");
  assert.throws(() => cleanOrderHeader({ requestedDate: "2026-12-10" }, "2026-12-11"), /tarih/);
});

test("sipariş toplamı iptal kalemi saymaz; ödeme durumu", async () => {
  const { orderTotals, paymentStatusFor } = await import("./b2b.js");
  assert.deepEqual(orderTotals([{ lineExVat: "100" }, { lineExVat: 50, status: "cancelled" }, { lineExVat: null }]), { totalExVat: 100, totalVat: 20, totalIncVat: 120 });
  assert.equal(paymentStatusFor(0, 120), "unpaid");
  assert.equal(paymentStatusFor(60, 120), "partial");
  assert.equal(paymentStatusFor(120, 120), "paid");
});

test("sipariş şekli: bayiye depo bilgisi gitmez", async () => {
  const { shapeOrder } = await import("./b2b.js");
  const o = shapeOrder({ id: "o", orderNo: "S-2026-0001", status: "received", paymentStatus: "unpaid", totalExVat: 1, totalVat: 0.2, totalIncVat: 1.2 }, [{ id: "i", stockItemId: "s", code: "A", name: "B", qty: 1, status: "active" }]);
  assert.equal("depots" in o.items[0], false);
});

test("stok düşme planı: en çok stoku olan depodan başlar, yetmezse null", async () => {
  const { planDepotAllocation } = await import("./b2b.js");
  const rows = [{ depotId: "a", depotName: "Dükkan", quantity: 10 }, { depotId: "b", depotName: "Maya", quantity: 100 }, { depotId: "c", quantity: 0 }];
  assert.deepEqual(planDepotAllocation(rows, 5), [{ depotId: "b", depotName: "Maya", qty: 5 }]);
  assert.deepEqual(planDepotAllocation(rows, 105), [{ depotId: "b", depotName: "Maya", qty: 100 }, { depotId: "a", depotName: "Dükkan", qty: 5 }]);
  assert.equal(planDepotAllocation(rows, 111), null);
});

test("bayi formu: risk limiti Türkçe tutar, boş = limit yok; vade 0–365", async () => {
  const { cleanDealerInput } = await import("./b2b.js");
  assert.equal(cleanDealerInput({ riskLimit: "100.000,50" }, { requireCompany: false }).riskLimit, 100000.5);
  assert.equal(cleanDealerInput({ riskLimit: "" }, { requireCompany: false }).riskLimit, null);
  assert.equal(cleanDealerInput({ riskLimit: "1.000" }, { requireCompany: false }).riskLimit, 1000);
  assert.equal(cleanDealerInput({ riskLimit: "250000" }, { requireCompany: false }).riskLimit, 250000);
  assert.equal(cleanDealerInput({ riskLimit: "1500.5" }, { requireCompany: false }).riskLimit, 1500.5);
  assert.equal(cleanDealerInput({ paymentDays: "45" }, { requireCompany: false }).paymentDays, 45);
  assert.throws(() => cleanDealerInput({ paymentDays: "400" }, { requireCompany: false }), /vade/);
  assert.throws(() => cleanDealerInput({ riskLimit: "-5" }, { requireCompany: false }), /Risk/);
});

test("toplu tahsilat en eski vadeden başlayarak dağıtılır, artan tutar bildirilir", async () => {
  const { allocatePayment } = await import("./b2b.js");
  const orders = [
    { id: "b", orderNo: "S-2", totalIncVat: 200, paidAmount: 0, dueDate: "2027-01-20", createdAt: "2026-12-20" },
    { id: "a", orderNo: "S-1", totalIncVat: 100, paidAmount: 40, dueDate: "2027-01-10", createdAt: "2026-12-10" },
    { id: "c", orderNo: "S-3", totalIncVat: 50, paidAmount: 50, dueDate: "2027-01-01", createdAt: "2026-12-01" },
  ];
  assert.deepEqual(allocatePayment(orders, 100), { parts: [{ orderId: "a", orderNo: "S-1", amount: 60 }, { orderId: "b", orderNo: "S-2", amount: 40 }], left: 0 });
  assert.equal(allocatePayment(orders, 300).left, 40);
});
