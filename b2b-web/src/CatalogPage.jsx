import { useEffect, useMemo, useState } from "react";
import { catalog, facets as loadFacets, AuthError } from "./api.js";
import { ThemeSwitch } from "./theme.jsx";
import { tl, brandLogo } from "./util.js";

const PAGE_SIZE = 24;

function ProductCard({ p, onAdd }) {
  // Müşteri stoktan fazlasını seçemez.
  const maxQty = Math.max(1, Math.min(9999, p.totalQuantity));
  const [qty, setQty] = useState(1);
  const [added, setAdded] = useState(false);
  const logo = brandLogo(p.brand);
  return (
    <article className="card">
      <a className="card-img" href={`#/urun/${p.id}`} aria-label={`${p.code} ürün detayı`}>
        {p.imageUrl ? (
          <img src={p.imageUrl} alt={p.name} loading="lazy" />
        ) : (
          <div className="noimg" aria-label="Görsel yok">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#9AA7B0" strokeWidth="1.4" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 17-5-5-8 8" /></svg>
            <span>Görsel yok</span>
          </div>
        )}
        {logo && <img className="brand-logo" src={logo} alt={p.brand.name} />}
      </a>
      <div className="card-body">
        <div className="card-meta">
          <span className={p.isSparePart ? "kind kind-yp" : "kind"}>{p.isSparePart ? "Yedek parça" : "Ürün"}</span>
          <span className="code">{p.code}</span>
        </div>
        {/* Sektörde her şey ürün koduyla yürüyor: kod, adın önünde de yazar. */}
        <h3 className="card-name"><a href={`#/urun/${p.id}`}><span className="name-code">{p.code}</span> {p.name}</a></h3>
        <span className={p.inStock ? "stock stock-on" : "stock stock-off"}>
          {p.inStock ? `Stok: ${p.totalQuantity.toLocaleString("tr-TR")} adet` : "STOKTA YOK"}
        </span>
        {p.hasPrice ? (
          <div className="price">
            <span><b>{tl(p.priceIncVat)}</b></span>
            <small>KDV hariç {tl(p.priceExVat)}</small>
          </div>
        ) : (
          <div className="price"><small>Fiyat için iletişime geçin</small></div>
        )}
        <div className="buy">
          <div className={p.inStock ? "qty" : "qty off"} role="group" aria-label="Adet">
            <button type="button" aria-label="Azalt" disabled={!p.inStock} onClick={() => setQty((q) => Math.max(1, q - 1))}>−</button>
            <input aria-label="Adet" inputMode="numeric" disabled={!p.inStock} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(maxQty, Number(e.target.value.replace(/\D/g, "")) || 1)))} />
            <button type="button" aria-label="Artır" disabled={!p.inStock} onClick={() => setQty((q) => Math.min(maxQty, q + 1))}>+</button>
          </div>
          <button
            type="button"
            className={added ? "btn-add done" : "btn-add"}
            disabled={!p.inStock || p.priceExVat == null}
            title={!p.inStock ? "Stokta olmayan ürün sepete eklenemez" : p.priceExVat == null ? "Fiyatı tanımlı olmayan ürün sipariş edilemez" : undefined}
            onClick={() => {
              if (!p.inStock || p.priceExVat == null) return;
              onAdd(p, qty);
              setQty(1);
              setAdded(true);
              setTimeout(() => setAdded(false), 1400);
            }}
          >
            {added ? "Eklendi ✓" : "Sepete ekle"}
          </button>
        </div>
      </div>
    </article>
  );
}

export default function CatalogPage({ dealer, cart, q, onAuthError }) {
  const [f, setF] = useState({ categories: [], brands: [] });
  const [params, setParams] = useState({ q, category: "", brand: "", inStock: false, sort: "spareFirst", page: 1 });
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false); // telefonda filtre paneli
  const [view, setViewState] = useState(() => {
    try {
      return localStorage.getItem("sita-b2b-view") === "list" ? "list" : "grid";
    } catch {
      return "grid";
    }
  });
  const setView = (v) => {
    setViewState(v);
    try {
      localStorage.setItem("sita-b2b-view", v);
    } catch {
      // yok say
    }
  };

  function handleErr(err) {
    if (err instanceof AuthError) onAuthError();
    else setError(err.message);
  }

  // Üstteki arama kutusu (Shell) değişince listeyi süz.
  useEffect(() => {
    setParams((p) => (p.q === q ? p : { ...p, q, page: 1 }));
  }, [q]);

  useEffect(() => {
    loadFacets().then(setF).catch(handleErr);
  }, []);

  useEffect(() => {
    setLoading(true);
    let alive = true; // hızlı yazarken eski yanıt yenisinin üstüne yazmasın (inceleme #15)
    const t = setTimeout(() => {
      catalog({ ...params, pageSize: PAGE_SIZE })
        .then((r) => {
          if (!alive) return;
          setResult(r);
          setError(null);
        })
        .catch((err) => alive && handleErr(err))
        .finally(() => alive && setLoading(false));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [params]);

  const pages = useMemo(() => (result ? Math.max(1, Math.ceil(result.total / PAGE_SIZE)) : 1), [result]);
  const set = (k, v) => setParams((p) => ({ ...p, page: 1, [k]: v }));
  const goPage = (n) => {
    setParams((p) => ({ ...p, page: n }));
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const spareCount = f.categories.find((c) => c.name === "Yedek Parçalar")?.count;

  return (
    <>
      <main className="main">
        <div className="welcome">
          <h1>Hoş geldiniz, {dealer.contactName || dealer.companyName}</h1>
        </div>

        <div className="layout">
          <aside className={filtersOpen ? "filters open" : "filters"} aria-label="Filtreler" id="filtreler">
            <fieldset>
              <legend>Kategori</legend>
              <label className="check"><input type="radio" name="cat" checked={!params.category} onChange={() => set("category", "")} />Tümü</label>
              {f.categories.map((c) => (
                <label key={c.name} className={c.name === "Yedek Parçalar" ? "check strong" : "check"}>
                  <input type="radio" name="cat" checked={params.category === c.name} onChange={() => set("category", c.name)} />
                  <span>{c.name}</span>
                  <small>{c.count.toLocaleString("tr-TR")}</small>
                </label>
              ))}
            </fieldset>
            {f.brands.length > 0 && (
              <fieldset>
                <legend>Marka</legend>
                <label className="check"><input type="radio" name="brand" checked={!params.brand} onChange={() => set("brand", "")} />Tümü</label>
                {f.brands.map((b) => (
                  <label key={b.name} className="check">
                    <input type="radio" name="brand" checked={params.brand === b.name} onChange={() => set("brand", b.name)} />
                    {b.name}
                  </label>
                ))}
              </fieldset>
            )}
            <fieldset>
              <legend>Stok</legend>
              <label className="check"><input type="checkbox" checked={params.inStock} onChange={(e) => set("inStock", e.target.checked)} />Yalnız stokta olanlar</label>
            </fieldset>
            <fieldset className="theme-fs">
              <legend>Görünüm</legend>
              <ThemeSwitch />
            </fieldset>
          </aside>

          <section className="results" aria-label="Ürün listesi" aria-busy={loading}>
            <div className="results-bar">
              <button type="button" className="btn-ghost filter-toggle" aria-expanded={filtersOpen} aria-controls="filtreler" onClick={() => setFiltersOpen((v) => !v)}>
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 5h18M6 12h12M10 19h4" /></svg>
                {filtersOpen ? "Filtreleri gizle" : "Filtrele"}{(params.category || params.brand || params.inStock) && !filtersOpen ? " •" : ""}
              </button>
              <span>
                {result ? <><b>{result.total.toLocaleString("tr-TR")}</b> ürün</> : "…"}
                {spareCount != null && !params.category && <> · <b>{spareCount.toLocaleString("tr-TR")}</b> yedek parça</>}
              </span>
              <div className="bar-right">
              <div className="viewtoggle" role="group" aria-label="Görünüm">
                <button type="button" aria-pressed={view === "grid"} aria-label="Izgara görünümü" title="Izgara görünümü" onClick={() => setView("grid")}>
                  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>
                </button>
                <button type="button" aria-pressed={view === "list"} aria-label="Liste görünümü" title="Liste görünümü" onClick={() => setView("list")}>
                  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M8 6h13M8 12h13M8 18h13" /><circle cx="4" cy="6" r="1" /><circle cx="4" cy="12" r="1" /><circle cx="4" cy="18" r="1" /></svg>
                </button>
              </div>
              <label className="sort">
                Sırala
                <select value={params.sort} onChange={(e) => set("sort", e.target.value)}>
                  <option value="spareFirst">Yedek parçalar önce</option>
                  <option value="code">Koda göre</option>
                  <option value="priceAsc">Fiyat (artan)</option>
                  <option value="priceDesc">Fiyat (azalan)</option>
                  <option value="stock">Stok miktarı</option>
                </select>
              </label>
              </div>
            </div>

            {error && <div className="msg msg-error" role="alert">{error}</div>}
            {result && result.items.length === 0 && !error && <p className="empty">Aramanızla eşleşen ürün yok.</p>}

            <div className={view === "list" ? "grid as-list" : "grid"}>
              {result?.items.map((p) => <ProductCard key={p.id} p={p} onAdd={cart.add} />)}
            </div>

            {result && pages > 1 && (
              <nav className="pager" aria-label="Sayfalar">
                <button type="button" disabled={params.page <= 1} onClick={() => goPage(params.page - 1)}>Önceki</button>
                <span>{params.page} / {pages}</span>
                <button type="button" disabled={params.page >= pages} onClick={() => goPage(params.page + 1)}>Sonraki</button>
              </nav>
            )}
          </section>
        </div>
      </main>
    </>
  );
}
