import { useEffect, useState } from "react";
import { getToken, clearToken, me, AuthError } from "./api.js";
import { useCart } from "./cart.js";
import { useRoute, go } from "./router.js";
import LoginPage from "./LoginPage.jsx";
import Shell from "./Shell.jsx";
import CatalogPage from "./CatalogPage.jsx";
import ProductPage from "./ProductPage.jsx";
import QuickOrderPage from "./QuickOrderPage.jsx";
import { OrdersPage, AccountPage, ProfilePage } from "./AccountPages.jsx";
import AdminApp from "./AdminApp.jsx";

function DealerApp({ dealer, onLogout }) {
  const route = useRoute();
  const cart = useCart(dealer.id);
  const [cartOpen, setCartOpen] = useState(false);
  const [q, setQ] = useState("");

  // Başka sayfadayken arama yazılırsa ürün listesine dön.
  const onSearch = (v) => {
    setQ(v);
    if (route.page !== "urunler") go("/");
  };
  const common = { dealer, cart, onAuthError: onLogout };

  let page;
  switch (route.page) {
    case "urun":
      page = <ProductPage {...common} id={route.arg} openCart={() => setCartOpen(true)} />;
      break;
    case "hizli-siparis":
      page = <QuickOrderPage {...common} openCart={() => setCartOpen(true)} />;
      break;
    case "siparisler":
      page = <OrdersPage {...common} id={route.arg} openCart={() => setCartOpen(true)} />;
      break;
    case "hesabim":
      page = <ProfilePage dealer={dealer} />;
      break;
    case "cari":
      page = <AccountPage {...common} />;
      break;
    default:
      page = <CatalogPage {...common} q={q} />;
  }

  return (
    <Shell dealer={dealer} cart={cart} route={route} q={q} onSearch={onSearch} cartOpen={cartOpen} setCartOpen={setCartOpen}
      onLogout={onLogout}
      onOrderPlaced={(o) => {
        setCartOpen(false);
        go(`/siparisler/${o.id}`);
      }}
    >
      {page}
    </Shell>
  );
}

export default function App() {
  const route = useRoute();
  // Yönetici paneli: …/b2b/#/yonetim (bayi oturumundan bağımsız, çalışan girişi)
  // Adres "#" olmadan da yazılabilir: …/b2b/yonetim (ileride yonetim alt alan adı da).
  const adminPath = /\/yonetim\/?$/.test(window.location.pathname) || window.location.hostname.startsWith("yonetim.");
  if (route.page === "yonetim" || adminPath) return <AdminApp />;
  return <DealerRoot />;
}

function DealerRoot() {
  const [dealer, setDealer] = useState(null);
  const [checking, setChecking] = useState(Boolean(getToken()));

  // Kayıtlı oturum varsa hâlâ geçerli mi diye sor (bayi pasife alınmış olabilir).
  useEffect(() => {
    if (!getToken()) return;
    me()
      .then(setDealer)
      .catch((err) => err instanceof AuthError && clearToken()) // ağ hatasında oturum silinmesin (inceleme #17)
      .finally(() => setChecking(false));
  }, []);

  if (checking) return <div className="boot">Yükleniyor…</div>;
  if (!dealer) return <LoginPage onLoggedIn={setDealer} />;
  return (
    <DealerApp
      dealer={dealer}
      onLogout={() => {
        clearToken();
        setDealer(null);
      }}
    />
  );
}
