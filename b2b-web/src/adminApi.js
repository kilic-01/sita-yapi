// Yönetici paneli (Sita Yapı çalışanları) API istemcisi. Çalışan API'sine (/api)
// masaüstü kullanıcı adı/şifresiyle girilir.
// ⚠️ GEÇİCİ (DEV): şifre boşsa /b2b-api/dev-staff-login ile şifresiz girilir ve
// oturum localStorage'da hatırlanır. YAYINDAN ÖNCE: dev girişi silinecek,
// saklama yeniden sessionStorage olacak (docs/b2b/FAZ1.md "Yayın öncesi").
const KEY = "sita-b2b-staff";

export function getStaff() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "null");
  } catch {
    return null;
  }
}
function saveStaff(s) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // yok say
  }
}
export function clearStaff() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // yok say
  }
}

export class StaffAuthError extends Error {}

async function request(path, { method = "GET", body } = {}) {
  const token = getStaff()?.token;
  const res = await fetch(`${window.location.origin}/api${path}`, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // boş yanıt
  }
  if (res.status === 401) {
    clearStaff();
    throw new StaffAuthError(data?.message || "Oturum süresi doldu.");
  }
  if (!res.ok) throw new Error(data?.message || "Bir hata oluştu.");
  return data;
}

export async function staffLogin(name, password) {
  let user;
  if (!password) {
    const res = await fetch(`${window.location.origin}/b2b-api/dev-staff-login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
    user = await res.json().catch(() => null);
    if (!res.ok) throw new Error(user?.message || "Şifre gerekli.");
  } else {
    user = await request("/login", { method: "POST", body: { name, password } });
  }
  if (!user?.token) throw new Error("Kullanıcı adı veya şifre hatalı.");
  const staff = { token: user.token, id: user.id, name: user.name, role: user.role };
  saveStaff(staff);
  return staff;
}

export const listDealers = () => request("/b2b/dealers");
export const addDealer = (d) => request("/b2b/dealers", { method: "POST", body: d });
export const updateDealer = (id, d) => request(`/b2b/dealers/${encodeURIComponent(id)}`, { method: "PUT", body: d });
export const resetDealerPassword = (id) => request(`/b2b/dealers/${encodeURIComponent(id)}/reset-password`, { method: "POST", body: {} });
const oid = (id) => encodeURIComponent(id);
export const listOrders = () => request("/b2b/orders");
export const getOrder = (id) => request(`/b2b/orders/${oid(id)}`);
export const setOrderStatus = (id, status) => request(`/b2b/orders/${oid(id)}/status`, { method: "PUT", body: { status } });
export const cancelOrder = (id, reason) => request(`/b2b/orders/${oid(id)}/cancel`, { method: "POST", body: { reason } });
export const cancelOrderItem = (id, itemId, reason) => request(`/b2b/orders/${oid(id)}/items/${oid(itemId)}/cancel`, { method: "POST", body: { reason } });
export const restoreOrderItem = (id, itemId) => request(`/b2b/orders/${oid(id)}/items/${oid(itemId)}/restore`, { method: "POST", body: {} });
export const addPayment = (id, amount, method) => request(`/b2b/orders/${oid(id)}/payments`, { method: "POST", body: { amount, method } });
export const shipOrder = (id, items) => request(`/b2b/orders/${oid(id)}/ship`, { method: "POST", body: { items } });
export const setShippingNote = (id, note) => request(`/b2b/orders/${oid(id)}/shipping-note`, { method: "PUT", body: { note } });
export const setItemQty = (id, itemId, qty) => request(`/b2b/orders/${oid(id)}/items/${oid(itemId)}/qty`, { method: "PUT", body: { qty } });
export const listAccounts = () => request("/b2b/accounts");
export const getAccount = (dealerId) => request(`/b2b/accounts/${oid(dealerId)}`);
export const addDealerPayment = (dealerId, body) => request(`/b2b/accounts/${oid(dealerId)}/payments`, { method: "POST", body });
