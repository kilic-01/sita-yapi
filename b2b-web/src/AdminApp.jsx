// B2B yönetici paneli (web) — Faz 1: personel girişi + bayi yönetimi.
// Siparişler/ödemeler/cari Faz 3'te eklenecek (docs/b2b/faz3-dev.sql).
import { useEffect, useMemo, useState } from "react";
import { getStaff, clearStaff, staffLogin, StaffAuthError, listDealers, addDealer, updateDealer, resetDealerPassword } from "./adminApi.js";
import { Logo, ThemeSwitch } from "./theme.jsx";
import { initials } from "./util.js";
import AdminOrders from "./AdminOrders.jsx";
import AdminAccounts from "./AdminAccounts.jsx";

function StaffLogin({ onIn }) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onIn(await staffLogin(name.trim(), password));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="adm-login">
      <form className="login-card adm-login-card" onSubmit={submit}>
        <div className="login-head">
          <Logo className="login-logo" />
          <h1>B2B Yönetici Paneli</h1>
          <p>Sita Yapı masaüstü uygulamasındaki kullanıcı adı ve şifrenizle girin</p>
        </div>
        <div className="field">
          <label htmlFor="adm-name">Kullanıcı adı</label>
          <input id="adm-name" className="fld" autoComplete="username" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="adm-pass">Şifre</label>
          <input id="adm-pass" className="fld" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {error && <div className="msg msg-error" role="alert">{error}</div>}
        <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Giriş yapılıyor…" : "Oturum Aç"}</button>
        <a href="./" className="adm-back">← Bayi girişine dön</a>
      </form>
    </div>
  );
}

const EMPTY = { companyName: "", contactName: "", email: "", phone: "", taxOffice: "", taxNumber: "", notes: "", active: true, riskLimit: "", paymentDays: 30 };
const FIELDS = [
  ["companyName", "Firma adı *"],
  ["contactName", "Yetkili kişi"],
  ["email", "E-posta (girişte kullanılabilir)"],
  ["phone", "Telefon"],
  ["taxOffice", "Vergi dairesi"],
  ["taxNumber", "Vergi no"],
];

function DealerForm({ initial, onCancel, onSave }) {
  const [d, setD] = useState({ ...EMPTY, ...initial });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSave(d);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <div className="drawer-back" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <form className="drawer adm-form" onSubmit={submit} role="dialog" aria-modal="true" aria-label={initial?.id ? "Bayiyi düzenle" : "Yeni bayi"}>
        <header className="drawer-head">
          <h2>{initial?.id ? `${initial.code} düzenle` : "Yeni bayi"}</h2>
          <button type="button" className="drawer-x" aria-label="Kapat" onClick={onCancel}>✕</button>
        </header>
        <div className="adm-form-body">
          {FIELDS.map(([k, label]) => (
            <div className="field" key={k}>
              <label htmlFor={`f-${k}`}>{label}</label>
              <input id={`f-${k}`} className="fld" required={k === "companyName"} type={k === "email" ? "email" : "text"} value={d[k] ?? ""} onChange={(e) => setD({ ...d, [k]: e.target.value })} />
            </div>
          ))}
          <div className="adm-terms">
            <div className="field">
              <label htmlFor="f-risk">Risk limiti (₺, KDV dahil)</label>
              <input id="f-risk" className="fld" inputMode="decimal" placeholder="Boş = limit yok" value={d.riskLimit ?? ""} onChange={(e) => setD({ ...d, riskLimit: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="f-days">Ödeme vadesi (gün)</label>
              <input id="f-days" className="fld" inputMode="numeric" value={d.paymentDays ?? 30} onChange={(e) => setD({ ...d, paymentDays: e.target.value.replace(/\D/g, "") })} />
            </div>
          </div>
          <p className="muted adm-small">Açık bakiye + yeni sipariş risk limitini aşarsa bayi sipariş veremez.</p>
          <div className="field">
            <label htmlFor="f-notes">Not (yalnız siz görürsünüz)</label>
            <textarea id="f-notes" className="fld adm-notes" rows={3} value={d.notes ?? ""} onChange={(e) => setD({ ...d, notes: e.target.value })} />
          </div>
          <label className="check"><input type="checkbox" checked={d.active} onChange={(e) => setD({ ...d, active: e.target.checked })} />Hesap aktif (bayi giriş yapabilir)</label>
          {!initial?.id && <p className="muted adm-small">Kaydedince bayi kodu ve geçici şifre otomatik oluşur. Şifre yalnız bir kez gösterilir.</p>}
          {error && <div className="msg msg-error" role="alert">{error}</div>}
        </div>
        <footer className="drawer-foot">
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Kaydediliyor…" : "Kaydet"}</button>
        </footer>
      </form>
    </div>
  );
}

function PasswordNotice({ info, onClose }) {
  const [copied, setCopied] = useState(false);
  // Bayiye BAYİ girişinin adresi gider, yönetim panelininki değil (inceleme #9).
  const { protocol, host, pathname } = window.location;
  const dealerUrl = host.startsWith("yonetim.") ? `${protocol}//b2b.${host.slice("yonetim.".length)}/` : `${protocol}//${host}${pathname.replace(/\/yonetim\/?.*$/, "/")}`;
  const text = `Sita Yapı B2B\nAdres: ${dealerUrl}\nBayi kodu: ${info.code}\nŞifre: ${info.password}`;
  return (
    <div className="drawer-back adm-center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="adm-modal" role="dialog" aria-modal="true" aria-label="Bayi şifresi">
        <h2>{info.title}</h2>
        <p className="muted">Bu şifre yalnız şimdi gösteriliyor, hiçbir yerde saklanmıyor. Bayiye iletin.</p>
        <dl className="adm-cred">
          <dt>Bayi kodu</dt><dd className="mono">{info.code}</dd>
          <dt>Şifre</dt><dd className="mono adm-pass">{info.password}</dd>
        </dl>
        <div className="adm-modal-actions">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => {})}
          >
            {copied ? "Kopyalandı ✓" : "Giriş bilgilerini kopyala"}
          </button>
          <button type="button" className="btn-primary adm-ok" onClick={onClose}>Tamam</button>
        </div>
      </div>
    </div>
  );
}

function Dealers({ staff, onAuthError }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const [editing, setEditing] = useState(null); // {} = yeni
  const [notice, setNotice] = useState(null);
  const isAdmin = staff.role === "admin";

  const fail = (err) => (err instanceof StaffAuthError ? onAuthError() : setError(err.message));
  const load = () => listDealers().then((l) => { setList(l); setError(null); }).catch(fail);
  useEffect(() => {
    load();
  }, []);

  const shown = useMemo(() => {
    const s = q.trim().toLocaleLowerCase("tr");
    return (list || []).filter(
      (d) =>
        (filter === "all" || (filter === "active" ? d.active : !d.active)) &&
        (!s || [d.code, d.companyName, d.contactName, d.email, d.phone, d.taxNumber].some((v) => String(v || "").toLocaleLowerCase("tr").includes(s))),
    );
  }, [list, q, filter]);

  async function save(d) {
    if (editing.id) {
      await updateDealer(editing.id, d);
    } else {
      const r = await addDealer(d);
      setNotice({ title: `${r.dealer.companyName} açıldı`, code: r.dealer.code, password: r.password });
    }
    setEditing(null);
    load();
  }
  async function toggle(d) {
    try {
      await updateDealer(d.id, { active: !d.active });
      load();
    } catch (err) {
      fail(err);
    }
  }
  async function reset(d) {
    if (!window.confirm(`${d.code} ${d.companyName} için yeni şifre oluşturulsun mu? Eski şifre çalışmaz olur.`)) return;
    try {
      const r = await resetDealerPassword(d.id);
      setNotice({ title: `${d.companyName} için yeni şifre`, code: d.code, password: r.password });
    } catch (err) {
      fail(err);
    }
  }

  const active = (list || []).filter((d) => d.active).length;
  const fmt = (t) => (t ? new Date(t).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

  return (
    <main className="main">
      <div className="welcome adm-title">
        <div>
          <h1>Bayiler</h1>
          <p>Bayi hesaplarını açın, düzenleyin, şifre sıfırlayın veya pasife alın.</p>
        </div>
        {isAdmin && <button type="button" className="btn-primary adm-new" onClick={() => setEditing({})}>+ Yeni bayi</button>}
      </div>
      {!isAdmin && <div className="msg msg-info adm-gap">Bayi ekleme ve düzenleme yalnız yönetici hesaplarında. Listeyi görebilirsiniz.</div>}

      <div className="stats">
        <div className="panel stat"><span className="muted">Toplam bayi</span><b>{list ? list.length : "…"}</b></div>
        <div className="panel stat"><span className="muted">Aktif</span><b>{list ? active : "…"}</b></div>
        <div className="panel stat"><span className="muted">Pasif</span><b>{list ? list.length - active : "…"}</b></div>
        <div className="panel stat"><span className="muted">Son 7 günde giriş yapan</span><b>{list ? list.filter((d) => d.lastLoginAt && Date.now() - new Date(d.lastLoginAt) < 7 * 864e5).length : "…"}</b></div>
      </div>

      <section className="panel">
        <div className="panel-head">
          <input className="fld adm-search" type="search" placeholder="Kod, firma, yetkili, e-posta, telefon, vergi no" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Bayi ara" />
          <select className="fld adm-filter" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Durum">
            <option value="all">Tümü</option>
            <option value="active">Aktif</option>
            <option value="passive">Pasif</option>
          </select>
        </div>
        {error && <div className="msg msg-error adm-gap" role="alert">{error}</div>}
        <div className="tablewrap">
          <table className="tbl">
            <thead><tr><th>Kod</th><th>Firma</th><th>Yetkili</th><th>İletişim</th><th>Limit / vade</th><th>Son giriş</th><th>Durum</th><th className="r">İşlemler</th></tr></thead>
            <tbody>
              {shown.map((d) => (
                <tr key={d.id}>
                  <td className="mono strong">{d.code}</td>
                  <td><b className="adm-co">{d.companyName}</b>{d.taxNumber && <small className="muted adm-sub">VN {d.taxNumber}{d.taxOffice ? ` · ${d.taxOffice}` : ""}</small>}</td>
                  <td>{d.contactName || "—"}</td>
                  <td><span className="adm-sub">{d.email || "—"}</span><small className="muted adm-sub">{d.phone || ""}</small></td>
                  <td><span className="adm-sub">{d.riskLimit != null ? `${Number(d.riskLimit).toLocaleString("tr-TR")} ₺` : "Limitsiz"}</span><small className="muted adm-sub">{d.paymentDays ?? 30} gün vade</small></td>
                  <td className="muted">{fmt(d.lastLoginAt)}</td>
                  <td><span className={d.active ? "stock stock-on" : "stock"}>{d.active ? "Aktif" : "Pasif"}</span></td>
                  <td className="r adm-actions">
                    {isAdmin ? (
                      <>
                        <button type="button" className="linkbtn" onClick={() => setEditing(d)}>Düzenle</button>
                        <button type="button" className="linkbtn" onClick={() => reset(d)}>Şifre sıfırla</button>
                        <button type="button" className={d.active ? "linkbtn danger" : "linkbtn"} onClick={() => toggle(d)}>{d.active ? "Pasife al" : "Aktif et"}</button>
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {list && shown.length === 0 && <p className="empty adm-gap">{list.length ? "Aramayla eşleşen bayi yok." : "Henüz bayi yok."}</p>}
      </section>

      {editing && <DealerForm initial={editing.id ? editing : null} onCancel={() => setEditing(null)} onSave={save} />}
      {notice && <PasswordNotice info={notice} onClose={() => setNotice(null)} />}
    </main>
  );
}

const ADMIN_TABS = [
  ["siparisler", "Siparişler"],
  ["cari", "Ödemeler ve cari"],
  ["bayiler", "Bayiler"],
];

export default function AdminApp() {
  const [staff, setStaff] = useState(getStaff);
  // Panel her açılışta Siparişler sekmesiyle başlar (kullanıcı isteği).
  const [tab, setTab] = useState("siparisler");
  const logout = () => {
    clearStaff();
    setStaff(null);
  };
  if (!staff) return <StaffLogin onIn={setStaff} />;
  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-row">
          <a href="#/yonetim" aria-label="Yönetici paneli"><Logo className="topbar-logo" /></a>
          <span className="adm-badge">Yönetici Paneli</span>
          <span className="adm-spacer" />
          <ThemeSwitch />
          <div className="who">
            <span className="avatar" aria-hidden="true">{initials(staff.name)}</span>
            <span className="who-text"><b>{staff.name}</b><small>{staff.role === "admin" ? "Yönetici" : "Personel"}</small></span>
            <button type="button" className="btn-ghost" onClick={logout}>Çıkış</button>
          </div>
        </div>
        <nav className="tabs" aria-label="Yönetici menü">
          {ADMIN_TABS.map(([k, label]) => (
            <button key={k} type="button" className={tab === k ? "tab tabbtn on" : "tab tabbtn"} aria-current={tab === k ? "page" : undefined} onClick={() => setTab(k)}>{label}</button>
          ))}
        </nav>
      </header>
      {tab === "siparisler" ? <AdminOrders onAuthError={logout} /> : tab === "cari" ? <AdminAccounts onAuthError={logout} /> : <Dealers staff={staff} onAuthError={logout} />}
      <footer className="foot">© 1995 – 2026 Sita Büro ve İnşaat Malzemeleri Ltd. Şti.</footer>
    </div>
  );
}
