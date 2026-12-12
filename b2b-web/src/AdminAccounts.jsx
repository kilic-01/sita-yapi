// Yönetici paneli · Ödemeler ve cari: bayi bakiyeleri, ekstre, toplu tahsilat.
import { useEffect, useMemo, useState } from "react";
import { listAccounts, getAccount, addDealerPayment, StaffAuthError } from "./adminApi.js";
import { tl, dateTR, dateTimeTR, balanceTL } from "./util.js";
import AccountsPrint from "./AccountsPrint.jsx";

const METHODS = [
  ["transfer", "Havale/EFT"],
  ["cash", "Nakit"],
  ["card", "Kart"],
  ["check", "Çek"],
  ["other", "Diğer"],
];

function AccountModal({ dealer, onClose, onChanged, onAuthError }) {
  const [a, setA] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pay, setPay] = useState({ amount: "", method: "transfer", note: "" });
  const fail = (err) => (err instanceof StaffAuthError ? onAuthError() : setError(err.message));

  useEffect(() => {
    getAccount(dealer.id).then(setA).catch(fail);
    const esc = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [dealer.id]);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setA(await addDealerPayment(dealer.id, pay));
      setPay({ amount: "", method: "transfer", note: "" });
      onChanged();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="drawer-back adm-center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="omodal" role="dialog" aria-modal="true" aria-label={`${dealer.companyName} cari hesap`}>
        <header className="op-head">
          <div className="op-title"><b>{dealer.companyName}</b><span className="muted">{dealer.code} · {dealer.paymentDays ?? 30} gün vade{dealer.riskLimit != null ? ` · limit ${tl(dealer.riskLimit)}` : ""}</span></div>
          <button type="button" className="drawer-x" aria-label="Kapat" onClick={onClose}>✕</button>
        </header>
        <div className="op-body">
          {error && <div className="msg msg-error" role="alert">{error}</div>}
          <div className="op-grid">
            <div className="op-card"><span className="op-cap">Açık bakiye</span><b className="acc-big">{a ? balanceTL(a.balance) : "…"}</b></div>
            <div className="op-card"><span className="op-cap">Vadesi geçen</span><b className={a?.overdue > 0 ? "acc-big neg" : "acc-big"}>{a ? tl(a.overdue) : "…"}</b></div>
          </div>
          {a?.balance > 0 && (
            <form className="op-card acc-pay" onSubmit={submit}>
              <span className="op-cap">Tahsilat gir</span>
              <p className="muted acc-help">Tutar en eski vadeli siparişlerden başlayarak dağıtılır; ödenen siparişler "Ödendi" olur.</p>
              <div className="acc-row">
                <input className="fld" inputMode="decimal" required placeholder="Tutar (₺)" aria-label="Tutar" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} />
                <select className="fld" aria-label="Ödeme şekli" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
                  {METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <button type="button" className="btn-ghost" onClick={() => setPay({ ...pay, amount: String(a.balance).replace(".", ",") })}>Tamamı</button>
              </div>
              <input className="fld" placeholder="Not (isteğe bağlı, ör. dekont no)" aria-label="Not" value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} />
              <button type="submit" className="btn-primary op-paid" disabled={busy}>{busy ? "İşleniyor…" : "Tahsilatı kaydet"}</button>
            </form>
          )}
          <section className="op-card acc-ext">
            <span className="op-cap">Hesap ekstresi</span>
            {a && a.rows.length === 0 ? (
              <p className="muted">Henüz hareket yok.</p>
            ) : (
              <div className="tablewrap">
                <table className="tbl">
                  <thead><tr><th>Tarih</th><th>İşlem</th><th>Belge</th><th>Vade</th><th className="r">Borç</th><th className="r">Alacak</th><th className="r">Bakiye</th></tr></thead>
                  <tbody>
                    {(a?.rows || []).map((r, i) => (
                      <tr key={i}>
                        <td>{dateTR(r.date)}</td>
                        <td>{r.kind}{r.note ? <small className="muted"> · {r.note}</small> : ""}</td>
                        <td className="mono">{r.doc}</td>
                        <td>{r.dueDate ? dateTR(r.dueDate) : ""}</td>
                        <td className="r">{r.debit ? tl(r.debit) : ""}</td>
                        <td className="r pos">{r.credit ? tl(r.credit) : ""}</td>
                        <td className="r strong">{balanceTL(r.balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}

export default function AdminAccounts({ onAuthError }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState("");
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [sel, setSel] = useState(null);
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done, { once: true });
    const t = setTimeout(() => window.print(), 50);
    return () => {
      clearTimeout(t);
      window.removeEventListener("afterprint", done);
    };
  }, [printing]);
  const load = () =>
    listAccounts()
      .then((l) => {
        setList(l);
        setError(null);
      })
      .catch((err) => (err instanceof StaffAuthError ? onAuthError() : setError(err.message)));
  useEffect(() => {
    load();
  }, []);

  const shown = useMemo(() => {
    const s = q.trim().toLocaleLowerCase("tr");
    return (list || [])
      .filter((d) => (!onlyOpen || d.balance > 0) && (!s || [d.code, d.companyName, d.contactName].some((v) => String(v || "").toLocaleLowerCase("tr").includes(s))))
      .sort((a, b) => b.overdue - a.overdue || b.balance - a.balance);
  }, [list, q, onlyOpen]);
  const sum = (k) => (list || []).reduce((s, d) => s + Math.max(0, d[k]), 0); // alacaklı (eksi) bayiler toplamı düşürmesin

  return (
    <main className="main">
      <div className="welcome ao-head">
        <div><h1>Ödemeler ve cari</h1><p>Bayi bakiyeleri. Bayiye basınca ekstresi açılır ve tahsilat girebilirsiniz.</p></div>
        <button type="button" className="pmenu-btn" title="Listeyi yazdır" aria-label="Listeyi yazdır" disabled={!shown.length} onClick={() => setPrinting(true)}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M7 8V3h10v5" /><rect x="3" y="8" width="18" height="9" rx="2" /><path d="M7 14h10v7H7z" /><circle cx="17.5" cy="11" r=".6" fill="currentColor" /></svg>
          <span className="pmenu-txt">Yazdır</span>
        </button>
      </div>
      <div className="stats">
        <div className="panel stat"><span className="muted">Toplam alacak</span><b>{list ? tl(sum("balance")) : "…"}</b></div>
        <div className="panel stat"><span className="muted">Vadesi geçen</span><b className={sum("overdue") > 0 ? "neg" : undefined}>{list ? tl(sum("overdue")) : "…"}</b></div>
        <div className="panel stat"><span className="muted">Borcu olan bayi</span><b>{list ? list.filter((d) => d.balance > 0).length : "…"}</b></div>
      </div>
      <div className="ao-bar">
        <label className="check ao-unpaid"><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} />Yalnız borcu olanlar</label>
        <input className="fld ao-search" type="search" placeholder="Ara: bayi kodu, firma, yetkili" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Bayi ara" />
      </div>
      {error && <div className="msg msg-error adm-gap0" role="alert">{error}</div>}
      <section className="panel">
        <div className="tablewrap">
          <table className="tbl tbl-click">
            <thead><tr><th>Bayi</th><th className="r">Açık sipariş</th><th className="r">Bakiye</th><th className="r">Vadesi geçen</th><th>Limit / vade</th><th>Son ödeme</th></tr></thead>
            <tbody>
              {shown.map((d) => (
                <tr key={d.id} onClick={() => setSel(d)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setSel(d)}>
                  <td><span className="adm-co">{d.companyName}</span><small className="muted adm-sub">{d.code}{d.phone ? ` · ${d.phone}` : ""}</small></td>
                  <td className="r">{d.openOrders}</td>
                  <td className="r strong">{balanceTL(d.balance)}</td>
                  <td className={d.overdue > 0 ? "r neg strong" : "r muted"}>{d.overdue > 0 ? tl(d.overdue) : "—"}</td>
                  <td><span className="adm-sub">{d.riskLimit != null ? tl(d.riskLimit) : "Limitsiz"}</span><small className="muted adm-sub">{d.paymentDays ?? 30} gün</small></td>
                  <td className="muted">{d.lastPaymentAt ? dateTimeTR(d.lastPaymentAt) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {list && shown.length === 0 && <div className="emptybox"><h2>{onlyOpen ? "Borcu olan bayi yok" : "Bayi bulunamadı"}</h2></div>}
      </section>
      {printing && <AccountsPrint rows={shown} filterText={[onlyOpen ? "Yalnız borcu olan bayiler" : "Tüm bayiler", q.trim() ? `arama: "${q.trim()}"` : ""].filter(Boolean).join(" · ")} />}
      {sel && <AccountModal dealer={sel} onClose={() => setSel(null)} onChanged={load} onAuthError={onAuthError} />}
    </main>
  );
}
