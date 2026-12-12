// Bayi API istemcisi. Aynı kökenden /b2b-api'ye konuşur.
// Oturum anahtarı: "Beni hatırla" seçildiyse localStorage, değilse
// sessionStorage (sekme kapanınca silinir).
const KEY = "sita-b2b-token";

export function getToken() {
  try {
    return localStorage.getItem(KEY) || sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveToken(token, remember) {
  try {
    (remember ? localStorage : sessionStorage).setItem(KEY, token);
  } catch {
    // depolama kapalıysa oturum yalnız bu sayfa açıkken sürer
  }
}

export function clearToken() {
  try {
    localStorage.removeItem(KEY);
    sessionStorage.removeItem(KEY);
  } catch {
    // yok say
  }
}

export class AuthError extends Error {}

async function request(path, { method = "GET", body } = {}) {
  const token = getToken();
  const res = await fetch(`${apiBase()}${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // boş yanıt
  }
  if (res.status === 401 && path !== "/login") {
    clearToken();
    throw new AuthError(data?.message || "Oturum süresi doldu.");
  }
  if (!res.ok) throw new Error(data?.message || "Bir hata oluştu, lütfen tekrar deneyin.");
  return data;
}

// Uygulama hem kökte (b2b.sitayapi.com) hem /b2b altında (yerel) açılır;
// API her durumda alan adının kökündeki /b2b-api'dir.
function apiBase() {
  return `${window.location.origin}/b2b-api`;
}

export async function login(loginId, password, remember) {
  const data = await request("/login", { method: "POST", body: { login: loginId, password } });
  saveToken(data.token, remember);
  return data.dealer;
}

export const me = () => request("/me");
export const facets = () => request("/facets");
export function catalog(params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== "" && v != null && v !== false) qs.set(k, String(v));
  return request(`/catalog?${qs}`);
}
export const product = (id) => request(`/product/${encodeURIComponent(id)}`);
export const lookupCodes = (codes) => request("/lookup", { method: "POST", body: { codes } });
export const placeOrder = (body) => request("/orders", { method: "POST", body });
export const orders = () => request("/orders");
export const order = (id) => request(`/orders/${encodeURIComponent(id)}`);
export const account = () => request("/account");
// Şifre değişince eski anahtarlar geçersiz olur; sunucu bu oturuma yenisini verir.
export const changePassword = async (current, next) => {
  const r = await request("/password", { method: "POST", body: { current, next } });
  if (r?.token) {
    let remember = false;
    try {
      remember = Boolean(localStorage.getItem(KEY));
    } catch {
      // yok say
    }
    clearToken();
    saveToken(r.token, remember);
  }
  return { ok: true };
};
