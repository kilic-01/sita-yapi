import { useEffect, useRef, useState } from "react";
import { lookupCodes, AuthError } from "./api.js";
import { parsePasted, normCode } from "./quickOrder.js";
import { tl } from "./util.js";

let nextKey = 1;
const blankRow = () => ({ key: nextKey++, code: "", qty: 1 });

export default function QuickOrderPage({ cart, onAuthError, openCart }) {
  const [rows, setRows] = useState(() => [blankRow(), blankRow(), blankRow()]);
  const [info, setInfo] = useState({ found: {}, missing: {} });
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  const inputs = useRef({});

  // Kodlar değişince (yazmayı bırakınca) sunucudan kontrol et.
  const codes = [...new Set(rows.map((r) => normCode(r.code)).filter(Boolean))];
  const codesKey = codes.join("|");
  useEffect(() => {
    const unknown = codes.filter((c) => !info.found[c] && !info.missing[c]);
    if (!unknown.length) return;
    const t = setTimeout(() => {
      setBusy(true);
      lookupCodes(unknown)
        .then((r) => {
          const gone = {};
          for (const c of unknown) if (!r.found?.[c] && !r.missing?.[c]) gone[c] = [];
          setInfo((prev) => ({ found: { ...prev.found, ...r.found }, missing: { ...prev.missing, ...r.missing, ...gone } }));
          setError(null);
        })
        .catch((err) => (err instanceof AuthError ? onAuthError() : setError(err.message)))
        .finally(() => setBusy(false));
    }, 450);
    return () => clearTimeout(t);
  }, [codesKey]);

  const update = (key, patch) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const removeRow = (key) => setRows((list) => (list.length > 1 ? list.filter((r) => r.key !== key) : [blankRow()]));
  const addRow = (focus) => {
    const row = blankRow();
    setRows((list) => [...list, row]);
    if (focus) setTimeout(() => inputs.current[row.key]?.focus(), 0);
  };

  function statusOf(r) {
    const c = normCode(r.code);
    if (!c) return { kind: "empty" };
    const p = info.found[c];
    if (p) {
      if (!p.inStock) return { kind: "nostock", p };
      if (r.qty > p.totalQuantity) return { kind: "low", p };
      return { kind: "ok", p };
    }
    if (info.missing[c]) return { kind: "missing", suggestions: info.missing[c] };
    return { kind: "checking" };
  }

  const statuses = rows.map((r) => [r, statusOf(r)]);
  const addable = statuses.filter(([, s]) => s.kind === "ok" || s.kind === "low");
  const problems = statuses.filter(([, s]) => s.kind === "missing" || s.kind === "nostock").length;

  function addAll() {
    let n = 0;
    for (const [r, s] of addable) {
      cart.add(s.p, Math.min(r.qty, s.p.totalQuantity)); // stoktan fazlası eklenmez
      n += 1;
    }
    setRows((list) => {
      const left = list.filter((r) => !addable.some(([a]) => a.key === r.key));
      return left.length ? left : [blankRow(), blankRow(), blankRow()];
    });
    setDone(n);
  }

  function importPaste() {
    const parsed = parsePasted(paste);
    if (!parsed.length) return;
    setRows((list) => [...list.filter((r) => r.code.trim()), ...parsed.map((x) => ({ key: nextKey++, ...x }))]);
    setPaste("");
  }

  return (
    <main className="main">
      <div className="welcome">
        <h1>Hızlı Sipariş</h1>
        <p>Parça kodlarını biliyorsanız tek tek aramadan, kod ve adet yazarak sepete ekleyin.</p>
      </div>

      <div className="qo">
        <section className="panel qo-main" aria-label="Kod ile ekle">
          <div className="panel-head">
            <h2>Kod ile ekle</h2>
            <span className="muted">{busy ? "Kontrol ediliyor…" : `${codes.length} kod${problems ? ` · ${problems} sorunlu` : ""}`}</span>
          </div>
          {error && <div className="msg msg-error" role="alert">{error}</div>}
          {done != null && (
            <div className="msg msg-info qo-done">
              {done} ürün sepete eklendi. <button type="button" className="linkbtn" onClick={openCart}>Sepeti aç</button>
            </div>
          )}
          <div className="tablewrap">
            <table className="tbl">
              <thead>
                <tr><th>Parça kodu</th><th>Ürün</th><th>Stok</th><th className="r">Birim (KDV hariç)</th><th>Adet</th><th className="r">Tutar (KDV dahil)</th><th><span className="sr">Sil</span></th></tr>
              </thead>
              <tbody>
                {statuses.map(([r, s]) => (
                  <tr key={r.key} className={s.kind === "missing" || s.kind === "nostock" ? "row-bad" : undefined}>
                    <td>
                      <input
                        ref={(el) => (inputs.current[r.key] = el)}
                        className="fld mono qo-code"
                        aria-label="Parça kodu"
                        placeholder="Kod yazın"
                        value={r.code}
                        onChange={(e) => update(r.key, { code: e.target.value })}
                        onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addRow(true))}
                      />
                    </td>
                    <td className="qo-name">
                      {s.p && <span>{s.p.name}</span>}
                      {s.kind === "checking" && <span className="muted">Kontrol ediliyor…</span>}
                      {s.kind === "missing" && (
                        <span>
                          <span className="stock stock-off">Kod bulunamadı</span>
                          {s.suggestions.length > 0 && (
                            <span className="qo-sugg">
                              Benzer:{" "}
                              {s.suggestions.map((x) => (
                                <button key={x.code} type="button" className="linkbtn mono" title={x.name} onClick={() => update(r.key, { code: x.code })}>{x.code}</button>
                              ))}
                            </span>
                          )}
                        </span>
                      )}
                    </td>
                    <td>
                      {s.kind === "ok" && <span className="stock stock-on">Stok: {s.p.totalQuantity}</span>}
                      {s.kind === "low" && <span className="stock stock-low">Stok: {s.p.totalQuantity} · {s.p.totalQuantity} eklenir</span>}
                      {s.kind === "nostock" && <span className="stock stock-off">STOKTA YOK</span>}
                    </td>
                    <td className="r">{s.p?.hasPrice ? tl(s.p.priceExVat) : s.p ? "—" : ""}</td>
                    <td>
                      <input className="fld qo-qty" aria-label="Adet" inputMode="numeric" value={r.qty} onChange={(e) => update(r.key, { qty: Math.max(1, Math.min(9999, Number(e.target.value.replace(/\D/g, "")) || 1)) })} />
                    </td>
                    <td className="r strong">{s.p?.hasPrice && s.p.inStock ? tl(s.p.priceIncVat * Math.min(r.qty, s.p.totalQuantity)) : ""}</td>
                    <td className="r"><button type="button" className="linkbtn danger" onClick={() => removeRow(r.key)}>Sil</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="panel-foot">
            <button type="button" className="btn-ghost" onClick={() => addRow(true)}>+ Satır ekle</button>
            <span className="muted qo-hint">Bulunamayan ve stokta olmayan satırlar sepete eklenmez.</span>
            <button type="button" className="btn-primary qo-add" disabled={!addable.length} onClick={addAll}>
              {addable.length ? `${addable.length} ürünü sepete ekle` : "Sepete ekle"}
            </button>
          </div>
        </section>

        <aside className="qo-side">
          <section className="panel panel-pad">
            <h2>Excel'den yapıştır</h2>
            <p className="muted">Excel'de iki sütunu (kod, adet) seçip kopyalayın, buraya yapıştırın.</p>
            <textarea className="fld mono qo-paste" rows={6} placeholder={"A20644YP\t10\nA2324002YP\t4"} value={paste} onChange={(e) => setPaste(e.target.value)} aria-label="Excel'den yapıştırılan kodlar" />
            <button type="button" className="btn-ghost" disabled={!paste.trim()} onClick={importPaste}>Satırlara aktar</button>
          </section>
          <section className="panel panel-pad">
            <h2>Önceki siparişi tekrarla</h2>
            <p className="muted">Siparişlerim sayfasında bir siparişi açıp "Tekrar sipariş ver" ile kalemlerini güncel fiyatla sepete ekleyebilirsiniz.</p>
          </section>
        </aside>
      </div>
    </main>
  );
}
