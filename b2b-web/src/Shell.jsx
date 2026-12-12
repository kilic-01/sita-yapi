// Bayi sayfalarının ortak çerçevesi: üst çubuk (arama, sepet, bayi), sekmeler, sepet paneli, altbilgi.
import CartDrawer from "./CartDrawer.jsx";
import { Logo } from "./theme.jsx";
import { initials } from "./util.js";

export const TABS = [
  { page: "urunler", label: "Ürünler", href: "#/" },
  { page: "hizli-siparis", label: "Hızlı Sipariş", href: "#/hizli-siparis" },
  { page: "siparisler", label: "Siparişlerim", href: "#/siparisler" },
  { page: "cari", label: "Cari Hesap", href: "#/cari" },
];

export default function Shell({ dealer, cart, route, q, onSearch, cartOpen, setCartOpen, onLogout, onOrderPlaced, children }) {
  const active = route.page === "urun" ? "urunler" : route.page;
  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-row">
          <a href="#/" aria-label="Ürünler sayfası"><Logo className="topbar-logo" /></a>
          <label className="search">
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></svg>
            <span className="sr">Ürün ara</span>
            <input type="search" placeholder="Parça kodu, ürün adı veya barkod" value={q} onChange={(e) => onSearch(e.target.value)} />
          </label>
          <button type="button" className="cart-btn" onClick={() => setCartOpen(true)} aria-label={`Sepet, ${cart.items.length} kalem`}>
            <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M3 4h2.5l2.2 11h10.6L20.5 7H7" /><circle cx="9.5" cy="19.5" r="1.4" /><circle cx="17" cy="19.5" r="1.4" /></svg>
            {cart.items.length > 0 && <span className="cart-badge">{cart.items.length > 99 ? "99+" : cart.items.length}</span>}
            <span className="cart-label">Sepet</span>
          </button>
          <div className="who">
            <a className="who-link" href="#/hesabim" title="Hesabım">
              <span className="avatar" aria-hidden="true">{initials(dealer.companyName)}</span>
              <span className="who-text">
                <b>{dealer.companyName}</b>
                <small>Bayi kodu {dealer.code}</small>
              </span>
            </a>
            <button type="button" className="btn-ghost" onClick={onLogout}>Çıkış</button>
          </div>
        </div>
        <nav className="tabs" aria-label="B2B menü">
          {TABS.map((t) => (
            <a key={t.page} className={active === t.page ? "tab on" : "tab"} href={t.href} aria-current={active === t.page ? "page" : undefined}>
              {t.label}
            </a>
          ))}
        </nav>
      </header>

      {children}

      {cartOpen && <CartDrawer cart={cart} onClose={() => setCartOpen(false)} onOrderPlaced={onOrderPlaced} onAuthError={onLogout} />}

      <footer className="foot">© 1995 – 2026 Sita Büro ve İnşaat Malzemeleri Ltd. Şti. · 0212 351 76 33</footer>
    </div>
  );
}
