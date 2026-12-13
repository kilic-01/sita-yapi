import { createClient } from "@supabase/supabase-js";
import WebSocket from "ws";
import { v4 as uuid } from "uuid";
import crypto from "node:crypto";
import os from "node:os";
import { SUPABASE_URL, SUPABASE_SERVICE_KEY } from "./config.js";
import { hashPassword, verifyPassword } from "./auth.js";

// Electron'un Ana Süreci (main process) daha eski bir Node.js sürümü
// paketler ve global bir "WebSocket" tanımlamaz — Supabase Realtime (anlık
// değişiklik akışı) buna ihtiyaç duyuyor. "ws" paketiyle dolduruyoruz.
if (typeof globalThis.WebSocket === "undefined") {
  globalThis.WebSocket = WebSocket;
}

let supabase;
let onChangeCallback = null;
let onSyncStatusCallback = null;

// Wi-Fi değişimi/IP yenileme gibi bir ağ kopmasından sonra, Node'un fetch
// altyapısının (undici) keep-alive havuzunda kalan eski bağlantılar ölü
// kalıp "TypeError: fetch failed" ile başarısız olmaya devam edebiliyor —
// uygulama yeniden başlatılana kadar HER istek aynı şekilde patlıyordu (bkz.
// "quotes:add" sırasında görülen, sadece programı kapatıp açınca düzelen
// hata). Bu seviyede TEK bir deneme daha yapmak genelde yeterli: ikinci
// deneme havuzdan taze bir bağlantı açıyor. Supabase istemcisinin TÜM
// isteklerinden geçen tek nokta burası olduğu için düzeltme de burada.
async function fetchWithRetry(url, options) {
  try {
    return await fetch(url, options);
  } catch (err) {
    if (err instanceof TypeError) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return fetch(url, options);
    }
    throw err;
  }
}

// `userDataPath` artık kullanılmıyor (veri yerel dosya yerine Supabase'de
// tutuluyor) — main.js/server/index.js ile aynı çağrı imzasını korumak için
// parametre olarak duruyor.
export async function initDb(_userDataPath) {
  supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    global: { fetch: fetchWithRetry },
  });
  subscribeToRealtime();
  subscribeToTvChannel();
}

// Herhangi bir tabloda (başka bir bilgisayardan dahil) değişiklik olduğunda
// çağrılacak fonksiyonu kaydeder — main.js bunu renderer'a iletmek için kullanır.
export function onChange(callback) {
  onChangeCallback = callback;
  // Yalnız masaüstü bu fonksiyonu çağırır (mobil API sunucusu çağırmaz):
  // bağlantı bekçisi ve kaçan değişiklikleri tamamlama yalnız orada çalışır.
  startSyncSafetyNet();
}

// ---------- Senkron güvenlik ağı (masaüstü) ----------
// Sorun: Realtime WebSocket'i bazen SESSİZCE ölüyor (uyku, ağ değişimi,
// sunucu tarafı zaman aşımı) — hata olayı gelmediği için otomatik yeniden
// bağlanma tetiklenmiyor ve başka cihazdan (ör. iOS) yapılan değişiklikler
// ancak program kapatılıp açılınca görünüyordu.
//  1) Bekçi: dakikada bir bağlantı gerçekten açık ve kanal "joined" mı bakar;
//     değilse yeniden bağlanır.
//  2) Tamamlama: 90 sn'de bir, değişiklik zamanı sütunu olan tablolarda
//     yalnız son kontrolden beri değişen satırları sorar (tüm tabloyu değil);
//     Realtime'ın kaçırdığı bir değişiklik varsa renderer'a aynı "data:changed"
//     olayıyla iletir. Realtime'dan zaten gelenler tekrar gönderilmez.
const DELTA_TABLES = {
  appointments: "updatedAt",
  stockItems: "updatedAt",
  quotes: "updatedAt",
  pendingParts: "updatedAt",
  partCheckouts: "updatedAt",
  feeEntries: "updatedAt",
  fuelTransactions: "updatedAt",
  messages: "createdAt",
  activityLog: "createdAt",
};
// Saatleri biraz farklı cihazların yazdığı zaman damgaları kaçmasın diye
// her sorgu son görülen zamandan 2 dk geriden başlar (tekrarlar ayıklanır).
const DELTA_OVERLAP_MS = 2 * 60 * 1000;
const DELTA_INTERVAL_MS = 90 * 1000;
const WATCHDOG_INTERVAL_MS = 60 * 1000;
const deltaWatermark = {}; // tablo -> en son görülen zaman (ISO)
const deltaSeen = {}; // tablo -> Set("id|zaman")
let safetyNetStarted = false;

function markSeen(table, row) {
  const col = DELTA_TABLES[table];
  if (!col || !row?.id || !row[col]) return false;
  const key = `${row.id}|${row[col]}`;
  const seen = (deltaSeen[table] ||= new Set());
  if (seen.has(key)) return false;
  seen.add(key);
  if (seen.size > 2000) {
    // Bellek sınırı: en eski yarısını at (Set ekleme sırasını korur).
    const drop = [...seen].slice(0, 1000);
    for (const k of drop) seen.delete(k);
  }
  if (!deltaWatermark[table] || row[col] > deltaWatermark[table]) deltaWatermark[table] = row[col];
  return true;
}

async function initDeltaWatermarks() {
  for (const [table, col] of Object.entries(DELTA_TABLES)) {
    try {
      const { data } = await supabase.from(table).select(col).order(col, { ascending: false }).limit(1);
      // Tablo boşsa "şimdi"den başla.
      deltaWatermark[table] = data?.[0]?.[col] || new Date().toISOString();
    } catch {
      // Bir sonraki turda tekrar denenir.
    }
  }
}

export async function catchUpMissedChanges() {
  if (!supabase || !onChangeCallback) return;
  for (const [table, col] of Object.entries(DELTA_TABLES)) {
    const wm = deltaWatermark[table];
    if (!wm) continue;
    try {
      const since = new Date(Date.parse(wm) - DELTA_OVERLAP_MS).toISOString();
      const { data, error } = await supabase.from(table).select("*").gt(col, since).order(col).limit(500);
      if (error || !data?.length) continue;
      const fresh = data.filter((row) => markSeen(table, row));
      if (fresh.length === 0) continue;
      if (table === "appointments") {
        // Renderer satır bazında işler: INSERT yoksa ekler, UPDATE varsa değiştirir.
        for (const row of fresh) {
          onChangeCallback(table, { eventType: "INSERT", new: row });
          onChangeCallback(table, { eventType: "UPDATE", new: row });
        }
      } else {
        // Diğer tablolarda renderer tabloyu yeniden çeker — bir kez yeter.
        onChangeCallback(table, { eventType: "UPDATE" });
      }
    } catch {
      // Ağ hatası: bir sonraki turda tekrar denenir.
    }
  }
}

function realtimeLooksDead() {
  if (!supabase?.realtime?.isConnected()) return true;
  if (realtimeChannels.size === 0) return true;
  for (const channel of realtimeChannels.values()) if (channel.state !== "joined") return true;
  return false;
}

function startSyncSafetyNet() {
  if (safetyNetStarted) return;
  safetyNetStarted = true;
  initDeltaWatermarks();
  setInterval(() => {
    if (supabase && realtimeLooksDead()) subscribeToRealtime();
  }, WATCHDOG_INTERVAL_MS).unref?.();
  setInterval(() => {
    catchUpMissedChanges();
  }, DELTA_INTERVAL_MS).unref?.();
}

// Realtime kanalının bağlantı durumu değiştiğinde ("SUBSCRIBED",
// "TIMED_OUT", "CHANNEL_ERROR", "CLOSED") çağrılacak fonksiyonu kaydeder —
// header'daki bağlantı göstergesi (bkz. src/components/Header.jsx) için.
export function onSyncStatusChange(callback) {
  onSyncStatusCallback = callback;
}

const REALTIME_TABLES = [
  "appointments",
  "technicians",
  "officeStaff",
  "holidays",
  "vehicles",
  "suppliers",
  "depots",
  "stockItems",
  "settings",
  "users",
  "quotes",
  "messages",
  "activityLog",
  "incomingOrders",
  "pendingParts",
  "partCheckouts",
  "feeEntries",
  "fuelTransactions",
  "stockItemDepots",
];

let realtimeChannel = null;
let reconnectTimer = null;

// Supabase Realtime kanalının kendi "rejoin" mekanizması (Phoenix
// kanallarının standart davranışı) var, ama pratikte laptop uyku/uyanma,
// ofis Wi-Fi'ının kısa kesintileri ya da NAT/firewall'ın boşta duran bir
// TCP bağlantısını sessizce düşürmesi gibi durumlarda bu kendi kendine
// toparlanma ya ÇOK GEÇ tetikleniyor ya da hiç tetiklenmiyor — dispatcher
// diğer bilgisayarlarda yeni/değişen randevuları göremeyip elle "reload"
// atmak zorunda kalıyordu (bkz. Header.jsx'teki "Bağlantı sorunu — yeniden
// deneniyor" göstergesi: UI zaten otomatik toparlanmayı VAAT EDİYORDU ama
// bunu gerçekten yapan kod hiç yoktu). Bu yüzden durum CHANNEL_ERROR/
// TIMED_OUT/CLOSED olduğunda kütüphaneyi beklemek yerine kanalı KENDİMİZ
// birkaç saniye sonra sıfırdan kurup yeniden abone oluyoruz.
// Her tablo AYRI kanaldan dinlenir. Eskiden 19 tablo tek kanaldaydı: içlerinden
// biri (ör. fuelTransactions) Supabase'de Realtime'a açık değilse sunucu
// kanalı "SUBSCRIBED" gösterip postgres_changes uzantısını tümden hatayla
// kapatıyordu — HİÇBİR tablonun değişikliği gelmiyor, başka cihazdan (iOS)
// yapılanlar ancak program yeniden açılınca görünüyordu.
// Realtime'a açık olmayan tablo bir kez tespit edilip kayda geçer ve
// bağlantı durumunu (header'daki gösterge) bozmaz.
const realtimeChannels = new Map(); // tablo -> kanal
const realtimeDisabledTables = new Set();
const realtimeTableStatus = new Map(); // tablo -> son durum

function reportRealtimeStatus() {
  const active = REALTIME_TABLES.filter((t) => !realtimeDisabledTables.has(t));
  const statuses = active.map((t) => realtimeTableStatus.get(t));
  if (statuses.some((st) => st === "CHANNEL_ERROR" || st === "TIMED_OUT" || st === "CLOSED")) {
    onSyncStatusCallback?.(statuses.find((st) => st === "CHANNEL_ERROR" || st === "TIMED_OUT" || st === "CLOSED"));
  } else if (statuses.every((st) => st === "SUBSCRIBED")) {
    onSyncStatusCallback?.("SUBSCRIBED");
  }
}

function subscribeToRealtime() {
  clearTimeout(reconnectTimer);
  // Önce haritadan çıkarılır, SONRA kapatılır: removeChannel eski kanalın
  // subscribe geri çağrısını "CLOSED" ile çağırır; harita boşaltılmadan
  // kapatılırsa bu, yeni bir yeniden bağlanmayı tetikliyor ve kanallar her 5
  // saniyede bir kapanıp açılan bir döngüye giriyordu (2026-11-17).
  const old = [...realtimeChannels.values()];
  realtimeChannels.clear();
  for (const channel of old) supabase.removeChannel(channel);
  realtimeTableStatus.clear();
  for (const table of REALTIME_TABLES) {
    if (realtimeDisabledTables.has(table)) continue;
    const channel = supabase.channel(`db-changes-${table}`);
    channel.on("postgres_changes", { event: "*", schema: "public", table }, (payload) => {
      // Realtime'dan gelen satır "görüldü" sayılır, tamamlama turunda tekrar gönderilmez.
      if (payload?.new) markSeen(table, payload.new);
      onChangeCallback?.(table, payload);
    });
    // Tablo Realtime'a açık değilse sunucu bunu "system" mesajıyla bildirir.
    channel.on("system", {}, (msg) => {
      if (msg?.status === "error" && msg?.extension === "postgres_changes") {
        if (!realtimeDisabledTables.has(table)) {
          console.warn(`[realtime] "${table}" tablosu Supabase'de Realtime'a açık değil; bu tablo yalnız tamamlama turlarıyla güncellenecek.`);
        }
        realtimeDisabledTables.add(table);
        realtimeTableStatus.delete(table);
        supabase.removeChannel(channel);
        realtimeChannels.delete(table);
        reportRealtimeStatus();
      }
    });
    channel.subscribe((status) => {
      // Yerine yenisi kurulmuş (ya da kapatılmış) eski kanalın olayları yok sayılır.
      if (realtimeChannels.get(table) !== channel) return;
      if (realtimeDisabledTables.has(table)) return;
      realtimeTableStatus.set(table, status);
      reportRealtimeStatus();
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(subscribeToRealtime, 5000);
      }
    });
    realtimeChannels.set(table, channel);
  }
  realtimeChannel = realtimeChannels.get("appointments") || null;
}

// Sistem uykudan uyandığında (ör. laptop kapağı açıldığında) mevcut
// WebSocket bağlantısı sunucu tarafında çoktan zaman aşımına uğramış
// olabilir ama işletim sistemi bunu henüz "kapandı" olarak bildirmemiş
// olabilir — bu durumda yukarıdaki hata tabanlı otomatik yeniden bağlanma
// hiç tetiklenmeyebilir. main.js'teki powerMonitor "resume" olayı bunu
// beklemeden bağlantıyı hemen tazeler.
export function forceReconnectRealtime() {
  if (supabase) {
    subscribeToRealtime();
    subscribeToTvChannel();
  }
}

// ---------- TV Yayını (ofisteki Mi Stick'e bağlı TV) ----------
// "Yayınla" butonu ürün bilgisini veritabanına YAZMADAN, Supabase Realtime'ın
// "broadcast" kanalı üzerinden TV uygulamasına (android/tv) iletir — TV hiçbir
// tabloyu okumaz, göstereceği her şey mesajın içinde gelir. Broadcast
// mesajları kalıcı değil: TV sonradan açılır/yeniden bağlanırsa "hello"
// gönderir, o an yayın yapan bilgisayar son ürünü tekrar yollar. Başka bir
// bilgisayar yayını devraldığında (ya da durdurduğunda) bu bilgisayarın
// "şu an yayındayım" durumu temizlenir ki iki bilgisayar aynı anda cevap vermesin.
const TV_CHANNEL = "tv-yayin";
let tvChannel = null;
let tvReconnectTimer = null;
let currentTvPayload = null;
let onTvStateCallback = null;
// Başka bir bilgisayarın / telefonun (sunucu üzerinden) şu an TV'deki yayını —
// bu bilgisayarda durdurma düğmesi olmadan şerit olarak gösterilir.
let remoteTvPayload = null;
let onTvRemoteCallback = null;
// Birden fazla TV: yayınlar seçilen TV'ye (kimliği) ya da hepsine (null) gider.
let tvTarget = null;
// Bağlı TV'ler (Supabase presence): [{ tvId, name, mode, version }]
let onlineTvs = [];
let onTvPresenceCallback = null;
// Kişisel veri içeren, yalnız "ofis" modundaki TV'lerde gösterilen yayınlar.
const OFFICE_ONLY_KINDS = new Set(["routes", "dashboard"]);
// Yayın gönderildikten sonra TV'nin "shown" onayı için beklenen süre. Onay
// vermeyen (eski sürüm) TV'ler için beklenmez, sadece bağlı olmaları aranır.
const TV_ACK_TIMEOUT_MS = 6000;
const tvAckListeners = new Set();
let tvPresenceSynced = false;

export function onTvStateChange(callback) {
  onTvStateCallback = callback;
}

export function onTvRemoteStateChange(callback) {
  onTvRemoteCallback = callback;
}

export function getRemoteTvPayload() {
  return remoteTvPayload;
}

function setRemoteTvPayload(payload) {
  remoteTvPayload = payload;
  onTvRemoteCallback?.(payload);
}

export function onTvPresenceChange(callback) {
  onTvPresenceCallback = callback;
}

export function getOnlineTvs() {
  return onlineTvs;
}

export function setTvTarget(tvId) {
  tvTarget = tvId || null;
}

export function getTvTarget() {
  return tvTarget;
}

// Ayarlar > TV Ekranları — settings tablosunda "tvDevices" anahtarı altında
// { [tvId]: { name, mode, workStart, workEnd, dimOutside, offDays } }.
async function getTvDevices() {
  const settings = await getSettings();
  // settings.value metin sütunu — nesne JSON olarak saklanır.
  try {
    const raw = settings.tvDevices;
    return (typeof raw === "string" ? JSON.parse(raw) : raw) || {};
  } catch {
    return {};
  }
}

async function sendTvConfigTo(tvId) {
  const devices = await getTvDevices();
  const cfg = devices[tvId];
  if (!cfg || !tvChannel) return;
  await tvChannel.send({ type: "broadcast", event: "config", payload: { tvId, ...cfg } });
}

// ---------- Özel gün mesajları ----------
// Tatil listesindeki (Ayarlar > Resmi ve Dini Tatiller) günler + sabit/
// hesaplanan özel günler; önümüzdeki bir yıl gönderilir, TV cihazda saklar.
function isoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Ayın n. pazarı (Anneler Günü: Mayıs'ın 2., Babalar Günü: Haziran'ın 3. pazarı).
function nthSunday(year, month, n) {
  const d = new Date(year, month, 1);
  d.setDate(1 + ((7 - d.getDay()) % 7) + (n - 1) * 7);
  return d;
}

// TV'de mesajın yanında Türk bayrağı gösterilen resmi günler: milli bayramlar,
// 1 Mayıs ve 15 Temmuz. Dini bayramlar ve Yılbaşı hariç.
const FLAG_DAYS =
  /ulusal egemenlik|gençlik ve spor|zafer bayram|cumhuriyet bayram|emek ve dayanışma|işçi bayram|1 mayıs|demokrasi ve milli birlik|15 temmuz/i;

// Mesajın gövdesi — TV'de önüne günün tarihi eklenir: "30 Ağustos Zafer
// Bayramımız Kutlu Olsun." (10 Kasım, 24 Kasım, 1 Ocak, Anneler/Babalar
// Günü hariç — bkz. buildSpecialDays). Bayramlar "-ımız" (hepimizin), kişilere hitap eden
// günler (Öğretmenler, Anneler…) "Gününüz"; anma günleri kutlanmaz.
function holidayGreeting(name) {
  const clean = String(name || "").replace(/^\d+\s+\S+\s+/, "").trim() || String(name || "").trim();
  if (/arife/i.test(clean)) return "";
  if (/yılbaşı/i.test(clean)) return "Yeni Yılınız Kutlu Olsun.";
  if (/demokrasi ve milli birlik/i.test(clean)) return "Şehitlerimizi Rahmetle Anıyoruz.";
  if (/Bayramı$/.test(clean)) return `${clean.replace(/Bayramı$/, "Bayramımız")} Kutlu Olsun.`;
  if (/Günü$/.test(clean)) return `${clean.replace(/Günü$/, "Gününüz")} Kutlu Olsun.`;
  return `${clean} Kutlu Olsun.`;
}

const dayMonth = new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "long" });

export async function buildSpecialDays() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const until = new Date(today);
  until.setFullYear(until.getFullYear() + 1);
  const days = new Map();
  const add = (date, text, flag = false, withDate = true) => {
    if (text && date >= today && date < until && !days.has(isoDate(date))) days.set(isoDate(date), { text, flag, withDate });
  };
  for (const h of await getHolidays()) {
    if (!h.startDate) continue;
    const text = holidayGreeting(h.name);
    const flag = FLAG_DAYS.test(h.name || "");
    // Tekrarlanan (her yıl aynı gün) tatiller bu yıla ve gelecek yıla taşınır.
    const shifts = h.recurring ? [today.getFullYear(), today.getFullYear() + 1] : [null];
    for (const year of shifts) {
      const start = new Date(`${h.startDate}T00:00:00`);
      const end = new Date(`${h.endDate || h.startDate}T00:00:00`);
      if (year !== null) {
        const span = end.getFullYear() - start.getFullYear();
        start.setFullYear(year);
        end.setFullYear(year + span);
      }
      const withDate = !/yılbaşı/i.test(h.name || "");
      for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) add(new Date(d), text, flag, withDate);
    }
  }
  for (const y of [today.getFullYear(), today.getFullYear() + 1]) {
    add(new Date(y, 0, 1), "Yeni Yılınız Kutlu Olsun.", false, false);
    add(new Date(y, 2, 8), "Dünya Kadınlar Gününüz Kutlu Olsun.");
    add(nthSunday(y, 4, 2), "Anneler Gününüz Kutlu Olsun.", false, false);
    add(nthSunday(y, 5, 3), "Babalar Gününüz Kutlu Olsun.", false, false);
    add(new Date(y, 10, 24), "Öğretmenler Gününüz Kutlu Olsun.", false, false);
    add(new Date(y, 10, 10), "Ulu Önder Atatürk'ü Saygı ve Özlemle Anıyoruz.", false, false);
  }
  return [...days]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, { withDate, ...d }]) => ({
      date,
      ...d,
      text: withDate ? `${dayMonth.format(new Date(`${date}T00:00:00`))} ${d.text}` : d.text,
    }));
}

// ---------- TV vitrin sayfaları (haftanın ürünü, koleksiyonlar, hizmetlerimiz) ----------
// settings."tvShowcase" = JSON { config, payload } — config Ayarlar formu, payload
// TV'ye giden hazır içerik (handlers.saveTvShowcase siteden derler).
export async function getTvShowcase() {
  const settings = await getSettings();
  try {
    const raw = settings.tvShowcase;
    return (typeof raw === "string" ? JSON.parse(raw) : raw) || {};
  } catch {
    return {};
  }
}

export async function saveTvShowcase(value, actingUserId) {
  await updateSettings({ tvShowcase: JSON.stringify(value) }, actingUserId);
  await sendShowcase();
}

// Haftanın ürünü görselleri: herkese açık "tv-media" kovasına içerik
// özetiyle adlandırılarak yüklenir (aynı görsel iki kez yer kaplamaz). Kova
// yoksa ilk yüklemede oluşturulur.
const TV_MEDIA_BUCKET = "tv-media";
const TV_IMAGE_MAX_BYTES = 3 * 1024 * 1024;

export async function uploadTvImage(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(String(dataUrl || ""));
  if (!m) throw new Error("Görsel okunamadı (JPEG, PNG ya da WebP olmalı).");
  const buffer = Buffer.from(m[2], "base64");
  if (buffer.length > TV_IMAGE_MAX_BYTES) throw new Error("Görsel çok büyük (3 MB üstü).");
  const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[m[1]];
  const path = `featured/${crypto.createHash("sha1").update(buffer).digest("hex")}.${ext}`;
  const upload = () => supabase.storage.from(TV_MEDIA_BUCKET).upload(path, buffer, { contentType: m[1], upsert: true });
  let { error } = await upload();
  if (error && /not found/i.test(error.message)) {
    const created = await supabase.storage.createBucket(TV_MEDIA_BUCKET, { public: true });
    if (created.error && !/already exists/i.test(created.error.message)) throw new Error(created.error.message);
    ({ error } = await upload());
  }
  if (error) throw new Error(`Görsel yüklenemedi: ${error.message}`);
  return supabase.storage.from(TV_MEDIA_BUCKET).getPublicUrl(path).data.publicUrl;
}

async function sendShowcase() {
  if (!tvChannel) return;
  const { payload } = await getTvShowcase();
  if (payload) await tvChannel.send({ type: "broadcast", event: "showcase", payload });
}

async function sendSpecialDays() {
  if (!tvChannel) return;
  await tvChannel.send({ type: "broadcast", event: "specialDays", payload: { days: await buildSpecialDays() } });
}

export async function saveTvDevice(tvId, cfg, actingUserId) {
  const devices = await getTvDevices();
  devices[tvId] = { ...devices[tvId], ...cfg };
  await updateSettings({ tvDevices: JSON.stringify(devices) }, actingUserId);
  await sendTvConfigTo(tvId);
  return devices;
}

// Ayarlar > TV Ekranları "Güncellemeleri kontrol et": TV'ler GitHub'daki
// yeni sürüme hemen bakar (normalde açılışta ve 6 saatte bir).
export async function requestTvUpdateCheck() {
  if (!tvChannel) throw new Error("TV kanalına bağlı değil.");
  await tvChannel.send({ type: "broadcast", event: "update", payload: {} });
}

export async function listTvDevices() {
  const pairedIds = await listPairedTvIds().catch(() => null);
  return { devices: await getTvDevices(), online: onlineTvs, pairing: pendingPairings(), paired: pairedIds };
}

// ---------- TV eşleştirme ----------
// Her TV, Supabase Auth'ta kendine ait bir hesapla (app_metadata.role = "tv")
// özel "tv-yayin" kanalına girer; APK'da gizli değer yoktur. Eşleşmemiş TV
// ekranda 6 haneli kod gösterir ve açık "tv-eslestirme" kanalına kendi geçici
// P-256 açık anahtarıyla "pair-request" yollar. Yönetici Ayarlar > TV
// Ekranları'nda aynı kodu görüp onaylayınca masaüstü TV hesabını oluşturur
// (rastgele şifre) ve bilgileri yalnız o TV'nin çözebileceği şekilde
// (ECDH + AES-256-GCM) "pair-grant" olarak yollar. Kod, açık anahtarın
// özetinden türer: araya giren biri kendi anahtarını koyarsa farklı kod çıkar.
const TV_PAIRING_CHANNEL = "tv-eslestirme";
const TV_PAIR_INFO = "sita-tv-eslestirme-v1";
const TV_EMAIL_DOMAIN = "tv.sita-yapi.invalid";
const PAIRING_TTL_MS = 20_000;
const MAX_PAIRING_REQUESTS = 20;
let tvPairingChannel = null;
let tvPairingWatching = false;
let onTvPairingCallback = null;
let pairingPruneTimer = null;
// `${tvId}:${code}` → { tvId, pub, code, name, version, seenAt }
const pairingRequests = new Map();
// Onaylanan istek için gönderilen bilgi; TV kaçırıp tekrar isterse yeniden yollanır.
const recentGrants = new Map();

export function tvPairingCode(pubB64) {
  const h = crypto.createHash("sha256").update(Buffer.from(pubB64, "base64")).digest();
  return String(h.readUInt32BE(0) % 1_000_000).padStart(6, "0");
}

function tvEmail(tvId) {
  return `tv-${String(tvId).toLowerCase()}@${TV_EMAIL_DOMAIN}`;
}

function pendingPairings() {
  return [...pairingRequests.values()]
    .sort((a, b) => a.tvId.localeCompare(b.tvId))
    .map(({ tvId, code, name, version }) => ({ tvId, code, name, version }));
}

function emitPairings() {
  onTvPairingCallback?.(pendingPairings());
}

export function onTvPairingChange(callback) {
  onTvPairingCallback = callback;
}

// Yalnız masaüstü çağırır (main.js); mobil API sunucusu TV eşleştirmez.
export function watchTvPairing() {
  tvPairingWatching = true;
  if (tvPairingChannel) return;
  const channel = supabase.channel(TV_PAIRING_CHANNEL, { config: { broadcast: { self: false, ack: true } } });
  channel.on("broadcast", { event: "pair-request" }, ({ payload }) => {
    const tvId = String(payload?.tvId || "").toLowerCase();
    const pub = String(payload?.pub || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(tvId)) return;
    if (pub.length < 80 || pub.length > 200 || !/^[A-Za-z0-9+/=]+$/.test(pub)) return;
    const code = tvPairingCode(pub);
    const key = `${tvId}:${code}`;
    const grant = recentGrants.get(key);
    if (grant && Date.now() - grant.at < 120_000) {
      channel.send({ type: "broadcast", event: "pair-grant", payload: grant.payload }).catch(() => {});
      return;
    }
    const isNew = !pairingRequests.has(key);
    if (isNew && pairingRequests.size >= MAX_PAIRING_REQUESTS) return;
    pairingRequests.set(key, {
      tvId,
      pub,
      code,
      name: String(payload?.name || "TV").slice(0, 40),
      version: String(payload?.version || "").slice(0, 20),
      seenAt: Date.now(),
    });
    if (isNew) emitPairings();
  });
  channel.subscribe((status) => {
    if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
      if (tvPairingChannel === channel) {
        tvPairingChannel = null;
        setTimeout(() => tvPairingWatching && watchTvPairing(), 5000);
      }
    }
  });
  tvPairingChannel = channel;
  clearInterval(pairingPruneTimer);
  pairingPruneTimer = setInterval(() => {
    let changed = false;
    for (const [key, r] of pairingRequests) {
      if (Date.now() - r.seenAt > PAIRING_TTL_MS) {
        pairingRequests.delete(key);
        changed = true;
      }
    }
    for (const [key, g] of recentGrants) if (Date.now() - g.at > 120_000) recentGrants.delete(key);
    if (changed) emitPairings();
  }, 5000);
}

async function listTvAuthUsers() {
  const users = [];
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`TV hesapları okunamadı: ${error.message}`);
    users.push(...data.users.filter((u) => u.email?.endsWith(`@${TV_EMAIL_DOMAIN}`)));
    if (data.users.length < 200) break;
  }
  return users;
}

async function listPairedTvIds() {
  return (await listTvAuthUsers()).map((u) => u.app_metadata?.tvId).filter(Boolean);
}

function encryptForTv(pubB64, tvId, plaintext) {
  const tvKey = crypto.createPublicKey({ key: Buffer.from(pubB64, "base64"), format: "der", type: "spki" });
  if (tvKey.asymmetricKeyType !== "ec" || tvKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("TV'nin anahtarı geçersiz.");
  }
  const eph = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: tvKey });
  const key = crypto.createHash("sha256").update(shared).update(TV_PAIR_INFO).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(tvId, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return {
    epk: eph.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    iv: iv.toString("base64"),
    ct: ct.toString("base64"),
  };
}

export async function approveTvPairing(tvId, code) {
  tvId = String(tvId || "").toLowerCase();
  const key = `${tvId}:${code}`;
  const req = pairingRequests.get(key);
  if (!req) throw new Error("Eşleştirme isteği bulunamadı — TV açık mı ve kod ekranda görünüyor mu kontrol edin.");
  if (!tvPairingChannel) throw new Error("Eşleştirme kanalına bağlı değil — internet bağlantısını kontrol edin.");
  const email = tvEmail(tvId);
  const password = crypto.randomBytes(32).toString("base64url");
  const attrs = { password, email_confirm: true, app_metadata: { role: "tv", tvId } };
  const existing = (await listTvAuthUsers()).find((u) => u.email?.toLowerCase() === email);
  const { error } = existing
    ? await supabase.auth.admin.updateUserById(existing.id, attrs)
    : await supabase.auth.admin.createUser({ email, ...attrs });
  if (error) throw new Error(`TV hesabı oluşturulamadı: ${error.message}`);
  const payload = { tvId, code, ...encryptForTv(req.pub, tvId, JSON.stringify({ email, password })) };
  const result = await tvPairingChannel.send({ type: "broadcast", event: "pair-grant", payload });
  if (result !== "ok") throw new Error("TV'ye ulaşılamadı — internet bağlantısını kontrol edin.");
  recentGrants.set(key, { at: Date.now(), payload });
  for (const k of [...pairingRequests.keys()]) if (k.startsWith(`${tvId}:`)) pairingRequests.delete(k);
  emitPairings();
}

// TV hesabını siler; TV'ye de özel kanaldan haber verilir, ekranı eşleştirmeye döner.
// (Silinen hesabın elindeki erişim anahtarı en geç 1 saatte geçersizleşir.)
export async function unpairTv(tvId) {
  tvId = String(tvId || "").toLowerCase();
  const user = (await listTvAuthUsers()).find((u) => u.email?.toLowerCase() === tvEmail(tvId));
  if (tvChannel) await tvChannel.send({ type: "broadcast", event: "unpair", payload: { target: tvId } }).catch(() => {});
  if (user) {
    const { error } = await supabase.auth.admin.deleteUser(user.id);
    if (error) throw new Error(`TV hesabı silinemedi: ${error.message}`);
  }
}

// Başka bir bilgisayarın yayını bu bilgisayarınkini ancak aynı TV'ye (ya da
// tüm TV'lere) gidiyorsa devralmış sayılır.
function overlaps(otherTarget) {
  if (!currentTvPayload) return false;
  const mine = currentTvPayload.target ?? null;
  return mine === null || (otherTarget ?? null) === null || mine === otherTarget;
}

function setCurrentTvPayload(payload) {
  currentTvPayload = payload;
  onTvStateCallback?.(payload);
  // Bu bilgisayar yayına başladıysa başkasının (artık geçersiz) yayın şeridi kalkar.
  if (payload && remoteTvPayload && overlapsRemote(payload.target)) setRemoteTvPayload(null);
}

function overlapsRemote(otherTarget) {
  if (!remoteTvPayload) return false;
  const theirs = remoteTvPayload.target ?? null;
  return theirs === null || (otherTarget ?? null) === null || theirs === otherTarget;
}

function subscribeToTvChannel() {
  clearTimeout(tvReconnectTimer);
  // Eski kanal önce bırakılır, sonra kapatılır — bkz. subscribeToRealtime: kapanan
  // eski kanalın "CLOSED" olayı yeniden bağlanmayı tetikleyip kanalı her 5 sn'de
  // bir yeniden kuran bir döngü başlatıyordu; TV'nin "gösterildi" onayı bu arada
  // kayboluyor, yayın "TV gösteremedi" diye geri çekiliyordu (2026-11-17).
  const old = tvChannel;
  tvChannel = null;
  if (old) supabase.removeChannel(old);
  // ÖZEL kanal: Supabase'de realtime.messages RLS politikası yalnız eşleştirilmiş
  // TV hesaplarına (app_metadata.role = "tv") izin verir; masaüstü/sunucu servis
  // anahtarıyla bağlanır. Aynı adlı açık kanal tamamen ayrıdır — anahtarı bilen
  // biri açık "tv-yayin"a girse de TV'lere ulaşamaz (bkz. docs/TV-ESLESTIRME.md).
  const channel = supabase.channel(TV_CHANNEL, { config: { private: true, broadcast: { ack: true } } });
  channel.on("broadcast", { event: "show" }, ({ payload }) => {
    if (overlaps(payload?.target)) setCurrentTvPayload(null);
    if (payload?.kind || payload?.product) setRemoteTvPayload(payload);
  });
  channel.on("broadcast", { event: "clear" }, ({ payload }) => {
    if (overlaps(payload?.target)) setCurrentTvPayload(null);
    if (overlapsRemote(payload?.target)) setRemoteTvPayload(null);
  });
  // Sonradan açılan bilgisayar "şu an yayında olan var mı" diye sorar; yayını
  // yapan (masaüstü ya da mobil API sunucusu) "onair" ile cevaplar. TV bu iki
  // olayı tanımaz, yok sayar.
  channel.on("broadcast", { event: "onair-query" }, () => {
    if (currentTvPayload) channel.send({ type: "broadcast", event: "onair", payload: currentTvPayload }).catch(() => {});
  });
  channel.on("broadcast", { event: "onair" }, ({ payload }) => {
    if (!currentTvPayload && !remoteTvPayload && (payload?.kind || payload?.product)) setRemoteTvPayload(payload);
  });
  // TV (yeniden) bağlandı: ayarlarını ve — bu TV'ye gidiyorsa — yayındaki içeriği yolla.
  // Canlı mobil API sunucusunda kapalı (Dockerfile: SITA_TV_AUTORESPOND=off): TV'yi
  // yalnız masaüstü yönetir, sunucu yalnız iOS'un açık "TV'de göster" isteklerini
  // yayınlar. Masaüstünde bu değişken yoktur, davranış değişmez.
  channel.on("broadcast", { event: "hello" }, ({ payload }) => {
    if (process.env.SITA_TV_AUTORESPOND === "off") return;
    const tvId = payload?.tvId;
    if (tvId) sendTvConfigTo(tvId).catch(() => {});
    sendSpecialDays().catch(() => {});
    sendShowcase().catch(() => {});
    const target = currentTvPayload?.target ?? null;
    if (currentTvPayload && (target === null || target === tvId)) {
      channel.send({ type: "broadcast", event: "show", payload: currentTvPayload });
    }
  });
  // TV yayını ekrana aldı (bkz. waitForTvAck).
  channel.on("broadcast", { event: "shown" }, ({ payload }) => {
    for (const listener of tvAckListeners) listener(payload);
  });
  channel.on("presence", { event: "sync" }, () => {
    const state = channel.presenceState();
    tvPresenceSynced = true;
    onlineTvs = Object.values(state)
      .flat()
      .filter((p) => p?.tvId)
      .map(({ tvId, name, mode, version, ack }) => ({ tvId, name, mode, version, ack: ack === true }));
    onTvPresenceCallback?.(onlineTvs);
  });
  tvPresenceSynced = false;
  tvChannel = channel;
  channel.subscribe((status) => {
    if (tvChannel !== channel) return;
    if (status === "SUBSCRIBED") {
      channel.send({ type: "broadcast", event: "onair-query", payload: {} }).catch(() => {});
    }
    if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
      clearTimeout(tvReconnectTimer);
      tvReconnectTimer = setTimeout(subscribeToTvChannel, 5000);
    }
  });
}

// Kanala yeni katıldıysak (ör. test sunucusu yeni açıldı) bağlı TV listesi
// (presence) birkaç yüz ms sonra gelir — "bağlı TV yok" demeden önce bekle.
async function waitForTvPresence() {
  if (!tvChannel) subscribeToTvChannel();
  const deadline = Date.now() + 4000;
  while (!tvPresenceSynced && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
  }
}

// Yayının gideceği, şu an bağlı TV'ler (hedef ve ofis/mağaza moduna göre).
async function expectedTvsFor(kind) {
  await waitForTvPresence();
  let tvs = onlineTvs.filter((t) => !tvTarget || t.tvId === tvTarget);
  if (OFFICE_ONLY_KINDS.has(kind)) {
    const devices = await getTvDevices();
    tvs = tvs.filter((t) => (devices[t.tvId]?.mode ?? t.mode) === "office");
  }
  return tvs;
}

// Onay verebilen TV'lerden "shown" bekler; onay verenlerin kimliklerini döndürür.
function waitForTvAck(sentAt, tvs) {
  const waiting = new Set(tvs.map((t) => t.tvId));
  const shown = new Set();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      tvAckListeners.delete(listener);
      resolve(shown);
    };
    const listener = (payload) => {
      if (payload?.sentAt !== sentAt || !waiting.has(payload?.tvId)) return;
      shown.add(payload.tvId);
      if (shown.size === waiting.size) finish();
    };
    const timer = setTimeout(finish, TV_ACK_TIMEOUT_MS);
    tvAckListeners.add(listener);
  });
}

async function sendTvEvent(event, payload) {
  if (!tvChannel) subscribeToTvChannel();
  const result = await tvChannel.send({ type: "broadcast", event, payload });
  if (result !== "ok") throw new Error("TV'ye ulaşılamadı — internet bağlantısını kontrol edin.");
}

// "kind" TV'de hangi ekranın açılacağını belirler: "product" (tek ürün) ya
// da "quote" (fiyat teklifi). Eski TV sürümleri "kind" alanını bilmez ama
// "product" alanına baktıkları için ürün yayını onlarda da çalışmaya devam eder.
async function sendToTv(content, actingUserId, entityType, activityText, sentFrom) {
  // Kişisel veri içeren yayınlar mağaza modundaki TV'de gösterilmez (TV de
  // ayrıca reddeder) — gönderen kişi boşuna beklemesin diye burada uyarılır.
  if (OFFICE_ONLY_KINDS.has(content.kind)) {
    const devices = await getTvDevices();
    const isOffice = (tvId) => devices[tvId]?.mode === "office";
    const ok = tvTarget ? isOffice(tvTarget) : onlineTvs.some((t) => isOffice(t.tvId));
    if (!ok) {
      throw new Error(
        tvTarget
          ? "Seçilen TV mağaza modunda — bu içerik yalnız ofis modundaki TV'lerde gösterilir (Ayarlar > TV Ekranları)."
          : "Ofis modunda bağlı TV yok — bu içerik mağaza modundaki TV'lerde gösterilmez (Ayarlar > TV Ekranları)."
      );
    }
  }
  // TV kapalıysa ya da internete bağlı değilse yayın "gönderildi" görünüp ekrana
  // düşmüyordu — gönderen kişi (masaüstü ya da mobil) bunu hemen görsün.
  const expected = await expectedTvsFor(content.kind);
  if (expected.length === 0) {
    throw new Error(
      tvTarget
        ? "Seçilen TV şu an bağlı değil — yayın gösterilemedi. TV'nin açık ve internete bağlı olduğunu kontrol edin."
        : "Bağlı TV yok — yayın gösterilemedi. TV'nin açık ve internete bağlı olduğunu kontrol edin."
    );
  }
  const payload = {
    ...content,
    target: tvTarget,
    sentBy: await actorDisplayName(actingUserId),
    // TV'deki ürün ekranında küçük "Yayınlayan: …" yazısı (macOS'taki ".local" eki atılır).
    // Mobil uygulamadan gelen yayında telefonun adı (bkz. server/index.js /api/tv/broadcast).
    sentFrom: sentFrom || os.hostname().replace(/\.local$/i, ""),
    sentAt: new Date().toISOString(),
  };
  const ackers = expected.filter((t) => t.ack);
  const ackWait = ackers.length ? waitForTvAck(payload.sentAt, ackers) : null;
  await sendTvEvent("show", payload);
  let warning = null;
  if (ackWait) {
    const shown = await ackWait;
    const missed = ackers.filter((t) => !shown.has(t.tvId));
    // Onay verebilen TV'lerin hiçbiri göstermediyse (ve onaysız eski TV yoksa) yayın başarısız.
    if (shown.size === 0 && ackers.length === expected.length) {
      await sendTvEvent("clear", { target: tvTarget }).catch(() => {});
      throw new Error("TV yayını ekrana alamadı — TV'nin internet bağlantısını kontrol edip tekrar deneyin.");
    }
    if (missed.length) {
      warning = `${missed.map((t) => t.name || "TV").join(", ")} yayını gösteremedi — internet bağlantısını kontrol edin.`;
    }
  }
  setCurrentTvPayload(payload);
  await logActivity(actingUserId, entityType, activityText);
  return warning ? { ...payload, warning } : payload;
}

export function broadcastToTv(product, actingUserId, sentFrom) {
  return sendToTv({ kind: "product", product }, actingUserId, "stock",
    `TV'de yayınladı: ${product.code || ""} — ${product.name || ""}`, sentFrom);
}

export function broadcastRoutesToTv(routes, actingUserId) {
  return sendToTv({ kind: "routes", routes }, actingUserId, "appointment",
    `servis rotalarını TV'de yayınladı: ${routes.date || ""}`);
}

export function broadcastDashboardToTv(dashboard, actingUserId) {
  return sendToTv({ kind: "dashboard", dashboard }, actingUserId, "appointment", "günlük özeti TV'de yayınladı");
}

// Yayındaki içeriğin verisi değişince (randevu atandı, teklif düzenlendi,
// pano sayıları değişti) TV'yi tazeler — aynı yayın sayılır: sentAt/hedef
// korunur, TV geçiş animasyonu yapmaz, aktivite kaydı düşülmez. Yalnız bu
// bilgisayarın yayını ve aynı içerik (aynı gün/teklif no) tazelenir.
export async function refreshTvContent(kind, isSame, content) {
  if (currentTvPayload?.kind !== kind || !isSame(currentTvPayload[kind])) return false;
  const payload = { ...currentTvPayload, [kind]: content };
  if (JSON.stringify(payload) === JSON.stringify(currentTvPayload)) return false;
  await sendTvEvent("show", payload);
  currentTvPayload = payload;
  return true;
}

export function broadcastQuoteToTv(quote, actingUserId, sentFrom) {
  return sendToTv({ kind: "quote", quote }, actingUserId, "quote",
    `teklifi TV'de yayınladı: ${quote.quoteNo || ""} (${quote.customerName || ""})`, sentFrom);
}

export async function clearTv() {
  await sendTvEvent("clear", { target: currentTvPayload?.target ?? tvTarget });
  setCurrentTvPayload(null);
}

export function getCurrentTvPayload() {
  return currentTvPayload;
}

// Ayarlar > Güvenlik'teki "Tüm Veriyi Yedekle" butonu için — Supabase
// Pro'nun kendi otomatik günlük yedeğine EK olarak, admin'in istediği an
// kendi bilgisayarına indirebileceği bir anlık görüntü. Şifre/hassas alan
// içeren tablolar (users, suppliers) burada da diğer public API'lerdeki
// gibi temizlenmiş haliyle döner — getUsers()/getSuppliers() zaten bunu
// yapıyor, diğer tablolar için ham selectAll yeterli.
export async function exportAllTables(actingUserId) {
  await requireAdmin(actingUserId, "Tüm veriyi yedekleme");
  const tables = {};
  for (const table of REALTIME_TABLES) {
    if (table === "users") {
      tables[table] = await getUsers();
    } else if (table === "suppliers") {
      tables[table] = await getSuppliers();
    } else {
      tables[table] = await selectAll(table);
    }
  }
  return { exportedAt: new Date().toISOString(), tables };
}

// ---------- Yardımcılar ----------

// Supabase/PostgREST, açık bir .range() verilmezse tek sorguda en fazla
// "db-max-rows" (varsayılan 1000) satır döndürür — üstü sessizce kırpılır,
// hata FIRLATMAZ. stockItems tablosu 1000'i aştığında bu yüzden listenin
// büyük kısmı uygulamada hiç görünmüyordu. Tüm satırları almak için
// sayfa sayfa (PAGE_SIZE'lık bloklar halinde) çekip birleştiriyoruz.
const PAGE_SIZE = 1000;

async function selectAll(table, orderBy) {
  const rows = [];
  let from = 0;
  while (true) {
    let query = supabase.from(table).select("*").range(from, from + PAGE_SIZE - 1);
    if (orderBy) query = query.order(orderBy, { ascending: true });
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return rows;
}

// "Tüm listeyi gönder" deseni (teknisyen/araç/tedarikçi/depo listeleri gibi
// hep küçük kalan koleksiyonlar için) — gelen listede olmayan kayıtları
// siler, geri kalanını upsert eder. lowdb'deki "db.data.X = list" davranışının
// aynısı.
async function replaceTable(table, list) {
  // selectAll() sayfalama yapar — 1000 satırı aşan tablolarda (ör.
  // stockItems) doğrudan .select("id") kullanmak PostgREST'in varsayılan
  // satır limitine takılıp mevcut id kümesini eksik döndürürdü, bu da
  // artık kullanılmayan eski kayıtların silinmemesine yol açardı.
  const existing = await selectAll(table);
  const existingIds = new Set(existing.map((r) => r.id));
  const newIds = new Set(list.map((r) => r.id));
  const toDelete = [...existingIds].filter((id) => !newIds.has(id));
  if (toDelete.length) {
    const { error } = await supabase.from(table).delete().in("id", toDelete);
    if (error) throw new Error(error.message);
  }
  if (list.length) {
    const { error } = await supabase.from(table).upsert(list, { onConflict: "id" });
    if (error) throw new Error(error.message);
  }
  return selectAll(table);
}

function stampCreatedPatch(actingUserId) {
  return {
    createdBy: actingUserId || null,
    createdAt: new Date().toISOString(),
    updatedBy: null,
    updatedAt: null,
  };
}

function stampUpdatedPatch(actingUserId) {
  return actingUserId
    ? { updatedBy: actingUserId, updatedAt: new Date().toISOString() }
    : {};
}

// ---------- Aktivite Kaydı ----------

async function actorDisplayName(actorUserId) {
  if (!actorUserId) return "Sistem";
  const { data } = await supabase.from("users").select("name").eq("id", actorUserId).maybeSingle();
  return data?.name || "Bilinmeyen kullanıcı";
}

// Ayarlar sekmesindeki admin-only bölümlerin (Kullanıcılar, API Anahtarları,
// Güvenlik, Çalışanlar, Tatiller, Tedarikçiler, Aktivite Kaydı) arkasındaki
// yazma/okuma işlemleri için ortak yetki kontrolü — arayüzde buton
// gizlenmesi TEK BAŞINA bir güvenlik sınırı değil, çünkü preload'daki
// window.api.* fonksiyonları renderer'dan doğrudan çağrılabilir
// (deleteStockItemRow'daki mevcut desenle aynı, tek yerde toplanmış hali).
// PostgREST bir sütun bulunamadığında "Could not find the 'X' column of 'Y'
// in the schema cache" şeklinde bir hata döndürüyor — "settingsSections"
// gibi henüz SQL migrasyonu çalıştırılmamış opsiyonel sütunlar için bunu
// yakalayıp o alan olmadan tekrar denemek üzere kullanılıyor (bkz. addUser/
// updateUser). Böylece migrasyon çalıştırılana kadar özellik sessizce
// devre dışı kalır ama kullanıcı ekleme/güncelleme tamamen bloke olmaz.
function isMissingColumnError(error, columnName) {
  return Boolean(error?.message?.includes(`'${columnName}'`) && error.message.includes("schema cache"));
}

// B2B modülü (electron/b2b.js) aynı Supabase istemcisini kullanır — ayrı bir
// bağlantı açmasın diye. initDb()'den sonra çağrılmalı.
export function getSupabaseClient() {
  if (!supabase) throw new Error("Veritabanı henüz başlatılmadı.");
  return supabase;
}

export async function requireAdmin(actingUserId, actionLabel) {
  const { data: actingUser } = await supabase
    .from("users")
    .select("role")
    .eq("id", actingUserId)
    .maybeSingle();
  if (actingUser?.role !== "admin") {
    throw new Error(`${actionLabel} yetkisi sadece yönetici hesaplarında.`);
  }
}

// Aksiyonu yapan kullanıcının GÜNCEL adını bulup tam cümleyi oluşturur ve
// "activityLog" tablosuna ekler. actionText SADECE fiil+nesne kısmıdır
// (örn. "randevu oluşturdu: Ahmet Yılmaz") — özne (kullanıcı adı) burada
// eklenir. Bu fonksiyonun başarısız olması asıl iş işlemini ASLA
// bozmamalı — hata burada yutulur, sadece konsola yazılır.
export async function logActivity(actorUserId, entityType, actionText) {
  try {
    const actorName = await actorDisplayName(actorUserId);
    const { error } = await supabase
      .from("activityLog")
      .insert({ actorUserId: actorUserId || null, entityType, description: `${actorName} ${actionText}` });
    if (error) throw new Error(error.message);
  } catch (err) {
    console.error("Aktivite kaydı yazılamadı:", err);
  }
}

export async function getActivityLog({ limit = 200 } = {}, actingUserId) {
  await requireAdmin(actingUserId, "Aktivite kaydını görüntüleme");
  const { data, error } = await supabase
    .from("activityLog")
    .select("*")
    .order("createdAt", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return data || [];
}

// ---------- Randevular ----------

export function getAppointments() {
  return selectAll("appointments");
}

export async function getAppointmentById(id) {
  const { data, error } = await supabase.from("appointments").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

// reassignAppointment/updateAppointment'taki "bu teknisyenin o günkü sıradaki
// son durağı nedir" hesabı için — tablo 20 binin üzerinde satıra ulaştığında
// (bkz. selectAll'un neden sayfalama yaptığını açıklayan not) her atama
// değişikliğinde TÜM randevuları çekmek yerine sunucu tarafında filtrelenmiş,
// küçük (tek gün/tek teknisyen) bir sonuç istiyoruz.
export async function getRoutedStopOrders(technicianId, scheduledDate) {
  const { data, error } = await supabase
    .from("appointments")
    .select("id,stopOrder")
    .eq("assignedTechnicianId", technicianId)
    .eq("scheduledDate", scheduledDate)
    .eq("status", "routed");
  if (error) throw new Error(error.message);
  return data || [];
}

// buildRoutes (Rota Oluştur) SADECE ilgili günün randevularıyla ilgileniyor
// (bkz. handlers.js — allAppointments her zaman ".filter(a => a.scheduledDate
// === scheduledDate)" ile kullanılıyor) ama eskiden getAppointments() ile
// TÜM ~20 bin+ satırlık tabloyu (sayfalayarak) çekiyordu — "Rota Oluştur"a
// her basışta saniyeler süren gereksiz bir tam tablo taraması demekti.
// Sunucu tarafında zaten sadece o güne filtrelenmiş, çok daha küçük bir
// sonuç istiyoruz.
export async function getAppointmentsByDate(scheduledDate) {
  const { data, error } = await supabase.from("appointments").select("*").eq("scheduledDate", scheduledDate);
  if (error) throw new Error(error.message);
  return data || [];
}

// Mobil "Müşteri Geçmişi" ekranı için — src/lib/customerMatch.js'teki tam
// eşleştirme mantığının (isim+telefon EŞ ZAMANLI) aksine, burada sadece
// telefonla (varsa) ya da isimle (case-insensitive) sunucu tarafında filtreli,
// küçük bir sonuç dönüyoruz — mobilde ~20 bin+ satırlık tabloyu tamamen
// çekmek pratik değil. Bu yüzden kesin/tam eşleştirme değil, "muhtemelen
// aynı müşteri" yaklaşık bir liste — dispatcher masaüstündeki Müşteri
// Profili'ne kıyasla burada daha az kesin ama anında kullanılabilir.
// Mobil Randevular ekranındaki arama: müşteri adı ya da telefonunda geçen
// metinle (tarihten bağımsız), en yeni 50 randevu.
export async function searchAppointments(text) {
  const q = String(text || "").replace(/[,()%*]/g, " ").trim();
  if (q.length < 2) return [];
  const { data, error } = await supabase
    .from("appointments")
    .select("*")
    .or(`customerName.ilike.%${q}%,customerPhone.ilike.%${q}%`)
    .order("scheduledDate", { ascending: false, nullsFirst: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return data || [];
}

export async function getAppointmentsByCustomer(name, phone, excludeId) {
  let query = supabase
    .from("appointments")
    .select("*")
    .order("scheduledDate", { ascending: false })
    .limit(50);
  const trimmedPhone = (phone || "").trim();
  const trimmedName = (name || "").trim();
  if (trimmedPhone) {
    query = query.eq("customerPhone", trimmedPhone);
  } else if (trimmedName) {
    query = query.ilike("customerName", trimmedName);
  } else {
    return [];
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data || []).filter((a) => a.id !== excludeId);
}

export async function addAppointment(input) {
  const appointment = {
    id: uuid(),
    customerName: input.customerName,
    contactName: input.contactName || "",
    customerPhone: input.customerPhone || "",
    address: input.address,
    addressDetail: input.addressDetail || null,
    geocodeIssue: input.geocodeIssue || null,
    estimatedDurationMinutes: input.estimatedDurationMinutes ?? null,
    complaint: input.complaint || "",
    internalNote: input.internalNote || "",
    urgency: input.urgency === "acil" ? "acil" : "normal",
    scheduledDate: input.scheduledDate,
    lat: input.lat ?? null,
    lng: input.lng ?? null,
    status: input.status || "pending",
    assignedTechnicianId: input.assignedTechnicianId ?? null,
    stopOrder: input.stopOrder ?? null,
    manuallyAssigned: Boolean(input.manuallyAssigned),
    feeAmount: input.feeAmount != null && input.feeAmount !== "" ? Number(input.feeAmount) : null,
    feeItems: input.feeItems || [],
    feePaid: Boolean(input.feePaid),
    ...stampCreatedPatch(input.actingUserId),
  };
  const { data, error } = await supabase.from("appointments").insert(appointment).select().single();
  if (error) throw new Error(error.message);
  await logActivity(input.actingUserId, "appointment", `randevu oluşturdu: ${data.customerName}`);
  return data;
}

export async function updateAppointment(id, patch) {
  const { actingUserId, ...rest } = patch;
  const finalPatch = { ...rest, ...stampUpdatedPatch(actingUserId) };
  const { data, error } = await supabase
    .from("appointments")
    .update(finalPatch)
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error(error.message || "Randevu bulunamadı");
  return data;
}

export async function deleteAppointment(id, actingUserId) {
  const { data: existing } = await supabase
    .from("appointments")
    .select("customerName")
    .eq("id", id)
    .maybeSingle();
  const { error } = await supabase.from("appointments").delete().eq("id", id);
  if (error) throw new Error(error.message);
  await logActivity(actingUserId, "appointment", `randevu sildi: ${existing?.customerName || ""}`);
}

// ---------- Bekleyen Parçalar (müşteriye özel, fabrikadan sipariş edilen parçalar) ----------

// Belirli bir RANDEVUYA değil, MÜŞTERİYE bağlı (customerName + customerPhone)
// — aynı müşteri farklı ziyaretlerde birden çok kez parça bekleyebilir, ve
// parça bir ziyarette fark edilip sipariş edildikten sonra gelmesi haftalar
// sürebilir; bu yüzden tek bir randevu kaydına gömülmek yerine ayrı bir
// tabloda, Müşteri Profili popup'ından yönetiliyor.
export function getPendingParts() {
  return selectAll("pendingParts", "createdAt");
}

export async function addPendingPart(input) {
  const row = {
    id: uuid(),
    customerName: input.customerName,
    customerPhone: input.customerPhone || "",
    description: input.description,
    status: input.status || "bekleniyor",
    orderedAt: input.orderedAt || null,
    vitraReceiptNo: input.vitraReceiptNo || null,
    reminderIntervalDays:
      input.reminderIntervalDays != null && input.reminderIntervalDays !== ""
        ? Number(input.reminderIntervalDays)
        : null,
    reminderUserIds: input.reminderUserIds || [],
    reminderNote: input.reminderNote || "",
    reminderLastSentAt: {},
    ...stampCreatedPatch(input.actingUserId),
  };
  let { data, error } = await supabase.from("pendingParts").insert(row).select().single();
  if (error && isMissingColumnError(error, "vitraReceiptNo")) {
    // "vitraReceiptNo" (Vitra fiş numarası) sütunu henüz eklenmemiş olabilir
    // — SQL migrasyonu çalıştırılana kadar o alan olmadan tekrar deneriz.
    delete row.vitraReceiptNo;
    ({ data, error } = await supabase.from("pendingParts").insert(row).select().single());
  }
  if (error) throw new Error(error.message);
  await logActivity(input.actingUserId, "pendingPart", `bekleyen parça ekledi: ${data.description} (${data.customerName})`);
  return data;
}

export async function updatePendingPart(id, patch) {
  const { actingUserId, ...rest } = patch;
  const finalPatch = { ...rest, ...stampUpdatedPatch(actingUserId) };
  // Durum "geldi"ye çevrildiğinde (ve çağıran zaten açıkça bir arrivedAt
  // vermediyse) ne zaman geldiğini otomatik damgalıyoruz — "Geçmiş"
  // görünümünde ne kadar beklendiğini hesaplayabilmek için. Tekrar
  // "bekleniyor"ya alınırsa temizlenir.
  if (finalPatch.status === "geldi" && finalPatch.arrivedAt === undefined) {
    finalPatch.arrivedAt = new Date().toISOString().slice(0, 10);
  } else if (finalPatch.status === "bekleniyor" && finalPatch.arrivedAt === undefined) {
    finalPatch.arrivedAt = null;
  }
  let { data, error } = await supabase
    .from("pendingParts")
    .update(finalPatch)
    .eq("id", id)
    .select()
    .single();
  if (error && (isMissingColumnError(error, "vitraReceiptNo") || isMissingColumnError(error, "arrivedAt"))) {
    const retryPatch = { ...finalPatch };
    delete retryPatch.vitraReceiptNo;
    delete retryPatch.arrivedAt;
    ({ data, error } = await supabase
      .from("pendingParts")
      .update(retryPatch)
      .eq("id", id)
      .select()
      .single());
  }
  if (error) throw new Error("Bekleyen parça kaydı bulunamadı");
  await logActivity(actingUserId, "pendingPart", `bekleyen parçayı güncelledi: ${data.description} (${data.customerName})`);
  return data;
}

export async function deletePendingPart(id, actingUserId) {
  const { data: existing } = await supabase
    .from("pendingParts")
    .select("description, customerName")
    .eq("id", id)
    .maybeSingle();
  const { error } = await supabase.from("pendingParts").delete().eq("id", id);
  if (error) throw new Error(error.message);
  await logActivity(
    actingUserId,
    "pendingPart",
    `bekleyen parçayı sildi: ${existing?.description || ""} (${existing?.customerName || ""})`
  );
}

// Hatırlatma dönem dönem (parça "Geldi" işaretlenene kadar) tekrarlandığı
// için, tek bir "gönderildi" tarihi yerine KULLANICI BAŞINA bir "son
// gönderilme" zamanı tutuluyor — birden fazla kullanıcı hatırlatılıyorsa,
// biri görüp işaretlediğinde diğerinin süresi sıfırlanmasın diye.
export async function markPendingPartReminderSent(id, userId) {
  const { data: existing, error: selErr } = await supabase
    .from("pendingParts")
    .select("reminderLastSentAt")
    .eq("id", id)
    .maybeSingle();
  if (selErr) throw new Error(selErr.message);
  const current = existing?.reminderLastSentAt || {};
  const { error } = await supabase
    .from("pendingParts")
    .update({ reminderLastSentAt: { ...current, [userId]: new Date().toISOString() } })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

// ---------- Yedek Parça Zimmeti (teknisyenlerin sabah aldığı parçalar) ----------

// pendingParts'tan farklı: müşteriye değil TEKNİSYENE ve GÜNE bağlı.
// NOT: şimdilik SADECE kayıt tutuyor (kim, ne zaman, ne aldı, mutabakatta
// ne kullanıldı/iade etti) — stok miktarını OTOMATİK düşürme/geri ekleme
// bilerek devre dışı bırakıldı, ilerideki bir aşamada eklenecek.
export function getPartCheckouts() {
  return selectAll("partCheckouts", "createdAt");
}

// Yanlış girilen bir zimmeti düzeltmek için genel amaçlı patch — updatePendingPart
// ile aynı desen. Ürün/miktar düzeltilirken çağıran taraf (handlers.js)
// mutabakatı sıfırlar (status:"outstanding", qtyUsed/qtyReturned: null) ki
// eski (artık geçersiz) kullanılan/iade bölünmesi yanlışlıkla kalmasın.
export async function updatePartCheckout(id, patch) {
  const { actingUserId, ...rest } = patch;

  // Ürün/miktar değişiyorsa (PartCheckoutsPage.jsx'teki "saveEditItem" —
  // tek çağıran yer) stoktaki karşılığı da düzeltmemiz gerekiyor: eski kayıt
  // hâlâ "outstanding" ise o kadarı depodan hâlâ çıkmış sayılıyordu, önce
  // eski ürüne geri eklenir, sonra yeni ürün/miktar düşülür. "reconciled" bir
  // kayıt zaten tamamen hesaplaşmış (kullanılan kalıcı, iade zaten geri
  // eklenmiş) — o durumda eski taraf için stoğa dokunulmaz.
  if (rest.stockItemId !== undefined && rest.qtyTaken !== undefined) {
    const { data: existing } = await supabase.from("partCheckouts").select("*").eq("id", id).maybeSingle();
    if (existing?.status === "outstanding") {
      const oldItem = await getStockItemById(existing.stockItemId);
      if (oldItem) {
        await updateStockItem(
          existing.stockItemId,
          { quantity: Number(oldItem.quantity) + Number(existing.qtyTaken) },
          actingUserId
        );
      }
    }
    const newQty = Number(rest.qtyTaken) || 0;
    const newItem = await getStockItemById(rest.stockItemId);
    if (newItem) {
      await updateStockItem(
        rest.stockItemId,
        { quantity: Math.max(0, Number(newItem.quantity) - newQty) },
        actingUserId
      );
    }
  }

  const finalPatch = { ...rest, ...stampUpdatedPatch(actingUserId) };
  let { data, error } = await supabase.from("partCheckouts").update(finalPatch).eq("id", id).select().single();
  if (error && isMissingColumnError(error, "qtyStoredInVehicle")) {
    delete finalPatch.qtyStoredInVehicle;
    ({ data, error } = await supabase.from("partCheckouts").update(finalPatch).eq("id", id).select().single());
  }
  if (error) throw new Error(error.message || "Zimmet kaydı bulunamadı");
  await logActivity(actingUserId, "partCheckout", "zimmet kaydını düzenledi");
  return data;
}

export async function addPartCheckout(input) {
  const item = await getStockItemById(input.stockItemId);
  if (!item) throw new Error("Stok kalemi bulunamadı");
  const qty = Number(input.qtyTaken) || 0;
  if (qty <= 0) throw new Error("Miktar 0'dan büyük olmalı");
  if (!input.depotId) throw new Error("Hangi depodan düşüleceği belirtilmeli");

  // Parça fiziksel olarak depodan çıkıyor — addSale'deki aynı mantıkla
  // stoktan hemen düşülür, ama artık TEK bir toplam değil, belirtilen
  // depodaki miktar düşülüyor (bir ürün birden fazla depoda olabilir).
  // Mutabakat yapılınca (reconcilePartCheckout) sadece GERÇEKTEN
  // kullanılmayıp iade edilen kısım AYNI depoya geri eklenir — bu yüzden
  // depotId aşağıda partCheckouts satırına da kaydediliyor.
  await deductStockItemDepotQuantity(input.stockItemId, input.depotId, qty, input.actingUserId, { reason: "zimmetlendi", strict: true });

  const row = {
    id: uuid(),
    technicianId: input.technicianId,
    stockItemId: input.stockItemId,
    depotId: input.depotId,
    date: input.date,
    qtyTaken: qty,
    status: "outstanding",
    qtyUsed: null,
    qtyReturned: null,
    appointmentId: null,
    // "Başka Kişi Ekle" ile seçilip zimmet TEK bir kişiye (technicianId)
    // yazılırken, formda birlikte seçilmiş diğer kişilerin id'leri burada
    // JSON olarak taşınıyor — sadece bilgi/gösterim amaçlı, stoktan düşüm
    // veya ayrı kayıt oluşturmuyor. Yeni bir sütun eklemek yerine zaten var
    // olan (ve bu ekranda hiç kullanılmayan) "note" sütunu kullanılıyor —
    // Supabase'de elle migrasyon gerektirmeden hemen çalışsın diye.
    note: input.companionTechnicianIds?.length
      ? JSON.stringify({ companionTechnicianIds: input.companionTechnicianIds })
      : input.note || "",
    // Aynı anda birden fazla kişiye zimmetlenirken (bkz. PartCheckoutsPage'te
    // "Başka Kişi Ekle") hepsinin kaydı bu ortak kimlikle işaretlenir ki liste
    // ekranı onları ayrı ayrı değil tek bir grup olarak gösterebilsin. ESKİ
    // davranış — artık yeni kayıtlarda kullanılmıyor (her seçilen kişiye ayrı
    // kayıt/stok düşümü kafa karıştırıyordu, bkz. yukarıdaki not alanı), ama
    // geçmiş kayıtların grup başlığı altında gösterilmesi için okuma
    // tarafında hâlâ destekleniyor.
    groupId: input.groupId || null,
    ...stampCreatedPatch(input.actingUserId),
  };
  let { data, error } = await supabase.from("partCheckouts").insert(row).select().single();
  if (error && isMissingColumnError(error, "groupId")) {
    // "groupId" sütunu henüz eklenmemiş olabilir (SQL migrasyonu
    // çalıştırılana kadar) — o alan olmadan tekrar deneriz, zimmet kaydı
    // yine oluşur, sadece grup başlığı altında birleştirilemez.
    const { groupId, ...rowWithoutGroup } = row;
    ({ data, error } = await supabase.from("partCheckouts").insert(rowWithoutGroup).select().single());
  }
  if (error && isMissingColumnError(error, "depotId")) {
    // "depotId" sütunu henüz eklenmemiş olabilir — stoktan düşüm yukarıda
    // zaten yapıldı, sadece hangi depodan düşüldüğü kaydı tutulamaz
    // (iade mutabakatında stok geri eklenemez, aşağıdaki not'a bakın).
    const { depotId, ...rowWithoutDepot } = row;
    ({ data, error } = await supabase.from("partCheckouts").insert(rowWithoutDepot).select().single());
  }
  if (error) throw new Error(error.message);
  await logActivity(
    input.actingUserId,
    "partCheckout",
    `yedek parça zimmetledi: ${item.code} — ${item.name} x${qty}`
  );
  // Düşümden sonraki güncel toplamı döndürüyoruz ki çağıran taraf (desktop
  // PartCheckoutsPage) her zimmetten sonra ~10 binlik stockItems tablosunun
  // TAMAMINI yeniden çekmek zorunda kalmasın — bu tam resync, popup'ı tekrar
  // açıp hemen yazmaya başlayan kullanıcıda birkaç saniyelik donmaya
  // sebep oluyordu.
  const updatedStockItem = await getStockItemById(input.stockItemId);
  return { ...data, updatedStockItem };
}

export async function reconcilePartCheckout(id, patch) {
  const { data: existing, error: selErr } = await supabase
    .from("partCheckouts")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (selErr) throw new Error(selErr.message);
  if (!existing) throw new Error("Zimmet kaydı bulunamadı");

  const qtyUsed = Number(patch.qtyUsed) || 0;
  const qtyReturned = Number(patch.qtyReturned) || 0;
  // Bazı teknisyenler gün içinde kullanmadıkları parçayı depoya iade etmek
  // yerine kendi aracında saklıyor — bu üçüncü kova, "kullanılan/iade"
  // ikilisine zorlanmadan bu durumu kayıt altına almak için eklendi.
  const qtyStoredInVehicle = Number(patch.qtyStoredInVehicle) || 0;
  if (qtyUsed + qtyReturned + qtyStoredInVehicle !== existing.qtyTaken) {
    throw new Error("Kullanılan + iade edilen + arabada depolanan miktar, alınan miktara eşit olmalı");
  }

  // Kullanılan ve arabada depolanan kısım zaten zimmetlenirken stoktan
  // düşülmüştü, dokunulmaz (ikisi de fiziksel olarak depoda değil) —
  // sadece GERÇEKTEN iade edilen kısım, ALINDIĞI depoya geri eklenir.
  // "depotId" eski (migrasyon öncesi) bir kayıtta yoksa hangi depoya
  // geri ekleneceği bilinmediği için bu kısım sessizce atlanır.
  //
  // Bu kayıt zaten mutabakatı sağlanmışsa (desktop'taki "düzelt" özelliği
  // veya aynı isteğin çift gönderimi), FARK (delta) uygulanır — aksi halde
  // her tekrar kaydetmede tüm qtyReturned yeniden eklenip stok şişerdi.
  const previousQtyReturned = existing.status === "reconciled" ? Number(existing.qtyReturned) || 0 : 0;
  const returnDelta = qtyReturned - previousQtyReturned;
  if (returnDelta !== 0 && existing.depotId) {
    if (returnDelta > 0) {
      await addStockItemDepotQuantity(existing.stockItemId, existing.depotId, returnDelta, patch.actingUserId, {
        reason: "zimmetten iade edildi",
      });
    } else {
      await deductStockItemDepotQuantity(existing.stockItemId, existing.depotId, -returnDelta, patch.actingUserId, {
        reason: "zimmet mutabakatı düzeltildi",
      });
    }
  }

  const finalPatch = {
    status: "reconciled",
    qtyUsed,
    qtyReturned,
    qtyStoredInVehicle,
    appointmentId: patch.appointmentId || null,
    ...stampUpdatedPatch(patch.actingUserId),
  };
  let { data, error } = await supabase.from("partCheckouts").update(finalPatch).eq("id", id).select().single();
  if (error && isMissingColumnError(error, "qtyStoredInVehicle")) {
    // "qtyStoredInVehicle" sütunu henüz eklenmemiş olabilir (SQL migrasyonu
    // bekleniyor) — o alan olmadan tekrar deneriz ki mutabakat tamamen
    // bloke olmasın; migrasyon çalıştırılana kadar bu bilgi sadece
    // kaydedilmez.
    delete finalPatch.qtyStoredInVehicle;
    ({ data, error } = await supabase.from("partCheckouts").update(finalPatch).eq("id", id).select().single());
  }
  if (error) throw new Error(error.message);
  await logActivity(
    patch.actingUserId,
    "partCheckout",
    `zimmet mutabakatı yaptı (kullanılan: ${qtyUsed}, iade: ${qtyReturned}${
      qtyStoredInVehicle > 0 ? `, arabada depolanan: ${qtyStoredInVehicle}` : ""
    })`
  );
  return data;
}

export async function deletePartCheckout(id, actingUserId) {
  const { data: existing } = await supabase.from("partCheckouts").select("*").eq("id", id).maybeSingle();
  // Sadece "outstanding" (henüz mutabakatı yapılmamış) bir zimmet silinirse
  // stoğa telafi gerekir — o kadarı hâlâ depodan çıkmış sayılıyor. "reconciled"
  // bir kayıt zaten tamamen hesaplaşmış durumda (kullanılan kalıcı, iade edilen
  // zaten geri eklenmiş), silinmesi stoğa yeniden dokunmamalı.
  if (existing?.status === "outstanding") {
    const item = await getStockItemById(existing.stockItemId);
    if (item) {
      await updateStockItem(
        existing.stockItemId,
        { quantity: Number(item.quantity) + Number(existing.qtyTaken) },
        actingUserId
      );
    }
  }
  const { error } = await supabase.from("partCheckouts").delete().eq("id", id);
  if (error) throw new Error(error.message);
  await logActivity(actingUserId, "partCheckout", "yedek parça zimmet kaydını sildi");
}

// ---------- Teknisyenler / Araçlar ----------

export function getTechnicians() {
  return selectAll("technicians");
}

export async function setTechnicians(list, actingUserId) {
  await requireAdmin(actingUserId, "Çalışan listesini güncelleme");
  const result = await replaceTable("technicians", list);
  await logActivity(actingUserId, "technician", "teknisyen listesini güncelledi");
  return result;
}

// ---------- Ofis Çalışanları ----------
// Teknisyenlerden farklı olarak randevu/rota ile ilişkisi yok — sadece
// yıllık izin takibi için ayrı bir personel listesi (uygulamaya giriş
// yapmayan ofis çalışanları da buraya eklenebilir).

export function getOfficeStaff() {
  return selectAll("officeStaff");
}

export async function setOfficeStaff(list, actingUserId) {
  await requireAdmin(actingUserId, "Çalışan listesini güncelleme");
  let result;
  try {
    result = await replaceTable("officeStaff", list);
  } catch (error) {
    if (!isMissingColumnError(error, "vehicleId")) throw error;
    // "vehicleId" sütunu (ofis çalışanlarına da araç atanabilmesi için)
    // henüz eklenmemiş olabilir — SQL migrasyonu çalıştırılana kadar o alan
    // olmadan tekrar deneriz ki kaydetme tamamen bloke olmasın.
    result = await replaceTable(
      "officeStaff",
      list.map(({ vehicleId, ...rest }) => rest)
    );
  }
  await logActivity(actingUserId, "officeStaff", "ofis çalışanı listesini güncelledi");
  return result;
}

// ---------- Resmi ve Dini Tatiller ----------
// Yıllık izin hesaplarında (bkz. src/lib/format.js) hafta tatili gibi
// düşülmemesi gereken günler — dini bayramlar her yıl değiştiği için
// admin tarafından Ayarlar'dan elle güncellenir.

export function getHolidays() {
  return selectAll("holidays");
}

export async function setHolidays(list, actingUserId) {
  await requireAdmin(actingUserId, "Tatil listesini güncelleme");
  const result = await replaceTable("holidays", list);
  await logActivity(actingUserId, "holidays", "resmi/dini tatil listesini güncelledi");
  // TV'ler özel gün mesajlarını hemen güncellesin (yoksa ancak yeniden bağlanınca alırlar).
  sendSpecialDays().catch(() => {});
  return result;
}

export function getVehicles() {
  return selectAll("vehicles");
}

// Servis/muayene takibi için sonradan eklenen sütunlar — Supabase'de bu
// sütunlar henüz oluşturulmamışsa ("schema cache" hatası) o alan(lar)
// olmadan sessizce tekrar denenir (bkz. isMissingColumnError üstteki not,
// aynı desen pendingParts.vitraReceiptNo için de kullanılıyor). Böylece
// panelden sütunlar Supabase'e eklenene kadar araç kaydı tamamen
// engellenmez, sadece yeni alanlar geçici olarak kaydedilmez.
const VEHICLE_OPTIONAL_FIELDS = ["inspectionDueDate", "inspectionKm", "serviceDueDate", "serviceKm", "history"];

async function upsertVehiclesWithFallback(list) {
  let attempt = list;
  while (true) {
    const { error } = await supabase.from("vehicles").upsert(attempt, { onConflict: "id" });
    if (!error) return;
    const missingField = VEHICLE_OPTIONAL_FIELDS.find((f) => isMissingColumnError(error, f));
    if (!missingField) throw new Error(error.message);
    attempt = attempt.map(({ [missingField]: _drop, ...rest }) => rest);
  }
}

export async function setVehicles(list, actingUserId) {
  // replaceTable() burada bilerek KULLANILMIYOR — yukarıdaki eksik sütun
  // toleransı, upsert'in tam olarak hangi satır kümesiyle tekrar deneneceğini
  // bilmesini gerektiriyor.
  const existing = await selectAll("vehicles");
  const existingIds = new Set(existing.map((r) => r.id));
  const newIds = new Set(list.map((r) => r.id));
  const toDelete = [...existingIds].filter((id) => !newIds.has(id));
  if (toDelete.length) {
    const { error } = await supabase.from("vehicles").delete().in("id", toDelete);
    if (error) throw new Error(error.message);
  }
  if (list.length) {
    await upsertVehiclesWithFallback(list);
  }
  const saved = await selectAll("vehicles");
  const validIds = new Set(saved.map((v) => v.id));
  const technicians = await selectAll("technicians");
  for (const tech of technicians) {
    if (tech.vehicleId && !validIds.has(tech.vehicleId)) {
      await supabase.from("technicians").update({ vehicleId: null }).eq("id", tech.id);
    }
  }
  await logActivity(actingUserId, "vehicle", "araç listesini güncelledi");
  return saved;
}

// ---------- Tedarikçiler ----------

// Renderer'a şifrelenmiş şifre bloğunu ASLA göndermeyiz — sadece kayıtlı
// olup olmadığını (hasCredentials) gönderiyoruz. Gerçek değer sadece
// main.js içinde, otomatik giriş anında, getSupplierById ile okunur.
export async function getSuppliers() {
  const rows = await selectAll("suppliers");
  return rows.map((s) => {
    const { passwordEncrypted, ...rest } = s;
    return { ...rest, hasCredentials: !!passwordEncrypted };
  });
}

export async function getSupplierById(id) {
  const { data, error } = await supabase.from("suppliers").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data || null;
}

export async function setSuppliers(list, actingUserId) {
  await requireAdmin(actingUserId, "Tedarikçi listesini güncelleme");
  const { data: existingRows, error } = await supabase.from("suppliers").select("*");
  if (error) throw new Error(error.message);
  const existingById = new Map((existingRows || []).map((s) => [s.id, s]));

  const prepared = list.map((incoming) => {
    const { passwordEncryptedNew, clearCredentials, hasCredentials, ...clean } = incoming;
    const existing = existingById.get(incoming.id);
    if (clearCredentials) {
      delete clean.username;
      clean.passwordEncrypted = null;
      return clean;
    }
    if (passwordEncryptedNew) {
      clean.passwordEncrypted = passwordEncryptedNew;
    } else if (existing?.passwordEncrypted) {
      clean.passwordEncrypted = existing.passwordEncrypted;
    }
    return clean;
  });

  await replaceTable("suppliers", prepared);
  await logActivity(actingUserId, "supplier", "tedarikçi listesini güncelledi");
  return getSuppliers();
}

// ---------- Depolar ----------

export function getDepots() {
  return selectAll("depots");
}

export async function getDepotById(id) {
  const { data } = await supabase.from("depots").select("*").eq("id", id).maybeSingle();
  return data;
}

export async function setDepots(list, actingUserId) {
  const result = await replaceTable("depots", list);
  await logActivity(actingUserId, "depot", "depo listesini güncelledi");
  return result;
}

// ---------- Stok ----------

export function getStockItems() {
  return selectAll("stockItems");
}

export async function getStockItemById(id) {
  const { data, error } = await supabase.from("stockItems").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

// Ürün sayfasındaki "info" butonu için — bu ürüne ait depo/miktar
// değişikliklerinin (kim, ne zaman, kaçtan kaça, ekleme/çıkarma/transfer)
// okunabilir geçmişi. "activityLog" tablosunda bu ürüne özel bir kimlik
// (entityId) tutulmuyor — yukarıdaki fonksiyonlar (setStockItemDepotQuantity/
// removeStockItemDepot/transferStockItemDepot) mesaja ürün KODUNU zaten
// gömdüğü için, burada da aynı kodu arayarak filtreliyoruz. Kodlar benzersiz
// olduğundan bu pratikte güvenilir.
export async function getStockItemActivity(stockItemId) {
  const item = await getStockItemById(stockItemId);
  if (!item?.code) return [];
  const { data, error } = await supabase
    .from("activityLog")
    .select("*")
    .eq("entityType", "stock")
    .ilike("description", `%${item.code}%`)
    .order("createdAt", { ascending: false })
    .limit(300);
  if (error) throw new Error(error.message);
  // "İçinde geçen" araması A47222 için A4722234'ü de getiriyordu (2026-12-13):
  // kod yalnız TAM eşleşirse (öncesi/sonrası harf-rakam değilse) sayılır.
  const esc = String(item.code).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const exact = new RegExp(`(^|[^\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, "iu");
  return (data || []).filter((e) => exact.test(e.description || "")).slice(0, 100);
}

// Mobil barkod okuma aracı için — telefon kamerasıyla okutulan barkoda
// karşılık gelen tek kalemi, ~10 binlik listenin tamamını çekmeden bulur.
// Teklif kalemlerinin TV'de küçük fotoğrafla gösterilebilmesi için — teklif
// kalemleri sadece ürün KODUNU tutuyor, görsel stok kaydında.
export async function getStockImagesByCodes(codes) {
  const unique = [...new Set(codes.filter(Boolean))];
  if (unique.length === 0) return {};
  const { data, error } = await supabase.from("stockItems").select("code, imageUrl").in("code", unique);
  if (error) throw new Error(error.message);
  return Object.fromEntries((data || []).filter((r) => r.imageUrl).map((r) => [r.code, r.imageUrl]));
}

export async function getStockItemByBarcode(barcode) {
  const { data, error } = await supabase.from("stockItems").select("*").eq("barcode", barcode).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

// Toplu CSV içe aktarma için — küçük listelerde olduğu gibi "tüm listeyi
// gönder" davranışı. Sık kullanılan tekil işlemler (ekle/güncelle/sil) için
// aşağıdaki satır bazlı fonksiyonlar kullanılır — binlerce kayıtlı bir
// tabloda her tıklamada tüm listeyi göndermemek için.
export async function setStockItems(list, actingUserId) {
  const result = await replaceTable("stockItems", list);
  await logActivity(actingUserId, "stock", `stok listesini CSV ile güncelledi (${list.length} kalem)`);
  return result;
}

// ---------- Çift kayıt koruması (2026-12-12) ----------
// Sayımda var olan bir ürün yeniden açılmaya çalışıldı; aynı barkod iki ürüne
// verilebiliyordu (barkodla arama o barkodda tamamen bozuluyordu). Ürün kodu
// (büyük/küçük harf ve baştaki/sondaki boşluk fark etmez) ve barkod artık tek.
// Masaüstü, iOS, Android ve CSV içe aktarma bu iki fonksiyondan geçtiği için
// hepsi korunur.
function likeExact(v) {
  return String(v).replace(/[\\%_]/g, (c) => "\\" + c);
}
export async function assertStockUnique({ code, barcode }, exceptId = null) {
  const c = String(code ?? "").trim();
  if (c) {
    let q = supabase.from("stockItems").select("id,code,name").ilike("code", likeExact(c)).limit(1);
    if (exceptId) q = q.neq("id", exceptId);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    if (data?.length) {
      throw new Error(
        exceptId
          ? `Bu ürün kodu başka bir üründe kullanılıyor: ${data[0].code} — ${data[0].name || ""}.`
          : `Bu ürün zaten kayıtlı: ${data[0].code} — ${data[0].name || ""}. Yeni ürün açmak yerine o ürünü açıp adedini güncelleyin.`
      );
    }
  }
  const b = String(barcode ?? "").trim();
  if (b) {
    let q = supabase.from("stockItems").select("id,code,name").eq("barcode", b).limit(1);
    if (exceptId) q = q.neq("id", exceptId);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    if (data?.length) throw new Error(`Bu barkod başka bir üründe kayıtlı: ${data[0].code} — ${data[0].name || ""}.`);
  }
}

export async function addStockItem(item, actingUserId) {
  // "depotId"/"quantity" artık burada DOĞRUDAN yazılmıyor — bir ürünün
  // birden fazla depoda farklı miktarlarda durabilmesi için gerçek kaynak
  // "stockItemDepots" tablosu (bkz. aşağıdaki setStockItemDepotQuantity).
  // "stockItems.quantity" bundan sonra sadece o tablodaki satırların
  // TOPLAMINI yansıtan, elle yazılmayan bir alan — mevcut ~10 binlik
  // listede (az stok uyarısı, arama sonucu rozeti vb.) "item.quantity"yi
  // okuyan hiçbir yerin değişmesine gerek kalmasın diye bilerek böyle.
  // "depots" (çoklu depo — ör. hem dükkan hem şantiye) varsa onlar,
  // yoksa geriye dönük uyumluluk için tekil "depotId"/"quantity" kullanılır.
  const { depotId, quantity, depots, ...rest } = item;
  if (rest.code != null) rest.code = String(rest.code).trim();
  if (rest.barcode != null) rest.barcode = String(rest.barcode).trim() || null;
  await assertStockUnique({ code: rest.code, barcode: rest.barcode });
  const row = { id: uuid(), ...rest, quantity: 0 };
  let { data, error } = await supabase.from("stockItems").insert({ ...row, ...stampCreatedPatch(actingUserId) }).select().single();
  if (error && isMissingColumnError(error, "createdBy")) {
    ({ data, error } = await supabase.from("stockItems").insert(row).select().single());
  }
  if (error) throw new Error(error.message);
  const depotRows = Array.isArray(depots) && depots.length > 0
    ? depots
    : depotId && Number(quantity) > 0
      ? [{ depotId, quantity }]
      : [];
  for (const row of depotRows) {
    if (row.depotId && Number(row.quantity) > 0) {
      await setStockItemDepotQuantity(data.id, row.depotId, Number(row.quantity), actingUserId, { skipActivityLog: true });
    }
  }
  await logActivity(actingUserId, "stock", `stok kalemi ekledi: ${data.code} — ${data.name}`);
  return (await getStockItemById(data.id)) || data;
}

// ---------- Depo Bazlı Stok Dağılımı (bir ürün, birden fazla depoda) ----------
// Aynı ürün farklı depolara dağıtık şekilde tutulabiliyor (ör. hem dükkanda
// hem bir şantiyede) — bu yüzden tek bir "depotId"/"quantity" çifti yeterli
// değil. Gerçek kaynak bu tablo; "stockItems.quantity" her yazmadan sonra
// bu tablodaki satırların toplamına eşitlenip senkron tutulur ki az-stok
// uyarısı/arama sonucu gibi TEK bir sayı bekleyen onlarca eski ekran
// (masaüstü+iOS+Android) hiç değişmeden doğru toplamı göstermeye devam etsin.

async function resyncStockItemTotal(stockItemId, actingUserId) {
  const { data: rows, error } = await supabase
    .from("stockItemDepots")
    .select("quantity")
    .eq("stockItemId", stockItemId);
  if (error) throw new Error(error.message);
  const total = (rows || []).reduce((sum, r) => sum + (Number(r.quantity) || 0), 0);
  // Depo bazlı HER miktar değişimi (girişi, transferi, satış/zimmet düşümü,
  // iade) "bu üründe en son kim işlem yaptı" bilgisini de günceller — tek
  // bir yerde toplanmış, ayrıca her çağıran fonksiyonda tekrarlanmıyor.
  const { error: updErr } = await supabase
    .from("stockItems")
    .update({ quantity: total, ...stampUpdatedPatch(actingUserId) })
    .eq("id", stockItemId);
  if (updErr && isMissingColumnError(updErr, "updatedBy")) {
    const { error: fallbackErr } = await supabase.from("stockItems").update({ quantity: total }).eq("id", stockItemId);
    if (fallbackErr) throw new Error(fallbackErr.message);
  } else if (updErr) {
    throw new Error(updErr.message);
  }
  return total;
}

// Stok listesindeki depo etiketleri için TOPLU okuma (2026-12-13): listede
// görünen ürünlerin depo dağılımı tek istekte. Etiket eskiden artık
// güncellenmeyen stockItems.depotId'den okunuyordu (canlıda 192 üründe hiç,
// 41 üründe yanlış depo görünüyordu).
export async function getStockItemDepotsFor(stockItemIds) {
  const ids = [...new Set((Array.isArray(stockItemIds) ? stockItemIds : []).map(String))].slice(0, 500);
  if (!ids.length) return [];
  const { data, error } = await supabase
    .from("stockItemDepots")
    .select("stockItemId,depotId,quantity")
    .in("stockItemId", ids);
  if (error) throw new Error(error.message);
  return data || [];
}

export async function getStockItemDepots(stockItemId) {
  const { data, error } = await supabase
    .from("stockItemDepots")
    .select("*")
    .eq("stockItemId", stockItemId);
  if (error) throw new Error(error.message);
  return data;
}

export async function setStockItemDepotQuantity(stockItemId, depotId, quantity, actingUserId, opts = {}) {
  const qty = Math.max(0, Number(quantity) || 0);
  const { data: existing } = await supabase
    .from("stockItemDepots")
    .select("*")
    .eq("stockItemId", stockItemId)
    .eq("depotId", depotId)
    .maybeSingle();
  if (existing) {
    const { error } = await supabase.from("stockItemDepots").update({ quantity: qty }).eq("id", existing.id);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await supabase
      .from("stockItemDepots")
      .insert({ id: uuid(), stockItemId, depotId, quantity: qty });
    if (error) throw new Error(error.message);
  }
  await resyncStockItemTotal(stockItemId, actingUserId);
  if (!opts.skipActivityLog) {
    const [item, depot] = await Promise.all([getStockItemById(stockItemId), getDepotById(depotId)]);
    // "Ürün sayfasındaki info butonu" bu kaydı okunabilir tek bir metin
    // olarak doğrudan gösteriyor — ayrı bir yapılandırılmış alan tutmak
    // yerine kimin, hangi depoda, eski/yeni miktarla, ne kadar ekleyip/
    // çıkardığını TEK bir Türkçe cümlede taşıyoruz.
    const oldQty = Number(existing?.quantity) || 0;
    const delta = qty - oldQty;
    const deltaText = delta === 0 ? "değişiklik yok" : delta > 0 ? `+${delta} eklendi` : `${delta} çıkarıldı`;
    await logActivity(
      actingUserId,
      "stock",
      `depo miktarı güncellendi: ${item?.code || ""} — ${item?.name || ""} · ${depot?.name || "bilinmeyen depo"}: ${oldQty} → ${qty} (${deltaText})`
    );
  }
}

export async function removeStockItemDepot(stockItemId, depotId, actingUserId) {
  const { data: existingRow } = await supabase
    .from("stockItemDepots")
    .select("*")
    .eq("stockItemId", stockItemId)
    .eq("depotId", depotId)
    .maybeSingle();
  const { error } = await supabase
    .from("stockItemDepots")
    .delete()
    .eq("stockItemId", stockItemId)
    .eq("depotId", depotId);
  if (error) throw new Error(error.message);
  await resyncStockItemTotal(stockItemId, actingUserId);
  const [item, depot] = await Promise.all([getStockItemById(stockItemId), getDepotById(depotId)]);
  const removedQty = Number(existingRow?.quantity) || 0;
  await logActivity(
    actingUserId,
    "stock",
    `bir depo kaydını kaldırdı: ${item?.code || ""} — ${item?.name || ""} · ${depot?.name || "bilinmeyen depo"} (${removedQty} adet kaldırıldı)`
  );
}

// Hızlı Satış/Parça Zimmeti gibi stoktan fiziksel düşüm yapılan yerlerde
// kullanılır — belirli bir depodaki miktarı azaltır (0'ın altına inmez).
// DİKKAT: bu fonksiyon "ürün sayfasındaki info butonu"nun okuduğu TEK
// aktivite kaydı kaynağı — önceden burada logActivity çağrılmıyordu, yani
// satış/zimmet kaynaklı HER düşüm miktarı (ve updatedAt) sessizce değişiyor
// ama geçmişte hiç görünmüyordu. transferStockItemDepot kendi tek birleşik
// mesajını zaten logladığı için oradan skipActivityLog:true ile çağrılır.
// opts.strict (2026-12-12): stok yetmiyorsa SESSİZCE 0'a indirmek yerine hata
// verir (satış/zimmet). Yazma "oku-değiştir-yaz" değil: miktar, okunduğu
// değerle hâlâ aynıysa güncellenir; arada başka bir işlem değiştirdiyse yeniden
// okunup tekrar denenir — aynı anda yapılan iki satış birbirini ezmez.
export async function deductStockItemDepotQuantity(stockItemId, depotId, amount, actingUserId, opts = {}) {
  const amt = Number(amount) || 0;
  let existing = null;
  let current = 0;
  let next = 0;
  for (let attempt = 0; attempt < 5; attempt++) {
    ({ data: existing } = await supabase
      .from("stockItemDepots")
      .select("*")
      .eq("stockItemId", stockItemId)
      .eq("depotId", depotId)
      .maybeSingle());
    current = Number(existing?.quantity) || 0;
    if (opts.strict && amt > 0 && current < amt) {
      const [item, depot] = await Promise.all([getStockItemById(stockItemId), getDepotById(depotId)]);
      throw new Error(`"${item?.code || ""}" için ${depot?.name || "seçilen depo"} deposunda yeterli stok yok (mevcut ${current}, istenen ${amt}).`);
    }
    next = Math.max(0, current - amt);
    if (!existing) break;
    const { data: changed, error } = await supabase
      .from("stockItemDepots")
      .update({ quantity: next })
      .eq("id", existing.id)
      .eq("quantity", existing.quantity)
      .select("id");
    if (error) throw new Error(error.message);
    if (changed?.length) break;
    if (attempt === 4) throw new Error("Stok aynı anda başka bir işlemle değişti, lütfen tekrar deneyin.");
  }
  if (existing) {
    // güncellendi (yukarıda)
  } else {
    const { error } = await supabase
      .from("stockItemDepots")
      .insert({ id: uuid(), stockItemId, depotId, quantity: 0 });
    if (error) throw new Error(error.message);
  }
  await resyncStockItemTotal(stockItemId, actingUserId);
  if (!opts.skipActivityLog) {
    const [item, depot] = await Promise.all([getStockItemById(stockItemId), getDepotById(depotId)]);
    const label = opts.reason || "stok düşüldü";
    await logActivity(
      actingUserId,
      "stock",
      `${label}: ${item?.code || ""} — ${item?.name || ""} · ${depot?.name || "bilinmeyen depo"}: ${current} → ${next} (-${amt} adet)`
    );
  }
}

// Parça iadesinde (reconcilePartCheckout) geri eklenir.
export async function addStockItemDepotQuantity(stockItemId, depotId, amount, actingUserId, opts = {}) {
  const { data: existing } = await supabase
    .from("stockItemDepots")
    .select("*")
    .eq("stockItemId", stockItemId)
    .eq("depotId", depotId)
    .maybeSingle();
  const current = Number(existing?.quantity) || 0;
  const amt = Number(amount) || 0;
  const next = current + amt;
  if (existing) {
    const { error } = await supabase.from("stockItemDepots").update({ quantity: next }).eq("id", existing.id);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await supabase
      .from("stockItemDepots")
      .insert({ id: uuid(), stockItemId, depotId, quantity: next });
    if (error) throw new Error(error.message);
  }
  await resyncStockItemTotal(stockItemId, actingUserId);
  if (!opts.skipActivityLog) {
    const [item, depot] = await Promise.all([getStockItemById(stockItemId), getDepotById(depotId)]);
    const label = opts.reason || "stok eklendi";
    await logActivity(
      actingUserId,
      "stock",
      `${label}: ${item?.code || ""} — ${item?.name || ""} · ${depot?.name || "bilinmeyen depo"}: ${current} → ${next} (+${amt} adet)`
    );
  }
}

// ---------- Stok Girişi (yeni gelen ürün) ----------
// ---------- Depo Transferi (stok kaydırma) ----------
// Örn. depodaki bir ürünü dükkana teşhir/satış için getirmek — bir depodan
// düşüp başka bir depoya ekler. Kaynakta yetersiz miktar varsa (deductStock
// ItemDepotQuantity sessizce 0'a kadar kırptığı için) burada ÖNCEDEN kontrol
// ediliyor ki "transfer ettim ama aslında yoktu" gibi sessiz bir tutarsızlık
// oluşmasın.
export async function transferStockItemDepot(stockItemId, fromDepotId, toDepotId, qty, actingUserId) {
  if (!fromDepotId || !toDepotId) throw new Error("Kaynak ve hedef depo seçimi zorunlu.");
  if (fromDepotId === toDepotId) throw new Error("Kaynak ve hedef depo aynı olamaz.");
  const amount = Number(qty) || 0;
  if (amount <= 0) throw new Error("Miktar 0'dan büyük olmalı.");
  const rows = await getStockItemDepots(stockItemId);
  const available = Number(rows.find((r) => r.depotId === fromDepotId)?.quantity) || 0;
  if (amount > available) throw new Error(`Kaynak depoda yalnızca ${available} adet var.`);
  await deductStockItemDepotQuantity(stockItemId, fromDepotId, amount, actingUserId, { skipActivityLog: true });
  await addStockItemDepotQuantity(stockItemId, toDepotId, amount, actingUserId, { skipActivityLog: true });
  const [item, fromDepot, toDepot] = await Promise.all([
    getStockItemById(stockItemId),
    getDepotById(fromDepotId),
    getDepotById(toDepotId),
  ]);
  await logActivity(
    actingUserId,
    "stock",
    `depo transferi: ${item?.code || ""} — ${item?.name || ""} · ${fromDepot?.name || "?"} → ${toDepot?.name || "?"} (${amount} adet)`
  );
  return item;
}

// "VitrA fotoğraflarını eşle" (bkz. handlers.syncVitraStockImages) — binlerce
// satırın yalnızca imageUrl alanını günceller. Upsert yerine satır bazlı
// update: upsert, eksik zorunlu kolonlar yüzünden yeni satır eklemeye
// kalkışabilir. Aynı anda birkaç istek gönderilerek hızlandırılır; işlem
// kaydına tek satır yazılır (binlerce ayrı kayıt yerine).
export async function setStockImageUrls(updates, actingUserId, activityText) {
  const CONCURRENCY = 8;
  let done = 0;
  const failed = [];
  for (let i = 0; i < updates.length; i += CONCURRENCY) {
    const chunk = updates.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      chunk.map(({ id, imageUrl }) => supabase.from("stockItems").update({ imageUrl }).eq("id", id))
    );
    results.forEach(({ error }, k) => (error ? failed.push(chunk[k].id) : done++));
  }
  await logActivity(actingUserId, "stock", activityText || `VitrA fotoğraflarını eşledi (${done} ürüne fotoğraf eklendi)`);
  return { updated: done, failed: failed.length };
}

export async function updateStockItem(id, patch, actingUserId) {
  // "quantity" artık burada doğrudan YAZILMIYOR — depo bazlı dağılım
  // yüzünden (bkz. setStockItemDepotQuantity) tek bir sayı olarak
  // güncellenemez. "depotId" ile birlikte geldiyse O depodaki miktar
  // olarak yorumlanıp oraya yönlendirilir; "depotId" yoksa (hangi depoyu
  // kastettiği belirsiz) sessizce yok sayılır.
  const { quantity, depotId, ...rest } = patch;
  if (rest.code !== undefined && rest.code !== null) rest.code = String(rest.code).trim();
  if (rest.barcode !== undefined && rest.barcode !== null) rest.barcode = String(rest.barcode).trim() || null;
  // Yalnız DEĞİŞEN kod/barkod denetlenir: eski istemciler (ör. canlıdaki masaüstü)
  // bütün alanları gönderiyor; mevcut çift kayıtlar düzenlenemez hâle gelmesin.
  if ((rest.code !== undefined && rest.code !== null) || rest.barcode) {
    const { data: cur } = await supabase.from("stockItems").select("code,barcode").eq("id", id).maybeSingle();
    const codeChanged = rest.code != null && String(rest.code).trim().toLowerCase() !== String(cur?.code ?? "").trim().toLowerCase();
    const barcodeChanged = rest.barcode && String(rest.barcode) !== String(cur?.barcode ?? "").trim();
    await assertStockUnique({ code: codeChanged ? rest.code : null, barcode: barcodeChanged ? rest.barcode : null }, id);
  }
  let data;
  if (Object.keys(rest).length > 0) {
    let { data: updated, error } = await supabase
      .from("stockItems")
      .update({ ...rest, ...stampUpdatedPatch(actingUserId) })
      .eq("id", id)
      .select()
      .single();
    if (error && isMissingColumnError(error, "updatedBy")) {
      ({ data: updated, error } = await supabase.from("stockItems").update(rest).eq("id", id).select().single());
    }
    if (error) throw new Error("Ürün bulunamadı");
    data = updated;
  }
  if (quantity !== undefined && depotId) {
    await setStockItemDepotQuantity(id, depotId, quantity, actingUserId, { skipActivityLog: true });
  }
  // Yukarıdaki (artık kullanılmayan, geriye dönük uyumluluk için duran) depo
  // dalı "data"yı DEĞİŞTİRMEDEN bıraktığı için, güncel toplam miktarı
  // loglamadan önce burada TAZE çekiyoruz — aksi halde eski (depo
  // değişiminden önceki) bir sayı yazılabilirdi.
  const fresh = await getStockItemById(id);
  if (!fresh) throw new Error("Ürün bulunamadı");
  await logActivity(
    actingUserId,
    "stock",
    `stok güncelledi: ${fresh.code} — ${fresh.name} (${Number(fresh.quantity) || 0} ${fresh.unit || "adet"})`
  );
  return fresh;
}

// Stok silme SADECE yönetici hesaplarında — buton zaten arayüzde admin
// olmayanlara gösterilmiyor, ama bu kontrol olmadan biri IPC/HTTP çağrısını
// doğrudan tetikleyerek bunu atlatabilirdi (bkz. StockPage.jsx'teki not).
export async function deleteStockItemRow(id, actingUserId) {
  await requireAdmin(actingUserId, "Stok kalemi silme");
  const { data: existing } = await supabase.from("stockItems").select("code, name").eq("id", id).maybeSingle();
  const { error } = await supabase.from("stockItems").delete().eq("id", id);
  if (error) throw new Error(error.message);
  await logActivity(actingUserId, "stock", `stok kalemi sildi: ${existing?.code || ""} — ${existing?.name || ""}`);
}

// ---------- Hızlı Satış (Anasayfa "Satış" popup'ı) ----------

export async function addSale(input) {
  const row = {
    id: uuid(),
    items: input.items,
    generalDiscountRate: input.generalDiscountRate ?? null,
    subtotal: input.subtotal,
    vatTotal: input.vatTotal,
    total: input.total,
    deductedFromStock: Boolean(input.deductedFromStock),
    createdBy: input.actingUserId || null,
    createdAt: new Date().toISOString(),
  };
  const { data, error } = await supabase.from("sales").insert(row).select().single();
  if (error) throw new Error(error.message);
  await logActivity(
    input.actingUserId,
    "sale",
    `satış kaydetti: ${Number(data.total).toLocaleString("tr-TR")} TL${
      data.deductedFromStock ? " (stoktan düşüldü)" : " (stoktan düşülmedi)"
    }`
  );
  return data;
}

// ---------- Yakıt (Filotim akaryakıt kartı senkronizasyonu) ----------

// Filotim'in kendi işlem id'si birincil anahtar olarak kullanılıyor —
// aynı işlem tekrar senkronize edildiğinde (her senkronda TÜM geçmiş yeniden
// çekiliyor, bkz. handlers.js) üzerine yazar, yinelenen kayıt oluşmaz.
export async function upsertFuelTransactions(list) {
  if (!list.length) return { count: 0 };
  const rows = list.map((t) => ({ ...t, syncedAt: new Date().toISOString() }));
  const { error } = await supabase.from("fuelTransactions").upsert(rows, { onConflict: "id" });
  if (error) throw new Error(error.message);
  return { count: rows.length };
}

export async function getFuelTransactions() {
  return selectAll("fuelTransactions");
}

// Araç/kart limit-kullanım durumu — TARİHÇE değil, ANLIK durumun bir
// görüntüsü (bkz. filotimSync.js'teki not: sadece hâlâ aktif kartlar).
// Bu yüzden fuelTransactions'ın aksine her senkronda TAMAMEN yenilenir
// (replaceTable ile) — satılan/iptal edilen bir aracın eski limit satırı
// bir sonraki senkronda kendiliğinden kaybolur.
export async function replaceFuelDevices(list) {
  return replaceTable("fuelDevices", list);
}

export async function getFuelDevices() {
  return selectAll("fuelDevices");
}

// Filotim kartı/takip cihazı OLMAYAN araçlar için elle girilen yakıt
// masrafı — aynı "fuelTransactions" tablosuna yazılır ki "Araç Bazlı Yakıt
// Gideri" tablosu ve FuelConsumptionChart hiçbir değişiklik gerekmeden bu
// kayıtları da hesaba katsın (ikisi de sadece plate/amount/liter/processDate
// okuyor, kaynağın Filotim mi elle mi olduğunu bilmiyor). Filotim satırları
// hiçbir zaman createdBy doldurmadığı için (bkz. upsertFuelTransactions)
// "createdBy dolu = manuel kayıt" ayrımı yeterli, ayrı bir kolon gerekmiyor.
export async function addManualFuelEntry(input) {
  const amount = Number(input.amount) || 0;
  if (amount <= 0) throw new Error("Tutar 0'dan büyük olmalı");
  if (!input.plate) throw new Error("Araç seçilmeli");
  const row = {
    // "id" Filotim'in kendi işlem id'siyle aynı kolon (bigint) — Filotim
    // id'leri hep pozitif olduğu için negatif, milisaniye+rastgele tabanlı
    // bir sayı kullanmak çakışmayı garanti şekilde önlüyor (uuid() burada
    // ÇALIŞMAZ, kolon bigint).
    id: -(Date.now() * 1000 + Math.floor(Math.random() * 1000)),
    plate: input.plate,
    amount,
    liter: input.liter != null && input.liter !== "" ? Number(input.liter) : null,
    processDate: input.date || new Date().toISOString().slice(0, 10),
    ...stampCreatedPatch(input.actingUserId),
  };
  const { data, error } = await supabase.from("fuelTransactions").insert(row).select().single();
  if (error) throw new Error(error.message);
  await logActivity(
    input.actingUserId,
    "fuelEntry",
    `manuel yakıt kaydı ekledi: ${input.plate} — ${amount.toLocaleString("tr-TR")} TL`
  );
  return data;
}

async function requireManualFuelEntry(id) {
  const { data: existing, error } = await supabase.from("fuelTransactions").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!existing?.createdBy) throw new Error("Filotim'den senkronize edilen kayıt düzenlenemez/silinemez");
  return existing;
}

export async function updateManualFuelEntry(id, patch) {
  // Giriş şekli addManualFuelEntry ile aynı (plate/amount/liter/date) —
  // "date" burada "processDate" koluna yazılır, kolon adı frontend'e sızmaz.
  const { actingUserId, plate, amount, liter, date } = patch;
  await requireManualFuelEntry(id);
  const next = {};
  if (plate !== undefined) next.plate = plate;
  if (amount !== undefined) next.amount = Number(amount) || 0;
  if (liter !== undefined) next.liter = liter != null && liter !== "" ? Number(liter) : null;
  if (date !== undefined) next.processDate = date;
  const { data, error } = await supabase
    .from("fuelTransactions")
    .update({ ...next, ...stampUpdatedPatch(actingUserId) })
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error(error.message);
  await logActivity(actingUserId, "fuelEntry", "manuel yakıt kaydını güncelledi");
  return data;
}

export async function deleteManualFuelEntry(id, actingUserId) {
  await requireManualFuelEntry(id);
  const { error } = await supabase.from("fuelTransactions").delete().eq("id", id);
  if (error) throw new Error(error.message);
  await logActivity(actingUserId, "fuelEntry", "manuel yakıt kaydını sildi");
}

// ---------- Ayarlar (anahtar/değer) ----------

export async function getSettings() {
  const { data, error } = await supabase.from("settings").select("key, value");
  if (error) throw new Error(error.message);
  const settings = {};
  for (const row of data || []) {
    settings[row.key] = row.value;
  }
  return settings;
}

export async function updateSettings(patch, actingUserId) {
  const rows = Object.entries(patch).map(([key, value]) => ({ key, value }));
  if (rows.length) {
    const { error } = await supabase.from("settings").upsert(rows, { onConflict: "key" });
    if (error) throw new Error(error.message);
    // Değer ASLA loglanmaz (API anahtarı olabilir) — sadece hangi ayarın
    // değiştiği (anahtar adı) kaydedilir.
    await logActivity(actingUserId, "settings", `ayar güncelledi: ${Object.keys(patch).join(", ")}`);
  }
  return getSettings();
}

// ---------- Google Maps kullanım sayacı (Harita sekmesi) ----------

// Google Maps Platform ücretsiz kotası (ayda 10.000 harita açılışı) aşılırsa
// ücretlendirme başlıyor — Harita sekmesini açan HERKESİN (tüm bilgisayarlar)
// toplam açılış sayısını izlemek için "settings" tablosunu ay bazlı bir
// sayaç anahtarıyla (mapsLoads_YYYY-MM) kullanıyoruz; ayrı bir tablo/migrasyon
// gerekmiyor. Yeni ay başlayınca otomatik olarak sıfırdan başlar (yeni anahtar).
function currentMonthKey() {
  return new Date().toISOString().slice(0, 7);
}

export async function getMapUsageCount() {
  const { data, error } = await supabase
    .from("settings")
    .select("value")
    .eq("key", `mapsLoads_${currentMonthKey()}`)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return { count: data ? Number(data.value) || 0 : 0, month: currentMonthKey() };
}

export async function incrementMapUsageCount() {
  const monthKey = currentMonthKey();
  const { count } = await getMapUsageCount();
  const next = count + 1;
  const { error } = await supabase
    .from("settings")
    .upsert({ key: `mapsLoads_${monthKey}`, value: String(next) }, { onConflict: "key" });
  if (error) throw new Error(error.message);
  return { count: next, month: monthKey };
}

// ---------- Kameralar (birden çok DVR/konum — settings.cameras altında) ----------
// Ham okuma — passwordEncrypted dahil. Sadece main.js (RTSP URL oluşturmak için) kullanır,
// renderer'a asla gönderilmez.

async function readCameraList() {
  const { data, error } = await supabase
    .from("settings")
    .select("value")
    .eq("key", "cameras")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (data?.value) {
    try {
      return JSON.parse(data.value);
    } catch {
      return [];
    }
  }

  // Eski tekil-DVR formatından ("cameraConfig") bir kerelik otomatik geçiş —
  // depoda zaten girilmiş DVR ayarları kaybolmasın diye.
  const { data: oldRow, error: oldErr } = await supabase
    .from("settings")
    .select("value")
    .eq("key", "cameraConfig")
    .maybeSingle();
  if (oldErr) throw new Error(oldErr.message);
  if (oldRow?.value) {
    let old;
    try {
      old = JSON.parse(oldRow.value);
    } catch {
      old = null;
    }
    if (old) {
      const migrated = [{ id: uuid(), ...old }];
      await writeCameraList(migrated);
      return migrated;
    }
  }
  return [];
}

async function writeCameraList(list) {
  const { error } = await supabase
    .from("settings")
    .upsert({ key: "cameras", value: JSON.stringify(list) }, { onConflict: "key" });
  if (error) throw new Error(error.message);
}

export async function getCameraList() {
  return readCameraList();
}

// Renderer'a giden sürüm — passwordEncrypted asla dışarı çıkmaz.
export async function getCameraListSettings() {
  const list = await readCameraList();
  return list.map(({ passwordEncrypted, ...rest }) => ({ ...rest, hasCredentials: !!passwordEncrypted }));
}

export async function setCameraList(incomingList, actingUserId) {
  const existing = await readCameraList();
  const existingById = new Map(existing.map((d) => [d.id, d]));
  const prepared = incomingList.map((incoming) => {
    const { passwordEncryptedNew, clearCredentials, hasCredentials, password, ...clean } = incoming;
    const prior = existingById.get(incoming.id);
    if (clearCredentials) {
      clean.passwordEncrypted = null;
    } else if (passwordEncryptedNew) {
      clean.passwordEncrypted = passwordEncryptedNew;
    } else if (prior?.passwordEncrypted) {
      clean.passwordEncrypted = prior.passwordEncrypted;
    }
    return clean;
  });
  await writeCameraList(prepared);
  // Host/kullanıcı adı/şifre/RTSP ASLA loglanmaz — sadece DVR sayısı.
  await logActivity(actingUserId, "camera", `kamera ayarlarını güncelledi (${prepared.length} DVR)`);
  return getCameraListSettings();
}

// ---------- Kullanıcılar ----------

function sanitizeUser(user) {
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    hiddenTabs: user.hiddenTabs || [],
    settingsSections: user.settingsSections || [],
    photo: user.photo || "",
    photoPosition: user.photoPosition || { x: 50, y: 50 },
  };
}

export async function getUsers() {
  const rows = await selectAll("users");
  return rows.map(sanitizeUser);
}

export async function addUser({ name, password, role, hiddenTabs, settingsSections, photo, photoPosition, actingUserId }) {
  // İlk kurulum: hiç kullanıcı yokken (LoginGate.jsx'in "İlk kullanıcıyı
  // oluştur" akışı) henüz kimse giriş yapmamış olduğu için actingUserId de
  // yok — bu durumda admin kontrolü ATLANIR, aksi halde uygulama hiçbir
  // zaman ilk kez kurulamazdı. Sonraki her addUser çağrısı (en az bir
  // kullanıcı zaten varken) admin gerektirir.
  const { count } = await supabase.from("users").select("id", { count: "exact", head: true });
  if (count > 0) {
    await requireAdmin(actingUserId, "Kullanıcı ekleme");
  }
  const user = {
    id: uuid(),
    name,
    passwordHash: hashPassword(password),
    role: role === "admin" ? "admin" : "staff",
    // Kameralar sekmesi sadece "Emre" hesabında görünsün diye (bkz.
    // UsersSection.jsx'teki PERMISSION_TABS notu) her yeni kullanıcı
    // varsayılan olarak hiddenTabs'ında "cameras" ile oluşturulur — admin
    // ekleme formundan farklı bir hiddenTabs seçilse bile üzerine eklenir.
    hiddenTabs: name === "Emre" ? hiddenTabs || [] : [...new Set([...(hiddenTabs || []), "cameras"])],
    settingsSections: settingsSections || [],
    photo: photo || "",
    photoPosition: photoPosition || { x: 50, y: 50 },
  };
  let { data, error } = await supabase.from("users").insert(user).select().single();
  if (error && isMissingColumnError(error, "settingsSections")) {
    // "settingsSections" sütunu (Ayarlar sekmesi bölüm izinleri için) henüz
    // eklenmemiş olabilir — SQL migrasyonu çalıştırılana kadar kullanıcı
    // eklemeyi tamamen bloke etmemek için o alan olmadan tekrar deneriz.
    delete user.settingsSections;
    ({ data, error } = await supabase.from("users").insert(user).select().single());
  }
  if (error) throw new Error(error.message);
  await logActivity(
    actingUserId,
    "user",
    `kullanıcı ekledi: ${user.name} (${user.role === "admin" ? "Yönetici" : "Personel"})`
  );
  return sanitizeUser(data);
}

// Ayarlar sekmesi artık personele de açık olduğu için buraya iki farklı
// çağıran ulaşabiliyor: (1) admin, Kullanıcılar bölümünden BAŞKA birini
// (veya kendini) her alanla güncelliyor — mevcut davranış; (2) personel,
// YENİ "Profilim" bölümünden SADECE KENDİ kaydını, sadece ad/şifre/fotoğraf
// alanlarıyla güncelliyor. Rol/izin alanları (role/hiddenTabs/
// settingsSections) admin olmayan bir çağrıda patch'te gelse bile sessizce
// yok sayılır — aksi halde personel kendi kendine yetki yükseltebilirdi.
// Başka bir kullanıcının id'siyle admin olmayan bir çağrı gelirse tamamen
// reddedilir.
export async function updateUser(id, { name, password, role, hiddenTabs, settingsSections, photo, photoPosition, actingUserId }) {
  const { data: actingUser } = await supabase.from("users").select("role").eq("id", actingUserId).maybeSingle();
  const isAdmin = actingUser?.role === "admin";
  if (!isAdmin && id !== actingUserId) {
    throw new Error("Bu kullanıcıyı güncelleme yetkiniz yok.");
  }

  const { data: user, error: fetchErr } = await supabase
    .from("users")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (fetchErr || !user) throw new Error("Kullanıcı bulunamadı");

  const patch = {};
  const changedLabels = [];
  if (name) {
    patch.name = name;
    if (name !== user.name) changedLabels.push("ad");
  }
  if (password) {
    patch.passwordHash = hashPassword(password);
    changedLabels.push("şifre");
  }
  if (photo !== undefined) {
    patch.photo = photo;
    if (photo !== (user.photo || "")) changedLabels.push("fotoğraf");
  }
  if (photoPosition !== undefined) patch.photoPosition = photoPosition;

  // Rol/izin alanları SADECE admin çağrılarında işlenir.
  if (isAdmin) {
    if (Array.isArray(hiddenTabs)) {
      patch.hiddenTabs = hiddenTabs;
      if (JSON.stringify(hiddenTabs) !== JSON.stringify(user.hiddenTabs || [])) changedLabels.push("izinler");
    }
    if (Array.isArray(settingsSections)) {
      patch.settingsSections = settingsSections;
      if (JSON.stringify(settingsSections) !== JSON.stringify(user.settingsSections || [])) {
        changedLabels.push("ayarlar izinleri");
      }
    }
    if (role === "admin" || role === "staff") {
      if (user.role === "admin" && role === "staff") {
        const { data: admins } = await supabase
          .from("users")
          .select("id")
          .eq("role", "admin")
          .neq("id", id);
        if (!admins || admins.length === 0) {
          throw new Error("Son kalan yönetici personel yapılamaz.");
        }
      }
      patch.role = role;
      if (role !== user.role) changedLabels.push("rol");
    }
  }

  // Admin olmayan bir çağrıda role/hiddenTabs/settingsSections yok
  // sayıldığı için (yukarıda), SADECE bu alanları göndermeye çalışan bir
  // istek patch'i tamamen boş bırakabilir — boş bir .update({}) PostgREST'te
  // anlamsız/hatalı bir sorguya yol açıyordu, bu yüzden burada no-op olarak
  // erken dönüyoruz.
  if (Object.keys(patch).length === 0) {
    return sanitizeUser(user);
  }

  let { data, error } = await supabase.from("users").update(patch).eq("id", id).select().single();
  if (error && isMissingColumnError(error, "settingsSections")) {
    delete patch.settingsSections;
    if (Object.keys(patch).length === 0) return sanitizeUser(user);
    ({ data, error } = await supabase.from("users").update(patch).eq("id", id).select().single());
  }
  if (error) throw new Error(error.message);
  if (changedLabels.length) {
    await logActivity(actingUserId, "user", `kullanıcı güncelledi: ${data.name} (${changedLabels.join(", ")})`);
  }
  return sanitizeUser(data);
}

// createdBy/updatedBy damgası taşıyan tablolar — kullanıcı silinince bu
// referanslar bırakılırsa "users" tablosundaki yabancı anahtar kısıtlaması
// silmeyi engelliyordu (bkz. deleteUser). Kaydın kendisi kalır, sadece "kim
// oluşturdu/güncelledi" bilgisi boşa düşer.
const CREATED_UPDATED_BY_TABLES = ["appointments", "pendingParts", "partCheckouts", "quotes", "incomingOrders"];

export async function deleteUser(id, actingUserId) {
  await requireAdmin(actingUserId, "Kullanıcı silme");
  const { data: allUsers, error } = await supabase.from("users").select("id, role, name");
  if (error) throw new Error(error.message);
  if (allUsers.length <= 1) {
    throw new Error("Son kalan kullanıcı silinemez.");
  }
  const target = allUsers.find((u) => u.id === id);
  const remainingAdmins = allUsers.filter((u) => u.role === "admin" && u.id !== id);
  if (target?.role === "admin" && remainingAdmins.length === 0) {
    throw new Error("Son kalan yönetici silinemez.");
  }

  // Kullanıcının gönderdiği/aldığı mesajlar tamamen silinir (mesaj tek
  // başına iki tarafın kimliğiyle anlamlı — biri silinince saklamanın
  // faydası yok), diğer tablolardaki "kim yaptı" referansları ise sadece
  // null'lanır (asıl kayıt — randevu/teklif/sipariş — silinmez).
  const { error: msgErr } = await supabase
    .from("messages")
    .delete()
    .or(`senderId.eq.${id},recipientId.eq.${id}`);
  if (msgErr) throw new Error(msgErr.message);

  for (const table of CREATED_UPDATED_BY_TABLES) {
    const { error: createdErr } = await supabase.from(table).update({ createdBy: null }).eq("createdBy", id);
    if (createdErr) throw new Error(createdErr.message);
    const { error: updatedErr } = await supabase.from(table).update({ updatedBy: null }).eq("updatedBy", id);
    if (updatedErr) throw new Error(updatedErr.message);
  }

  const { error: activityErr } = await supabase.from("activityLog").update({ actorUserId: null }).eq("actorUserId", id);
  if (activityErr) throw new Error(activityErr.message);

  const { error: delErr } = await supabase.from("users").delete().eq("id", id);
  if (delErr) throw new Error(delErr.message);
  await logActivity(actingUserId, "user", `kullanıcı sildi: ${target?.name || ""}`);
}

export async function verifyLogin(name, password) {
  const { data: users, error } = await supabase.from("users").select("*");
  if (error) throw new Error(error.message);
  const user = (users || []).find((u) => u.name.toLowerCase() === name.toLowerCase());
  if (!user) return null;
  if (!verifyPassword(password, user.passwordHash)) return null;
  await logActivity(user.id, "auth", "giriş yaptı");
  return sanitizeUser(user);
}

// ---------- Fiyat Teklifleri ----------

// "{yıl}-{sıradaki 3 haneli sayı}" — o yıl içindeki en yüksek sıra
// numarasının bir fazlası. Aynı anda iki teklif oluşturulursa (nadir)
// aynı numara üretilebilir; bu, kapsam dışı bırakılan bir yarış durumu.
async function nextQuoteNo() {
  const year = new Date().getFullYear();
  const prefix = `${year}-`;
  const { data, error } = await supabase.from("quotes").select("quoteNo").ilike("quoteNo", `${prefix}%`);
  if (error) throw new Error(error.message);
  const maxSeq = (data || []).reduce((max, r) => {
    const n = parseInt((r.quoteNo || "").slice(prefix.length), 10);
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  return `${prefix}${String(maxSeq + 1).padStart(3, "0")}`;
}

export function getQuotes() {
  return selectAll("quotes", "createdAt");
}

export async function addQuote(input) {
  const quoteNo = await nextQuoteNo();
  const quote = {
    id: uuid(),
    quoteNo,
    customerName: input.customerName,
    contactName: input.contactName || "",
    customerPhone: input.customerPhone || "",
    customerEmail: input.customerEmail || "",
    customerAddress: input.customerAddress || "",
    quoteDate: input.quoteDate,
    validityDays: input.validityDays ?? 15,
    preparedBy: input.preparedBy || "",
    currency: input.currency || "TRY",
    items: input.items || [],
    paymentTerms: input.paymentTerms || "Nakit · Anlaşmalı Kredi ve Banka Kartları · Havale/EFT",
    warranty: input.warranty || "2 Yıl",
    notes: input.notes || "Fiyatlara aksi belirtilmedikçe nakliye ve montaj dahil değildir.",
    iban: input.iban || "",
    discountRate:
      input.discountRate != null && input.discountRate !== "" ? Number(input.discountRate) : 0,
    ...stampCreatedPatch(input.actingUserId),
  };
  const { data, error } = await supabase.from("quotes").insert(quote).select().single();
  if (error) throw new Error(error.message);
  await logActivity(input.actingUserId, "quote", `teklif oluşturdu: ${data.quoteNo} (${data.customerName})`);
  return data;
}

export async function updateQuote(id, patch) {
  const { actingUserId, ...rest } = patch;
  const finalPatch = { ...rest, ...stampUpdatedPatch(actingUserId) };
  const { data, error } = await supabase
    .from("quotes")
    .update(finalPatch)
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error("Teklif bulunamadı");
  await logActivity(actingUserId, "quote", `teklif güncelledi: ${data.quoteNo} (${data.customerName})`);
  return data;
}

export async function deleteQuote(id, actingUserId) {
  const { data: existing } = await supabase
    .from("quotes")
    .select("quoteNo, customerName")
    .eq("id", id)
    .maybeSingle();
  const { error } = await supabase.from("quotes").delete().eq("id", id);
  if (error) throw new Error(error.message);
  await logActivity(
    actingUserId,
    "quote",
    `teklif sildi: ${existing?.quoteNo || ""} (${existing?.customerName || ""})`
  );
}

// ---------- Gelen Siparişler (Vitra bayisi olarak diğer firmalardan alınan siparişler) ----------

// "{yıl}-{sıradaki 3 haneli sayı}" — nextQuoteNo() ile aynı desen, ayrı
// tablo/kolon üzerinde.
async function nextOrderNo() {
  const year = new Date().getFullYear();
  const prefix = `${year}-`;
  const { data, error } = await supabase
    .from("incomingOrders")
    .select("orderNo")
    .ilike("orderNo", `${prefix}%`);
  if (error) throw new Error(error.message);
  const maxSeq = (data || []).reduce((max, r) => {
    const n = parseInt((r.orderNo || "").slice(prefix.length), 10);
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  return `${prefix}${String(maxSeq + 1).padStart(3, "0")}`;
}

export function getIncomingOrders() {
  return selectAll("incomingOrders", "createdAt");
}

export async function addIncomingOrder(input) {
  const orderNo = await nextOrderNo();
  const order = {
    id: uuid(),
    orderNo,
    customerName: input.customerName,
    contactName: input.contactName || "",
    customerPhone: input.customerPhone || "",
    customerEmail: input.customerEmail || "",
    customerAddress: input.customerAddress || "",
    orderDate: input.orderDate,
    items: input.items || [],
    currency: input.currency || "TRY",
    discountRate:
      input.discountRate != null && input.discountRate !== "" ? Number(input.discountRate) : 0,
    status: input.status || "yeni",
    statusUpdatedAt: new Date().toISOString(),
    deliveryType: input.deliveryType || "kendi_aracimiz",
    deliveryNote: input.deliveryNote || "",
    notes: input.notes || "",
    reminderAt: input.reminderAt || null,
    reminderNote: input.reminderNote || "",
    reminderUserIds: input.reminderUserIds || [],
    reminderNotifiedUserIds: [],
    reminderDismissedUserIds: [],
    ...stampCreatedPatch(input.actingUserId),
  };
  const { data, error } = await supabase.from("incomingOrders").insert(order).select().single();
  if (error) throw new Error(error.message);
  await logActivity(
    input.actingUserId,
    "incomingOrder",
    `gelen sipariş oluşturdu: ${data.orderNo} (${data.customerName})`
  );
  return data;
}

export async function updateIncomingOrder(id, patch) {
  const { actingUserId, ...rest } = patch;
  // "status" değişiyorsa statusUpdatedAt'i biz damgalıyoruz — istemci
  // saatine/unutkanlığına güvenmemek için önce mevcut durumu okuyup
  // karşılaştırıyoruz.
  if (rest.status || "reminderAt" in rest) {
    const { data: existing } = await supabase
      .from("incomingOrders")
      .select("status, reminderAt")
      .eq("id", id)
      .maybeSingle();
    if (existing && rest.status && existing.status !== rest.status) {
      rest.statusUpdatedAt = new Date().toISOString();
    }
    // Hatırlatma tarihi değiştiyse bu YENİ bir hatırlatmadır — eski
    // hatırlatmayı görüp kapatmış/bildirilmiş kullanıcılar için de baştan
    // sayılmalı, yoksa yeni hatırlatma onlara hiç gösterilmez.
    if (existing && "reminderAt" in rest && existing.reminderAt !== rest.reminderAt) {
      rest.reminderNotifiedUserIds = [];
      rest.reminderDismissedUserIds = [];
    }
  }
  const finalPatch = { ...rest, ...stampUpdatedPatch(actingUserId) };
  const { data, error } = await supabase
    .from("incomingOrders")
    .update(finalPatch)
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error("Sipariş bulunamadı");
  await logActivity(
    actingUserId,
    "incomingOrder",
    `gelen sipariş güncelledi: ${data.orderNo} (${data.customerName})`
  );
  return data;
}

export async function deleteIncomingOrder(id, actingUserId) {
  const { data: existing } = await supabase
    .from("incomingOrders")
    .select("orderNo, customerName")
    .eq("id", id)
    .maybeSingle();
  const { error } = await supabase.from("incomingOrders").delete().eq("id", id);
  if (error) throw new Error(error.message);
  await logActivity(
    actingUserId,
    "incomingOrder",
    `gelen sipariş sildi: ${existing?.orderNo || ""} (${existing?.customerName || ""})`
  );
}

// Bir hatırlatma zamanı geldiğinde her hedef kullanıcının istemcisi kendi
// bildirimini gösterir gösterir göstermez burayı çağırır — aynı kullanıcıya
// başka bir bilgisayarda/yeniden başlatmada TEKRAR bildirim gitmesin diye
// "kime zaten bildirildi" listesi sunucuda (bu satırda) tutulur. Küçük ofis
// ekibi ve düşük yazma sıklığı nedeniyle oku-değiştir-yaz burada yeterli
// (updateUser'ın hiddenTabs alanıyla aynı yarış-durumu profili).
export async function markIncomingOrderReminderNotified(id, userId) {
  const { data: existing, error: selErr } = await supabase
    .from("incomingOrders")
    .select("reminderNotifiedUserIds")
    .eq("id", id)
    .maybeSingle();
  if (selErr) throw new Error(selErr.message);
  const current = existing?.reminderNotifiedUserIds || [];
  if (current.includes(userId)) return;
  const { error } = await supabase
    .from("incomingOrders")
    .update({ reminderNotifiedUserIds: [...current, userId] })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

// "reminderNotifiedUserIds"'den AYRI, bilinçli bir alan — o, native OS
// bildiriminin bir kullanıcıya sadece bir kez gitmesini sağlar (hatırlatma
// süresi geçer geçmez otomatik işaretlenir), bu ise header'daki hatırlatma
// listesinden kullanıcının kendi isteğiyle (çöp kutusu ikonuna basarak)
// kaldırmasını sağlar. İkisini aynı alanda tutsaydık, bildirim ateşlenir
// ateşlenmez header'daki kayıt da anında (kullanıcı hiç görmeden) kaybolurdu.
export async function dismissIncomingOrderReminder(id, userId) {
  const { data: existing, error: selErr } = await supabase
    .from("incomingOrders")
    .select("reminderDismissedUserIds")
    .eq("id", id)
    .maybeSingle();
  if (selErr) throw new Error(selErr.message);
  const current = existing?.reminderDismissedUserIds || [];
  if (current.includes(userId)) return;
  const { error } = await supabase
    .from("incomingOrders")
    .update({ reminderDismissedUserIds: [...current, userId] })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

// ---------- Mesajlar (ofis çalışanları arası birebir) ----------

// Bir kullanıcının taraf olduğu TÜM mesajları (gönderdiği + aldığı) tek
// seferde çekip renderer'da kişiye göre gruplandırıyoruz — ofis ekibi küçük
// olduğu için ayrı bir "conversations" tablosuna gerek yok.
export async function getMessagesFor(userId) {
  const { data, error } = await supabase
    .from("messages")
    .select("*")
    .or(`senderId.eq.${userId},recipientId.eq.${userId}`)
    .order("createdAt", { ascending: true });
  if (error) throw new Error(error.message);
  return data || [];
}

// ---------- Push Bildirim Cihaz Token'ları (iOS native uygulama) ----------
// Not: "deviceTokens" tablosu diğer tüm tablolar gibi Supabase dashboard'unda
// elle oluşturulmalı — bkz. proje kökündeki APNS_SETUP.md.
export async function registerDeviceToken(userId, token, platform) {
  const { error } = await supabase
    .from("deviceTokens")
    .upsert(
      { userId, token, platform: platform || "ios", updatedAt: new Date().toISOString() },
      { onConflict: "token" }
    );
  if (error) throw new Error(error.message);
}

export async function getDeviceTokensForUser(userId) {
  const { data, error } = await supabase.from("deviceTokens").select("token, platform").eq("userId", userId);
  if (error) throw new Error(error.message);
  return data || [];
}

// APNs "bu token artık geçersiz" derse (uygulama silinmiş/bildirim izni
// kaldırılmış) çağrılır — aksi halde her mesajda aynı ölü token'a boşuna
// istek atmaya devam ederdik.
export async function removeDeviceToken(token) {
  await supabase.from("deviceTokens").delete().eq("token", token);
}

export async function sendMessage(senderId, recipientId, body) {
  const message = {
    id: uuid(),
    senderId,
    recipientId,
    body,
    createdAt: new Date().toISOString(),
    readAt: null,
  };
  const { data, error } = await supabase.from("messages").insert(message).select().single();
  if (error) throw new Error(error.message);
  return data;
}

// currentUserId'nin otherUserId'den aldığı, henüz okunmamış mesajları
// "okundu" olarak işaretler (sohbet açıldığında çağrılır).
export async function markMessagesRead(currentUserId, otherUserId) {
  const { error } = await supabase
    .from("messages")
    .update({ readAt: new Date().toISOString() })
    .eq("recipientId", currentUserId)
    .eq("senderId", otherUserId)
    .is("readAt", null);
  if (error) throw new Error(error.message);
}

export async function deleteMessage(id, actingUserId) {
  // Sadece kendi gönderdiği mesajı silebilir.
  const { error } = await supabase.from("messages").delete().eq("id", id).eq("senderId", actingUserId);
  if (error) throw new Error(error.message);
}

// ---------- Ücret Takip (Vitra'dan alınacak ücretlerin takibi) ----------
// Eskiden Excel'de elle tutulan "Yedek Parça / İşçilik / Garanti Dahili"
// dökümünün sistem içi karşılığı. Kullanıcı KDV HARİÇ tutarı girer, KDV
// oranı kayıt bazında değişebildiği için (bkz. teklif ekranındaki aynı
// yaklaşım) totalAmount (KDV dahil) o anki orana göre hesaplanıp AYRICA
// saklanır — ileride varsayılan oran değişse bile geçmiş kayıtların/aylık
// arşivin toplamı bozulmasın diye.

export async function listFeeEntries() {
  const { data, error } = await supabase.from("feeEntries").select("*").order("date", { ascending: false });
  if (error) throw new Error(error.message);
  return data;
}

export async function addFeeEntry(input) {
  const amount = Number(input.amount) || 0;
  if (amount <= 0) throw new Error("Tutar 0'dan büyük olmalı");
  if (!["yedekParca", "iscilik", "garantiDahili", "urunler"].includes(input.category)) {
    throw new Error("Geçersiz kategori");
  }
  const vatRate = Number(input.vatRate ?? 20);
  const totalAmount = amount * (1 + vatRate / 100);
  const row = {
    id: uuid(),
    category: input.category,
    description: input.description || "",
    amount,
    vatRate,
    totalAmount,
    date: input.date || new Date().toISOString().slice(0, 10),
    note: input.note || "",
    ...stampCreatedPatch(input.actingUserId),
  };
  const { data, error } = await supabase.from("feeEntries").insert(row).select().single();
  if (error) throw new Error(error.message);
  await logActivity(
    input.actingUserId,
    "feeEntry",
    `ücret takip kaydı ekledi: ${FEE_CATEGORY_LABELS[input.category]} — ${totalAmount.toFixed(2)}₺ (KDV dahil)`
  );
  return data;
}

export async function updateFeeEntry(id, patch) {
  const { actingUserId, ...rest } = patch;
  const next = { ...rest };
  // Tutar ya da oran değiştiyse KDV dahil toplamı yeniden hesapla — ikisi de
  // verilmediyse mevcut kaydı okuyup eksik taraftan tamamlamamız gerekir.
  if (next.amount !== undefined || next.vatRate !== undefined) {
    const { data: existing } = await supabase.from("feeEntries").select("*").eq("id", id).maybeSingle();
    const amount = Number(next.amount ?? existing?.amount ?? 0);
    const vatRate = Number(next.vatRate ?? existing?.vatRate ?? 20);
    next.amount = amount;
    next.vatRate = vatRate;
    next.totalAmount = amount * (1 + vatRate / 100);
  }
  const { data, error } = await supabase
    .from("feeEntries")
    .update({ ...next, ...stampUpdatedPatch(actingUserId) })
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error(error.message);
  await logActivity(actingUserId, "feeEntry", "ücret takip kaydını güncelledi");
  return data;
}

export async function deleteFeeEntry(id, actingUserId) {
  const { error } = await supabase.from("feeEntries").delete().eq("id", id);
  if (error) throw new Error(error.message);
  await logActivity(actingUserId, "feeEntry", "ücret takip kaydını sildi");
}

const FEE_CATEGORY_LABELS = {
  yedekParca: "Yedek Parça",
  iscilik: "İşçilik",
  garantiDahili: "Garanti Dahili",
  urunler: "Ürünler",
};
