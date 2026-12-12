import { useEffect, useState } from "react";
import { product as loadProduct, AuthError } from "./api.js";
import { tl, brandLogo } from "./util.js";

export default function ProductPage({ id, cart, onAuthError, openCart }) {
  const [p, setP] = useState(null);
  const [error, setError] = useState(null);
  const [qty, setQty] = useState(1);
  const [added, setAdded] = useState(false);

  useEffect(() => {
    setP(null);
    setError(null);
    setQty(1);
    loadProduct(id)
      .then(setP)
      .catch((err) => (err instanceof AuthError ? onAuthError() : setError(err.message)));
  }, [id]);

  if (error) {
    return (
      <main className="main">
        <div className="msg msg-error" role="alert">{error}</div>
        <a href="#/">← Ürünlere dön</a>
      </main>
    );
  }
  if (!p) return <main className="main"><p className="empty">Yükleniyor…</p></main>;

  const logo = brandLogo(p.brand);
  const maxQty = Math.max(1, Math.min(9999, p.totalQuantity));
  const inCart = cart.items.find((it) => it.id === p.id);

  return (
    <main className="main">
      <nav className="crumbs" aria-label="Konum">
        <a href="#/">Ürünler</a> <span aria-hidden="true">/</span> <span>{p.category || "Diğer"}</span> <span aria-hidden="true">/</span> <span className="mono">{p.code}</span>
      </nav>

      <section className="pd">
        <div className="pd-media">
          {p.imageUrl ? (
            <img src={p.imageUrl} alt={p.name} />
          ) : (
            <div className="noimg" aria-label="Görsel yok">
              <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="#9AA7B0" strokeWidth="1.4" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 17-5-5-8 8" /></svg>
              <span>Görsel yok</span>
            </div>
          )}
          {logo && <img className="brand-logo pd-brand" src={logo} alt={p.brand.name} />}
        </div>

        <div className="pd-info">
          <div className="pd-tags">
            <span className={p.isSparePart ? "kind kind-yp" : "kind"}>{p.isSparePart ? "Yedek parça" : "Ürün"}</span>
            {p.brand && <span className="pd-brand-name">{p.brand.name}</span>}
          </div>
          <h1 className="pd-title"><span className="name-code">{p.code}</span> {p.name}</h1>
          <dl className="pd-meta">
            <div><dt>Ürün kodu</dt><dd className="mono">{p.code}</dd></div>
            {p.barcode && <div><dt>Barkod</dt><dd className="mono">{p.barcode}</dd></div>}
            {p.category && <div><dt>Kategori</dt><dd>{p.category}</dd></div>}
          </dl>

          <div className="pd-buybox">
            <div className="pd-pricerow">
              {p.hasPrice ? (
                <div className="pd-price">
                  <b>{tl(p.priceIncVat)}</b>
                  <small>KDV hariç {tl(p.priceExVat)} · liste fiyatı</small>
                </div>
              ) : (
                <div className="pd-price"><small>Fiyat için iletişime geçin: 0212 351 76 33</small></div>
              )}
              <span className={p.inStock ? "stock stock-on" : "stock stock-off"}>
                {p.inStock ? `Stok: ${p.totalQuantity.toLocaleString("tr-TR")} adet` : "STOKTA YOK"}
              </span>
            </div>
            <div className="buy pd-buy">
              <div className={p.inStock ? "qty" : "qty off"} role="group" aria-label="Adet">
                <button type="button" aria-label="Azalt" disabled={!p.inStock} onClick={() => setQty((v) => Math.max(1, v - 1))}>−</button>
                <input aria-label="Adet" inputMode="numeric" disabled={!p.inStock} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(maxQty, Number(e.target.value.replace(/\D/g, "")) || 1)))} />
                <button type="button" aria-label="Artır" disabled={!p.inStock} onClick={() => setQty((v) => Math.min(maxQty, v + 1))}>+</button>
              </div>
              <button
                type="button"
                className={added ? "btn-add done" : "btn-add"}
                disabled={!p.inStock || p.priceExVat == null}
                title={!p.inStock ? "Stokta olmayan ürün sepete eklenemez" : p.priceExVat == null ? "Fiyatı tanımlı olmayan ürün sipariş edilemez" : undefined}
                onClick={() => {
                  cart.add(p, qty);
                  setQty(1);
                  setAdded(true);
                  setTimeout(() => setAdded(false), 1400);
                }}
              >
                {added ? "Eklendi ✓" : "Sepete ekle"}
              </button>
            </div>
            {inCart && (
              <div className="msg msg-info pd-incart">
                Sepetinizde bu üründen {inCart.qty} adet var. <button type="button" className="linkbtn" onClick={openCart}>Sepeti aç</button>
              </div>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}
