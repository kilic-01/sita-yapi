// Ortak küçük yardımcılar.

// Veritabanında marka logosu (brands.logoUrl) girilmemişse kullanılan yerel logolar.
// Yeni marka eklenince ya veritabanına logo adresi girilir ya da buraya eklenir.
const LOCAL_LOGOS = { VitrA: "./brands/vitra.svg", Artema: "./brands/artema.svg" };

export function brandLogo(brand) {
  return brand?.logoUrl || LOCAL_LOGOS[brand?.name] || null;
}

export function tl(n) {
  return `${Number(n).toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`;
}

export function initials(name) {
  return String(name || "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toLocaleUpperCase("tr"))
    .join("");
}

export function dateTR(d) {
  if (!d) return "—";
  const x = typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00`) : new Date(d);
  return x.toLocaleDateString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

export function daysLeft(dateStr) {
  if (!dateStr) return null;
  const today = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Istanbul" }) + "T12:00:00");
  return Math.round((new Date(`${dateStr}T12:00:00`) - today) / 864e5);
}

export const ORDER_STATUS = {
  received: { label: "Yeni", cls: "chip-amber" },
  confirmed: { label: "Onaylandı", cls: "chip-blue" },
  preparing: { label: "Hazırlanıyor", cls: "chip-blue" },
  partially_shipped: { label: "Kısmi sevk", cls: "chip-teal" },
  shipped: { label: "Sevk edildi", cls: "chip-green" },
  delivered: { label: "Teslim edildi", cls: "chip-green" },
  cancelled: { label: "İptal", cls: "chip-grey" },
};
export const PAYMENT_STATUS = {
  unpaid: { label: "Ödenmedi", cls: "chip-red" },
  partial: { label: "Kısmi ödendi", cls: "chip-amber" },
  paid: { label: "Ödendi", cls: "chip-green" },
};

export function dateTimeTR(d) {
  if (!d) return "—";
  return new Date(d).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Cari bakiye: eksi bakiye bayinin ALACAĞIDIR (ör. ödenmiş sipariş iptal edildi). */
export function balanceTL(n) {
  const v = Number(n) || 0;
  return v < -0.009 ? `${tl(-v)} alacak` : tl(v);
}
