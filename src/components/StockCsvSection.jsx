import { useRef, useState } from "react";
import { Upload, Download, ImageDown } from "lucide-react";
import { parseCSV, stringifyCSV } from "../lib/csv.js";

const HEADER_ALIASES = {
  code: ["code", "kod", "ürün kodu", "urun kodu", "ürün kod", "sku"],
  name: ["name", "ad", "isim", "ürün adı", "urun adi", "ürün açıklaması", "aciklama", "açıklama"],
  quantity: ["quantity", "miktar", "adet", "stok", "stok miktarı"],
  unit: ["unit", "birim"],
  depot: ["depot", "depo", "warehouse", "lokasyon"],
  category: ["category", "kategori", "kategoriler"],
  price: ["price", "fiyat", "birim fiyat"],
  imageUrl: ["imageurl", "image", "görsel", "gorsel", "resim", "resim url", "image url"],
  barcode: ["barcode", "barkod"],
};

export default function StockCsvSection({ stockItems, onStockSaved, depots, onDepotsSaved, currentUser }) {
  const [importSummary, setImportSummary] = useState("");
  const [imageSync, setImageSync] = useState({ running: false, message: "", error: "" });

  // Kodu vitra.com.tr'de bulunan ve fotoğrafı boş olan ürünlere sitedeki ilk
  // fotoğrafın linkini yazar (bkz. electron/handlers.js syncVitraStockImages).
  async function handleVitraImageSync() {
    setImageSync({ running: true, message: "", error: "" });
    try {
      const r = await window.api.syncVitraStockImages(currentUser?.id);
      onStockSaved?.(await window.api.listStockItems());
      setImageSync({
        running: false,
        error: "",
        message:
          `${r.updated} ürüne fotoğraf eklendi. vitra.com.tr'de bulunan ${r.matched} üründen ${r.alreadyHasImage} ` +
          `tanesinin zaten fotoğrafı vardı (değiştirilmedi)` +
          (r.skippedUncertain ? `, ${r.skippedUncertain} tanesi eşleşmesi kesin olmadığı için atlandı` : "") +
          (r.failed ? `; ${r.failed} ürün güncellenemedi.` : "."),
      });
    } catch (err) {
      setImageSync({ running: false, message: "", error: (err.message || "Eşleme yapılamadı.").replace(/^.*Error: /, "") });
    }
  }
  const fileInputRef = useRef(null);

  const depotName = (id) => depots.find((d) => d.id === id)?.name || "";

  async function handleImportFile(file) {
    const text = await file.text();
    const rows = parseCSV(text);
    if (rows.length === 0) return;

    let dataRows = rows;
    let colIndex = { code: 0, name: 1, quantity: 2, unit: 3 };
    const firstRow = rows[0].map((c) => c.trim().toLowerCase());
    const looksLikeHeader = Object.values(HEADER_ALIASES).some((aliases) =>
      firstRow.some((cell) => aliases.includes(cell))
    );
    if (looksLikeHeader) {
      // Başlık satırı varsa SADECE eşleşen sütunlar kullanılır — eşleşmeyen
      // bir alan pozisyonel varsayılana düşüp yanlış bir sütunu okumasın diye
      // tanımsız bırakılır.
      colIndex = {};
      for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
        const idx = firstRow.findIndex((cell) => aliases.includes(cell));
        if (idx !== -1) colIndex[field] = idx;
      }
      dataRows = rows.slice(1);
    }

    // Depo adını depoId'ye çevirir; kayıtlı değilse yeni depo olarak ekler.
    const depotByName = new Map(depots.map((d) => [d.name.trim().toLowerCase(), d]));
    const newDepots = [];
    function resolveDepotId(rawName) {
      const name = (rawName || "").trim();
      if (!name) return null;
      const key = name.toLowerCase();
      let depot = depotByName.get(key);
      if (!depot) {
        depot = { id: crypto.randomUUID(), name };
        depotByName.set(key, depot);
        newDepots.push(depot);
      }
      return depot.id;
    }

    // 2026-12-12: İçe aktarma artık bütün stok tablosunu masaüstündeki listeyle
    // BAŞTAN YAZMIYOR (setStockItems). O yöntem (a) toplam adedi doğrudan yazıp
    // depo dağılımını (stockItemDepots) bozuyor, (b) bu arada telefondan yapılan
    // barkod/adet değişikliklerini eski listeyle eziyordu. Şimdi satır satır:
    //   • ürün KOD ile eşleşir (bir ürün tek kayıt, depolar ayrı tabloda),
    //   • var olan üründe yalnız dosyada DOLU gelen alanlar güncellenir,
    //   • "quantity" + "depot" birlikte geldiyse o DEPONUN stoğu olarak yazılır,
    //   • yeni ürün eklenir (depo + adet varsa o depoya).
    // Önce dosyadaki bütün depo adları çözülür; yeni depolar satırlardan ÖNCE kaydedilir.
    for (const row of dataRows) if ((row[colIndex.code] || "").trim()) resolveDepotId(row[colIndex.depot]);
    if (newDepots.length > 0) {
      const savedDepots = await window.api.setDepots([...depots, ...newDepots], currentUser?.id);
      onDepotsSaved?.(savedDepots);
    }
    const byCode = new Map(stockItems.map((s) => [(s.code || "").trim().toLowerCase(), s]));
    let added = 0;
    let updatedCount = 0;
    let qtyWithoutDepot = 0;
    let failed = 0;
    let done = 0;
    for (const row of dataRows) {
      const code = (row[colIndex.code] || "").trim();
      if (!code) continue;
      const cell = (f) => (colIndex[f] === undefined ? "" : String(row[colIndex[f]] ?? "").trim());
      const quantityRaw = cell("quantity");
      const quantity = quantityRaw !== "" ? Number(quantityRaw.replace(",", ".")) || 0 : null;
      const depotId = resolveDepotId(cell("depot"));
      const priceRaw = cell("price");
      const fields = {
        name: cell("name") || undefined,
        unit: cell("unit") || undefined,
        category: cell("category") || undefined,
        price: priceRaw !== "" ? Number(priceRaw.replace(",", ".")) || 0 : undefined,
        imageUrl: cell("imageUrl") || undefined,
        barcode: cell("barcode") || undefined,
      };
      try {
        const existing = byCode.get(code.toLowerCase());
        if (existing) {
          const patch = Object.fromEntries(Object.entries(fields).filter(([k, v]) => v !== undefined && v !== existing[k]));
          if (Object.keys(patch).length) await window.api.updateStockItem(existing.id, patch, currentUser?.id);
          if (quantity != null) {
            if (depotId) await window.api.setStockItemDepotQuantity(existing.id, depotId, quantity, currentUser?.id);
            else qtyWithoutDepot++;
          }
          updatedCount++;
        } else {
          const item = await window.api.addStockItem(
            {
              code,
              name: fields.name || code,
              unit: fields.unit || "adet",
              category: fields.category || "",
              price: fields.price ?? null,
              imageUrl: fields.imageUrl || "",
              barcode: fields.barcode || null,
              depots: depotId && quantity ? [{ depotId, quantity }] : [],
            },
            currentUser?.id
          );
          if (item) byCode.set(code.toLowerCase(), item);
          added++;
        }
      } catch {
        failed++;
      }
      done++;
      if (done % 25 === 0) setImportSummary(`İçe aktarılıyor… ${done} satır`);
    }
    onStockSaved(await window.api.listStockItems());
    setImportSummary(
      `İçe aktarma tamamlandı: ${added} yeni, ${updatedCount} güncellendi.` +
        (newDepots.length > 0 ? ` ${newDepots.length} yeni depo oluşturuldu.` : "") +
        (qtyWithoutDepot > 0 ? ` ${qtyWithoutDepot} satırda depo yazılmadığı için adet değiştirilmedi.` : "") +
        (failed > 0 ? ` ${failed} satır kaydedilemedi.` : "")
    );
  }

  function handleExport() {
    const rows = [
      ["code", "name", "quantity", "unit", "depot", "category", "price", "imageUrl", "barcode"],
      ...stockItems.map((s) => [
        s.code,
        s.name,
        s.quantity,
        s.unit,
        depotName(s.depotId),
        s.category || "",
        s.price ?? "",
        s.imageUrl || "",
        s.barcode || "",
      ]),
    ];
    const blob = new Blob([stringifyCSV(rows)], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "stok.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <p style={{ marginTop: 0 }}>
        Stok listesini toplu şekilde bir CSV dosyasından yükleyin veya dışa aktarın. CSV
        dosyasında "code, name, quantity, unit, depot, category, price, imageUrl" (veya "kod, ad,
        miktar, birim, depo, kategori, fiyat, görsel") başlıklı sütunlar olmalı. Kod zaten
        kayıtlıysa güncellenir, yoksa yeni eklenir. Depo sütunundaki isim kayıtlı değilse otomatik
        oluşturulur.
      </p>
      <div style={{ display: "flex", gap: "0.6rem", marginBottom: "1rem", flexWrap: "wrap" }}>
        <button type="button" className="secondary" onClick={() => fileInputRef.current?.click()}>
          <Upload size={15} strokeWidth={1.75} style={{ verticalAlign: "-2px", marginRight: "0.3rem" }} />
          CSV İçe Aktar
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,text/csv"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleImportFile(file);
            e.target.value = "";
          }}
        />
        <button type="button" className="secondary" onClick={handleExport}>
          <Download size={15} strokeWidth={1.75} style={{ verticalAlign: "-2px", marginRight: "0.3rem" }} />
          CSV Dışa Aktar
        </button>
        {currentUser?.role === "admin" && window.api?.syncVitraStockImages && (
          <button type="button" className="secondary" onClick={handleVitraImageSync} disabled={imageSync.running}>
            <ImageDown size={15} strokeWidth={1.75} style={{ verticalAlign: "-2px", marginRight: "0.3rem" }} />
            {imageSync.running ? "Fotoğraflar eşleniyor…" : "VitrA Fotoğraflarını Eşle"}
          </button>
        )}
      </div>
      {currentUser?.role === "admin" && (
        <p style={{ fontSize: "0.82rem", opacity: 0.75, marginTop: "-0.4rem" }}>
          "VitrA Fotoğraflarını Eşle": ürün kodu vitra.com.tr'de bulunan ve fotoğrafı boş olan ürünlere
          sitedeki ilk fotoğrafın linki eklenir. Fotoğrafı olan ürünlere ve eşleşmesi kesin olmayanlara
          dokunulmaz. Birkaç dakika sürebilir.
        </p>
      )}
      {importSummary && <div className="success">{importSummary}</div>}
      {imageSync.message && <div className="success">{imageSync.message}</div>}
      {imageSync.error && <div className="error">{imageSync.error}</div>}
    </div>
  );
}
