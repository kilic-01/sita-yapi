// Hızlı sipariş: Excel'den yapıştırılan metni (kod + adet) satırlara çevirir.
// Kabul edilen ayraçlar: sekme, noktalı virgül, virgül, boşluk. Adet yoksa 1.
export function parsePasted(text) {
  const rows = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/[\t;,]+|\s{2,}|\s+(?=\d+$)/).map((x) => x.trim()).filter(Boolean);
    const code = parts[0];
    if (!code || /^(kod|parça kodu|code)$/i.test(code)) continue; // başlık satırı
    const qty = Math.max(1, Math.min(9999, parseInt(parts[1], 10) || 1));
    rows.push({ code, qty });
  }
  return rows;
}

export const normCode = (c) => String(c || "").replace(/\s+/g, "").toLocaleUpperCase("tr-TR");
