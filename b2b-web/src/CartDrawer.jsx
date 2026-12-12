// Sepet paneli: adet düzenleme + sipariş verme (teslimat, adres, referans, not).
import { useEffect, useState } from "react";
import { placeOrder, lookupCodes, AuthError } from "./api.js";

function tl(n) {
  return `${Number(n).toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`;
}

const ADDR_KEY = "sita-b2b-last-address";
const readAddr = () => {
  try {
    return localStorage.getItem(ADDR_KEY) || "";
  } catch {
    return "";
  }
};
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Istanbul" });

export default function CartDrawer({ cart, onClose, onOrderPlaced, onAuthError }) {
  const { items, setQty, remove, clear, refresh, totals } = cart;
  const [checkout, setCheckout] = useState(false);
  const [form, setForm] = useState(() => ({ deliveryAddress: readAddr(), customerRef: "", requestedDate: "", note: "" }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // Sepete eklendikten sonra fiyat değiştiyse önce bayiye gösterilir (inceleme #6).
      const { found } = await lookupCodes(items.map((it) => it.code));
      const changes = refresh(found || {});
      if (changes.length) {
        setError(`Fiyatı değişen ürün var: ${changes.map((c) => `${c.code} ${c.from != null ? tl(c.from) : "—"} → ${c.to != null ? tl(c.to) : "fiyatsız"}`).join(", ")}. Sepet güncellendi; tutarı kontrol edip tekrar gönderin.`);
        return;
      }
      const o = await placeOrder({ ...form, items: items.map((it) => ({ id: it.id, qty: it.qty, price: it.priceExVat })) });
      try {
        localStorage.setItem(ADDR_KEY, form.deliveryAddress);
      } catch {
        // yok say
      }
      clear();
      onOrderPlaced(o);
    } catch (err) {
      if (err instanceof AuthError) onAuthError();
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="drawer-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Sepet">
        <header className="drawer-head">
          <h2>{checkout ? "Siparişi tamamla" : <>Sepet <small>{totals.count.toLocaleString("tr-TR")} ürün</small></>}</h2>
          <button type="button" className="drawer-x" aria-label="Kapat" onClick={onClose}>
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </header>

        {items.length === 0 ? (
          <p className="drawer-empty">Sepetiniz boş. Ürün kartlarındaki "Sepete ekle" ile ürün ekleyebilirsiniz.</p>
        ) : checkout ? (
          <form className="co" id="checkout" onSubmit={submit}>
            <div className="field">
              <label htmlFor="co-addr">Teslimat adresi</label>
              <textarea id="co-addr" className="fld co-ta" rows={3} placeholder="İsteğe bağlı" value={form.deliveryAddress} onChange={(e) => set("deliveryAddress", e.target.value)} />
            </div>
            <div className="co-row">
              <div className="field">
                <label htmlFor="co-ref">Sipariş referansınız</label>
                <input id="co-ref" className="fld" placeholder="İsteğe bağlı" value={form.customerRef} onChange={(e) => set("customerRef", e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="co-date">İstenen tarih</label>
                <input id="co-date" className="fld" type="date" min={today()} value={form.requestedDate} onChange={(e) => set("requestedDate", e.target.value)} />
              </div>
            </div>
            <div className="field">
              <label htmlFor="co-note">Not</label>
              <textarea id="co-note" className="fld co-ta" rows={2} placeholder="İsteğe bağlı" value={form.note} onChange={(e) => set("note", e.target.value)} />
            </div>
            <p className="sum-note">{items.length} kalem, {totals.count} adet. Fiyatlar liste fiyatıdır; kesin tutar faturada belirlenir.</p>
          </form>
        ) : (
          <ul className="lines">
            {items.map((it) => (
              <li key={it.id} className="line">
                <div className="line-img">{it.imageUrl ? <img src={it.imageUrl} alt="" /> : <span aria-hidden="true">—</span>}</div>
                <div className="line-body">
                  <div className="line-name"><span className="name-code">{it.code}</span> {it.name}</div>
                  {it.stock != null && <small className="line-stock">Stok: {it.stock.toLocaleString("tr-TR")} adet</small>}
                  <div className="line-row">
                    <div className="qty qty-sm" role="group" aria-label={`${it.code} adet`}>
                      <button type="button" aria-label="Azalt" onClick={() => setQty(it.id, it.qty - 1)}>−</button>
                      <input aria-label="Adet" inputMode="numeric" value={it.qty} onChange={(e) => setQty(it.id, Number(e.target.value.replace(/\D/g, "")) || 1)} />
                      <button type="button" aria-label="Artır" onClick={() => setQty(it.id, it.qty + 1)}>+</button>
                    </div>
                    <div className="line-price">
                      {it.priceIncVat != null ? (
                        <>
                          <b>{tl(it.priceIncVat * it.qty)}</b>
                          <small>KDV hariç {tl(it.priceExVat * it.qty)}</small>
                        </>
                      ) : (
                        <small>Fiyat için iletişime geçin</small>
                      )}
                    </div>
                  </div>
                  <button type="button" className="line-del" onClick={() => remove(it.id)}>Kaldır</button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {items.length > 0 && (
          <footer className="drawer-foot">
            <dl className="sum">
              <dt>Ara toplam (KDV hariç)</dt><dd>{tl(totals.exVat)}</dd>
              <dt>KDV (%20)</dt><dd>{tl(totals.vat)}</dd>
              <dt className="sum-total">Toplam (KDV dahil)</dt><dd className="sum-total">{tl(totals.incVat)}</dd>
            </dl>
            {totals.unpriced > 0 && <p className="sum-note">Fiyatı tanımlı olmayan {totals.unpriced} ürün sipariş edilemez; lütfen sepetten çıkarın.</p>}
            {error && <div className="msg msg-error" role="alert">{error}</div>}
            {checkout ? (
              <div className="co-actions">
                <button type="button" className="btn-ghost" onClick={() => setCheckout(false)} disabled={busy}>← Sepete dön</button>
                <button type="submit" form="checkout" className="btn-primary" disabled={busy}>{busy ? "Gönderiliyor…" : "Siparişi gönder"}</button>
              </div>
            ) : (
              <>
                <button type="button" className="btn-primary" onClick={() => setCheckout(true)}>Sipariş ver</button>
                <button type="button" className="btn-link" onClick={() => window.confirm("Sepet boşaltılsın mı?") && clear()}>Sepeti boşalt</button>
              </>
            )}
          </footer>
        )}
      </aside>
    </div>
  );
}
