// Bayi sepeti — şimdilik yalnız bayinin tarayıcısında (localStorage) tutulur.
// Sipariş/teklif olarak sunucuya gönderme Faz 2-3'te açılacak (veritabanına
// sipariş tablosu gerekiyor). Her bayinin sepeti ayrı anahtarda.
import { useCallback, useEffect, useState } from "react";

const key = (dealerId) => `sita-b2b-cart:${dealerId}`;

function load(dealerId) {
  try {
    const raw = localStorage.getItem(key(dealerId));
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function cartTotals(items) {
  let exVat = 0;
  let incVat = 0;
  let unpriced = 0;
  for (const it of items) {
    if (it.priceExVat == null) {
      unpriced += 1;
      continue;
    }
    exVat += it.priceExVat * it.qty;
    incVat += it.priceIncVat * it.qty;
  }
  const r = (n) => Math.round(n * 100) / 100;
  return { exVat: r(exVat), vat: r(incVat - exVat), incVat: r(incVat), unpriced, count: items.reduce((s, it) => s + it.qty, 0) };
}

export function useCart(dealerId) {
  const [items, setItems] = useState(() => load(dealerId));

  useEffect(() => {
    try {
      localStorage.setItem(key(dealerId), JSON.stringify(items));
    } catch {
      // depolama kapalıysa sepet yalnız bu sayfa açıkken durur
    }
  }, [dealerId, items]);

  const add = useCallback((p, qty) => {
    const max = Math.max(0, Math.min(9999, Number(p.totalQuantity) || 0));
    if (max === 0) return; // stokta olmayan ürün eklenmez
    if (p.priceExVat == null) return; // fiyatsız ürün sipariş edilemez (inceleme #5)
    const n = Math.max(1, Math.min(max, Math.floor(Number(qty) || 1)));
    setItems((list) => {
      const hit = list.find((it) => it.id === p.id);
      if (hit) return list.map((it) => (it.id === p.id ? { ...it, stock: max, qty: Math.min(max, it.qty + n) } : it));
      return [
        ...list,
        {
          id: p.id,
          code: p.code,
          name: p.name,
          imageUrl: p.imageUrl,
          brand: p.brand?.name || null,
          priceExVat: p.priceExVat,
          priceIncVat: p.priceIncVat,
          stock: max,
          qty: n,
        },
      ];
    });
  }, []);

  const setQty = useCallback((id, qty) => {
    const n = Math.floor(Number(qty) || 0);
    setItems((list) => (n <= 0 ? list.filter((it) => it.id !== id) : list.map((it) => (it.id === id ? { ...it, qty: Math.min(it.stock ?? 9999, n) } : it))));
  }, []);

  const remove = useCallback((id) => setItems((list) => list.filter((it) => it.id !== id)), []);

  /**
   * Sipariş öncesi güncel fiyat/stok (inceleme #6). found: lookupCodes sonucu
   * (KOD → ürün). Değişen fiyatların listesini döndürür; sepet güncellenir.
   */
  const refresh = useCallback(
    (found) => {
      const changes = [];
      const next = items.map((it) => {
        const p = found[String(it.code).toLocaleUpperCase("tr-TR")];
        if (!p || p.id !== it.id) return it;
        if (p.priceExVat !== it.priceExVat) changes.push({ code: it.code, from: it.priceIncVat, to: p.priceIncVat });
        const stock = Math.max(0, Math.min(9999, Number(p.totalQuantity) || 0));
        return { ...it, priceExVat: p.priceExVat, priceIncVat: p.priceIncVat, stock, qty: Math.min(it.qty, Math.max(1, stock)) };
      });
      setItems(next);
      return changes;
    },
    [items],
  );
  const clear = useCallback(() => setItems([]), []);

  return { items, add, setQty, remove, clear, refresh, totals: cartTotals(items) };
}
