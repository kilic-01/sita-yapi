// Cari bakiye raporu (A4 dikey) — sade tasarım: logo, ince çizgiler, bol boşluk.
import { createPortal } from "react-dom";
import { dateTimeTR, dateTR } from "./util.js";

const money = (n) => Number(n || 0).toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function AccountsPrint({ rows, filterText }) {
  const total = rows.reduce((s, d) => s + Math.max(0, d.balance), 0);
  const overdue = rows.reduce((s, d) => s + d.overdue, 0);
  return createPortal(
    <div className="print-root" aria-hidden="true">
      <div className="print-page ar">
        <header className="ar-head">
          <img src="./logo-print.svg" alt="Sita Yapı" className="ar-logo" />
          <div className="ar-title">
            <h1>Cari Bakiye Raporu</h1>
            <span>{dateTimeTR(new Date())} · {filterText}</span>
          </div>
        </header>

        <section className="ar-sum">
          <div><span>Toplam alacak</span><b>{money(total)} ₺</b></div>
          <div><span>Vadesi geçen</span><b className={overdue > 0 ? "ar-neg" : undefined}>{money(overdue)} ₺</b></div>
          <div><span>Bayi</span><b>{rows.length}</b></div>
        </section>

        <table className="ar-table">
          <thead>
            <tr>
              <th>Bayi</th>
              <th>Yetkili</th>
              <th className="r">Açık sip.</th>
              <th className="r">Bakiye</th>
              <th className="r">Vadesi geçen</th>
              <th className="r">Limit</th>
              <th className="r">Vade</th>
              <th className="r">Son ödeme</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id}>
                <td><b>{d.companyName}</b><small>{d.code}</small></td>
                <td>{d.contactName || "—"}<small>{d.phone || ""}</small></td>
                <td className="r">{d.openOrders}</td>
                <td className="r ar-strong">{d.balance < -0.009 ? `${money(-d.balance)} alacak` : money(d.balance)}</td>
                <td className={d.overdue > 0 ? "r ar-neg ar-strong" : "r ar-muted"}>{d.overdue > 0 ? money(d.overdue) : "—"}</td>
                <td className="r">{d.riskLimit != null ? money(d.riskLimit) : <span className="ar-muted">—</span>}</td>
                <td className="r">{d.paymentDays ?? 30} gün</td>
                <td className="r">{d.lastPaymentAt ? dateTR(d.lastPaymentAt) : <span className="ar-muted">—</span>}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3}>Toplam</td>
              <td className="r">{money(total)}</td>
              <td className="r">{overdue > 0 ? money(overdue) : "—"}</td>
              <td colSpan={3} />
            </tr>
          </tfoot>
        </table>

        <footer className="ar-foot">Sita Büro ve İnşaat Malzemeleri Ltd. Şti. · 0 (212) 351 76 33 · www.sitayapi.com</footer>
      </div>
    </div>,
    document.body,
  );
}
