// Yönetici paneli · Siparişler (Faz 3) — gerçek siparişler (/api/b2b/orders).
//
// Tasarım (2026-12-11 sadeleştirme): tam genişlik liste + durum sekmeleri (sayılı);
// satıra basınca sağdan detay paneli açılır. Panelde her durumda TEK bir
// "sıradaki adım" düğmesi; seyrek işler (durum atlama, iptal) ikincil yerde.
import { useEffect, useMemo, useRef, useState } from "react";
import { listOrders, getOrder, setOrderStatus, shipOrder, setShippingNote, setItemQty, cancelOrder as apiCancelOrder, cancelOrderItem, restoreOrderItem, addPayment, StaffAuthError } from "./adminApi.js";
import OrderPrint from "./OrderPrint.jsx";
import { tl, dateTR, dateTimeTR, ORDER_STATUS, PAYMENT_STATUS } from "./util.js";
import { playNewOrderChime } from "./chime.js";

const FLOW = ["received", "confirmed", "preparing", "shipped", "delivered"];
const STEP_LABEL = { received: "Alındı", confirmed: "Onaylandı", preparing: "Hazırlanıyor", shipped: "Sevk edildi", delivered: "Teslim edildi" };
// Her durumda bir sonraki adım ve düğme metni
const NEXT = {
  received: ["confirmed", "Siparişi onayla"],
  confirmed: ["preparing", "Hazırlamaya başla"],
  preparing: ["shipped", "Sevk edildi olarak işaretle"],
  partially_shipped: ["shipped", "Kalanı sevk edildi"],
  shipped: ["delivered", "Teslim edildi olarak işaretle"],
};
const TABS = [
  ["received", "Yeni"],
  ["working", "Hazırlanıyor"],
  ["shipped", "Sevk edildi"],
  ["delivered", "Teslim edildi"],
  ["cancelled", "İptal"],
  ["all", "Tümü"],
];
const inTab = (o, t) =>
  t === "all" ||
  (t === "working" ? ["confirmed", "preparing", "partially_shipped"].includes(o.status) : o.status === t);

const dayOf = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Europe/Istanbul" });
const Chip = ({ map, v }) => <span className={`chip ${map[v]?.cls || "chip-grey"}`}>{map[v]?.label || v}</span>;

function useOutside(open, setOpen) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return ref;
}

// Yazıcı simgesi → menü: Hazırlama fişi / Fiyatlı çıktı
function PrintMenu({ onPick }) {
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, setOpen);
  const choose = (kind) => {
    setOpen(false);
    onPick(kind);
  };
  return (
    <div className="pmenu" ref={ref}>
      <button type="button" className="pmenu-btn" aria-haspopup="menu" aria-expanded={open} aria-label="Yazdır" title="Yazdır" onClick={() => setOpen((v) => !v)}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M7 8V3h10v5" /><rect x="3" y="8" width="18" height="9" rx="2" /><path d="M7 14h10v7H7z" /><circle cx="17.5" cy="11" r=".6" fill="currentColor" /></svg>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open && (
        <div className="pmenu-list" role="menu">
          <button type="button" role="menuitem" onClick={() => choose("pick")}>
            <b>Hazırlama fişi</b>
          </button>
          <button type="button" role="menuitem" onClick={() => choose("full")}>
            <b>Fiyatlı çıktı</b>
          </button>
        </div>
      )}
    </div>
  );
}

// Seyrek işler: başka duruma atla, siparişi iptal et
function MoreMenu({ order, onStatus, onCancel, onPartial }) {
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, setOpen);
  return (
    <div className="pmenu" ref={ref}>
      <button type="button" className="pmenu-btn" aria-haspopup="menu" aria-expanded={open} aria-label="Diğer işlemler" title="Diğer işlemler" onClick={() => setOpen((v) => !v)}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
      </button>
      {open && (
        <div className="pmenu-list" role="menu">
          <span className="pmenu-cap">Durumu değiştir</span>
          {["received", "confirmed", "preparing", "partially_shipped", "shipped", "delivered"].map((s) => (
            <button key={s} type="button" role="menuitem" disabled={order.status === s && s !== "partially_shipped"} onClick={() => { setOpen(false); s === "partially_shipped" ? onPartial() : onStatus(s); }}>
              <b>{ORDER_STATUS[s].label}{order.status === s ? " ✓" : ""}</b>
            </button>
          ))}
          <hr />
          <button type="button" role="menuitem" className="pmenu-danger" onClick={() => { setOpen(false); onCancel(); }}>
            <b>Siparişi iptal et</b>
          </button>
        </div>
      )}
    </div>
  );
}

// Kısmi sevk: her kalem için şimdiye kadar toplam gönderilen adet. Fark stoktan düşer.
function ShipDialog({ order, onClose, onSubmit, busy }) {
  const items = order.items.filter((i) => i.status === "active");
  const [vals, setVals] = useState(() => Object.fromEntries(items.map((i) => [i.id, String(i.shippedQty || 0)])));
  const n = (v) => Math.max(0, Math.floor(Number(String(v).replace(/\D/g, "")) || 0));
  const newUnits = items.reduce((s, i) => s + Math.max(0, Math.min(i.qty, n(vals[i.id])) - (i.shippedQty || 0)), 0);
  return (
    <div className="drawer-back adm-center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="adm-modal ship"
        role="dialog"
        aria-modal="true"
        aria-label="Kısmi sevk"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(items.map((i) => ({ itemId: i.id, qty: Math.min(i.qty, n(vals[i.id])) })));
        }}
      >
        <h2>Kısmi sevk · {order.orderNo}</h2>
        <p className="muted">Her ürün için şimdiye kadar gönderilen toplam adedi yazın. Yeni gönderilen adet depo stoğundan düşülür.</p>
        <ul className="ship-list">
          {items.map((i) => (
            <li key={i.id}>
              <span className="ship-name"><span className="name-code">{i.code}</span> {i.name}<small className="muted">Sipariş {i.qty} · daha önce {i.shippedQty || 0}</small></span>
              <span className="ship-ctl">
                <button type="button" className="btn-ghost ship-all" onClick={() => setVals({ ...vals, [i.id]: String(i.qty) })}>Tamamı</button>
                <input className="fld ship-in" inputMode="numeric" aria-label={`${i.code} gönderilen adet`} value={vals[i.id]} onChange={(e) => setVals({ ...vals, [i.id]: e.target.value })} />
                <span className="muted">/ {i.qty}</span>
              </span>
            </li>
          ))}
        </ul>
        <div className="adm-modal-actions">
          <span className="muted ship-sum">Bu sevkte {newUnits} adet stoktan düşülecek</span>
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>Vazgeç</button>
          <button type="submit" className="btn-primary adm-ok" disabled={busy || newUnits === 0}>Sevk et</button>
        </div>
      </form>
    </div>
  );
}

// Adımlar tıklanabilir: tamamlanmış adıma basınca durum geri alınır, ilerideki
// adıma basınca o duruma geçilir. Şu anki adım tıklanmaz.
function Stepper({ status, onPick, disabled }) {
  const idx = FLOW.indexOf(status === "partially_shipped" ? "preparing" : status);
  return (
    <ol className="stepper stepper-click" aria-label="Sipariş durumu">
      {FLOW.map((s, i) => {
        const cur = i === idx && status !== "partially_shipped";
        return (
          <li key={s} className={i < idx ? "done" : i === idx ? "now" : ""}>
            <button type="button" disabled={disabled || cur} onClick={() => onPick(s, i < idx || (i === idx && status === "partially_shipped"))} title={cur ? "Şu anki durum" : i < idx ? `${STEP_LABEL[s]} durumuna geri al` : `${STEP_LABEL[s]} yap`}>
              <span className="stepper-dot" aria-hidden="true">{i < idx ? "✓" : i + 1}</span>
              <span>{s === "preparing" && status === "partially_shipped" ? "Kısmi sevk" : STEP_LABEL[s]}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function OrderPanel({ id, onChanged, onPrint, onClose, onAuthError }) {
  const [o, setO] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const fail = (err) => (err instanceof StaffAuthError ? onAuthError() : setError(err.message));
  useEffect(() => {
    setO(null);
    getOrder(id).then(setO).catch(fail);
  }, [id]);
  const [payAmount, setPayAmount] = useState("");
  const [showPartial, setShowPartial] = useState(false);
  const [shipping, setShipping] = useState(false);
  const [shipNote, setShipNote] = useState(null); // düzenlenirken metin
  const [qtyEdit, setQtyEdit] = useState(null); // {id, value}
  useEffect(() => {
    const esc = (e) => e.key === "Escape" && !document.querySelector(".pmenu-list") && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  async function run(fn) {
    setBusy(true);
    setError(null);
    try {
      setO(await fn());
      onChanged();
      return true;
    } catch (err) {
      fail(err);
      return false; // hata olursa pencere açık kalsın, girilen değer kaybolmasın (inceleme #16)
    } finally {
      setBusy(false);
    }
  }

  if (!o) {
    return (
      <div className="drawer-back adm-center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <aside className="omodal op"><p className="empty adm-gap">{error || "Yükleniyor…"}</p></aside>
      </div>
    );
  }

  const remaining = Math.max(0, Math.round((o.totalIncVat - o.paidAmount) * 100) / 100);
  const closed = o.status === "cancelled";
  const next = NEXT[o.status];
  const activeCount = o.items.filter((i) => i.status === "active").length;

  const setStatus = (s) => s !== o.status && run(() => setOrderStatus(o.id, s));
  // İptal nedeni sorulmaz (kullanıcı kararı). Siparişin tamamı geri alınamadığı için tek onay.
  function cancelOrder() {
    if (!window.confirm(`${o.orderNo} siparişinin tamamı iptal edilsin mi?`)) return;
    run(() => apiCancelOrder(o.id, null));
  }
  const cancelItem = (it) => run(() => cancelOrderItem(o.id, it.id, null));
  const restoreItem = (it) => run(() => restoreOrderItem(o.id, it.id));
  function markPaid(amount) {
    // Sunucudaki (Cari → tahsilat) ayrıştırmanın aynısı: "1.500,50", "1500,50" ve "1500.50" hepsi 1500,50 (inceleme #7).
    const a = amount == null ? null : Math.round(Number(String(amount).replace(/\s|₺/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".")) * 100) / 100;
    if (amount != null && !(a > 0)) return;
    const shown = a == null ? remaining : a;
    if (!window.confirm(`${o.orderNo} için ${tl(shown)} ödeme alındı olarak işlensin mi?`)) return;
    run(() => addPayment(o.id, a, "transfer")).then((ok) => {
      if (!ok) return;
      setPayAmount("");
      setShowPartial(false);
    });
  }

  return (
    <div className="drawer-back adm-center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="omodal op" role="dialog" aria-modal="true" aria-label={`Sipariş ${o.orderNo}`}>
        <header className="op-head">
          <div className="op-title">
            <b className="mono">{o.orderNo}</b>
            <span className="muted">{dateTimeTR(o.createdAt)}</span>
          </div>
          <div className="op-tools">
            <PrintMenu onPick={(kind) => onPrint(o, kind)} />
            {!closed && <MoreMenu order={o} onStatus={setStatus} onCancel={cancelOrder} onPartial={() => setShipping(true)} />}
            <button type="button" className="drawer-x" aria-label="Kapat" onClick={onClose}>✕</button>
          </div>
        </header>

        <div className="op-body" aria-busy={busy}>
          {error && <div className="msg msg-error" role="alert">{error}</div>}
          {closed ? (
            <div className="msg msg-error">Bu sipariş iptal edildi.</div>
          ) : (
            <section className="op-card op-flow">
              <Stepper
                status={o.status}
                disabled={busy}
                onPick={(s, back) => {
                  if (back) {
                    const shipped = o.items.some((i) => i.status === "active" && i.shippedQty > 0);
                    const returns = shipped && ["received", "confirmed", "preparing"].includes(s);
                    if (!window.confirm(`Durum "${STEP_LABEL[s]}" adımına geri alınsın mı?${returns ? " Sevk edilen ürünler depo stoğuna geri eklenecek." : ""}`)) return;
                  }
                  setStatus(s);
                }}
              />
              {next ? (
                <>
                <button type="button" className="btn-primary op-next" disabled={busy} onClick={() => setStatus(next[0])}>{next[1]} →</button>
                  {next[0] === "shipped" && (
                    <span className="op-hint">
                      <button type="button" className="linkbtn" disabled={busy} onClick={() => setShipping(true)}>Kısmi sevk…</button>
                      <small className="muted"> · Sevk edilen adetler depo stoğundan otomatik düşülür.</small>
                    </span>
                  )}
                </>
              ) : (
                <p className="muted op-done">Sipariş tamamlandı.</p>
              )}
            </section>
          )}

          <section className="op-grid">
            <div className="op-card">
              <span className="op-cap">Bayi</span>
              <b>{o.dealer.companyName}</b>
              <span className="muted">{o.dealer.code} · {o.dealer.contactName}</span>
              {o.dealer.phone && <a href={`tel:${o.dealer.phone.replace(/\s/g, "")}`}>{o.dealer.phone}</a>}
            </div>
            <div className="op-card">
              <span className="op-cap">Teslimat adresi</span>
              <span>{o.deliveryAddress || "—"}</span>
              {(o.requestedDate || o.customerRef) && (
                <span className="muted">{o.requestedDate ? `İstenen: ${dateTR(o.requestedDate)}` : ""}{o.requestedDate && o.customerRef ? " · " : ""}{o.customerRef ? `Ref: ${o.customerRef}` : ""}</span>
              )}
            </div>
          </section>

          {o.note && <div className="op-note"><span className="op-cap">Bayinin notu</span>{o.note}</div>}

          {!closed && (
            <section className="op-card">
              <span className="op-cap">Kargo / irsaliye (bayi görür)</span>
              {shipNote == null ? (
                <span className="op-ship-row">
                  <span className={o.shippingNote ? "" : "muted"}>{o.shippingNote || "Girilmedi"}</span>
                  <button type="button" className="linkbtn" onClick={() => setShipNote(o.shippingNote || "")}>{o.shippingNote ? "Düzenle" : "Ekle"}</button>
                </span>
              ) : (
                <form
                  className="aq-inline"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(() => setShippingNote(o.id, shipNote)).then((ok) => ok && setShipNote(null));
                  }}
                >
                  <input className="fld op-ship-in" autoFocus placeholder="Ör. Yurtiçi Kargo 400912775 · İrsaliye IRS-1187" value={shipNote} onChange={(e) => setShipNote(e.target.value)} aria-label="Kargo / irsaliye bilgisi" />
                  <button type="submit" className="btn-primary op-ship-save" disabled={busy}>Kaydet</button>
                  <button type="button" className="btn-ghost" onClick={() => setShipNote(null)}>Vazgeç</button>
                </form>
              )}
            </section>
          )}

          <section className="op-card op-items">
            <div className="op-items-head"><span className="op-cap">Ürünler</span><span className="muted">{activeCount} kalem</span></div>
            <ul>
              {o.items.map((it) => {
                const off = it.status !== "active";
                return (
                  <li key={it.id} className={off ? "off" : undefined}>
                    <div className="op-item-main">
                      <span><span className="name-code">{it.code}</span> {it.name}</span>
                      <small className="muted">{off ? <span className="op-cr">İptal edildi</span> : it.depots?.length ? it.depots.map((d) => `${d.name}: ${d.qty}`).join(" · ") : "Depoda kayıt yok"}</small>
                    </div>
                    {qtyEdit?.id === it.id ? (
                      <form
                        className="op-qty-edit"
                        onSubmit={(e) => {
                          e.preventDefault();
                          run(() => setItemQty(o.id, it.id, Number(qtyEdit.value))).then((ok) => ok && setQtyEdit(null));
                        }}
                      >
                        <input className="fld" autoFocus inputMode="numeric" aria-label={`${it.code} yeni adet`} value={qtyEdit.value} onChange={(e) => setQtyEdit({ id: it.id, value: e.target.value.replace(/\D/g, "") })} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setQtyEdit(null))} />
                        <button type="submit" className="btn-primary" disabled={busy || !qtyEdit.value}>✓</button>
                      </form>
                    ) : (
                      <button type="button" className="op-qty linkqty" disabled={off || closed} title={off || closed ? undefined : "Adedi değiştir"} onClick={() => setQtyEdit({ id: it.id, value: String(it.qty) })}>
                        {it.qty} ad.{!off && !closed && <span className="op-pen" aria-hidden="true">✎</span>}
                        {!off && it.shippedQty > 0 && <small className={it.shippedQty >= it.qty ? "op-ship done" : "op-ship"}>{it.shippedQty}/{it.qty} sevk</small>}
                      </button>
                    )}
                    <span className="op-amt">{it.lineExVat != null ? tl(it.lineExVat) : "Fiyatsız"}</span>
                    {!closed && (off ? (
                      <button type="button" className="linkbtn op-ia" onClick={() => restoreItem(it)}>Geri al</button>
                    ) : (
                      <button type="button" className="linkbtn danger op-ia" disabled={busy} onClick={() => cancelItem(it)} title="Stok hatalıysa bu kalemi iptal et">İptal</button>
                    ))}
                  </li>
                );
              })}
            </ul>
            <dl className="sum op-sum">
              <dt>Ara toplam (KDV hariç)</dt><dd>{tl(o.totalExVat)}</dd>
              <dt>KDV (%20)</dt><dd>{tl(o.totalVat)}</dd>
              <dt className="sum-total">Toplam</dt><dd className="sum-total">{tl(o.totalIncVat)}</dd>
            </dl>
          </section>

          {!closed && (
            <section className={`op-card op-pay ${o.paymentStatus}`}>
              <div className="op-pay-row">
                <div>
                  <span className="op-cap">Ödeme</span>
                  <b>{o.paymentStatus === "paid" ? "Ödendi" : `Kalan ${tl(remaining)}`}</b>
                  <span className="muted">{o.paidAmount > 0 ? `Alınan ${tl(o.paidAmount)} · ` : ""}{o.dueDate ? `Vade ${dateTR(o.dueDate)}` : ""}</span>
                </div>
                {remaining > 0 && <button type="button" className="btn-primary op-paid" disabled={busy} onClick={() => markPaid(null)}>✓ Ödendi</button>}
              </div>
              {remaining > 0 && (showPartial ? (
                <span className="aq-inline">
                  <input className="fld aq-in" inputMode="decimal" autoFocus placeholder="Tutar" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} aria-label="Kısmi ödeme tutarı" />
                  <button type="button" className="btn-ghost" onClick={() => markPaid(payAmount)}>Ekle</button>
                </span>
              ) : (
                <button type="button" className="linkbtn op-partial" onClick={() => setShowPartial(true)}>Kısmi ödeme gir</button>
              ))}
            </section>
          )}

          {shipping && (
            <ShipDialog
              order={o}
              busy={busy}
              onClose={() => setShipping(false)}
              onSubmit={(items) => run(() => shipOrder(o.id, items)).then((ok) => ok && setShipping(false))}
            />
          )}

          <details className="op-hist">
            <summary>Geçmiş ({o.events.length})</summary>
            <ol>
              {[...o.events].reverse().map((e, i) => (
                <li key={i}><span className="muted">{dateTimeTR(e.at)}</span> {e.text}</li>
              ))}
            </ol>
          </details>
        </div>
      </aside>
    </div>
  );
}

export default function AdminOrders({ onAuthError }) {
  const [orders, setOrders] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState("received");
  const [unpaidOnly, setUnpaidOnly] = useState(false);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(null);
  const [printing, setPrinting] = useState(null); // {orders: [...], kind}
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [picked, setPicked] = useState(() => new Set()); // toplu yazdırma
  const [bulkBusy, setBulkBusy] = useState(false);

  // Yeni sipariş gelince ses: ilk yüklemede bilinen siparişler sessiz kalır.
  const known = useRef(null);
  const load = () =>
    listOrders()
      .then((l) => {
        const ids = new Set(l.map((o) => o.id));
        if (known.current && l.some((o) => !known.current.has(o.id))) playNewOrderChime();
        known.current = ids;
        setOrders(l);
        setLoaded(true);
        setError(null);
      })
      .catch((err) => (err instanceof StaffAuthError ? onAuthError() : setError(err.message)));
  useEffect(() => {
    load();
    const t = setInterval(load, 8000); // yeni siparişler 8 sn'de bir kontrol edilir
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(null);
    window.addEventListener("afterprint", done, { once: true });
    const t = setTimeout(() => window.print(), 50);
    return () => {
      clearTimeout(t);
      window.removeEventListener("afterprint", done);
    };
  }, [printing]);

  const counts = useMemo(() => Object.fromEntries(TABS.map(([t]) => [t, orders.filter((o) => inTab(o, t)).length])), [orders]);
  const shown = useMemo(() => {
    const s = q.trim().toLocaleLowerCase("tr");
    return orders.filter(
      (o) =>
        (s ? true : inTab(o, tab)) && // arama tüm sekmelerde arar
        (!unpaidOnly || (o.status !== "cancelled" && o.paymentStatus !== "paid")) &&
        (!from || dayOf(o.createdAt) >= from) &&
        (!to || dayOf(o.createdAt) <= to) &&
        (!s || [o.orderNo, o.dealer?.code, o.dealer?.companyName, o.customerRef].some((v) => String(v || "").toLocaleLowerCase("tr").includes(s))),
    );
  }, [orders, tab, unpaidOnly, q, from, to]);

  async function bulkPrint(kind) {
    setBulkBusy(true);
    try {
      const list = await Promise.all([...picked].map((id) => getOrder(id)));
      setPrinting({ orders: list, kind });
    } catch (err) {
      if (err instanceof StaffAuthError) onAuthError();
      else setError(err.message);
    } finally {
      setBulkBusy(false);
    }
  }
  const togglePick = (id) => setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allShownPicked = shown.length > 0 && shown.every((o) => picked.has(o.id));
  const due = orders.filter((o) => o.status !== "cancelled").reduce((s, o) => s + Math.max(0, o.totalIncVat - o.paidAmount), 0);

  return (
    <main className="main">
      <div className="welcome ao-head">
        <div>
          <h1>Siparişler</h1>
          <p>Tahsil edilecek toplam: <b>{tl(due)}</b></p>
        </div>
        <button type="button" className="btn-ghost" onClick={load}>Yenile</button>
      </div>

      <div className="ao-bar">
        <nav className="ao-tabs" aria-label="Sipariş durumu">
          {TABS.map(([t, label]) => (
            <button key={t} type="button" className={!q && tab === t ? "ao-tab on" : "ao-tab"} onClick={() => { setTab(t); setQ(""); }}>
              {label}
              <span className={t === "received" && counts[t] ? "ao-count hot" : "ao-count"}>{counts[t]}</span>
            </button>
          ))}
        </nav>
        <label className="check ao-unpaid"><input type="checkbox" checked={unpaidOnly} onChange={(e) => setUnpaidOnly(e.target.checked)} />Yalnız ödenmemiş</label>
        <input className="fld ao-search" type="search" placeholder="Ara: sipariş no, bayi, referans" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Sipariş ara" />
      </div>
      <div className="ao-bar ao-bar2">
        <label className="ao-date">Tarih <input className="fld" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Başlangıç tarihi" /></label>
        <label className="ao-date">– <input className="fld" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Bitiş tarihi" /></label>
        {(from || to) && <button type="button" className="linkbtn" onClick={() => { setFrom(""); setTo(""); }}>Tarihi temizle</button>}
        {picked.size > 0 && (
          <span className="ao-bulk">
            <b>{picked.size} sipariş seçildi</b>
            <button type="button" className="btn-ghost" disabled={bulkBusy} onClick={() => bulkPrint("pick")}>🖨 Hazırlama fişleri</button>
            <button type="button" className="btn-ghost" disabled={bulkBusy} onClick={() => bulkPrint("full")}>Fiyatlı çıktılar</button>
            <button type="button" className="linkbtn" onClick={() => setPicked(new Set())}>Seçimi kaldır</button>
          </span>
        )}
      </div>

      {error && <div className="msg msg-error adm-gap0" role="alert">{error}</div>}
      <section className="panel">
        <div className="tablewrap">
          <table className="tbl tbl-click ao-table">
            <thead><tr><th className="ao-chk"><input type="checkbox" aria-label="Görünenlerin hepsini seç" checked={allShownPicked} onChange={() => setPicked((s) => { const n = new Set(s); shown.forEach((o) => (allShownPicked ? n.delete(o.id) : n.add(o.id))); return n; })} /></th><th>Sipariş</th><th>Bayi</th><th className="r">Tutar</th><th>Durum</th><th>Ödeme</th></tr></thead>
            <tbody>
              {shown.map((o) => (
                <tr key={o.id} className={o.status === "cancelled" ? "row-cancel" : undefined} onClick={() => setSel(o.id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setSel(o.id)}>
                  <td className="ao-chk" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`${o.orderNo} seç`} checked={picked.has(o.id)} onChange={() => togglePick(o.id)} /></td>
                  <td><b className="mono">{o.orderNo}</b><small className="muted adm-sub">{dateTimeTR(o.createdAt)}</small></td>
                  <td><span className="adm-co">{o.dealer?.companyName || "—"}</span><small className="muted adm-sub">{o.dealer?.code} · {o.itemCount} kalem{o.note ? " · 💬 not var" : ""}</small></td>
                  <td className="r strong">{tl(o.totalIncVat)}</td>
                  <td><Chip map={ORDER_STATUS} v={o.status} /></td>
                  <td>{o.status === "cancelled" ? <span className="muted">—</span> : <Chip map={PAYMENT_STATUS} v={o.paymentStatus} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {loaded && shown.length === 0 && (
          <div className="emptybox"><h2>{q ? "Aramayla eşleşen sipariş yok" : "Bu sekmede sipariş yok"}</h2><p className="muted">{tab === "received" && !q ? "Yeni sipariş gelince burada görünecek." : ""}</p></div>
        )}
      </section>

      {sel && <OrderPanel id={sel} onChanged={load} onPrint={(order, kind) => setPrinting({ orders: [order], kind })} onClose={() => setSel(null)} onAuthError={onAuthError} />}
      {printing && <OrderPrint orders={printing.orders} kind={printing.kind} />}
    </main>
  );
}
