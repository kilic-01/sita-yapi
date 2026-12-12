// Bayi: Siparişlerim (liste + detay) ve Cari Hesap (siparişler borç, ödemeler alacak).
import { useEffect, useState, useRef } from "react";
import { changePassword } from "./api.js";
import { orders as loadOrders, order as loadOrder, account as loadAccount, product as loadProduct, AuthError } from "./api.js";
import { tl, dateTR, dateTimeTR, ORDER_STATUS, PAYMENT_STATUS, balanceTL } from "./util.js";

// Bayi kendi siparişinde "Yeni" değil "Alındı" görür (inceleme #17).
const DEALER_ORDER_STATUS = { ...ORDER_STATUS, received: { ...ORDER_STATUS.received, label: "Alındı" } };
const Chip = ({ map, v }) => <span className={`chip ${map[v]?.cls || "chip-grey"}`}>{map[v]?.label || v}</span>;
const FLOW = ["received", "confirmed", "preparing", "shipped", "delivered"];
const STEP = { received: "Alındı", confirmed: "Onaylandı", preparing: "Hazırlanıyor", shipped: "Sevk edildi", delivered: "Teslim edildi" };

function useLoad(fn, deps, onAuthError) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const seq = useRef(0); // yalnız EN SON isteğin yanıtı yazılır (inceleme #15)
  const reload = () => {
    const n = ++seq.current;
    return fn()
      .then((d) => {
        if (n !== seq.current) return;
        setData(d);
        setError(null);
      })
      .catch((err) => n === seq.current && (err instanceof AuthError ? onAuthError() : setError(err.message)));
  };
  useEffect(() => {
    setData(null);
    reload();
  }, deps);
  return { data, error };
}

function Stepper({ status }) {
  const idx = FLOW.indexOf(status === "partially_shipped" ? "preparing" : status);
  return (
    <ol className="stepper">
      {FLOW.map((s, i) => (
        <li key={s} className={i < idx ? "done" : i === idx ? "now" : ""}>
          <span className="stepper-dot" aria-hidden="true">{i < idx ? "✓" : i + 1}</span>
          <span>{s === "preparing" && status === "partially_shipped" ? "Kısmi sevk" : STEP[s]}</span>
        </li>
      ))}
    </ol>
  );
}

function OrderDetail({ id, onAuthError, cart, openCart }) {
  const { data: o, error } = useLoad(() => loadOrder(id), [id], onAuthError);
  const [reorder, setReorder] = useState(null); // {busy} | {added, skipped}

  // Tekrar sipariş: ürünlerin GÜNCEL fiyat ve stoğuyla sepete ekler; stokta olmayan atlanır.
  async function reorderAll() {
    setReorder({ busy: true });
    let added = 0;
    const skipped = [];
    for (const it of o.items.filter((i) => i.status === "active" && i.stockItemId)) {
      try {
        const p = await loadProduct(it.stockItemId);
        if (!p.inStock) skipped.push(it.code);
        else {
          cart.add(p, Math.min(it.qty, p.totalQuantity));
          added += 1;
        }
      } catch (err) {
        if (err instanceof AuthError) return onAuthError();
        skipped.push(it.code);
      }
    }
    setReorder({ added, skipped });
    if (added) openCart();
  }
  if (error) return <div className="msg msg-error adm-gap">{error}</div>;
  if (!o) return <p className="empty adm-gap">Yükleniyor…</p>;
  const remaining = Math.max(0, o.totalIncVat - o.paidAmount);
  return (
    <>
      <div className="op-head">
        <span className="qd-title"><b className="mono">{o.orderNo}</b> <Chip map={DEALER_ORDER_STATUS} v={o.status} /> {o.status !== "cancelled" && <Chip map={PAYMENT_STATUS} v={o.paymentStatus} />}</span>
        <span className="od-reorder">
          <span className="muted">{dateTimeTR(o.createdAt)}</span>
          <button type="button" className="btn-ghost" disabled={reorder?.busy} onClick={reorderAll}>{reorder?.busy ? "Ekleniyor…" : "↻ Tekrar sipariş ver"}</button>
          <a className="drawer-x" href="#/siparisler" aria-label="Kapat">✕</a>
        </span>
      </div>
      <div className="op-body od-dealer">
        {reorder && !reorder.busy && (
          <div className="msg msg-info">
            {reorder.added ? `${reorder.added} ürün güncel fiyatla sepete eklendi.` : "Sepete eklenebilecek ürün yok."}
            {reorder.skipped.length > 0 && ` Stokta olmadığı için eklenmeyen: ${reorder.skipped.join(", ")}.`}
          </div>
        )}
        {o.status === "cancelled" ? (
          <div className="msg msg-error">Bu sipariş iptal edildi.</div>
        ) : (
          <div className="op-card op-flow"><Stepper status={o.status} /></div>
        )}
        <div className="op-grid">
          <div className="op-card"><span className="op-cap">Teslimat adresi</span><span>{o.deliveryAddress || "—"}</span>{o.requestedDate && <span className="muted">İstenen: {dateTR(o.requestedDate)}</span>}</div>
          <div className="op-card"><span className="op-cap">Ödeme</span><b>{o.paymentStatus === "paid" ? "Ödendi" : `Kalan ${tl(remaining)}`}</b><span className="muted">{o.dueDate ? `Vade ${dateTR(o.dueDate)}` : ""}{o.customerRef ? ` · Ref ${o.customerRef}` : ""}</span></div>
        </div>
        {o.shippingNote && <div className="op-card"><span className="op-cap">Kargo / irsaliye</span><b>{o.shippingNote}</b></div>}
        {o.note && <div className="op-note"><span className="op-cap">Notunuz</span>{o.note}</div>}
        <div className="op-card op-items">
          <div className="op-items-head"><span className="op-cap">Ürünler</span><span className="muted">{o.itemCount} kalem</span></div>
          <ul>
            {o.items.map((it) => (
              <li key={it.id} className={it.status !== "active" ? "off" : undefined}>
                <div className="op-item-main">
                  <span><span className="name-code">{it.code}</span> {it.name}</span>
                  {it.status !== "active" && <small className="op-cr">İptal edildi</small>}
                </div>
                <span className="op-qty">{it.qty} ad.{it.status === "active" && it.shippedQty > 0 && <small className={it.shippedQty >= it.qty ? "op-ship done" : "op-ship"}>{it.shippedQty}/{it.qty} sevk</small>}</span>
                <span className="op-amt">{it.lineExVat != null ? tl(it.lineExVat) : "—"}</span>
                <span />
              </li>
            ))}
          </ul>
          <dl className="sum op-sum">
            <dt>Ara toplam (KDV hariç)</dt><dd>{tl(o.totalExVat)}</dd>
            <dt>KDV (%20)</dt><dd>{tl(o.totalVat)}</dd>
            <dt className="sum-total">Toplam</dt><dd className="sum-total">{tl(o.totalIncVat)}</dd>
          </dl>
        </div>
        {o.events.length > 0 && (
          <details className="op-hist" open>
            <summary>Geçmiş</summary>
            <ol>{[...o.events].reverse().map((e, i) => <li key={i}><span className="muted">{dateTimeTR(e.at)}</span> {e.text}</li>)}</ol>
          </details>
        )}
      </div>
    </>
  );
}

function OrderModal(props) {
  useEffect(() => {
    const esc = (e) => e.key === "Escape" && (window.location.hash = "#/siparisler");
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []);
  return (
    <div className="drawer-back adm-center" onMouseDown={(e) => e.target === e.currentTarget && (window.location.hash = "#/siparisler")}>
      <aside className="omodal op" role="dialog" aria-modal="true" aria-label="Sipariş detayı">
        <OrderDetail {...props} />
      </aside>
    </div>
  );
}

export function OrdersPage({ id, onAuthError, cart, openCart }) {
  const { data: list, error } = useLoad(loadOrders, [id], onAuthError); // yeni sipariş açılınca liste de yenilensin
  const year = String(new Date().getFullYear());
  const live = (list || []).filter((o) => o.status !== "cancelled");
  return (
    <main className="main">
      <div className="welcome"><h1>Siparişlerim</h1></div>
      <div className="stats">
        <div className="panel stat"><span className="muted">Açık siparişler</span><b>{list ? live.filter((o) => o.status !== "delivered").length : "…"}</b></div>
        <div className="panel stat"><span className="muted">Ödenmemiş</span><b>{list ? live.filter((o) => o.paymentStatus !== "paid").length : "…"}</b></div>
        <div className="panel stat"><span className="muted">Bu yıl sipariş</span><b>{list ? live.filter((o) => String(o.createdAt).startsWith(year)).length : "…"}</b></div>
        <div className="panel stat"><span className="muted">Bu yıl toplam (KDV dahil)</span><b>{list ? tl(live.filter((o) => String(o.createdAt).startsWith(year)).reduce((s, o) => s + o.totalIncVat, 0)) : "…"}</b></div>
      </div>
      {error && <div className="msg msg-error" role="alert">{error}</div>}
      <div className="qt-layout">
        <section className="panel">
          {list && list.length === 0 ? (
            <div className="emptybox">
              <h2>Henüz siparişiniz yok</h2>
              <p className="muted">Ürünleri sepete ekleyin, sepetten "Sipariş ver"e basın.</p>
              <div className="emptybox-actions"><a className="btn-primary btn-link-like" href="#/">Ürünlere göz at</a><a className="btn-ghost btn-link-like" href="#/hizli-siparis">Hızlı Sipariş</a></div>
            </div>
          ) : (
            <div className="tablewrap">
              <table className="tbl tbl-click">
                <thead><tr><th>Sipariş</th><th className="r hide-sm">Kalem</th><th className="r">Tutar (KDV dahil)</th><th>Durum</th><th className="hide-sm">Ödeme</th></tr></thead>
                <tbody>
                  {(list || []).map((o) => (
                    <tr key={o.id} className={[o.id === id ? "sel" : "", o.status === "cancelled" ? "row-cancel" : ""].join(" ").trim() || undefined} onClick={() => (window.location.hash = `#/siparisler/${o.id}`)}>
                      <td><a className="mono strong" href={`#/siparisler/${o.id}`}>{o.orderNo}</a><small className="muted adm-sub">{dateTimeTR(o.createdAt)}{o.customerRef ? ` · ${o.customerRef}` : ""}</small></td>
                      <td className="r hide-sm">{o.itemCount}</td>
                      <td className="r strong">{tl(o.totalIncVat)}</td>
                      <td><Chip map={DEALER_ORDER_STATUS} v={o.status} /></td>
                      <td className="hide-sm">{o.status === "cancelled" ? "—" : <Chip map={PAYMENT_STATUS} v={o.paymentStatus} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        {id && <OrderModal id={id} onAuthError={onAuthError} cart={cart} openCart={openCart} />}
      </div>
    </main>
  );
}

export function AccountPage({ onAuthError }) {
  const { data: a, error } = useLoad(loadAccount, [], onAuthError);
  return (
    <main className="main">
      <div className="welcome"><h1>Cari Hesap</h1><p>Siparişleriniz borç, ödemeleriniz alacak olarak işlenir.</p></div>
      {error && <div className="msg msg-error" role="alert">{error}</div>}
      <div className="stats">
        <div className="panel stat"><span className="muted">Güncel bakiye</span><b>{a ? balanceTL(a.balance) : "…"}</b><small className="muted">{a && a.balance > 0.009 ? "Borç bakiyesi" : a && a.balance < -0.009 ? "Alacak bakiyesi" : ""}</small></div>
        <div className="panel stat"><span className="muted">Vadesi geçen</span><b className={a?.overdue > 0 ? "neg" : undefined}>{a ? tl(a.overdue) : "…"}</b></div>
        {/* Risk limiti yalnız tanımlı bayiye gösterilir (tanımsızsa hiç bahsedilmez). */}
        {a?.riskLimit != null && <div className="panel stat"><span className="muted">Risk limiti</span><b>{tl(a.riskLimit)}</b><small className="muted">Kullanılabilir {tl(a.available)}</small></div>}
        <div className="panel stat"><span className="muted">Ödeme vadesi</span><b>{a ? `${a.paymentDays} gün` : "…"}</b></div>
      </div>
      <section className="panel">
        <div className="panel-head"><h2>Hesap ekstresi</h2></div>
        {a && a.rows.length === 0 ? (
          <div className="emptybox"><h2>Henüz hareket yok</h2><p className="muted">Siparişleriniz ve ödemeleriniz burada listelenecek.</p></div>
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
    </main>
  );
}

// Hesabım: firma bilgileri + şifre değiştirme.
export function ProfilePage({ dealer }) {
  const [f, setF] = useState({ current: "", next: "", again: "" });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setMsg(null);
    if (f.next !== f.again) return setMsg({ err: true, text: "Yeni şifreler aynı değil." });
    setBusy(true);
    try {
      await changePassword(f.current, f.next);
      setF({ current: "", next: "", again: "" });
      setMsg({ err: false, text: "Şifreniz değiştirildi." });
    } catch (err) {
      setMsg({ err: true, text: err.message });
    } finally {
      setBusy(false);
    }
  }
  const row = (k, v) => <div className="pf-row"><span className="muted">{k}</span><b>{v || "—"}</b></div>;
  return (
    <main className="main">
      <div className="welcome"><h1>Hesabım</h1></div>
      <div className="pf">
        <section className="panel panel-pad">
          <h2>Firma bilgileri</h2>
          {row("Firma", dealer.companyName)}
          {row("Bayi kodu", dealer.code)}
          {row("Yetkili", dealer.contactName)}
          {row("E-posta", dealer.email)}
          <p className="muted pf-note">Bilgilerinizde değişiklik için satış temsilcinizle görüşün: 0212 351 76 33</p>
        </section>
        <form className="panel panel-pad" onSubmit={submit}>
          <h2>Şifre değiştir</h2>
          <div className="field"><label htmlFor="pw-c">Mevcut şifre</label><input id="pw-c" className="fld" type="password" autoComplete="current-password" required value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></div>
          <div className="field"><label htmlFor="pw-n">Yeni şifre</label><input id="pw-n" className="fld" type="password" autoComplete="new-password" required minLength={8} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></div>
          <div className="field"><label htmlFor="pw-a">Yeni şifre (tekrar)</label><input id="pw-a" className="fld" type="password" autoComplete="new-password" required value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} /></div>
          <p className="muted pf-note">En az 8 karakter; en az bir harf ve bir rakam.</p>
          {msg && <div className={msg.err ? "msg msg-error" : "msg msg-info"} role="alert">{msg.text}</div>}
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Kaydediliyor…" : "Şifreyi değiştir"}</button>
        </form>
      </div>
    </main>
  );
}
