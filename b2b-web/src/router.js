// Basit adres (hash) yönlendirmesi: #/urun/12, #/hizli-siparis, #/siparisler …
// Hash kullanılıyor çünkü uygulama hem kökte hem /b2b/ altında açılıyor.
import { useEffect, useState } from "react";

export function parseRoute(hash) {
  const parts = String(hash || "").replace(/^#\/?/, "").split("/").filter(Boolean);
  const [page = "urunler", arg] = parts;
  return { page, arg: arg ? decodeURIComponent(arg) : null };
}

export function useRoute() {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const on = () => {
      setRoute(parseRoute(window.location.hash));
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export function go(path) {
  window.location.hash = path;
}
