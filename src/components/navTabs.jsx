// Header.jsx (üst dock) ve Sidebar.jsx (sol kenar çubuğu) — kullanıcı ikisi
// arasında seçim yapabiliyor (bkz. Ayarlar > Görünüm) — aynı sekme listesini
// paylaşır, tek kaynaktan gelsin diye buraya çıkarıldı.
import {
  Home,
  Package,
  CalendarDays,
  Route,
  History,
  Video,
  ListChecks,
  MoreHorizontal,
  ReceiptTurkishLira,
  Store,
} from "lucide-react";
import { TurkishLiraFileIcon } from "./icons.jsx";
import { MapPinIcon, SettingsIcon, BoxSearchIcon, PendingPartsBoxIcon } from "./icons.jsx";

// B2B henüz TASLAK (kullanıcı kararı 2026-12-12): hiçbir platformda gösterilmez.
// Açmak için true yapın.
export const B2B_VISIBLE = false;

const ALL_TABS = [
  { id: "home", label: "Anasayfa", icon: <Home size={18} strokeWidth={1.75} /> },
  { id: "appointments", label: "Randevular", icon: <CalendarDays size={18} strokeWidth={1.75} /> },
  { id: "routes", label: "Rota Oluştur", icon: <Route size={18} strokeWidth={1.75} /> },
  { id: "map", label: "Harita", icon: <MapPinIcon size={18} /> },
  { id: "partCheckouts", label: "Parça Zimmeti", icon: <ListChecks size={18} strokeWidth={1.75} /> },
  { id: "pendingParts", label: "Bekleyen Parçalar", icon: <PendingPartsBoxIcon size={18} strokeWidth={1.75} /> },
  { id: "stock", label: "Stok", icon: <Package size={18} strokeWidth={1.75} /> },
  { id: "orders", label: "Tedarikçiden Sipariş", icon: <BoxSearchIcon size={18} strokeWidth={1.75} /> },
  { id: "b2b", label: "B2B", icon: <Store size={18} strokeWidth={1.75} /> },
  { id: "quotes", label: "Fiyat Teklifi", icon: <TurkishLiraFileIcon size={18} strokeWidth={1.75} /> },
  { id: "feeTracking", label: "Ücret Takip", icon: <ReceiptTurkishLira size={18} strokeWidth={1.75} /> },
  { id: "history", label: "Geçmiş", icon: <History size={18} strokeWidth={1.75} /> },
  { id: "cameras", label: "Kameralar", icon: <Video size={18} strokeWidth={1.75} /> },
  { id: "other", label: "Diğer", icon: <MoreHorizontal size={18} strokeWidth={1.75} /> },
  { id: "settings", label: "Ayarlar", icon: <SettingsIcon size={18} /> },
];
export const TABS = ALL_TABS.filter((t) => t.id !== "b2b" || B2B_VISIBLE);

// Sidebar'daki gruplama (bölücü çizgilerle) — sadece görsel bir gruplama,
// TABS'ın kendisini değiştirmiyor. Fieldwise (dribbble) referansındaki
// "ilgili sekmeleri bölücülerle kümeleme" fikrinden uyarlandı.
export const TAB_GROUPS = [
  ["home"],
  ["appointments", "routes", "map"],
  ["partCheckouts", "pendingParts", "stock"],
  ["orders", ...(B2B_VISIBLE ? ["b2b"] : []), "quotes", "feeTracking"],
  ["history", "cameras"],
  ["other"],
  ["settings"],
];
