// Sipariş çıktısı — masaüstündeki Fiyat Teklifi şablonunun (src/components/
// QuotePrintView.jsx) aynı düzeni ve renkleriyle, siparişe uyarlanmış hali:
//   • "pick" — Sipariş Hazırlama Fişi: depo çalışanına verilir. FİYAT YOK; depo
//              ve stok, işaret kutusu, "Hazırlanan" sütunu, imza alanları.
//   • "full" — Sipariş (fiyatlı): birim fiyat, tutar, KDV ve GENEL TOPLAM.
// Yazdırırken yalnız bu bölüm basılır (styles.css @media print .print-root).
import { createPortal } from "react-dom";
import { dateTR, dateTimeTR, ORDER_STATUS, PAYMENT_STATUS } from "./util.js";

// Masaüstü şablonuyla aynı palet (QuotePrintView.jsx)
export const HEADER_DARKEST = "#3f3f3f";
export const HEADER_DARK = "#595959";
const LABEL_BG = "#e9e9e9";
const ITEM_NO_COL_BG = "#e9e9e9";
const ITEM_BODY_BG = "#fafafa";
const ITEM_LAST_COL_BG = "#f2f2f2";
export const BORDER = "#2d2d2d";

const money = (n) => (n == null ? "—" : Number(n).toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

const boxHeader = { background: HEADER_DARK, color: "white", padding: "0.28rem 0.55rem", fontWeight: 700, fontSize: "0.64rem", letterSpacing: "0.02em", whiteSpace: "nowrap", borderBottom: `1px solid ${BORDER}` };
const boxRow = { display: "flex", borderBottom: `1px solid ${BORDER}` };
const boxLabel = { width: "40%", padding: "0.22rem 0.55rem", fontWeight: 600, background: LABEL_BG, borderRight: `1px solid ${BORDER}`, whiteSpace: "nowrap" };
const boxValue = { flex: 1, padding: "0.22rem 0.55rem", background: "#ffffff" };

export function InfoBox({ title, rows, style, tall }) {
  return (
    <div style={{ border: `1px solid ${BORDER}`, overflow: "hidden", fontSize: "0.7rem", ...style }}>
      <div style={boxHeader}>{title}</div>
      {rows.map(([label, value], idx, arr) => (
        <div key={label} style={idx === arr.length - 1 ? { ...boxRow, borderBottom: "none" } : boxRow}>
          <div style={{ ...boxLabel, ...(tall ? { padding: "0.7rem 0.55rem" } : null) }}>{label}</div>
          <div style={boxValue}>{value}</div>
        </div>
      ))}
    </div>
  );
}

export const cell = { padding: "0.26rem 0.35rem", border: `1px solid ${BORDER}`, background: ITEM_BODY_BG };
export const noCell = { ...cell, background: ITEM_NO_COL_BG };
export const lastCell = { ...cell, background: ITEM_LAST_COL_BG };
export const headCell = { ...cell, background: HEADER_DARKEST, whiteSpace: "nowrap", fontSize: "0.66rem" };
const off = { color: "#777", textDecoration: "line-through" };

function ItemTable({ items, pick }) {
  const cols = pick ? ["4%", "4%", "13%", "33%", "8%", "7%", "19%", "12%"] : ["4%", "13%", "31%", "7%", "7%", "12%", "8%", "7%", "11%"];
  let n = 0;
  return (
    <div style={{ border: `1px solid ${BORDER}`, overflow: "hidden", marginBottom: "0.75rem" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.68rem" }}>
        <colgroup>{cols.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
        <thead>
          <tr style={{ background: HEADER_DARKEST, color: "white" }}>
            <th style={{ ...headCell, textAlign: "left" }}>No</th>
            {pick && <th style={{ ...headCell, textAlign: "center" }}>✓</th>}
            <th style={{ ...headCell, textAlign: "left" }}>Ürün/Kod</th>
            <th style={{ ...headCell, textAlign: "left" }}>Açıklama</th>
            <th style={{ ...headCell, textAlign: "center" }}>Miktar</th>
            <th style={{ ...headCell, textAlign: "center" }}>Birim</th>
            {pick ? (
              <>
                <th style={{ ...headCell, textAlign: "left" }}>Depo (stok)</th>
                <th style={{ ...headCell, textAlign: "center" }}>Hazırlanan</th>
              </>
            ) : (
              <>
                <th style={{ ...headCell, textAlign: "right" }}>Birim Fiyat</th>
                <th style={{ ...headCell, textAlign: "center" }}>İskonto (%)</th>
                <th style={{ ...headCell, textAlign: "center" }}>KDV (%)</th>
                <th style={{ ...headCell, textAlign: "right" }}>Tutar</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {items.map((it) => {
            const cancelled = it.status !== "active";
            const s = cancelled ? off : null;
            return (
              <tr key={it.id}>
                <td style={noCell}>{cancelled ? "—" : ++n}</td>
                {pick && (
                  <td style={{ ...cell, textAlign: "center" }}>
                    {cancelled ? "✕" : <span style={{ display: "inline-block", width: 11, height: 11, border: `1.4px solid ${BORDER}`, background: "#fff" }} />}
                  </td>
                )}
                <td style={{ ...cell, fontWeight: pick ? 700 : 400, fontSize: pick ? "0.74rem" : undefined, ...s }}>{it.code}</td>
                <td style={cell}>
                  <span style={s}>{it.name}</span>
                  {/* Hazırlama fişinde iptal edilen kalem yalnız üstü çizili görünür */}
                  {cancelled && !pick && <b style={{ display: "block", fontSize: "0.62rem" }}>İPTAL</b>}
                </td>
                <td style={{ ...cell, textAlign: "center", fontWeight: pick ? 700 : 400, fontSize: pick ? "0.8rem" : undefined, ...s }}>
                  {/* Hazırlama fişi kısmi sevkte yalnız KALAN adedi basar (inceleme #8) */}
                  {pick && !cancelled && Number(it.shippedQty) > 0 ? (
                    <>
                      {Math.max(0, it.qty - Number(it.shippedQty))}
                      <span style={{ display: "block", fontWeight: 400, fontSize: "0.55rem" }}>{it.qty} sipariş · {it.shippedQty} gönderildi</span>
                    </>
                  ) : (
                    it.qty
                  )}
                </td>
                <td style={{ ...cell, textAlign: "center" }}>Adet</td>
                {pick ? (
                  <>
                    <td style={{ ...cell, fontSize: "0.62rem" }}>{cancelled ? "" : it.depots?.length ? it.depots.map((d) => `${d.name}: ${d.qty}`).join(" · ") : "—"}</td>
                    <td style={lastCell} />
                  </>
                ) : (
                  <>
                    <td style={{ ...cell, textAlign: "right", ...s }}>{money(it.unitExVat)}</td>
                    <td style={{ ...cell, textAlign: "center" }}>%0</td>
                    <td style={{ ...cell, textAlign: "center" }}>%20</td>
                    <td style={{ ...lastCell, textAlign: "right", ...s }}>{cancelled ? "0,00" : money(it.lineExVat)}</td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Totals({ o }) {
  return (
    <div style={{ flex: 1, border: `1px solid ${BORDER}`, overflow: "hidden", fontSize: "0.7rem", height: "fit-content" }}>
      {[
        ["Ara Toplam", money(o.totalExVat)],
        ["KDV Matrahı", money(o.totalExVat)],
        ["KDV Toplamı", money(o.totalVat)],
        ["Ödenen", money(o.paidAmount || 0)],
      ].map(([label, value]) => (
        <div key={label} style={boxRow}>
          <div style={boxLabel}>{label}</div>
          <div style={{ ...boxValue, textAlign: "right" }}>{value}</div>
        </div>
      ))}
      <div style={{ display: "flex", color: "white", fontWeight: 700, fontSize: "0.76rem" }}>
        <div style={{ width: "40%", background: HEADER_DARKEST, padding: "0.28rem 0.55rem", whiteSpace: "nowrap", borderRight: `1px solid ${BORDER}` }}>GENEL TOPLAM</div>
        <div style={{ background: HEADER_DARK, flex: 1, padding: "0.28rem 0.55rem", textAlign: "right" }}>{money(o.totalIncVat)} TRY</div>
      </div>
    </div>
  );
}

export default function OrderPrint({ orders, kind }) {
  return createPortal(
    <div className="print-root" aria-hidden="true">
      {orders.map((o, i) => <OrderSheet key={o.id} order={o} kind={kind} last={i === orders.length - 1} />)}
    </div>,
    document.body,
  );
}

function OrderSheet({ order: o, kind, last }) {
  const pick = kind === "pick";
  const active = o.items.filter((i) => i.status === "active");
  const units = active.reduce((s, i) => s + i.qty, 0);

  return (
      <div className="print-page" style={{ fontFamily: "Inter, -apple-system, sans-serif", background: "#ffffff", padding: "15mm", color: "#1a1a1a", breakAfter: last ? "auto" : "page", pageBreakAfter: last ? "auto" : "always" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: `2px solid ${HEADER_DARK}`, paddingBottom: "0.3rem", marginBottom: "0.6rem" }}>
          <img src="./logo-print.svg" alt="Sita Yapı" style={{ width: 245, height: "auto", display: "block", marginLeft: "-4px" }} />
          <div style={{ textAlign: "right" }}>
            <h2 style={{ fontWeight: 400, color: HEADER_DARK, fontSize: "1.3rem", margin: 0 }}>{pick ? "Sipariş Hazırlama Fişi" : "Sipariş"}</h2>
            <div style={{ fontWeight: 700, fontSize: "0.95rem", letterSpacing: "0.02em" }}>{o.orderNo}</div>
          </div>
        </div>

        <div style={{ display: "flex", gap: "1rem", marginBottom: "0.7rem" }}>
          <InfoBox
            style={{ flex: 1 }}
            title="BAYİ BİLGİLERİ"
            rows={[
              ["Firma", o.dealer.companyName],
              ["Bayi Kodu", o.dealer.code],
              ["Yetkili", o.dealer.contactName],
              ["Telefon", o.dealer.phone],
              ["Teslimat Adresi", o.deliveryAddress || "—"],
            ]}
          />
          <InfoBox
            style={{ flex: 1 }}
            title="SİPARİŞ BİLGİLERİ"
            rows={[
              ["Sipariş No", o.orderNo],
              ["Tarih", dateTimeTR(o.createdAt)],
              ["İstenen Tarih", o.requestedDate ? dateTR(o.requestedDate) : "—"],
              ["Bayi Referansı", o.customerRef || "—"],
            ]}
          />
        </div>

        {o.note && <InfoBox style={{ marginBottom: "0.7rem" }} title="BAYİ NOTU" rows={[["Açıklama", <span style={{ fontStyle: "italic" }}>{o.note}</span>]]} />}

        <ItemTable items={o.items} pick={pick} />

        {pick ? (
          <div style={{ display: "flex", gap: "1rem" }}>
            <InfoBox
              style={{ flex: 1.4, height: "fit-content" }}
              title="HAZIRLAMA"
              tall
              rows={[["Hazırlayan", ""], ["Tarih / Saat", ""], ["Kontrol Eden", ""], ["Koli / Paket Sayısı", ""]]}
            />
            <InfoBox
              style={{ flex: 1, height: "fit-content" }}
              title="ÖZET"
              rows={[
                ["Kalem", `${active.length}`],
                ["Toplam Adet", `${units}`],
                ["Sipariş Durumu", ORDER_STATUS[o.status]?.label || o.status],
                ["Yazdırma", dateTimeTR(new Date())],
              ]}
            />
          </div>
        ) : (
          <div style={{ display: "flex", gap: "1rem" }}>
            <InfoBox
              style={{ flex: 1.4, height: "fit-content" }}
              title="SİPARİŞ ŞARTLARI"
              rows={[
                ["Ödeme", o.dueDate ? `Vade: ${dateTR(o.dueDate)}` : "—"],
                ["Ödeme Durumu", PAYMENT_STATUS[o.paymentStatus]?.label || "—"],
                ["Açıklama", <span style={{ fontStyle: "italic" }}>Fiyatlar liste fiyatıdır; kesin tutar faturada belirlenir.</span>],
              ]}
            />
            <Totals o={o} />
          </div>
        )}

        <div style={{ textAlign: "center", fontSize: "0.64rem", opacity: 0.65, marginTop: "1rem", lineHeight: 1.5 }}>
          <div>Zeytinoğlu Cad. Beyaz köşk Apt. No:67 80630 Akatlar - Beşiktaş / İstanbul</div>
          <div>0 (212) 351 76 33 - 0 (212) 351 76 88</div>
          <div>info@sitayapi.com - www.sitayapi.com</div>
        </div>
      </div>
  );
}
