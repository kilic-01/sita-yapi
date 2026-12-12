// B2B sekmesi (Faz 1) — bayi hesapları ve bayinin gördüğü katalog.
// Bayiler b2b.sitayapi.com'dan girer; burası Sita Yapı tarafı. Hesap açma,
// düzenleme ve şifre sıfırlama yalnız yönetici hesaplarında (electron/b2b.js).
import { useEffect, useMemo, useState } from "react";
import { Plus, KeyRound, Pencil, Copy, Search, Store } from "lucide-react";
import Modal from "./Modal.jsx";

const EMPTY_DEALER = { companyName: "", contactName: "", email: "", phone: "", taxOffice: "", taxNumber: "", notes: "" };

function money(n) {
  return n == null ? "—" : `₺${Number(n).toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function friendlyError(err) {
  const msg = err?.message || String(err);
  // Tablolar DEV'e henüz uygulanmadıysa (docs/b2b/faz0-dev.sql + faz1-dev.sql)
  if (/b2bDealers|brands|isSparePart|brandId|schema cache|does not exist/i.test(msg)) {
    return "B2B veritabanı tabloları henüz kurulmadı (docs/b2b/faz0-dev.sql ve faz1-dev.sql uygulanınca açılır).";
  }
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

function PasswordNotice({ title, code, password, onClose }) {
  return (
    <Modal onClose={onClose} maxWidth={460}>
      <h3 style={{ marginTop: 0 }}>{title}</h3>
      <p>Bu şifre <strong>yalnız şimdi</strong> gösteriliyor, hiçbir yerde saklanmaz. Bayiye güvenli bir yoldan iletin.</p>
      <div className="form-row">
        <label>
          Bayi kodu
          <input readOnly value={code} />
        </label>
        <label>
          Şifre
          <input readOnly value={password} style={{ fontFamily: "ui-monospace, Menlo, monospace" }} />
        </label>
      </div>
      <p style={{ opacity: 0.75, fontSize: "0.9rem" }}>Giriş adresi: b2b.sitayapi.com</p>
      <div style={{ display: "flex", gap: "0.6rem" }}>
        <button
          type="button"
          className="secondary"
          onClick={() => navigator.clipboard.writeText(`Bayi kodu: ${code}\nŞifre: ${password}\nAdres: https://b2b.sitayapi.com`)}
          style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}
        >
          <Copy size={16} strokeWidth={1.75} /> Kopyala
        </button>
        <button type="button" className="primary" onClick={onClose}>
          Tamam
        </button>
      </div>
    </Modal>
  );
}

function DealerForm({ initial, onCancel, onSubmit, busy }) {
  const [form, setForm] = useState({ ...EMPTY_DEALER, ...initial });
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Modal onClose={onCancel} maxWidth={620}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(form);
        }}
      >
        <h3 style={{ marginTop: 0 }}>{initial?.id ? `Bayi: ${initial.code}` : "Yeni Bayi"}</h3>
        <div className="form-row">
          <label>
            Firma adı *
            <input required value={form.companyName || ""} onChange={set("companyName")} />
          </label>
          <label>
            Yetkili kişi
            <input value={form.contactName || ""} onChange={set("contactName")} />
          </label>
        </div>
        <div className="form-row">
          <label>
            E-posta (girişte kullanılabilir)
            <input type="email" value={form.email || ""} onChange={set("email")} />
          </label>
          <label>
            Telefon
            <input value={form.phone || ""} onChange={set("phone")} />
          </label>
        </div>
        <div className="form-row">
          <label>
            Vergi dairesi
            <input value={form.taxOffice || ""} onChange={set("taxOffice")} />
          </label>
          <label>
            Vergi no
            <input value={form.taxNumber || ""} onChange={set("taxNumber")} />
          </label>
        </div>
        <label>
          Not (yalnız Sita Yapı görür)
          <textarea rows={2} value={form.notes || ""} onChange={set("notes")} />
        </label>
        <div style={{ display: "flex", gap: "0.6rem", marginTop: "0.8rem" }}>
          <button type="button" className="secondary" onClick={onCancel}>
            Vazgeç
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {initial?.id ? "Kaydet" : "Bayiyi Aç ve Şifre Oluştur"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DealersSection({ currentUser, showToast }) {
  const isAdmin = currentUser?.role === "admin";
  const [dealers, setDealers] = useState(null);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(null); // {} yeni, dealer düzenle
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState(null); // {title, code, password}

  async function load() {
    try {
      setDealers(await window.api.b2bListDealers());
      setError(null);
    } catch (err) {
      setError(friendlyError(err));
    }
  }
  useEffect(() => {
    load();
  }, []);

  async function save(form) {
    setBusy(true);
    try {
      if (editing?.id) {
        const { id, code, createdAt, createdBy, updatedAt, updatedBy, lastLoginAt, ...patch } = form;
        await window.api.b2bUpdateDealer(editing.id, patch, currentUser.id);
        showToast("success", "Bayi bilgileri kaydedildi.");
      } else {
        const { dealer, password } = await window.api.b2bAddDealer(form, currentUser.id);
        setSecret({ title: `Bayi hesabı açıldı: ${dealer.companyName}`, code: dealer.code, password });
      }
      setEditing(null);
      load();
    } catch (err) {
      showToast("error", friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(d) {
    const next = !d.active;
    if (!next && !window.confirm(`${d.companyName} pasife alınsın mı? Bayi en geç 1 dakika içinde B2B'ye giremez olur.`)) return;
    try {
      await window.api.b2bUpdateDealer(d.id, { active: next }, currentUser.id);
      load();
    } catch (err) {
      showToast("error", friendlyError(err));
    }
  }

  async function resetPassword(d) {
    if (!window.confirm(`${d.companyName} için yeni şifre oluşturulsun mu? Eski şifre hemen geçersiz olur.`)) return;
    try {
      const { password } = await window.api.b2bResetDealerPassword(d.id, currentUser.id);
      setSecret({ title: `Yeni şifre: ${d.companyName}`, code: d.code, password });
    } catch (err) {
      showToast("error", friendlyError(err));
    }
  }

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem" }}>
        <p style={{ margin: 0, opacity: 0.8 }}>Bayiler b2b.sitayapi.com adresinden bayi kodu ya da e-posta ve şifreyle girer.</p>
        {isAdmin && (
          <button type="button" className="primary" onClick={() => setEditing({})} style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
            <Plus size={16} strokeWidth={1.75} /> Yeni Bayi
          </button>
        )}
      </div>
      {error && <div className="error" style={{ marginTop: "0.8rem" }}>{error}</div>}
      {dealers && dealers.length === 0 && <p style={{ marginTop: "1rem" }}>Henüz bayi hesabı yok.</p>}
      {dealers && dealers.length > 0 && (
        <div style={{ overflowX: "auto", marginTop: "1rem" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ textAlign: "left", opacity: 0.75, fontSize: "0.9rem" }}>
                <th>Kod</th><th>Firma</th><th>Yetkili</th><th>E-posta / Telefon</th><th>Durum</th><th>Son giriş</th><th />
              </tr>
            </thead>
            <tbody>
              {dealers.map((d) => (
                <tr key={d.id} style={{ borderTop: "1px solid var(--border, #e3e8eb)", opacity: d.active ? 1 : 0.55 }}>
                  <td style={{ padding: "0.55rem 0.4rem", fontFamily: "ui-monospace, Menlo, monospace" }}>{d.code}</td>
                  <td>{d.companyName}</td>
                  <td>{d.contactName || "—"}</td>
                  <td style={{ fontSize: "0.9rem" }}>{[d.email, d.phone].filter(Boolean).join(" · ") || "—"}</td>
                  <td>{d.active ? "Aktif" : "Pasif"}</td>
                  <td style={{ fontSize: "0.9rem" }}>{d.lastLoginAt ? new Date(d.lastLoginAt).toLocaleString("tr-TR") : "Hiç girmedi"}</td>
                  <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                    {isAdmin && (
                      <>
                        <button type="button" className="icon-btn" title="Düzenle" aria-label="Düzenle" onClick={() => setEditing(d)}>
                          <Pencil size={16} strokeWidth={1.75} />
                        </button>
                        <button type="button" className="icon-btn" title="Şifre sıfırla" aria-label="Şifre sıfırla" onClick={() => resetPassword(d)}>
                          <KeyRound size={16} strokeWidth={1.75} />
                        </button>
                        <button type="button" className="secondary" style={{ marginLeft: "0.4rem" }} onClick={() => toggleActive(d)}>
                          {d.active ? "Pasife al" : "Aktif et"}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <DealerForm initial={editing} busy={busy} onCancel={() => setEditing(null)} onSubmit={save} />}
      {secret && <PasswordNotice {...secret} onClose={() => setSecret(null)} />}
    </div>
  );
}

function CatalogSection() {
  const [facets, setFacets] = useState({ categories: [], brands: [] });
  const [params, setParams] = useState({ q: "", category: "", brand: "", inStock: false, sort: "spareFirst", page: 1 });
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    window.api.b2bFacets().then(setFacets).catch((err) => setError(friendlyError(err)));
  }, []);
  useEffect(() => {
    const t = setTimeout(() => {
      window.api
        .b2bCatalog({ ...params, pageSize: 30 })
        .then((r) => {
          setResult(r);
          setError(null);
        })
        .catch((err) => setError(friendlyError(err)));
    }, 250);
    return () => clearTimeout(t);
  }, [params]);

  const set = (k) => (e) => setParams((p) => ({ ...p, page: 1, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const pages = useMemo(() => (result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1), [result]);

  return (
    <div>
      <p style={{ marginTop: 0, opacity: 0.8 }}>
        Bayinin gördüğü katalog. Bayi yalnız <strong>toplam stoğu</strong> görür; depo dağılımı Stok sekmesinde, yalnız Sita Yapı'da.
      </p>
      <div className="form-row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
        <label style={{ flex: 2, minWidth: 220 }}>
          Ara (kod, ad, barkod)
          <div style={{ position: "relative" }}>
            <Search size={16} strokeWidth={1.75} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", opacity: 0.5 }} />
            <input value={params.q} onChange={set("q")} style={{ paddingLeft: "2rem", width: "100%" }} />
          </div>
        </label>
        <label>
          Kategori
          <select value={params.category} onChange={set("category")}>
            <option value="">Tümü</option>
            {facets.categories.map((c) => (
              <option key={c.name} value={c.name}>{c.name} ({c.count.toLocaleString("tr-TR")})</option>
            ))}
          </select>
        </label>
        <label>
          Marka
          <select value={params.brand} onChange={set("brand")}>
            <option value="">Tümü</option>
            {facets.brands.map((b) => (
              <option key={b.name} value={b.name}>{b.name}</option>
            ))}
          </select>
        </label>
        <label>
          Sırala
          <select value={params.sort} onChange={set("sort")}>
            <option value="spareFirst">Yedek parçalar önce</option>
            <option value="code">Koda göre</option>
            <option value="priceAsc">Fiyat (artan)</option>
            <option value="priceDesc">Fiyat (azalan)</option>
            <option value="stock">Stok miktarı</option>
          </select>
        </label>
        <label style={{ flexDirection: "row", alignItems: "center", gap: "0.4rem", display: "flex" }}>
          <input type="checkbox" checked={params.inStock} onChange={set("inStock")} /> Yalnız stokta olanlar
        </label>
      </div>
      {error && <div className="error" style={{ marginTop: "0.8rem" }}>{error}</div>}
      {result && (
        <>
          <p style={{ opacity: 0.75 }}>{result.total.toLocaleString("tr-TR")} ürün</p>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ textAlign: "left", opacity: 0.75, fontSize: "0.9rem" }}>
                  <th /><th>Kod</th><th>Ürün</th><th>Marka</th><th style={{ textAlign: "right" }}>KDV hariç</th><th style={{ textAlign: "right" }}>KDV dahil</th><th style={{ textAlign: "right" }}>Toplam stok</th>
                </tr>
              </thead>
              <tbody>
                {result.items.map((p) => (
                  <tr key={p.id} style={{ borderTop: "1px solid var(--border, #e3e8eb)" }}>
                    <td style={{ padding: "0.35rem" }}>
                      {p.imageUrl ? <img src={p.imageUrl} alt="" style={{ width: 36, height: 36, objectFit: "contain" }} /> : <span style={{ opacity: 0.4, fontSize: "0.8rem" }}>görsel yok</span>}
                    </td>
                    <td style={{ fontFamily: "ui-monospace, Menlo, monospace", fontSize: "0.9rem" }}>{p.code}</td>
                    <td>
                      {p.name}
                      {p.isSparePart && <small style={{ marginLeft: "0.4rem", color: "var(--accent)" }}>Yedek parça</small>}
                    </td>
                    <td>{p.brand?.name || "—"}</td>
                    <td style={{ textAlign: "right" }}>{p.hasPrice ? money(p.priceExVat) : "Fiyat için iletişim"}</td>
                    <td style={{ textAlign: "right" }}>{money(p.priceIncVat)}</td>
                    <td style={{ textAlign: "right" }}>{p.totalQuantity.toLocaleString("tr-TR")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginTop: "0.8rem" }}>
            <button type="button" className="secondary" disabled={params.page <= 1} onClick={() => setParams((p) => ({ ...p, page: p.page - 1 }))}>Önceki</button>
            <span>{params.page} / {pages}</span>
            <button type="button" className="secondary" disabled={params.page >= pages} onClick={() => setParams((p) => ({ ...p, page: p.page + 1 }))}>Sonraki</button>
          </div>
        </>
      )}
    </div>
  );
}

export default function B2BPage({ currentUser, showToast }) {
  const [view, setView] = useState("dealers");
  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
        <Store size={20} strokeWidth={1.75} />
        <h3 style={{ margin: 0 }}>B2B</h3>
      </div>
      <div style={{ display: "flex", gap: "0.5rem", margin: "1rem 0" }}>
        <button type="button" className={view === "dealers" ? "primary" : "secondary"} onClick={() => setView("dealers")}>Bayiler</button>
        <button type="button" className={view === "catalog" ? "primary" : "secondary"} onClick={() => setView("catalog")}>Bayinin gördüğü katalog</button>
      </div>
      {view === "dealers" ? <DealersSection currentUser={currentUser} showToast={showToast} /> : <CatalogSection />}
    </div>
  );
}
