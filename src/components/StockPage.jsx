import { useEffect, useMemo, useRef, useState } from "react";
import { PencilIcon, TrashIcon } from "./icons.jsx";
import { Search, Plus, QrCode, ArrowLeftRight, Info, Airplay, History } from "lucide-react";
import { EmptyStateIllustration } from "./illustrations.jsx";
import Modal from "./Modal.jsx";

const NO_CATEGORY = "(kategorisiz)";

const SEARCH_RESULT_LIMIT = 100;
// "Az stoklu" varsayılan eşiği (2) o kadar düşük ki PROD'daki ~10.400
// stok kaleminin neredeyse tamamı bu listeye giriyor — filtre uygulanmadan
// açılan Stok sayfası bu yüzden binlerce satırı (her biri resim/miktar
// kutusu/düzenle-sil butonlarıyla) tek seferde DOM'a basıyor ve sayfa açılışı
// saniyelerce sürüyordu. Arama sonuçlarındaki SEARCH_RESULT_LIMIT ile aynı
// mantık burada da uygulanıyor — en kritik (stoğu en çok eksi olan) ürünler
// öne sıralanıp sadece ilk N'i gösteriliyor.
const LOW_STOCK_DISPLAY_LIMIT = 100;
// Arama kutusuna her tuş vuruşunda ~10.400 satırlık listeyi 3 alanda
// (kod/isim/barkod) baştan taramak (bkz. filteredResults) özellikle harfle
// başlayan sorgularda (Türkçe ürün adlarında çok daha fazla eşleşme/karşılaştırma
// içerdiğinden rakamla başlayanlara göre daha pahalı) fark edilir bir
// kasılmaya yol açıyordu. Filtreleme, kullanıcı yazmayı bıraktıktan kısa bir
// süre sonra çalışacak şekilde geciktiriliyor (debounce) — arama kutusunun
// kendisi (searchInput) her tuşta anında güncellenir, sadece asıl filtreleme
// gecikir.
const SEARCH_DEBOUNCE_MS = 200;

// Bir "datalist" ile serbest metin alanı, seçimden sonra bazen değiştirmeye
// izin vermiyormuş gibi davranabiliyordu — bunun yerine her zaman güvenilir
// şekilde değiştirilebilen normal bir açılır menü + "yeni kategori" modu.
function CategoryPicker({ value, onChange, categories, style }) {
  const [customMode, setCustomMode] = useState(Boolean(value) && !categories.includes(value));

  if (customMode || categories.length === 0) {
    return (
      <div style={{ display: "flex", gap: "0.3rem" }}>
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Kategori adı"
          style={style}
        />
        {categories.length > 0 && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setCustomMode(false);
              onChange("");
            }}
          >
            Listeden Seç
          </button>
        )}
      </div>
    );
  }

  return (
    <select
      value={value}
      onChange={(e) => {
        if (e.target.value === "__new__") {
          setCustomMode(true);
          onChange("");
        } else {
          onChange(e.target.value);
        }
      }}
      style={style}
    >
      <option value="">Seçin...</option>
      {categories.map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
      <option value="__new__">+ Yeni kategori...</option>
    </select>
  );
}

// Bir ürün birden fazla depoda farklı miktarlarda durabiliyor — bu satır
// listesi editörü hem "Yeni Ürün Ekle" formunda (ilk girişte doğrudan birden
// fazla depoya dağıtılabilsin diye) hem de "Düzenle" penceresinde aynı
// şekilde kullanılıyor, kopya JSX'ten kaçınmak için tek bir bileşende.
function DepotRowsEditor({ rows, ops, depots, unit, loading }) {
  if (loading) {
    return <p style={{ fontSize: "0.85rem", opacity: 0.7 }}>Yükleniyor…</p>;
  }
  return (
    <>
      {rows.map((row, i) => (
        <div key={row.depotId || i} className="form-row" style={{ marginBottom: "0.4rem", alignItems: "center" }}>
          <select
            value={row.depotId || ""}
            onChange={(e) => ops.update(i, { depotId: e.target.value })}
            style={{ flex: 1 }}
          >
            <option value="">Seçin…</option>
            {depots.map((d) => (
              <option key={d.id} value={d.id} disabled={rows.some((r, j) => j !== i && r.depotId === d.id)}>
                {d.name}
              </option>
            ))}
          </select>
          <input
            type="number"
            min="0"
            value={row.quantity}
            onChange={(e) => ops.update(i, { quantity: e.target.value })}
            style={{ width: 90 }}
          />
          <button type="button" className="icon-btn delete" title="Kaldır" aria-label="Kaldır" onClick={() => ops.remove(i)}>
            <TrashIcon />
          </button>
        </div>
      ))}
      {rows.length < depots.length && (
        <button type="button" className="secondary" onClick={ops.add} style={{ fontSize: "0.82rem" }}>
          + Depo Ekle
        </button>
      )}
      {depots.length === 0 && <p style={{ fontSize: "0.82rem", opacity: 0.7 }}>Henüz depo tanımlanmamış.</p>}
      <p style={{ marginTop: "0.4rem", fontSize: "0.85rem" }}>
        Toplam: <strong>{rows.reduce((sum, r) => sum + (Number(r.quantity) || 0), 0)} {unit || "adet"}</strong>
      </p>
    </>
  );
}

// editDepotRows/newDepotRows gibi bir satır listesini ekleme/güncelleme/
// kaldırma mantığı aynı — hangi state'i değiştireceğini parametre olarak alan
// küçük bir fabrika, iki yerde (ekle formu + düzenle penceresi) tekrarlanmasın.
function makeDepotRowOps(setRows, depots) {
  return {
    add: () =>
      setRows((rows) => {
        const unused = depots.find((d) => !rows.some((r) => r.depotId === d.id));
        return unused ? [...rows, { depotId: unused.id, quantity: 0 }] : rows;
      }),
    update: (index, patch) => setRows((rows) => rows.map((r, i) => (i === index ? { ...r, ...patch } : r))),
    remove: (index) => setRows((rows) => rows.filter((_, i) => i !== index)),
  };
}

export default function StockPage({ stockItems, onSaved, depots = [], initialSearch = "", currentUser, showToast }) {
  const [search, setSearch] = useState(initialSearch);
  const [debouncedSearch, setDebouncedSearch] = useState(initialSearch);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);
  const [categoryFilter, setCategoryFilter] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const editOriginalRef = useRef(null); // düzenleme açıldığındaki hâl (yalnız değişenleri göndermek için)
  const [addError, setAddError] = useState("");
  const [sortOrder, setSortOrder] = useState("desc"); // varsayılan: stoğu en çok olan başta
  // Ürün kartı popup'ı (2026-12-13): ürün adına basınca açılır. Kart, listedeki
  // GÜNCEL kayıttan okunur — düzenleme/transfer sonrası hemen güncellenir.
  const [cardId, setCardId] = useState(null);
  const [cardDepots, setCardDepots] = useState(null);
  const [newItem, setNewItem] = useState({
    code: "",
    name: "",
    unit: "adet",
    category: "",
    price: "",
    imageUrl: "",
    barcode: "",
  });
  // Var olan ürün yeniden açılmasın / barkod iki ürüne verilmesin (2026-12-12).
  const addDuplicate = useMemo(() => {
    const c = newItem.code.trim().toLowerCase();
    const b = newItem.barcode.trim();
    const sameCode = c && stockItems.find((s) => (s.code || "").trim().toLowerCase() === c);
    if (sameCode) return `Bu ürün zaten kayıtlı: ${sameCode.code} — ${sameCode.name || ""}. Yeni ürün açmak yerine listeden bu ürünü düzenleyin.`;
    const sameBarcode = b && stockItems.find((s) => (s.barcode || "") === b);
    if (sameBarcode) return `Bu barkod başka bir üründe kayıtlı: ${sameBarcode.code} — ${sameBarcode.name || ""}.`;
    return "";
  }, [newItem.code, newItem.barcode, stockItems]);
  // Yeni ürün de ilk eklenişte birden fazla depoya dağıtılabilsin diye
  // (ör. hem dükkan hem şantiye), tek bir "depotId"/"quantity" alanı
  // yerine Düzenle penceresiyle aynı satır listesi editörü kullanılıyor.
  const [newDepotRows, setNewDepotRows] = useState([]);
  const [showAddForm, setShowAddForm] = useState(false);
  // Bir ürün birden fazla depoda farklı miktarlarda durabiliyor (bkz.
  // electron/db.js stockItemDepots) — Düzenle penceresi açılınca o ürünün
  // GÜNCEL depo dağılımı sunucudan çekilip burada tutulur. "originalDepotRows"
  // kaydederken hangi satırların silinmiş/değişmiş olduğunu anlamak için.
  const [editDepotRows, setEditDepotRows] = useState([]);
  const [originalDepotRows, setOriginalDepotRows] = useState([]);
  const [loadingDepotRows, setLoadingDepotRows] = useState(false);
  const [zoomImage, setZoomImage] = useState(null); // { url, label }
  const [broadcastingId, setBroadcastingId] = useState(null);

  // Ofisteki TV'ye (Mi Stick) bu ürünü gönderir — satıcının ekranı değil,
  // sadece ürün kartı yansır; bkz. electron/db.js TV Yayını.
  async function broadcastToTv(item) {
    setBroadcastingId(item.id);
    try {
      const result = await window.api.broadcastToTv(item, currentUser?.id);
      if (result?.warning) showToast?.("warning", result.warning);
      else showToast?.("success", `TV'de yayınlandı: ${item.code}`);
    } catch (err) {
      showToast?.("error", err.message || "TV'ye gönderilemedi.");
    } finally {
      setBroadcastingId(null);
    }
  }

  // ---------- Depo Transferi (stok kaydırma — ör. depodan dükkana getirme) ----------
  const [transferTarget, setTransferTarget] = useState(null); // stok kalemi
  const [transferRows, setTransferRows] = useState([]); // o ürünün depo dağılımı
  const [transferLoading, setTransferLoading] = useState(false);
  const [transferFrom, setTransferFrom] = useState("");
  const [transferTo, setTransferTo] = useState("");
  const [transferQty, setTransferQty] = useState("");
  const [transferError, setTransferError] = useState("");
  const [transferSubmitting, setTransferSubmitting] = useState(false);

  // ---------- Stok Geçmişi (info butonu) ----------
  const [historyItem, setHistoryItem] = useState(null);
  const [historyEntries, setHistoryEntries] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");

  // Binlerce satırlı stok listesinde bu türetilmiş diziler useMemo OLMADAN
  // her render'da (ör. arama kutusuna her harf girildiğinde) baştan
  // hesaplanıyordu — kategoriler/düşük stok listesi arama terimiyle hiç
  // ilgili olmadığı halde her tuş vuruşunda yeniden taranıyordu, arama
  // kasılmasının asıl sebebi buydu.
  const categories = useMemo(
    () =>
      [...new Set(stockItems.map((s) => s.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, "tr")),
    [stockItems]
  );

  const depotName = (id) => depots.find((d) => d.id === id)?.name || "";
  const cardItem = cardId ? stockItems.find((s) => s.id === cardId) || null : null;
  useEffect(() => {
    if (!cardId) return;
    let alive = true;
    setCardDepots(null);
    window.api
      .listStockItemDepots(cardId)
      .then((rows) => alive && setCardDepots(rows))
      .catch(() => alive && setCardDepots([]));
    return () => {
      alive = false;
    };
    // adet değişince (düzenleme / transfer) depo dağılımı yeniden okunur
  }, [cardId, cardItem?.quantity]);
  const editDepotOps = makeDepotRowOps(setEditDepotRows, depots);
  const newDepotOps = makeDepotRowOps(setNewDepotRows, depots);

  // Ürün sayfasında "Son işlem" artık AÇIK göstermiyoruz — kullanıcı bunu
  // gürültülü buldu, yerine bir info butonu + detaylı geçmiş penceresi var.
  async function openHistory(item) {
    setHistoryItem(item);
    setHistoryLoading(true);
    setHistoryError("");
    try {
      setHistoryEntries(await window.api.getStockItemActivity(item.id));
    } catch (err) {
      setHistoryError(err?.message || "Geçmiş yüklenemedi.");
    } finally {
      setHistoryLoading(false);
    }
  }

  // Binlerce satırlı bu tabloda her tekil değişiklikte TÜM listeyi ağa
  // göndermemek için satır bazlı uçlar (addStockItem/updateStockItem/
  // deleteStockItem) kullanılır — sadece CSV içe aktarma toplu setStockItems
  // kullanır (bkz. StockCsvSection.jsx).
  async function updateItem(id, patch) {
    const saved = await window.api.updateStockItem(id, patch, currentUser?.id);
    onSaved(stockItems.map((s) => (s.id === id ? saved : s)));
    return saved;
  }

  async function deleteItem(item) {
    if (!window.confirm(`"${item.name || item.code}" stok kaydını silmek istediğinize emin misiniz?`)) {
      return;
    }
    await window.api.deleteStockItem(item.id, currentUser?.id);
    if (cardId === item.id) setCardId(null);
    onSaved(stockItems.filter((s) => s.id !== item.id));
  }

  function startEdit(item) {
    setEditingId(item.id);
    setEditDraft({ ...item });
    editOriginalRef.current = { ...item };
    setLoadingDepotRows(true);
    window.api.listStockItemDepots(item.id).then((rows) => {
      setEditDepotRows(rows.map((r) => ({ depotId: r.depotId, quantity: r.quantity })));
      setOriginalDepotRows(rows.map((r) => ({ depotId: r.depotId, quantity: r.quantity })));
      setLoadingDepotRows(false);
    });
  }

  async function saveEdit() {
    // "quantity"/"depotId" artık bu düz patch'in parçası değil — depo
    // dağılımı ayrı uçlarla (aşağıda) kaydediliyor.
    const { quantity, depotId, ...rest } = editDraft;
    const full = {
      ...rest,
      lowStockThreshold: editDraft.lowStockThreshold === "" ? null : Number(editDraft.lowStockThreshold),
    };
    // Yalnız DEĞİŞEN alanlar gönderilir (2026-12-12). Önceden form açıldığı
    // andaki bütün alanlar geri yazılıyordu: form açıkken telefondan eklenen
    // barkod, adet kaydedilince boş barkodla eziliyordu.
    const orig = editOriginalRef.current || {};
    const norm = (v) => (v === "" || v === undefined ? null : v);
    const patch = Object.fromEntries(Object.entries(full).filter(([k, v]) => norm(v) !== norm(orig[k])));
    if (Object.keys(patch).length) await updateItem(editingId, patch);

    const removed = originalDepotRows.filter((o) => !editDepotRows.some((r) => r.depotId === o.depotId));
    for (const row of removed) {
      await window.api.removeStockItemDepot(editingId, row.depotId, currentUser?.id);
    }
    for (const row of editDepotRows) {
      if (!row.depotId) continue;
      const original = originalDepotRows.find((o) => o.depotId === row.depotId);
      if (!original || Number(original.quantity) !== Number(row.quantity)) {
        await window.api.setStockItemDepotQuantity(editingId, row.depotId, Number(row.quantity) || 0, currentUser?.id);
      }
    }
    if (removed.length || editDepotRows.length) {
      const fresh = await window.api.listStockItems();
      onSaved(fresh);
    }
    setEditingId(null);
    setEditDraft(null);
    setEditDepotRows([]);
    setOriginalDepotRows([]);
  }

  async function handleAddItem(e) {
    e.preventDefault();
    if (!newItem.code.trim() || addDuplicate) return;
    setAddError("");
    let saved;
    try {
    saved = await window.api.addStockItem(
      {
        code: newItem.code.trim(),
        name: newItem.name.trim(),
        unit: newItem.unit.trim() || "adet",
        depots: newDepotRows
          .filter((r) => r.depotId && Number(r.quantity) > 0)
          .map((r) => ({ depotId: r.depotId, quantity: Number(r.quantity) })),
        category: newItem.category.trim(),
        price: newItem.price !== "" ? Number(newItem.price) : null,
        imageUrl: newItem.imageUrl.trim(),
        barcode: newItem.barcode.trim(),
      },
      currentUser?.id
    );
    } catch (err) {
      // Sunucu da çift kaydı reddeder (aynı kod / başka üründe kayıtlı barkod).
      setAddError(String(err?.message || "Ürün eklenemedi.").replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ""));
      return;
    }
    onSaved([...stockItems, saved]);
    setNewItem({
      code: "",
      name: "",
      unit: "adet",
      category: newItem.category,
      price: "",
      imageUrl: "",
      barcode: "",
    });
    // Depo dağılımı bilerek SIFIRLANMIYOR — aynı depo(lar)a art arda ürün
    // eklerken her seferinde yeniden seçmek gerekmesin.
  }

  function openTransfer(item) {
    setTransferTarget(item);
    setTransferLoading(true);
    setTransferError("");
    setTransferQty("");
    window.api.listStockItemDepots(item.id).then((rows) => {
      setTransferRows(rows);
      const firstWithStock = rows.find((r) => Number(r.quantity) > 0);
      setTransferFrom(firstWithStock?.depotId || "");
      setTransferTo(depots.find((d) => d.id !== firstWithStock?.depotId)?.id || "");
      setTransferLoading(false);
    });
  }

  function closeTransfer() {
    setTransferTarget(null);
    setTransferRows([]);
  }

  async function submitTransfer(e) {
    e.preventDefault();
    if (!transferTarget || !transferFrom || !transferTo || !(Number(transferQty) > 0)) return;
    setTransferSubmitting(true);
    setTransferError("");
    try {
      await window.api.transferStockItemDepot(
        transferTarget.id,
        transferFrom,
        transferTo,
        Number(transferQty),
        currentUser?.id
      );
      const fresh = await window.api.listStockItems();
      onSaved(fresh);
      closeTransfer();
    } catch (err) {
      setTransferError(err?.message || "Depo transferi kaydedilemedi.");
    } finally {
      setTransferSubmitting(false);
    }
  }

  const term = debouncedSearch.trim().toLowerCase();
  const isFiltering = Boolean(term || categoryFilter);
  // Kullanıcı kararı (2026-12-13): liste varsayılan olarak STOĞU EN ÇOK olandan
  // en aza sıralanır; "azdan çoğa" seçilebilir (seçim hatırlanmaz). Eskiden
  // varsayılan liste "az stoklu" ürünlerdi (en kritik başta).
  const byQuantity = useMemo(() => {
    const dir = sortOrder === "asc" ? 1 : -1;
    return (a, b) => dir * ((Number(a.quantity) || 0) - (Number(b.quantity) || 0)) || String(a.code || "").localeCompare(String(b.code || ""), "tr");
  }, [sortOrder]);
  const sortedAll = useMemo(() => [...stockItems].sort(byQuantity), [stockItems, byQuantity]);
  const filteredResults = useMemo(() => {
    if (!isFiltering) return [];
    return sortedAll.filter((s) => {
      if (categoryFilter) {
        const itemCategory = s.category || NO_CATEGORY;
        if (itemCategory !== categoryFilter) return false;
      }
      if (term) {
        return (
          (s.code || "").toLowerCase().includes(term) ||
          (s.name || "").toLowerCase().includes(term) ||
          (s.barcode || "").toLowerCase().includes(term)
        );
      }
      return true;
    });
  }, [sortedAll, isFiltering, categoryFilter, term]);
  const displayList = isFiltering
    ? filteredResults.slice(0, SEARCH_RESULT_LIMIT)
    : sortedAll.slice(0, LOW_STOCK_DISPLAY_LIMIT);

  // Listede görünen ürünlerin depo dağılımı (etiketler için), tek toplu istekle.
  // Adetler değişince (düzenleme/transfer/telefon) yeniden okunur.
  const [rowDepots, setRowDepots] = useState({});
  const displayKey = displayList.map((i) => `${i.id}:${i.quantity}`).join("|");
  useEffect(() => {
    if (!window.api?.listStockItemDepotsFor || !displayList.length) return;
    let alive = true;
    const t = setTimeout(() => {
      window.api
        .listStockItemDepotsFor(displayList.map((i) => i.id))
        .then((rows) => {
          if (!alive) return;
          const by = {};
          for (const i of displayList) by[i.id] = []; // okundu (depo satırı olmasa da)
          for (const r of rows) if (Number(r.quantity) > 0) (by[r.stockItemId] ||= []).push(r);
          setRowDepots(by);
        })
        .catch(() => {});
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayKey]);

  function renderRow(item) {
    return (
      <div
        key={item.id}
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.75rem",
          borderBottom: "1px solid var(--border)",
          padding: "0.5rem 0",
        }}
      >
        {item.imageUrl && (
          <button
            type="button"
            onClick={() => setZoomImage({ url: item.imageUrl, label: item.name || item.code })}
            title="Görseli büyüt"
            style={{
              padding: 0,
              border: "none",
              background: "none",
              cursor: "zoom-in",
              flexShrink: 0,
              lineHeight: 0,
            }}
          >
            <img
              src={item.imageUrl}
              alt=""
              style={{ width: 32, height: 32, objectFit: "contain", borderRadius: 6 }}
              onError={(e) => {
                e.currentTarget.closest("button").style.display = "none";
              }}
            />
          </button>
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <button
            type="button"
            className="stock-card-link"
            title="Ürün kartını aç"
            onClick={() => setCardId(item.id)}
            style={{ all: "unset", cursor: "pointer" }}
          >
            <strong>{item.code}</strong>
            {item.name && <small style={{ opacity: 0.7 }}> — {item.name}</small>}
          </button>
          {item.barcode && (
            <QrCode
              size={14}
              strokeWidth={1.75}
              title={`Barkod: ${item.barcode}`}
              style={{ marginLeft: "0.4rem", verticalAlign: "middle", color: "var(--text)" }}
            />
          )}
          {item.price != null && (
            <small style={{ opacity: 0.7 }}>
              {" "}
              · KDV hariç ₺{Number(item.price).toLocaleString("tr-TR")} · KDV dahil (%20){" "}
              <strong style={{ opacity: 1, color: "var(--text)" }}>
                ₺{(Number(item.price) * 1.2).toLocaleString("tr-TR", { maximumFractionDigits: 2 })}
              </strong>
            </small>
          )}
          {(rowDepots[item.id]?.length
            ? rowDepots[item.id].map((r) => ({ id: r.depotId, label: rowDepots[item.id].length > 1 ? `${depotName(r.depotId) || "Bilinmeyen depo"} ${r.quantity}` : depotName(r.depotId) || "Bilinmeyen depo" }))
            : (rowDepots[item.id] || !window.api?.listStockItemDepotsFor) && item.depotId && Number(item.quantity) > 0
              ? [{ id: item.depotId, label: depotName(item.depotId) || "Bilinmeyen depo" }] // dağılımı olmayan eski kayıt
              : rowDepots[item.id] && Number(item.quantity) > 0
                ? [{ id: "none", label: "depo atanmamış", muted: true }]
                : []
          ).map((d) => (
            <span key={d.id}>
              {" "}
              <small
                style={{
                  color: d.muted ? "var(--text-muted)" : "var(--accent)",
                  border: `1px ${d.muted ? "dashed var(--text-muted)" : "solid var(--accent)"}`,
                  borderRadius: 999,
                  padding: "0.05rem 0.5rem",
                  display: "inline-block",
                  whiteSpace: "nowrap",
                  marginTop: "0.15rem",
                }}
              >
                {d.label}
              </small>
            </span>
          ))}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", minWidth: 90, justifyContent: "flex-end" }}>
          <strong>{item.quantity ?? 0}</strong>
          <small style={{ opacity: 0.75 }}>{item.unit || "adet"}</small>
        </div>
        {window.api?.broadcastToTv && (
          <button
            type="button"
            className="icon-btn"
            title="TV'de Yayınla"
            aria-label="TV'de Yayınla"
            disabled={broadcastingId === item.id}
            onClick={() => broadcastToTv(item)}
          >
            <Airplay size={16} strokeWidth={1.75} />
          </button>
        )}
        {depots.length >= 2 && (
          <button
            type="button"
            className="icon-btn"
            title="Depo Transferi"
            aria-label="Depo Transferi"
            onClick={() => openTransfer(item)}
          >
            <ArrowLeftRight size={16} strokeWidth={1.75} />
          </button>
        )}
        <button
          type="button"
          className="icon-btn edit"
          title="Düzenle"
          aria-label="Düzenle"
          onClick={() => startEdit(item)}
        >
          <PencilIcon />
        </button>
        {currentUser?.role === "admin" && (
          <button
            type="button"
            className="icon-btn delete"
            title="Sil"
            aria-label="Sil"
            onClick={() => deleteItem(item)}
          >
            <TrashIcon />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="card">
      <h3>Stok / Yedek Parça</h3>
      <p>
        {stockItems.length} kayıtlı ürün. Sipariş sekmesinde bir ürün kodu arattığınızda, burada
        kayıtlıysa mevcut miktar ve hangi depoda olduğu da gösterilir.
      </p>
      {depots.length === 0 && (
        <div className="error" style={{ marginBottom: "1rem" }}>
          Henüz depo tanımlanmamış — Ayarlar &gt; Depolar'dan ekleyin, sonra ürünlere depo
          atayabilirsiniz.
        </div>
      )}

      <button
        type="button"
        className="secondary"
        onClick={() => setShowAddForm((s) => !s)}
        style={{ display: "flex", alignItems: "center", gap: "0.4rem", marginBottom: "1rem" }}
      >
        <Plus
          size={16}
          strokeWidth={1.75}
          style={{ transform: showAddForm ? "rotate(45deg)" : "none", transition: "transform 0.2s ease" }}
        />
        Yeni Ürün Ekle
      </button>

      <div
        style={{
          display: "grid",
          gridTemplateRows: showAddForm ? "1fr" : "0fr",
          transition: "grid-template-rows 0.25s ease",
        }}
      >
        <div style={{ overflow: "hidden" }}>
          <form
            onSubmit={handleAddItem}
            className="form-row"
            style={{ alignItems: "flex-end", marginBottom: "1.5rem" }}
          >
            <label>
              Yeni Ürün Kodu
              <input
                value={newItem.code}
                onChange={(e) => setNewItem((n) => ({ ...n, code: e.target.value }))}
              />
            </label>
            <label style={{ flex: 1 }}>
              Ürün Adı
              <input
                value={newItem.name}
                onChange={(e) => setNewItem((n) => ({ ...n, name: e.target.value }))}
              />
            </label>
            <label>
              Birim
              <input
                value={newItem.unit}
                onChange={(e) => setNewItem((n) => ({ ...n, unit: e.target.value }))}
                style={{ width: 80 }}
              />
            </label>
            <label>
              Kategori
              <CategoryPicker
                value={newItem.category}
                onChange={(v) => setNewItem((n) => ({ ...n, category: v }))}
                categories={categories}
                style={{ width: 140 }}
              />
            </label>
            <label>
              Fiyat (₺)
              <input
                type="number"
                min="0"
                value={newItem.price}
                onChange={(e) => setNewItem((n) => ({ ...n, price: e.target.value }))}
                style={{ width: 100 }}
              />
            </label>
            <label style={{ flex: 1 }}>
              Görsel URL
              <input
                value={newItem.imageUrl}
                onChange={(e) => setNewItem((n) => ({ ...n, imageUrl: e.target.value }))}
                placeholder="https://..."
              />
            </label>
            <label>
              Barkod
              <input
                value={newItem.barcode}
                onChange={(e) => setNewItem((n) => ({ ...n, barcode: e.target.value }))}
                placeholder="Barkod okuyucuyla taratın ya da elle girin"
                style={{ width: 160 }}
              />
            </label>
            <div style={{ width: "100%", marginTop: "0.5rem" }}>
              <strong style={{ fontSize: "0.85rem" }}>Depo Dağılımı</strong>
              <p style={{ margin: "0.2rem 0 0.5rem", fontSize: "0.78rem", opacity: 0.7 }}>
                Bu ürünü ilk eklerken birden fazla depoya dağıtabilirsiniz — her depo için ayrı
                bir miktar girin. Hiç depo seçmezseniz ürün 0 miktarla eklenir.
              </p>
              <DepotRowsEditor rows={newDepotRows} ops={newDepotOps} depots={depots} unit={newItem.unit} />
            </div>
            <button className="primary" type="submit" disabled={Boolean(addDuplicate)}>
              Ekle
            </button>
          </form>
          {(addDuplicate || addError) && (
            <p className="error" style={{ marginTop: "-0.75rem", marginBottom: "1rem", color: "var(--danger)" }}>
              ⚠ {addDuplicate || addError}
            </p>
          )}
        </div>
      </div>

      <div className="form-row" style={{ alignItems: "flex-end" }}>
        <label style={{ flex: 1 }}>
          Ara (kod, isim veya barkod)
          <div style={{ position: "relative" }}>
            <Search
              size={16}
              strokeWidth={1.75}
              style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", opacity: 0.5 }}
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Örn. 4453 ya da barkod numarası"
              style={{ paddingLeft: "2rem", width: "100%" }}
            />
          </div>
        </label>
        <label>
          Kategori
          <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
            <option value="">Tüm kategoriler</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
            {stockItems.some((s) => !s.category) && (
              <option value={NO_CATEGORY}>{NO_CATEGORY}</option>
            )}
          </select>
        </label>
        <label>
          Sıralama
          <select value={sortOrder} onChange={(e) => setSortOrder(e.target.value)}>
            <option value="desc">Stok: çoktan aza</option>
            <option value="asc">Stok: azdan çoğa</option>
          </select>
        </label>
      </div>

      {stockItems.length === 0 ? (
        <div style={{ textAlign: "center", padding: "1.5rem 0" }}>
          <EmptyStateIllustration />
          <p>Henüz stok kaydı eklenmedi.</p>
        </div>
      ) : (
        <>
          {!isFiltering && (
            <p>
              <small>
                Ürünler ({stockItems.length.toLocaleString("tr-TR")}) stok miktarına göre{" "}
                {sortOrder === "asc" ? "azdan çoğa" : "çoktan aza"} sıralandı. Belirli bir ürünü bulmak
                için arayın veya bir kategori seçin.
              </small>
            </p>
          )}
          {displayList.length === 0 ? (
            <p>{isFiltering ? "Bu aramaya/kategoriye uyan ürün bulunamadı." : "Ürün yok."}</p>
          ) : (
            <div>{displayList.map(renderRow)}</div>
          )}
          {isFiltering && filteredResults.length > SEARCH_RESULT_LIMIT && (
            <small style={{ opacity: 0.7 }}>
              +{filteredResults.length - SEARCH_RESULT_LIMIT} sonuç daha var — aramayı daraltın.
            </small>
          )}
          {!isFiltering && sortedAll.length > LOW_STOCK_DISPLAY_LIMIT && (
            <small style={{ opacity: 0.7 }}>
              İlk {LOW_STOCK_DISPLAY_LIMIT} ürün gösteriliyor, +{sortedAll.length - LOW_STOCK_DISPLAY_LIMIT}{" "}
              ürün daha var — belirli bir ürünü bulmak için arayın.
            </small>
          )}
        </>
      )}

      {cardItem && (
        <Modal
          onClose={() => setCardId(null)}
          maxWidth={cardItem.imageUrl ? 760 : 520}
        >
          {(() => {
            const unit = cardItem.unit || "adet";
            const tl = (n) =>
              `₺${Number(n).toLocaleString("tr-TR", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}`;
            const total = Number(cardItem.quantity) || 0;
            const rows =
              cardDepots === null
                ? null
                : cardDepots.filter((r) => Number(r.quantity) > 0).length
                ? cardDepots
                    .filter((r) => Number(r.quantity) > 0)
                    .map((r) => ({
                      id: r.depotId,
                      name: depotName(r.depotId) || "Bilinmeyen depo",
                      qty: Number(r.quantity),
                    }))
                : cardItem.depotId && total > 0
                ? [
                    {
                      id: cardItem.depotId,
                      name: depotName(cardItem.depotId) || "Bilinmeyen depo",
                      qty: total,
                    },
                  ] // eski tip kayıt
                : [];
            const maxQty =
              rows && rows.length ? Math.max(...rows.map((r) => r.qty)) : 0;
            return (
              <div className={`pcard${cardItem.imageUrl ? " has-img" : ""}`}>
                <button
                  type="button"
                  className="pcard-hist"
                  data-tip="Geçmiş"
                  aria-label="Geçmiş"
                  onClick={() => openHistory(cardItem)}
                >
                  <History size={17} strokeWidth={1.75} />
                </button>

                {cardItem.imageUrl && (
                  <button
                    type="button"
                    className="pcard-media"
                    title="Görseli büyüt"
                    onClick={() =>
                      setZoomImage({
                        url: cardItem.imageUrl,
                        label: cardItem.name || cardItem.code,
                      })
                    }
                  >
                    <img
                      src={cardItem.imageUrl}
                      alt=""
                      onError={(e) => {
                        e.currentTarget.closest(".pcard-media").style.display =
                          "none";
                      }}
                    />
                  </button>
                )}

                <div className="pcard-body">
                  <div className="pcard-eyebrow">
                    {cardItem.code}
                    {cardItem.category && <span> · {cardItem.category}</span>}
                  </div>
                  <h2 className="pcard-title">
                    {cardItem.name || cardItem.code}
                  </h2>

                  <div className="pcard-price">
                    {cardItem.price != null ? (
                      <>
                        <div className="pcard-price-main">
                          {tl(Number(cardItem.price) * 1.2)}
                        </div>
                        <div className="pcard-muted">
                          KDV dahil · KDV hariç {tl(cardItem.price)}
                        </div>
                      </>
                    ) : (
                      <div className="pcard-muted">Fiyat girilmemiş</div>
                    )}
                  </div>

                  <div className="pcard-stock">
                    <div className="pcard-stock-head">
                      <span className="pcard-label">Stok</span>
                      <span className="pcard-stock-total">
                        {total.toLocaleString("tr-TR")} <small>{unit}</small>
                      </span>
                    </div>
                    {rows === null ? (
                      <div className="pcard-muted">Yükleniyor…</div>
                    ) : rows.length === 0 ? (
                      <div className="pcard-muted">
                        Hiçbir depoda stokta değil.
                      </div>
                    ) : (
                      <div className="pcard-depots">
                        {rows.map((r) => (
                          <div key={r.id} className="pcard-depot">
                            <span>{r.name}</span>
                            <span className="pcard-bar">
                              <i
                                style={{
                                  width: `${
                                    maxQty
                                      ? Math.max(4, (r.qty / maxQty) * 100)
                                      : 0
                                  }%`,
                                }}
                              />
                            </span>
                            <span className="pcard-num">
                              {r.qty.toLocaleString("tr-TR")} {unit}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="pcard-meta">
                    <div>
                      <span className="pcard-label">Barkod</span>
                      <span className="pcard-num">
                        {cardItem.barcode || "—"}
                      </span>
                    </div>
                    <div>
                      <span className="pcard-label">Az stok sınırı</span>
                      <span className="pcard-num">
                        {cardItem.lowStockThreshold ?? "—"}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
        </Modal>
      )}

      {editDraft && (
        <Modal
          onClose={() => {
            setEditingId(null);
            setEditDraft(null);
            setEditDepotRows([]);
            setOriginalDepotRows([]);
          }}
        >
          <form
            className="card"
            onSubmit={(e) => {
              e.preventDefault();
              saveEdit();
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h3 style={{ margin: 0 }}>Ürünü Düzenle</h3>
              <button
                type="button"
                className="icon-btn"
                title="Stok Geçmişi"
                aria-label="Stok Geçmişi"
                onClick={() => openHistory(editDraft)}
              >
                <Info size={18} strokeWidth={1.75} />
              </button>
            </div>
            <div className="form-row">
              <label>
                Kod
                <input
                  value={editDraft.code}
                  onChange={(e) => setEditDraft((d) => ({ ...d, code: e.target.value }))}
                />
              </label>
              <label style={{ flex: 1 }}>
                Ad
                <input
                  value={editDraft.name}
                  onChange={(e) => setEditDraft((d) => ({ ...d, name: e.target.value }))}
                />
              </label>
            </div>
            <div className="form-row">
              <label>
                Birim
                <input
                  value={editDraft.unit}
                  onChange={(e) => setEditDraft((d) => ({ ...d, unit: e.target.value }))}
                  style={{ width: 90 }}
                />
              </label>
              <label>
                Kategori
                <CategoryPicker
                  value={editDraft.category || ""}
                  onChange={(v) => setEditDraft((d) => ({ ...d, category: v }))}
                  categories={categories}
                />
              </label>
            </div>

            <div style={{ marginTop: "0.5rem" }}>
              <strong style={{ fontSize: "0.85rem" }}>Depo Dağılımı</strong>
              <p style={{ margin: "0.2rem 0 0.5rem", fontSize: "0.78rem", opacity: 0.7 }}>
                Bu ürün birden fazla depoda farklı miktarlarda durabilir — her depo için ayrı bir
                miktar girin.
              </p>
              <DepotRowsEditor
                rows={editDepotRows}
                ops={editDepotOps}
                depots={depots}
                unit={editDraft.unit}
                loading={loadingDepotRows}
              />
            </div>
            <div className="form-row">
              <label>
                Fiyat (₺)
                <input
                  type="number"
                  min="0"
                  value={editDraft.price ?? ""}
                  onChange={(e) =>
                    setEditDraft((d) => ({ ...d, price: e.target.value !== "" ? Number(e.target.value) : null }))
                  }
                  style={{ width: 110 }}
                />
              </label>
              <label style={{ flex: 1 }}>
                Görsel URL
                <input
                  value={editDraft.imageUrl || ""}
                  onChange={(e) => setEditDraft((d) => ({ ...d, imageUrl: e.target.value }))}
                  placeholder="https://..."
                />
              </label>
            </div>
            <div className="form-row">
              <label style={{ flex: 1 }}>
                Barkod
                <input
                  value={editDraft.barcode || ""}
                  onChange={(e) => setEditDraft((d) => ({ ...d, barcode: e.target.value }))}
                  placeholder="Barkod okuyucuyla taratın ya da elle girin"
                />
              </label>
              <label style={{ flex: 1 }}>
                Az Stok Eşiği
                <input
                  type="number"
                  min={0}
                  value={editDraft.lowStockThreshold ?? ""}
                  onChange={(e) => setEditDraft((d) => ({ ...d, lowStockThreshold: e.target.value }))}
                  placeholder="Varsayılan: 2"
                />
              </label>
            </div>
            <button className="primary" type="submit">
              Kaydet
            </button>
            <button
              type="button"
              className="secondary"
              style={{ marginLeft: "0.6rem" }}
              onClick={() => {
                setEditingId(null);
                setEditDraft(null);
                setEditDepotRows([]);
                setOriginalDepotRows([]);
              }}
            >
              Vazgeç
            </button>
          </form>
        </Modal>
      )}

      {transferTarget && (
        <Modal onClose={closeTransfer}>
          <form className="card" onSubmit={submitTransfer}>
            <h3>Depo Transferi</h3>
            <p style={{ fontSize: "0.82rem", opacity: 0.7, margin: "0 0 0.75rem" }}>
              <strong>{transferTarget.code}</strong>
              {transferTarget.name && <> — {transferTarget.name}</>} için bir depodan diğerine stok
              kaydırın (ör. depodaki bir ürünü dükkana teşhir/satış için getirme).
            </p>
            {transferLoading ? (
              <p style={{ fontSize: "0.85rem", opacity: 0.7 }}>Yükleniyor…</p>
            ) : (
              <>
                <div className="form-row">
                  <label style={{ flex: 1 }}>
                    Kaynak Depo
                    <select value={transferFrom} onChange={(e) => setTransferFrom(e.target.value)}>
                      <option value="">Seçin…</option>
                      {transferRows
                        .filter((r) => Number(r.quantity) > 0)
                        .map((r) => (
                          <option key={r.depotId} value={r.depotId}>
                            {depotName(r.depotId) || "Bilinmeyen depo"} ({r.quantity} adet)
                          </option>
                        ))}
                    </select>
                  </label>
                  <label style={{ flex: 1 }}>
                    Hedef Depo
                    <select value={transferTo} onChange={(e) => setTransferTo(e.target.value)}>
                      <option value="">Seçin…</option>
                      {depots
                        .filter((d) => d.id !== transferFrom)
                        .map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                    </select>
                  </label>
                </div>
                <label>
                  Miktar
                  <input
                    type="number"
                    min="1"
                    max={transferRows.find((r) => r.depotId === transferFrom)?.quantity || undefined}
                    value={transferQty}
                    onChange={(e) => setTransferQty(e.target.value)}
                    style={{ width: 100 }}
                  />
                </label>
                {transferRows.filter((r) => Number(r.quantity) > 0).length === 0 && (
                  <p style={{ fontSize: "0.82rem", opacity: 0.7 }}>
                    Bu ürün hiçbir depoda stokta değil — transfer edilecek bir şey yok.
                  </p>
                )}
              </>
            )}
            {transferError && <div className="error">{transferError}</div>}
            <div style={{ marginTop: "1rem" }}>
              <button
                className="primary"
                type="submit"
                disabled={!transferFrom || !transferTo || !(Number(transferQty) > 0) || transferSubmitting}
              >
                {transferSubmitting ? "Kaydediliyor…" : "Transferi Kaydet"}
              </button>
              <button type="button" className="secondary" style={{ marginLeft: "0.6rem" }} onClick={closeTransfer}>
                Vazgeç
              </button>
            </div>
          </form>
        </Modal>
      )}

      {historyItem && (
        <Modal onClose={() => setHistoryItem(null)}>
          <div className="card">
            <h3>Stok Geçmişi</h3>
            <p style={{ fontSize: "0.82rem", opacity: 0.7, margin: "0 0 0.75rem" }}>
              <strong>{historyItem.code}</strong>
              {historyItem.name && <> — {historyItem.name}</>}
            </p>
            {historyLoading ? (
              <p style={{ fontSize: "0.85rem", opacity: 0.7 }}>Yükleniyor…</p>
            ) : historyError ? (
              <div className="error">{historyError}</div>
            ) : historyEntries.length === 0 ? (
              <p style={{ fontSize: "0.85rem", opacity: 0.7 }}>Bu ürün için kayıtlı bir işlem yok.</p>
            ) : (
              <div style={{ maxHeight: 360, overflowY: "auto" }}>
                {historyEntries.map((entry) => (
                  <div key={entry.id} style={{ borderBottom: "1px solid var(--border)", padding: "0.5rem 0" }}>
                    <div style={{ fontSize: "0.85rem" }}>{entry.description}</div>
                    <small style={{ opacity: 0.6 }}>
                      {entry.createdAt
                        ? new Date(entry.createdAt).toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" }).replace(/^(\d{2})\.(\d{2})\.(\d{4})/, "$1/$2/$3")
                        : ""}
                    </small>
                  </div>
                ))}
              </div>
            )}
            <button
              type="button"
              className="secondary"
              style={{ marginTop: "1rem" }}
              onClick={() => setHistoryItem(null)}
            >
              Kapat
            </button>
          </div>
        </Modal>
      )}

      {zoomImage && (
        <Modal onClose={() => setZoomImage(null)}>
          <div className="card" style={{ textAlign: "center" }}>
            <img
              src={zoomImage.url}
              alt={zoomImage.label}
              style={{ maxWidth: "100%", maxHeight: "70vh", objectFit: "contain" }}
            />
            <p style={{ margin: "0.75rem 0 0" }}>{zoomImage.label}</p>
            <button type="button" className="secondary" style={{ marginTop: "0.75rem" }} onClick={() => setZoomImage(null)}>
              Kapat
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
