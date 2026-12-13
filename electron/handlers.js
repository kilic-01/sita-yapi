// Uygulamanın tüm iş mantığı burada toplanır. Electron (main.js, IPC ile) ve
// telefon/tarayıcı testi için çalışan web sunucusu (server/index.js, HTTP ile)
// aynı fonksiyonları çağırır — mantık tek yerde, iki farklı taşıma katmanı var.

import * as db from "./db.js";
import * as b2b from "./b2b.js";
import { geocodeAddress } from "./googleMaps.js";
import { buildGeocodeAttempts } from "./geocodeQuery.js";
import { estimateJobDurationMinutes } from "./gemini.js";
import { getRandomFeaturedImage } from "./wikimedia.js";
import { lookupVitraProduct, loadFirstImagesByCode, normalizeCode, isConfidentImageMatch, findVitraVideo, listVitraCollections, lookupVitraCollection } from "./vitraCatalog.js";
import { assignToTechnicians, orderTechnicianStops, isOnLeave, haversineDistance } from "./routing.js";
import { GOOGLE_MAPS_API_KEY, GEMINI_API_KEY, FILOTIM_API_KEY, SHOP_LOCATION } from "./config.js";
import { fetchFuelPurchases, fetchFuelDevices, fetchFleetSummary } from "./filotimSync.js";
import { sendPushNotificationToTokens } from "./apnsPush.js";
import { sendFcmPushNotificationToTokens } from "./fcmPush.js";

// API anahtarları önce Ayarlar'dan yönetici tarafından girilmiş bir
// değer var mı diye kontrol eder, yoksa electron/config.js'teki varsayılana
// döner. Böylece anahtarlar uygulama yeniden başlatılmadan Ayarlar'dan
// güncellenebilir.
async function currentApiKeys() {
  const settings = await db.getSettings();
  return {
    googleMapsApiKey: settings.googleMapsApiKey || GOOGLE_MAPS_API_KEY || "",
    geminiApiKey: settings.geminiApiKey || GEMINI_API_KEY || "",
    filotimApiKey: settings.filotimApiKey || FILOTIM_API_KEY || "",
  };
}

// Google'ın bulduğu adres, kullanıcının seçtiği ilçeyi içermiyorsa (aynı isimli
// sokak başka bir ilçede bulunmuş olabilir) veya sonuç eksik/kaba bir eşleşmeyse
// bunu kullanıcıya açıklayan bir uyarı metni üretir.
function checkGeocodeQuality(result, addressDetail) {
  if (result.approximate) {
    return `Google bu adresin tam sokak/bina konumunu bulamadı, sadece mahalle/ilçe merkezine yakın bir tahmini konum kullandı (bulduğu: "${result.formattedAddress}"). Sokak/bina bilgisini kontrol edin.`;
  }
  // partial_match TEK BAŞINA güvenilmezlik anlamına gelmiyor — Google,
  // adresinizdeki "Kat:7"/"D:15"/"21/A Blok" gibi ek tanımlayıcı detayları
  // kendi standart formatında birebir tekrar edemediğinde de bu bayrağı
  // koyuyor, konumun kendisi ROOFTOP (bina bazında tam isabet) olsa bile.
  // Bu yüzden partial_match'i sadece hassasiyet DÜŞÜKSE (bina/adres aralığı
  // net değilse) gerçek bir uyarı sayıyoruz. GEOMETRIC_CENTER (sokak
  // seviyesinde doğru, sadece bina numarası net değil) de yeterince
  // güvenilir kabul ediliyor — teknisyen zaten doğru sokakta olur, bina
  // numarasını sahada bulur; bunu APPROXIMATE (mahalle/ilçe merkezi) ile
  // aynı kefeye koymak gereksiz yanlış alarma yol açıyordu.
  const highPrecision =
    result.locationType === "ROOFTOP" ||
    result.locationType === "RANGE_INTERPOLATED" ||
    result.locationType === "GEOMETRIC_CENTER";
  if (result.partialMatch && !highPrecision) {
    return `Google adresi eksik/kısmi eşleştirdi (bulduğu: "${result.formattedAddress}") — konum yanlış olabilir. Adresi kontrol edin.`;
  }
  const expectedIlce = addressDetail?.ilce;
  if (expectedIlce && !resultMatchesIlce(result, expectedIlce, addressDetail?.mahalle)) {
    return `Google bu adresi "${expectedIlce}" ilçesinde bulamadı, bunun yerine "${result.formattedAddress}" konumunu buldu — aynı isimli sokak başka bir ilçede olabilir. Lütfen adresi kontrol edin.`;
  }
  return null;
}

// Google'ın "ilçe" için hangi address_component TÜRÜNÜ kullanacağı tutarlı
// değil (bkz. geocodeQuery.js'teki aynı not: bazen administrative_area_level_2,
// bazen sublocality) — ve tanınmış semtlerde (ör. Etiler → Beşiktaş) Google
// ilçeyi HEM formatted_address'e HEM address_components'a HİÇ EKLEMEYEBİLİYOR,
// doğrudan mahalleden ile'ye atlıyor. Önceki sürüm sadece formatted_address'te
// düz metin arıyordu — bu durumda ilçe hiç geçmediği için doğru bulunmuş bir
// adres bile "yanlış ilçe" sanılıyordu ve dispatcher adresi ne kadar
// düzeltirse düzeltsin uyarı hiç kaybolmuyordu. Şimdi: (1) ilçe adı formatted
// address'te YA DA herhangi bir address_component'ta geçiyorsa doğru say;
// (2) ilçe hiç geçmiyorsa ama beklenen MAHALLE adı geçiyorsa yine doğru say
// (Google'ın doğru mahalleyi bulmuş olması, ilçe ayrıca teyit edilemese bile
// güçlü bir kanıt) — sadece Google GERÇEKTEN BAŞKA bir ilçe belirtirse uyar.
function resultMatchesIlce(result, expectedIlce, expectedMahalle) {
  const haystacks = [result.formattedAddress, ...(result.addressComponents || []).map((c) => c.long_name)]
    .filter(Boolean)
    .map((s) => s.toLocaleUpperCase("tr"));

  const targetIlce = expectedIlce.toLocaleUpperCase("tr");
  if (haystacks.some((s) => s.includes(targetIlce))) return true;

  const targetMahalle = expectedMahalle?.trim().toLocaleUpperCase("tr");
  if (targetMahalle && haystacks.some((s) => s.includes(targetMahalle))) return true;

  return false;
}

// buildRoutes'ta konumu belirsiz/hiç bulunamamış (geocodeProblem) bir randevuyu
// hangi teknisyenin rotasına ekleyeceğimize karar verir. Konumu (yaklaşık da
// olsa) varsa, o gün GERÇEKTEN konumlanmış duraklara (referencePoints) en
// yakın olanın teknisyenini seçer — açı/kümeleme hesabına hiç dahil edilmez,
// sadece son eklenen ekstra durak olarak iliştirilir. Konumu hiç yoksa (Google
// adresi tamamen bulamadı) coğrafi mesafe hesaplanamaz; bunun yerine aynı
// ilçede başka bir durağı olan teknisyen aranır. Hiçbir referans/eşleşme
// yoksa (o gün kimsenin rotası yok, ya da hiç aynı ilçede iş yok) null döner
// — randevu eskisi gibi "pending" kalıp dispatcher'ın elle müdahalesini bekler.
function pickNearestTechnicianId(problem, referencePoints) {
  if (referencePoints.length === 0) return null;
  if (problem.lat != null && problem.lng != null) {
    let bestId = null;
    let bestDist = Infinity;
    for (const ref of referencePoints) {
      const d = haversineDistance(problem, ref);
      if (d < bestDist) {
        bestDist = d;
        bestId = ref.technicianId;
      }
    }
    return bestId;
  }
  const ilce = problem.addressDetail?.ilce?.trim().toLocaleUpperCase("tr");
  if (!ilce) return null;
  const match = referencePoints.find(
    (ref) => ref.addressDetail?.ilce?.trim().toLocaleUpperCase("tr") === ilce
  );
  return match ? match.technicianId : null;
}

// Geocoding artık randevu kaydını BEKLETMİYOR (bkz. addAppointment/
// updateAppointment) — kayıt önce lat/lng boş şekilde oluşturulur/güncellenir,
// bu fonksiyon arkaplanda (fire-and-forget) çalışıp sonucu ayrıca yazar. Bu
// güncelleme zaten var olan Supabase Realtime mekanizmasıyla tüm açık
// pencerelere otomatik yayılır — "Adres sorunları" uyarısı (bkz.
// src/lib/useHeaderAlerts.js, appointments.geocodeIssue'a bakıyor) ekstra
// hiçbir kod eklenmeden kendiliğinden güncellenir.
async function runBackgroundGeocode(appointmentId, addressDetail, googleMapsApiKey) {
  try {
    const attempts = buildGeocodeAttempts(addressDetail || {});
    if (attempts.length === 0) {
      await db.updateAppointment(appointmentId, {
        geocodeIssue: "Konum kontrolü gerekli — adres bilgisi (mahalle/ilçe) eksik.",
      });
      return;
    }
    const result = await geocodeAddress(null, googleMapsApiKey, attempts);
    if (result.ok) {
      const geocodeWarning = checkGeocodeQuality(result, addressDetail);
      await db.updateAppointment(appointmentId, {
        lat: result.lat,
        lng: result.lng,
        geocodeIssue: geocodeWarning,
      });
      // placeId/geocodePrecision opsiyonel kolonlar — SQL migrasyonu henüz
      // çalıştırılmamışsa bu tablo satırı hiç yoktur, o durumda sessizce
      // atlanır (asıl lat/lng/geocodeIssue güncellemesi zaten yukarıda
      // tamamlanmış oldu, bu ayrı/best-effort bir ek).
      if (result.placeId || result.locationType) {
        try {
          await db.updateAppointment(appointmentId, {
            placeId: result.placeId ?? null,
            geocodePrecision: result.locationType ?? null,
          });
        } catch {
          // kolonlar henüz eklenmemiş olabilir — yoksay
        }
      }
    } else {
      await db.updateAppointment(appointmentId, {
        geocodeIssue: "Konum kontrolü gerekli — adres bulunamadı, lütfen kontrol edin.",
      });
    }
  } catch (err) {
    // Arkaplan işi — kullanıcıya gösterecek bir yer yok, sadece logla ki
    // gerçek bir hata (ör. kod hatası) sessizce kaybolmasın.
    console.error("Arkaplan geocoding hatası:", err);
  }
}

// estimateJobDurationMinutes (Gemini çağrısı) kötü ağ koşullarında ~21sn'ye
// kadar sürebiliyor (10sn deneme + 1.5sn bekleme + 10sn tekrar deneme) ve bu
// süre mobil istemcilerin (Android/iOS) istek zaman aşımı sınırını aşabiliyor
// — istemci "zaman aşımı" hatası gösterirken kayıt sunucuda zaten başarıyla
// oluşuyordu. runBackgroundGeocode ile AYNI desen: kayıt HEMEN (tahmini süre
// olmadan) oluşturulup dönülüyor, tahmin arkaplanda hesaplanıp geldiğinde
// satıra yazılıyor — mevcut realtime akışıyla ekrana kendiliğinden yansır.
async function runBackgroundEstimate(appointmentId, complaint, geminiApiKey) {
  try {
    const estimatedDurationMinutes = await estimateJobDurationMinutes(complaint, geminiApiKey);
    if (estimatedDurationMinutes != null) {
      await db.updateAppointment(appointmentId, { estimatedDurationMinutes });
    }
  } catch (err) {
    console.error("Arkaplan süre tahmini hatası:", err);
  }
}

export function listAppointments() {
  return db.getAppointments();
}

export function listAppointmentsByDate(date) {
  return db.getAppointmentsByDate(date);
}

export function searchAppointments(text) {
  return db.searchAppointments(text);
}

export function listAppointmentsByCustomer(name, phone, excludeId) {
  return db.getAppointmentsByCustomer(name, phone, excludeId);
}

export async function addAppointment(input) {
  const { googleMapsApiKey, geminiApiKey } = await currentApiKeys();

  // Dispatcher oluştururken bilerek bir teknisyen seçtiyse (ör. bilgi zaten
  // o teknisyen üzerinden geldiyse), randevu doğrudan ona atanmış olarak
  // oluşturulur ve `manuallyAssigned` ile otomatik rotalama (buildRoutes)
  // havuzunun dışında tutulur — reassignAppointment'taki aynı
  // doğrulama/sıra numarası deseni burada da uygulanır.
  let status = "pending";
  let assignedTechnicianId = null;
  let stopOrder = null;
  let manuallyAssigned = false;

  if (input.assignedTechnicianId) {
    const technicians = await db.getTechnicians();
    const technician = technicians.find((t) => t.id === input.assignedTechnicianId);
    if (!technician) throw new Error("Teknisyen bulunamadı");
    // "İş Atanabilir" (assignable) SADECE otomatik rota oluşturma (buildRoutes)
    // havuzunu belirler — çıraklara iş öğretmek için dispatcher'ın ara sıra
    // elle tek bir randevu vermesi engellenmemeli, bu yüzden burada
    // assignable === false için bir blok YOK.
    if (isOnLeave(technician, input.scheduledDate)) {
      throw new Error(`${technician.name}, ${input.scheduledDate} tarihinde izinli — randevu atanamaz.`);
    }

    const siblings = await db.getRoutedStopOrders(technician.id, input.scheduledDate);
    const maxOrder = siblings.reduce((max, a) => Math.max(max, a.stopOrder ?? -1), -1);

    status = "routed";
    assignedTechnicianId = technician.id;
    stopOrder = maxOrder + 1;
    manuallyAssigned = true;
  }

  const appointment = await db.addAppointment({
    ...input,
    lat: null,
    lng: null,
    geocodeIssue: null,
    estimatedDurationMinutes: null,
    status,
    assignedTechnicianId,
    stopOrder,
    manuallyAssigned,
  });

  // Kayıt zaten oluşturuldu — geocoding'in VE süre tahmininin (Gemini)
  // bitmesini BEKLEMEDEN dönüyoruz. Sonuçlar arkaplanda appointments
  // satırına yazılır ve mevcut realtime akışıyla tüm ekranlara kendiliğinden
  // yayılır.
  if (googleMapsApiKey) {
    runBackgroundGeocode(appointment.id, input.addressDetail, googleMapsApiKey);
  }
  if (geminiApiKey && input.complaint && input.complaint.trim()) {
    runBackgroundEstimate(appointment.id, input.complaint, geminiApiKey);
  }

  return { appointment, geocodeError: null, geocodeWarning: null };
}

export async function updateAppointment(id, patch) {
  const { googleMapsApiKey, geminiApiKey } = await currentApiKeys();
  const existing = await db.getAppointmentById(id);
  const finalPatch = { ...patch };

  // AppointmentForm.jsx her kaydetmede TÜM alanları (dolayısıyla address'i
  // de) gönderir — kullanıcı sadece bir ücret/not eklemiş olsa bile. Bu
  // yüzden "adres alanı dolu mu" değil, "adres GERÇEKTEN değişti mi" bakılır;
  // yoksa her kayıtta gereksiz yere yeniden geocode edilir VE (aşağıda)
  // teknisyen ataması/rota boşuna sıfırlanır.
  const addressChanged = patch.address && patch.address !== existing?.address;
  const scheduleChanged = patch.scheduledDate && patch.scheduledDate !== existing?.scheduledDate;

  // Şikayet tamamen boşaltıldıysa tahmin edilecek bir şey yok — eski
  // (artık alakasız) süre tahminini hemen temizliyoruz. Şikayet dolu/
  // değiştiyse tahmin arkaplanda hesaplanır (aşağıda, kayıt döndükten sonra).
  if (patch.complaint !== undefined && !patch.complaint.trim()) {
    finalPatch.estimatedDurationMinutes = null;
  }

  // Not: adres ya da tarih değişse bile durum/teknisyen ataması/rota sırası
  // artık OTOMATİK sıfırlanmıyor — kullanıcı isteği üzerine kaldırıldı,
  // randevu en son ne durumdaysa (ör. "routed"/"completed") düzenlemeden
  // sonra da öyle kalıyor. Adres büyük ölçüde değiştiyse rotanın artık
  // coğrafi olarak anlamlı olmayabileceğini unutmayın — gerekirse dispatcher
  // aşağıdaki teknisyen seçimini elle değiştirip yeniden atayabilir.

  // Dispatcher düzenleme formunda teknisyen seçimini değiştirdiyse (yeni
  // bir teknisyen seçti ya da "Otomatik rota" ile temizledi) — addAppointment
  // ile aynı doğrulama/sıra numarası deseni burada da uygulanır.
  const technicianSelectionChanged =
    patch.assignedTechnicianId !== undefined && patch.assignedTechnicianId !== (existing?.assignedTechnicianId || null);

  if (technicianSelectionChanged) {
    if (patch.assignedTechnicianId) {
      const technicians = await db.getTechnicians();
      const technician = technicians.find((t) => t.id === patch.assignedTechnicianId);
      if (!technician) throw new Error("Teknisyen bulunamadı");
      // addAppointment'taki ile aynı gerekçe: assignable sadece otomatik
      // rotalama havuzunu belirler, elle atamayı engellemez.
      const targetDate = finalPatch.scheduledDate || existing?.scheduledDate;
      if (isOnLeave(technician, targetDate)) {
        throw new Error(`${technician.name}, ${targetDate} tarihinde izinli — randevu atanamaz.`);
      }

      const siblings = (await db.getRoutedStopOrders(technician.id, targetDate)).filter((a) => a.id !== id);
      const maxOrder = siblings.reduce((max, a) => Math.max(max, a.stopOrder ?? -1), -1);

      finalPatch.status = "routed";
      finalPatch.stopOrder = maxOrder + 1;
      finalPatch.manuallyAssigned = true;
    } else {
      // Dispatcher "Otomatik rota" seçti — mevcut atamaya (status/
      // assignedTechnicianId/stopOrder) DOKUNMADAN sadece elle-atama
      // bayrağını kaldırıyoruz ki bir sonraki buildRoutes çalıştırmasında
      // normal şekilde yeniden dağıtılabilsin. Adres/tarih AYRICA
      // değiştiyse bu, dispatcher'ın "atamayı bilerek boşalt" isteğidir —
      // o durumda assignedTechnicianId'yi patch'te bırakıp gerçekten
      // temizliyoruz.
      if (!addressChanged && !scheduleChanged) {
        delete finalPatch.assignedTechnicianId;
      }
      finalPatch.manuallyAssigned = false;
    }
  }

  const appointment = await db.updateAppointment(id, finalPatch);
  await db.logActivity(patch.actingUserId, "appointment", `randevu bilgilerini güncelledi: ${appointment.customerName}`);

  // Adres değiştiyse, geocoding'i beklemeden dönüyoruz — eski konum
  // (varsa) arkaplan sonucu gelene kadar ekranda kalır, kayıt engellenmez.
  if (addressChanged && googleMapsApiKey) {
    runBackgroundGeocode(id, patch.addressDetail, googleMapsApiKey);
  }
  // Şikayet değiştiyse süre tahmini de aynı şekilde arkaplanda yeniden
  // hesaplanır — addAppointment'taki aynı zaman aşımı gerekçesi.
  if (patch.complaint !== undefined && geminiApiKey && patch.complaint && patch.complaint.trim()) {
    runBackgroundEstimate(id, patch.complaint, geminiApiKey);
  }

  return { appointment, geocodeError: null, geocodeWarning: null };
}

export function deleteAppointment(id, actingUserId) {
  return db.deleteAppointment(id, actingUserId);
}

export function listPendingParts() {
  return db.getPendingParts();
}

export function addPendingPart(input) {
  return db.addPendingPart(input);
}

export function updatePendingPart(id, patch) {
  return db.updatePendingPart(id, patch);
}

export function deletePendingPart(id, actingUserId) {
  return db.deletePendingPart(id, actingUserId);
}

export function markPendingPartReminderSent(id, userId) {
  return db.markPendingPartReminderSent(id, userId);
}

export function listPartCheckouts() {
  return db.getPartCheckouts();
}

export function addPartCheckout(input) {
  return db.addPartCheckout(input);
}

export function reconcilePartCheckout(id, patch) {
  return db.reconcilePartCheckout(id, patch);
}

export function updatePartCheckout(id, patch) {
  return db.updatePartCheckout(id, patch);
}

export function deletePartCheckout(id, actingUserId) {
  return db.deletePartCheckout(id, actingUserId);
}

export function listFeeEntries() {
  return db.listFeeEntries();
}

export function addFeeEntry(input) {
  return db.addFeeEntry(input);
}

export function updateFeeEntry(id, patch) {
  return db.updateFeeEntry(id, patch);
}

export function deleteFeeEntry(id, actingUserId) {
  return db.deleteFeeEntry(id, actingUserId);
}

const STATUS_LABELS_TR = {
  pending: "Bekliyor",
  routed: "Rotalandı",
  completed: "Tamamlandı",
  cancelled: "İptal Edildi",
};

export async function setAppointmentStatus(id, status, actingUserId) {
  const appointment = await db.updateAppointment(id, { status, actingUserId });
  await db.logActivity(
    actingUserId,
    "appointment",
    `randevu durumunu değiştirdi: ${STATUS_LABELS_TR[status] || status} (${appointment.customerName})`
  );
  return appointment;
}

export async function reassignAppointment(id, technicianId, actingUserId) {
  // ÖNEMLİ: burada bilerek db.getAppointments() (tüm ~20 bin+ randevuyu
  // sayfalayarak çeken fonksiyon) KULLANILMIYOR — sadece tek bir randevuyu
  // bulmak ve bir teknisyenin bir gündeki sıradaki son durağını hesaplamak
  // için tüm tabloyu çekmek her atama değişikliğini birkaç saniyeye
  // uzatıyordu; kullanıcı işlemin başarısız olduğunu sanıp aynı teknisyeni
  // tekrar tekrar seçiyordu. Bunun yerine tek randevuyu id'den, "kardeş"
  // durakları da sunucu tarafında filtrelenmiş küçük bir sorguyla çekiyoruz.
  const appointment = await db.getAppointmentById(id);
  if (!appointment) throw new Error("Randevu bulunamadı");

  // Arayüzdeki dropdown zaten izinli teknisyenleri gizliyor, ama bu kontrol
  // SADECE orada olursa başka bir yoldan (ör. eski/stale bir ekran durumu)
  // bu kısıtlama atlanabilir — o yüzden asıl garanti burada, sunucu
  // tarafında olmalı. (assignable === false için bir blok YOK — bkz.
  // addAppointment'taki not: çıraklara ara sıra elle iş verilebilmeli,
  // sadece otomatik rotalama havuzunun dışında tutuluyorlar.)
  const technicians = await db.getTechnicians();
  const technician = technicians.find((t) => t.id === technicianId);
  if (!technician) throw new Error("Teknisyen bulunamadı");
  if (isOnLeave(technician, appointment.scheduledDate)) {
    throw new Error(`${technician.name}, ${appointment.scheduledDate} tarihinde izinli — randevu atanamaz.`);
  }

  const siblings = await db.getRoutedStopOrders(technicianId, appointment.scheduledDate);
  const maxOrder = siblings.reduce((max, a) => Math.max(max, a.stopOrder ?? -1), -1);

  const updated = await db.updateAppointment(id, {
    assignedTechnicianId: technicianId,
    stopOrder: maxOrder + 1,
    status: "routed",
    // Dispatcher elle yeniden atadı — daha önce "izinde beklet"
    // işaretlenmişse bu bayrak artık geçersiz.
    heldForLeave: false,
    // Bilerek elle atandı — buildRoutes'un otomatik yeniden dağıtım havuzu
    // bunu ARTIK hiç değiştirmemeli (bkz. db.js buildRoutes'taki "pending"
    // filtresi: manuallyAssigned=true olanlar zaten o havuza girmiyor).
    // Aksi halde dispatcher Randevular'dan (ya da Rota Oluştur'dan) elle
    // seçtiği teknisyen, bir sonraki "Rota Oluştur" tıklamasında coğrafi
    // dağıtım algoritması tarafından sessizce değiştiriliyordu.
    manuallyAssigned: true,
    actingUserId,
  });

  await db.logActivity(
    actingUserId,
    "appointment",
    `randevuyu ${technician?.name || "bir teknisyene"} adlı teknisyene atadı: ${appointment.customerName}`
  );
  return updated;
}

// Dispatcher, izinli bir teknisyene zaten atanmış bir randevuyu bilerek o
// teknisyende bırakmayı ("beklet") seçtiğinde çağrılır. Randevu, teknisyen
// izinden dönene kadar otomatik rota dağıtımına dahil edilmez; dönünce de
// Anasayfa'daki hatırlatma widget'ında tekrar görünür.
export async function holdAppointmentForLeave(id, actingUserId) {
  const updated = await db.updateAppointment(id, { heldForLeave: true, actingUserId });
  await db.logActivity(
    actingUserId,
    "appointment",
    `randevuyu teknisyen izinden dönene kadar beklemeye aldı: ${updated.customerName}`
  );
  return updated;
}

export function listTechnicians() {
  return db.getTechnicians();
}

export function setTechnicians(list, actingUserId) {
  return db.setTechnicians(list, actingUserId);
}

export function exportAllTables(actingUserId) {
  return db.exportAllTables(actingUserId);
}

export function getScreensaverImage() {
  return getRandomFeaturedImage();
}

export function listOfficeStaff() {
  return db.getOfficeStaff();
}

export function setOfficeStaff(list, actingUserId) {
  return db.setOfficeStaff(list, actingUserId);
}

export function listHolidays() {
  return db.getHolidays();
}

export function setHolidays(list, actingUserId) {
  return db.setHolidays(list, actingUserId);
}

export function listVehicles() {
  return db.getVehicles();
}

export function setVehicles(list, actingUserId) {
  return db.setVehicles(list, actingUserId);
}

// API anahtarları burada döndüğü için (Gemini/Filotim dahil) SADECE admin
// çağırabilir — canlı trafik haritası gibi tek bir anahtara ihtiyaç duyan
// admin-olmayan akışlar bunun yerine getGoogleMapsApiKeyForClient()
// kullanır (bkz. o fonksiyonun üstündeki not).
export async function getSettings(actingUserId) {
  await db.requireAdmin(actingUserId, "Ayarları görüntüleme");
  const [settings, apiKeys] = await Promise.all([db.getSettings(), currentApiKeys()]);
  return { ...settings, ...apiKeys };
}

export async function updateSettings(patch, actingUserId) {
  await db.requireAdmin(actingUserId, "Ayarları güncelleme");
  await db.updateSettings(patch, actingUserId);
  return getSettings(actingUserId);
}

export async function buildRoutes(scheduledDate, actingUserId) {
  const { googleMapsApiKey } = await currentApiKeys();
  if (!googleMapsApiKey) {
    throw new Error("Google Maps API anahtarı tanımlı değil (Ayarlar > API Anahtarları).");
  }

  const allTechnicians = await db.getTechnicians();
  const technicians = allTechnicians.filter((t) => !isOnLeave(t, scheduledDate) && t.assignable !== false);
  const shopCoord = SHOP_LOCATION;

  // getAppointments() TÜM ~20 bin+ satırlık tabloyu (sayfalayarak) çekerdi —
  // aşağıdaki iki kullanım da zaten "scheduledDate === scheduledDate" ile
  // filtrelendiğinden, sunucu tarafında doğrudan o güne filtrelenmiş çok
  // daha küçük bir sonuç yeterli (bkz. db.js'teki getAppointmentsByDate notu).
  const allAppointments = await db.getAppointmentsByDate(scheduledDate);

  // Tamamlanmamış (pending + routed) tüm işleri baştan dengeli dağıtmak için
  // havuza alıyoruz; "completed" ve "cancelled" işaretli işler dokunulmadan
  // kalır (iptal edilen bir işe teknisyen gönderilmemeli).
  const todaysAppointments = allAppointments.filter(
    (a) => a.scheduledDate === scheduledDate && a.status !== "completed" && a.status !== "cancelled"
  );
  // Geocoding artık randevu kaydedilirken arkaplanda (asenkron) çalışıyor
  // (bkz. runBackgroundGeocode) — normalde birkaç saniye içinde biter, ama
  // bir randevu eklenip HEMEN ardından "Rota Oluştur"a basılırsa, o iş henüz
  // konumsuz (lat: null) olabilir ve adres tamamen doğru olsa bile
  // yanlışlıkla "atlandı" listesine düşerdi. Bunu önlemek için, rota
  // hesaplamadan hemen önce konumu hâlâ boş olanlar için tek seferlik bir
  // "yakalama" denemesi yapılır — çoğu zaman (geocoding zaten bitmiş
  // olacağı için) burada yapılacak bir şey çıkmaz, ekstra gecikme olmaz.
  const stillMissingLocation = todaysAppointments.filter((a) => a.lat == null && !a.geocodeIssue);
  if (stillMissingLocation.length > 0) {
    await Promise.all(
      stillMissingLocation.map(async (a) => {
        const attempts = buildGeocodeAttempts(a.addressDetail || {});
        if (attempts.length === 0) return;
        const result = await geocodeAddress(null, googleMapsApiKey, attempts);
        if (result.ok) {
          const geocodeWarning = checkGeocodeQuality(result, a.addressDetail);
          await db.updateAppointment(a.id, { lat: result.lat, lng: result.lng, geocodeIssue: geocodeWarning });
          a.lat = result.lat;
          a.lng = result.lng;
          a.geocodeIssue = geocodeWarning;
        }
      })
    );
  }

  // "İzinde beklet" denilen işler (heldForLeave) yeniden dağıtım
  // havuzuna hiç girmez — dispatcher bilerek o teknisyende bırakmıştı.
  // manuallyAssigned işler de girmez — randevu OLUŞTURULURKEN bilerek belirli
  // bir teknisyene sabitlenmiş, otomatik rotalama bunu değiştirmemeli.
  const pending = todaysAppointments.filter(
    (a) => a.lat != null && !a.geocodeIssue && !a.heldForLeave && !a.manuallyAssigned
  );
  // Adresi hiç bulunamamış (lat==null) VEYA güvenilirliği şüpheli
  // (geocodeIssue — Google'ın yanlış ilçede bulduğu ya da sadece kaba/mahalle
  // merkezi bir tahmin yaptığı adresler) randevular açı/kümeleme hesabına HİÇ
  // dahil edilmiyor — konumu güvenilir olmayan bir işi bu hesaba katmak, işi
  // (ve dolayısıyla teknisyeni) tamamen alakasız bir bölgeye savurabiliyordu.
  // Ama artık tamamen dışarıda da bırakılmıyorlar: aşağıda ana dağıtım/
  // sıralama bittikten SONRA, o gün gerçekten konumlanmış duraklardan
  // coğrafi olarak en yakınının teknisyenine "ekstra durak" olarak
  // iliştiriliyorlar (bkz. pickNearestTechnicianId) — geocodeIssue alanı
  // silinmiyor, dispatcher hangi durağın konumunun doğrulanması gerektiğini
  // rota içinde de görüyor. Hiçbir referans/eşleşme yoksa (o gün kimsenin
  // rotası yoksa, ya da konumu tamamen yoksa ve aynı ilçede iş de yoksa)
  // eskisi gibi "pending" kalıp dispatcher'ın elle müdahalesini bekler.
  const geocodeProblem = todaysAppointments.filter(
    (a) => (a.lat == null || a.geocodeIssue) && !a.heldForLeave && !a.manuallyAssigned
  );
  // heldForLeave/manuallyAssigned işler zaten sabit bir teknisyene bağlı ve
  // güvenilir bir konuma sahipse (kendileri de bir geocodeIssue TAŞIMIYORSA),
  // bunlar da referencePoints'e katkı sağlamalı — dispatcher'ın elle attığı
  // ya da izinde beklettiği bir iş de o bölgede "gerçek" bir referans.
  const alreadyFixedWithLocation = todaysAppointments.filter(
    (a) => (a.heldForLeave || a.manuallyAssigned) && a.lat != null && !a.geocodeIssue && a.assignedTechnicianId
  );

  // Tamamlanmış işler sabit kalıp sıra numaralarını korur; yeni rotalanan
  // işler onların ARDINDAN numaralanmalı, yoksa aynı teknisyende iki iş
  // aynı sıra numarasını (örn. ikisi de "1") alabilir.
  const completedToday = allAppointments.filter(
    (a) => a.scheduledDate === scheduledDate && a.status === "completed"
  );

  const buckets = assignToTechnicians(pending, technicians, shopCoord);

  const results = [];
  const nextStopOrder = new Map();
  const referencePoints = [];
  for (let i = 0; i < technicians.length; i++) {
    const technician = technicians[i];
    const completedCount = completedToday.filter(
      (a) => a.assignedTechnicianId === technician.id
    ).length;

    const ordered = await orderTechnicianStops(buckets[i], shopCoord, googleMapsApiKey);

    for (let j = 0; j < ordered.length; j++) {
      const stopOrder = completedCount + j;
      await db.updateAppointment(ordered[j].id, {
        status: "routed",
        assignedTechnicianId: technician.id,
        stopOrder,
        actingUserId,
      });
    }

    // DB'ye yazılan status/assignedTechnicianId burada da (stopOrder gibi)
    // yerel kopyaya işlenmezse, dönen `results` içindeki duraklar hâlâ ESKİ
    // (ör. "pending") durumu taşır — App.jsx artık bu dönüş değerini
    // (onRouted() ile tam tabloyu yeniden çekmek yerine) doğrudan yerel
    // state'e işlediği için bu alanların doğru olması gerekiyor.
    const stops = ordered.map((s, idx) => ({
      ...s,
      status: "routed",
      assignedTechnicianId: technician.id,
      stopOrder: completedCount + idx,
    }));
    results.push({ technician, stops });
    nextStopOrder.set(technician.id, completedCount + stops.length);
    for (const s of stops) {
      referencePoints.push({ technicianId: technician.id, lat: s.lat, lng: s.lng, addressDetail: s.addressDetail });
    }
  }
  for (const a of completedToday) {
    if (a.lat != null && a.assignedTechnicianId) {
      referencePoints.push({ technicianId: a.assignedTechnicianId, lat: a.lat, lng: a.lng, addressDetail: a.addressDetail });
    }
  }
  for (const a of alreadyFixedWithLocation) {
    referencePoints.push({ technicianId: a.assignedTechnicianId, lat: a.lat, lng: a.lng, addressDetail: a.addressDetail });
  }

  const stillUnassigned = [];
  for (const problem of geocodeProblem) {
    const technicianId = pickNearestTechnicianId(problem, referencePoints);
    if (!technicianId) {
      stillUnassigned.push(problem);
      continue;
    }
    const stopOrder = nextStopOrder.get(technicianId) ?? 0;
    nextStopOrder.set(technicianId, stopOrder + 1);
    await db.updateAppointment(problem.id, {
      status: "routed",
      assignedTechnicianId: technicianId,
      stopOrder,
      actingUserId,
    });
    const result = results.find((r) => r.technician.id === technicianId);
    result?.stops.push({ ...problem, assignedTechnicianId: technicianId, status: "routed", stopOrder });
    if (problem.lat != null) {
      referencePoints.push({ technicianId, lat: problem.lat, lng: problem.lng, addressDetail: problem.addressDetail });
    }
  }

  const routedCount = pending.length + (geocodeProblem.length - stillUnassigned.length);
  if (routedCount > 0) {
    await db.logActivity(actingUserId, "appointment", `rota oluşturdu: ${scheduledDate}, ${routedCount} randevu`);
  }

  return {
    routes: results,
    skippedCount: stillUnassigned.length,
    skippedCustomers: stillUnassigned.map((a) => a.customerName),
  };
}

export function getShopLocation() {
  return SHOP_LOCATION;
}

// Anasayfadaki "Satış" popup'ı — deductedFromStock true ise, satılan her
// kalem için stok miktarı düşülür (IncomingOrderForm.jsx'teki deductFromStock
// ile AYNI oku-değiştir-yaz deseni, atomik değil — bu küçük, tek-ofis bir
// araç için mevcut kabul edilmiş risk düzeyi). false ise stoğa hiç
// dokunulmadan sadece satış kaydı tutulur (dispatcher "gerçekleşti ama
// stoktan düşmeyelim" dediğinde).
export async function addSale(input) {
  if (input.deductedFromStock) {
    // 2026-12-12: Önce HEPSİ denetlenir (yarısı düşülüp yarısı hata vermesin):
    // depo seçilmemiş ya da stoğu yetmeyen satır varsa satış kaydedilmez.
    // Önceden depo seçilmemiş satır sessizce atlanıyor, fazla satış stoğu
    // sessizce 0'a indiriyordu.
    const lines = input.items.filter((it) => it.stockItemId);
    const need = new Map(); // "stok|depo" → toplam adet (aynı ürün iki satırda olabilir)
    for (const it of lines) {
      if (!it.depotId) {
        const item = await db.getStockItemById(it.stockItemId);
        throw new Error(`"${item?.code || it.code || "Ürün"}" hiçbir depoda stokta görünmüyor. Stoktan düşmeden satmak için "Stoktan düş" seçeneğini kapatın.`);
      }
      const key = `${it.stockItemId}|${it.depotId}`;
      need.set(key, (need.get(key) || 0) + (Number(it.qty) || 0));
    }
    for (const [key, qty] of need) {
      const [stockItemId, depotId] = key.split("|");
      const rows = await db.getStockItemDepots(stockItemId);
      const have = Number(rows.find((r) => r.depotId === depotId)?.quantity) || 0;
      if (have < qty) {
        const [item, depot] = await Promise.all([db.getStockItemById(stockItemId), db.getDepotById(depotId)]);
        throw new Error(`"${item?.code || ""}" için ${depot?.name || "seçilen depo"} deposunda yeterli stok yok (mevcut ${have}, istenen ${qty}).`);
      }
    }
    for (const it of lines) {
      await db.deductStockItemDepotQuantity(it.stockItemId, it.depotId, Number(it.qty), input.actingUserId, {
        reason: "satıldı",
        strict: true,
      });
    }
  }
  return db.addSale(input);
}

// Harita sekmesindeki Google Maps (canlı trafik) görünümü için — SADECE bu
// anahtar döner, currentApiKeys()'in döndürdüğü diğer anahtarlar (Gemini vb.)
// dahil edilmez ve admin olmayan kullanıcılar da çağırabilir (App.jsx'teki
// "settings" state'i hâlâ sadece admin'e özel kalıyor, bkz. o dosyadaki not).
export async function getGoogleMapsApiKeyForClient() {
  const { googleMapsApiKey } = await currentApiKeys();
  return googleMapsApiKey;
}

// Hareketsizlik ekran koruyucusu (bkz. App.jsx'teki idle-lock efekti) TÜM
// giriş yapmış kullanıcılarda çalışmalı, sadece admin oturumunda değil —
// ama tam `settings` (API anahtarları dahil) sadece admin'e özel. Bu yüzden
// getGoogleMapsApiKeyForClient ile AYNI desen: sadece bu iki alanı, hassas
// olmayan haliyle, herkese açık döndürüyoruz.
export async function getIdleLockConfig() {
  const settings = await db.getSettings();
  return {
    // "settings" tablosu her değeri metin olarak saklıyor (bkz. db.js
    // updateSettings) — bu yüzden false bile geri "false" string'i olarak
    // gelir ve Boolean("false") === true olurdu. Sadece gerçek boolean
    // true/gerçek string "true" ise etkin sayılır.
    idleLockEnabled: settings.idleLockEnabled === true || settings.idleLockEnabled === "true",
    idleTimeoutMinutes: Number(settings.idleTimeoutMinutes) || 5,
  };
}

export function getMapUsageCount() {
  return db.getMapUsageCount();
}

export function incrementMapUsageCount() {
  return db.incrementMapUsageCount();
}

// Filotim (akaryakıt kartı) senkronizasyonu — API'den TÜM işlem geçmişini,
// araç/kart limit-kullanım durumunu ve filo hesap özetini çekip yazar.
// İşlem geçmişi kendi id'lerine göre upsert edilir (kayıt sayısı küçük
// kaldığı sürece — bugün ~9 araç/766 işlem — artımlı senkron karmaşıklığına
// gerek yok; aynı işlem tekrar geldiğinde üzerine yazar, yinelenmez). Limit
// durumu ise ANLIK bir görüntü olduğu için her seferinde tamamen yenilenir.
export async function syncFuelTransactions(actingUserId) {
  const { filotimApiKey } = await currentApiKeys();
  if (!filotimApiKey) {
    throw new Error("Filotim API anahtarı ayarlanmamış.");
  }
  const transactions = await fetchFuelPurchases(filotimApiKey);
  const { count } = await db.upsertFuelTransactions(transactions);
  const devices = await fetchFuelDevices(filotimApiKey);
  await db.replaceFuelDevices(devices);
  const fleetSummary = await fetchFleetSummary(filotimApiKey);
  const syncedAt = new Date().toISOString();
  await db.updateSettings(
    {
      filotimLastSyncAt: syncedAt,
      filotimFleetSummary: fleetSummary ? JSON.stringify(fleetSummary) : null,
    },
    actingUserId
  );
  return { count, syncedAt };
}

export function listFuelTransactions() {
  return db.getFuelTransactions();
}

export function listFuelDevices() {
  return db.getFuelDevices();
}

export function addManualFuelEntry(input) {
  return db.addManualFuelEntry(input);
}

export function updateManualFuelEntry(id, patch) {
  return db.updateManualFuelEntry(id, patch);
}

export function deleteManualFuelEntry(id, actingUserId) {
  return db.deleteManualFuelEntry(id, actingUserId);
}

// Uygulama her açıldığında bir kez, ama günde bir defadan fazla değil —
// dispatcher'ın "Şimdi Senkronize Et" butonuna hiç basmasa bile veri
// tamamen güncel olmasa da makul ölçüde taze kalsın diye (bkz. main.js
// app.whenReady). Hata olursa (ör. anahtar henüz girilmemiş) sessizce
// loglanır, uygulama açılışını ASLA engellemez.
export async function maybeAutoSyncFuelTransactions() {
  try {
    const settings = await db.getSettings();
    const today = new Date().toISOString().slice(0, 10);
    const lastSyncDay = settings.filotimLastSyncAt ? settings.filotimLastSyncAt.slice(0, 10) : null;
    if (lastSyncDay === today) return;
    await syncFuelTransactions(null);
  } catch (err) {
    console.error("Filotim otomatik senkronizasyonu başarısız:", err.message);
  }
}

// ---------- B2B (bayi) — Faz 1 ----------
// İş kuralları electron/b2b.js'de; burası yalnız masaüstü IPC'sine açar.
export function b2bListDealers() {
  return b2b.listDealers();
}
export function b2bAddDealer(input, actingUserId) {
  return b2b.addDealer(input, actingUserId);
}
export function b2bUpdateDealer(id, patch, actingUserId) {
  return b2b.updateDealer(id, patch, actingUserId);
}
export function b2bResetDealerPassword(id, actingUserId) {
  return b2b.resetDealerPassword(id, actingUserId);
}
export function b2bCatalog(params) {
  return b2b.listCatalog(params);
}
export function b2bFacets() {
  return b2b.getCatalogFacets();
}

export function listSuppliers() {
  return db.getSuppliers();
}

export function setSuppliers(list, actingUserId) {
  return db.setSuppliers(list, actingUserId);
}

export function getCameraSettings() {
  return db.getCameraListSettings();
}

export function updateCameraSettings(list, actingUserId) {
  return db.setCameraList(list, actingUserId);
}

export function listDepots() {
  return db.getDepots();
}

export function setDepots(list, actingUserId) {
  return db.setDepots(list, actingUserId);
}

export function listStockItems() {
  return db.getStockItems();
}

export function getStockItemByBarcode(barcode) {
  return db.getStockItemByBarcode(barcode);
}

/** Sunucu rotaları için: yalnız yönetici (role=admin) geçebilir. */
export function requireAdmin(actingUserId, actionLabel) {
  return db.requireAdmin(actingUserId, actionLabel);
}

export function getStockItemById(id) {
  return db.getStockItemById(id);
}

export function setStockItems(list, actingUserId) {
  return db.setStockItems(list, actingUserId);
}

export function addStockItem(item, actingUserId) {
  return db.addStockItem(item, actingUserId);
}

export function updateStockItem(id, patch, actingUserId) {
  return db.updateStockItem(id, patch, actingUserId);
}

export function deleteStockItem(id, actingUserId) {
  return db.deleteStockItemRow(id, actingUserId);
}

export function getStockItemDepotsFor(stockItemIds) {
  return db.getStockItemDepotsFor(stockItemIds);
}

export function getStockItemDepots(stockItemId) {
  return db.getStockItemDepots(stockItemId);
}

export function setStockItemDepotQuantity(stockItemId, depotId, quantity, actingUserId) {
  return db.setStockItemDepotQuantity(stockItemId, depotId, quantity, actingUserId);
}

export function removeStockItemDepot(stockItemId, depotId, actingUserId) {
  return db.removeStockItemDepot(stockItemId, depotId, actingUserId);
}

export function getStockItemActivity(stockItemId) {
  return db.getStockItemActivity(stockItemId);
}

export function transferStockItemDepot(stockItemId, fromDepotId, toDepotId, qty, actingUserId) {
  return db.transferStockItemDepot(stockItemId, fromDepotId, toDepotId, qty, actingUserId);
}

export function listUsers() {
  return db.getUsers();
}

export function addUser(name, password, role, hiddenTabs, settingsSections, actingUserId) {
  return db.addUser({ name, password, role, hiddenTabs, settingsSections, actingUserId });
}

export function updateUser(id, patch, actingUserId) {
  return db.updateUser(id, { ...patch, actingUserId });
}

export function deleteUser(id, actingUserId) {
  return db.deleteUser(id, actingUserId);
}

export function login(name, password) {
  return db.verifyLogin(name, password);
}

export function listQuotes() {
  return db.getQuotes();
}

export function addQuote(input) {
  return db.addQuote(input);
}

export function updateQuote(id, patch) {
  return db.updateQuote(id, patch);
}

export function deleteQuote(id, actingUserId) {
  return db.deleteQuote(id, actingUserId);
}

export function listIncomingOrders() {
  return db.getIncomingOrders();
}

export function addIncomingOrder(input) {
  return db.addIncomingOrder(input);
}

export function updateIncomingOrder(id, patch) {
  return db.updateIncomingOrder(id, patch);
}

export function deleteIncomingOrder(id, actingUserId) {
  return db.deleteIncomingOrder(id, actingUserId);
}

export function markIncomingOrderReminderNotified(id, userId) {
  return db.markIncomingOrderReminderNotified(id, userId);
}

export function dismissIncomingOrderReminder(id, userId) {
  return db.dismissIncomingOrderReminder(id, userId);
}

export function listActivityLog(opts, actingUserId) {
  return db.getActivityLog(opts, actingUserId);
}

export function listMessagesFor(userId) {
  return db.getMessagesFor(userId);
}

export async function sendMessage(senderId, recipientId, body) {
  const message = await db.sendMessage(senderId, recipientId, body);
  // Bildirim gönderimi mesaj kaydını ASLA engellememeli — APNs'e erişilemese
  // ya da anahtar/ayar eksik olsa bile mesaj zaten kaydedildi, sadece push
  // sessizce başarısız olur (bkz. notifyUserPush içindeki try/catch).
  const sender = (await db.getUsers()).find((u) => u.id === senderId);
  // data: bildirime basılınca uygulama doğrudan bu kişiyle olan sohbeti açar.
  notifyUserPush(recipientId, {
    title: sender?.name || "Yeni mesaj",
    body,
    data: { type: "message", senderId, senderName: sender?.name || "" },
  });
  return message;
}

export function registerDeviceToken(userId, token, platform, actingUserId) {
  return db.registerDeviceToken(userId, token, platform);
}

// Teknisyenlerin (saha ekibi) giriş hesabı YOK — sadece dispatcher/ofis
// kullanıcıları (users tablosu) native uygulamaya girip bildirim alabilir.
// Bu yüzden push bildirimi şu an sadece mesajlaşmada kullanılıyor; "randevu
// teknisyene atandı" gibi bir bildirimin gidebileceği bir hesap yok.
async function notifyUserPush(userId, notification) {
  try {
    const deviceTokens = await db.getDeviceTokensForUser(userId);
    if (deviceTokens.length === 0) return;
    // iOS -> APNs, Android -> FCM; iki servisin token/hata biçimi farklı
    // olduğu için ayrı listelenip ayrı istemciye gönderiliyor.
    const iosTokens = deviceTokens.filter((d) => d.platform !== "android").map((d) => d.token);
    const androidTokens = deviceTokens.filter((d) => d.platform === "android").map((d) => d.token);
    const [iosResults, androidResults] = await Promise.all([
      iosTokens.length ? sendPushNotificationToTokens(iosTokens, notification) : [],
      androidTokens.length ? sendFcmPushNotificationToTokens(androidTokens, notification) : [],
    ]);
    await Promise.all([
      ...iosResults.map((result, i) => {
        if (!result.ok && (result.reason === "BadDeviceToken" || result.reason === "Unregistered")) {
          return db.removeDeviceToken(iosTokens[i]);
        }
      }),
      ...androidResults.map((result, i) => {
        if (!result.ok && result.reason === "UNREGISTERED") {
          return db.removeDeviceToken(androidTokens[i]);
        }
      }),
    ]);
  } catch (err) {
    console.error("Push bildirimi gönderilemedi:", err);
  }
}

export function markMessagesRead(currentUserId, otherUserId) {
  return db.markMessagesRead(currentUserId, otherUserId);
}

export function deleteMessage(id, actingUserId) {
  return db.deleteMessage(id, actingUserId);
}

// ---------- TV Yayını ----------
// Masaüstündeki "Yayınla" butonu — bkz. db.js'teki broadcastToTv açıklaması.
// TV'ye sadece gösterilecek alanlar gönderilir (stok miktarı, depo, tedarik
// bilgisi gibi iç veriler müşterinin gördüğü ekrana gitmez). Ürün kodu
// vitra.com.tr'de bulunursa sitedeki TÜM fotoğraflar gönderilir (TV'de slider);
// bulunamazsa ya da site açılmazsa stoktaki tek fotoğrafla yayınlanır.
export async function broadcastToTv(item, actingUserId, sentFrom) {
  if (!item?.code && !item?.name) throw new Error("Yayınlanacak ürün seçilmedi.");
  const { images: siteImages, code: vitraCode, url: vitraUrl, name: vitraName, features } = await vitraImagesForStockItem(item);
  // Ürün videosu yalnız VitrA'da eşleşen ürünlerde aranır (yedek parçalarda değil).
  const video = vitraCode ? await findVitraVideo(`${vitraName || item.name || ""} ${vitraUrl}`) : null;
  const product = {
    id: item.id || null,
    code: item.code || "",
    name: item.name || "",
    category: item.category || "",
    imageUrl: siteImages[0] || item.imageUrl || "",
    // TV'de slider olarak döner.
    images: siteImages.length > 0 ? siteImages : Array.isArray(item.images) ? item.images.filter(Boolean) : [],
    unit: item.unit || "adet",
    videoId: video?.id || "",
    // vitra.com.tr'deki kısa özellik maddeleri (ürün ekranında madde madde).
    features: features || [],
    // TV'de fiyat gösterilmiyor (müşteriye gösterilen vitrin ekranı).
    priceExVat: null,
    priceIncVat: null,
  };
  return db.broadcastToTv(product, actingUserId, sentFrom);
}

// Fiyat teklifini TV'ye gönderir. Toplamlar renderer'da (src/lib/orderTotals.js
// computeTotals — yazdırma/PDF ile aynı hesap) hesaplanıp gelir. Müşterinin
// telefon/e-posta/adres bilgisi bilerek gönderilmez: ekran ofisteki herkese açık.
export async function broadcastQuoteToTv(quote, totals, actingUserId, sentFrom) {
  return db.broadcastQuoteToTv(await buildQuotePayload(quote, totals), actingUserId, sentFrom);
}

// Yayındaki teklif düzenlenince (bkz. src/components/TvLiveRefresh.jsx).
export async function refreshQuoteOnTv(quote, totals) {
  const payload = await buildQuotePayload(quote, totals);
  return db.refreshTvContent("quote", (cur) => cur?.quoteNo === payload.quoteNo, payload);
}

async function buildQuotePayload(quote, totals) {
  if (!quote?.quoteNo) throw new Error("Yayınlanacak teklif seçilmedi.");
  const items = quote.items || [];
  const images = await db.getStockImagesByCodes(items.map((it) => (it.code || "").trim()));
  const num = (v) => Number(v) || 0;
  return {
    quoteNo: quote.quoteNo,
    customerName: quote.customerName || "",
    quoteDate: quote.quoteDate || "",
    validityDays: quote.validityDays ?? null,
    currency: quote.currency || "TRY",
    items: items.map((it) => {
      const lineNet = num(it.qty) * num(it.unitPrice) * (1 - num(it.discountRate) / 100);
      return {
        code: it.code || "",
        description: it.description || "",
        qty: num(it.qty),
        unit: it.unit || "Adet",
        unitPrice: num(it.unitPrice),
        discountRate: num(it.discountRate),
        lineTotal: Math.round(lineNet * 100) / 100,
        imageUrl: images[(it.code || "").trim()] || "",
      };
    }),
    totals: {
      subtotal: num(totals?.araToplam),
      discount: num(totals?.indirimTutari),
      vat: num(totals?.kdvToplami),
      total: num(totals?.genelToplam),
    },
  };
}

// Vitrin ürünü: ürün kodu ya da vitra.com.tr linkiyle, ad/kategori/tüm
// fotoğraflar siteden alınır (bkz. vitraCatalog.js). Sitedeki fiyat VitrA'nın
// önerdiği son kullanıcı fiyatı olduğu için TV'de fiyat gösterilmez.
// Stok kaleminin vitra.com.tr'deki tüm fotoğrafları. Stok fotoğrafı
// eşlemesindeki aynı şüphe kontrolü uygulanır (bkz. isConfidentImageMatch):
// kod eşleşse de ürünle örtüşmeyebilecek fotoğraflar TV'ye de gönderilmez.
// Kod sitede yoksa ya da site o an açılmıyorsa boş liste döner — yayın yine
// stoktaki fotoğrafla yapılır, hata gösterilmez.
async function vitraImagesForStockItem(item) {
  if (!item?.code) return { images: [], code: "", url: "" };
  try {
    const p = await lookupVitraProduct(item.code);
    const slug = (/\/([a-z0-9-]+)-p-[a-z0-9-]+$/i.exec(p.url) || [])[1] || "";
    const fileName = String(p.images[0] || "").split("/").pop();
    if (!isConfidentImageMatch(item.code, item.name, { slug, fileName })) return { images: [], code: "", url: "" };
    return { images: p.images, code: p.code, url: p.url, name: p.name, features: p.features };
  } catch {
    return { images: [], code: "", url: "" };
  }
}

export async function broadcastVitraProductToTv(input, actingUserId) {
  const p = await lookupVitraProduct(input);
  const video = await findVitraVideo(`${p.name} ${p.url}`);
  return db.broadcastToTv(
    {
      id: p.code,
      code: p.code,
      name: p.name,
      category: p.category,
      imageUrl: p.images[0],
      images: p.images,
      videoId: video?.id || "",
      features: p.features,
      unit: "",
      priceExVat: null,
      priceIncVat: null,
    },
    actingUserId
  );
}

// ---------- Günlük özet panosu (TV, yalnız ofis modu) ----------
// src/lib/techColors.js ile aynı palet/sıra — renderer klasörü paketlenmediği
// için main process'te kopyası.
const TECH_COLORS = ["#3eaca7", "#c0392b", "#8e44ad", "#2980b9", "#d35400", "#27ae60", "#f39c12", "#16a085", "#c2185b", "#5d4037"];
const DASHBOARD_REFRESH_MS = 60 * 1000;
let dashboardTimer = null;

function localIsoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function buildDashboard() {
  const now = new Date();
  const today = localIsoDate(now);
  const tomorrowDate = new Date(now);
  tomorrowDate.setDate(now.getDate() + 1);
  const tomorrow = localIsoDate(tomorrowDate);
  const [appointments, technicians, pendingParts] = await Promise.all([
    db.getAppointmentsByDate(today),
    db.getTechnicians(),
    db.getPendingParts(),
  ]);
  const tomorrowAppointments = await db.getAppointmentsByDate(tomorrow);
  const techRows = technicians
    .map((t, i) => {
      const mine = appointments.filter((a) => a.assignedTechnicianId === t.id);
      return {
        name: t.name,
        color: TECH_COLORS[i % TECH_COLORS.length],
        total: mine.length,
        completed: mine.filter((a) => a.status === "completed").length,
        onLeave: isOnLeave(t, today),
        assignable: t.assignable !== false,
      };
    })
    // Bugün işi olan ya da sahaya çıkan (atanabilir) teknisyenler; izinliler "İzinli" görünür.
    .filter((t) => t.total > 0 || t.assignable)
    .map(({ assignable, ...rest }) => rest);
  return {
    date: today,
    appointmentsToday: appointments.length,
    completedToday: appointments.filter((a) => a.status === "completed").length,
    urgentToday: appointments.filter((a) => a.urgency === "acil" && a.status !== "completed").length,
    unassignedToday: appointments.filter((a) => !a.assignedTechnicianId && a.status !== "completed").length,
    appointmentsTomorrow: tomorrowAppointments.length,
    pendingParts: pendingParts.filter((p) => p.status === "bekleniyor").length,
    partsArrived: pendingParts.filter((p) => p.status === "geldi").length,
    technicians: techRows,
  };
}

export async function broadcastDashboardToTv(actingUserId) {
  const payload = await db.broadcastDashboardToTv(await buildDashboard(), actingUserId);
  // Pano yayında kaldıkça veriyi tazele; başka yayın gelince kendiliğinden durur.
  clearInterval(dashboardTimer);
  let last = JSON.stringify(payload.dashboard);
  dashboardTimer = setInterval(async () => {
    if (db.getCurrentTvPayload()?.kind !== "dashboard") {
      clearInterval(dashboardTimer);
      dashboardTimer = null;
      return;
    }
    try {
      const next = await buildDashboard();
      const json = JSON.stringify(next);
      if (json !== last && (await db.refreshTvContent("dashboard", () => true, next))) last = json;
    } catch {
      // geçici ağ hatası — bir sonraki turda tekrar denenir
    }
  }, DASHBOARD_REFRESH_MS);
  return payload;
}

// Rota Oluştur ekranındaki "TV'de Yayınla". TV ofiste müşterilerin de
// görebileceği bir yerde durduğu için kişisel veri sınırlı gönderilir:
// müşteri adı kısaltılır ("Emre K."), adres yerine yalnız mahalle/ilçe,
// telefon ve açık adres hiç gönderilmez (KVKK).
function shortCustomerName(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "Müşteri";
  if (parts.length === 1) return parts[0];
  const last = parts[parts.length - 1];
  return `${parts.slice(0, -1).join(" ")} ${last.charAt(0).toLocaleUpperCase("tr")}.`;
}

// TV'de adres yerine yalnız mahalle/ilçe. Sokak, apartman, numara ASLA
// gönderilmez: çıkarılamıyorsa boş döner.
// "ETİLER" → "Etiler": adres bileşenleri büyük harfle geliyor; TV'de küçük
// boyutta BÜYÜK HARF zor okunduğu için her kelime Türkçe kurala göre baş harfi büyük yazılır.
function trTitleCase(text) {
  return String(text || "")
    .toLocaleLowerCase("tr")
    .replace(/(^|[\s,(/-])(\p{L})/gu, (_, sep, ch) => sep + ch.toLocaleUpperCase("tr"));
}

function appointmentArea(a) {
  return trTitleCase(rawAppointmentArea(a));
}

function rawAppointmentArea(a) {
  const d = a.addressDetail || {};
  if (d.ilce || d.mahalle) return [d.mahalle, d.ilce].filter(Boolean).join(", ");
  // Eski randevularda adres tek bir serbest metin ("Kültür Mah.İpek Sok.No:3 …"):
  // yalnız "… Mah." / "… Mahallesi" kısmı ve varsa "İlçe/İl" içindeki ilçe alınır.
  const text = String(a.address || "");
  const L = "A-Za-zÇĞİÖŞÜçğıöşü";
  const mahalle = new RegExp(`([${L}]+(?:\\s[${L}]+)?)\\s*Mah(?:alle(?:si)?)?\\b\\.?`, "i").exec(text);
  const ilce = new RegExp(`([${L}]+)\\s*/\\s*[${L}]+`).exec(text);
  const parts = [mahalle && `${mahalle[1].trim()} Mah.`, ilce && ilce[1]].filter(Boolean);
  if (parts.length > 0) return parts.join(", ");
  // Sadece kısa bir yer adı yazılmışsa ("Zekeriyaköy") o gösterilir; rakam
  // içeren (kapı/daire no) ya da uzun metinler gösterilmez.
  const plain = text.trim();
  return plain && !/\d/.test(plain) && plain.split(/\s+/).length <= 2 && plain.length <= 24 ? plain : "";
}

function buildRoutesPayload({ date, technicians }) {
  if (!date || !Array.isArray(technicians)) throw new Error("Yayınlanacak rota yok.");
  return {
    date,
    technicians: technicians
      .filter((t) => (t.stops || []).length > 0)
      .map((t) => ({
        name: t.name || "",
        color: t.color || "",
        onLeave: Boolean(t.onLeave),
        stops: t.stops.map((s, i) => ({
          order: i + 1,
          customer: shortCustomerName(s.customerName),
          area: appointmentArea(s),
          urgent: s.urgency === "acil",
          completed: s.status === "completed",
          minutes: Number(s.estimatedDurationMinutes) || null,
        })),
      })),
  };
}

export function broadcastRoutesToTv(input, actingUserId) {
  const routes = buildRoutesPayload(input);
  if (routes.technicians.length === 0) throw new Error("Bu gün için oluşturulmuş rota yok.");
  return db.broadcastRoutesToTv(routes, actingUserId);
}

// Yayındaki rotaların günü için randevular değişince (bkz. src/components/TvLiveRefresh.jsx).
export function refreshRoutesOnTv(input) {
  const routes = buildRoutesPayload(input);
  return db.refreshTvContent("routes", (cur) => cur?.date === routes.date, routes);
}

// ---------- TV Ekranları (Ayarlar) ----------
export function listTvDevices() {
  return db.listTvDevices();
}

export async function saveTvDevice(tvId, cfg, actingUserId) {
  await db.requireAdmin(actingUserId, "TV ayarlarını değiştirme");
  if (!tvId) throw new Error("TV seçilmedi.");
  const clean = {
    name: String(cfg?.name || "TV").trim().slice(0, 40) || "TV",
    mode: cfg?.mode === "office" ? "office" : "customer",
    workStart: /^\d{2}:\d{2}$/.test(cfg?.workStart) ? cfg.workStart : "08:30",
    workEnd: /^\d{2}:\d{2}$/.test(cfg?.workEnd) ? cfg.workEnd : "19:00",
    dimOutside: cfg?.dimOutside !== false,
    // Tatil günleri: 1 = Pazartesi … 7 = Pazar; TV bu günlerde bütün gün mesai dışı ekranını gösterir.
    offDays: [...new Set((Array.isArray(cfg?.offDays) ? cfg.offDays : []).map(Number))]
      .filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)
      .sort((a, b) => a - b),
  };
  return db.saveTvDevice(tvId, clean, actingUserId);
}

export async function approveTvPairing(tvId, code, actingUserId) {
  await db.requireAdmin(actingUserId, "TV eşleştirme");
  if (!/^\d{6}$/.test(String(code || ""))) throw new Error("Geçersiz eşleştirme kodu.");
  return db.approveTvPairing(tvId, String(code));
}

export async function unpairTv(tvId, actingUserId) {
  await db.requireAdmin(actingUserId, "TV eşleşmesini kaldırma");
  if (!tvId) throw new Error("TV seçilmedi.");
  return db.unpairTv(tvId);
}

export async function requestTvUpdateCheck(actingUserId) {
  await db.requireAdmin(actingUserId, "TV güncellemesi");
  return db.requestTvUpdateCheck();
}

// ---------- TV vitrin sayfaları ----------
// "12.500,50" (Türkçe) ya da "12500.50" → 12500.5; geçersiz/boş → null.
function parseTrPrice(value) {
  const text = String(value ?? "").replace(/[₺\s]/g, "");
  if (!text) return null;
  const normalized = text.includes(",")
    ? text.replace(/\./g, "").replace(",", ".")
    : /^\d{1,3}(\.\d{3})+$/.test(text)
      ? text.replace(/\./g, "") // "9.999" / "1.250.000": binlik ayracı
      : text;
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}
// TV'deki ServiceIcons ile aynı adlar.
const SERVICE_ICONS = ["auto", "bath", "wrench", "package", "shield", "truck", "ruler", "house", "message", "droplet", "check"];
export function listTvCollections() {
  return listVitraCollections();
}

export async function getTvShowcase(actingUserId) {
  await db.requireAdmin(actingUserId, "TV vitrin ayarlarını görüntüleme");
  const { config = {}, payload } = await db.getTvShowcase();
  // Eski kayıtlarda ürün bilgileri yalnız payload'da (koddan derlenmiş) —
  // forma elle düzenlenebilir alanlar olarak taşınır.
  const f = payload?.featured;
  if (f && !config.featuredName) {
    return {
      ...config,
      featuredName: f.name || "",
      featuredCategory: f.category || "",
      featuredFeatures: f.features || [],
      featuredImages: f.images || [],
      featuredSince: config.featuredSince || payload.updatedAt || null,
    };
  }
  return config;
}

// Haftanın ürünü formunda kod girilince alanları doldurmak için: önce
// vitra.com.tr, bulunamazsa stoktaki aynı kodlu ürün. Hiçbiri yoksa null —
// bilgiler elle girilir.
export async function lookupTvFeatured(code, actingUserId) {
  await db.requireAdmin(actingUserId, "TV vitrin ayarlarını değiştirme");
  const term = String(code || "").trim();
  if (!term) return null;
  try {
    const p = await lookupVitraProduct(term);
    return { source: "vitra", code: p.code, name: p.name, category: p.category || "", features: p.features || [], images: p.images || [] };
  } catch {
    const items = await listStockItems();
    const it = items.find((i) => normalizeCode(i.code) === normalizeCode(term));
    if (!it) return null;
    return { source: "stock", code: it.code, name: it.name || "", category: it.category || "", features: [], images: it.imageUrl ? [it.imageUrl] : [] };
  }
}

// Haftanın ürünü için bilgisayardan eklenen görsel: Storage'a yüklenir, TV
// herkese açık adresinden indirir.
export async function uploadTvImage(dataUrl, actingUserId) {
  await db.requireAdmin(actingUserId, "TV vitrin ayarlarını değiştirme");
  return db.uploadTvImage(dataUrl);
}

// Ayarlar > TV Vitrin Sayfaları "Kaydet": içerik siteden derlenip TV'ye
// gönderilir; TV saklar, masaüstü kapalıyken de gösterir. Fiyat gönderilmez.
export async function saveTvShowcase(config, actingUserId) {
  await db.requireAdmin(actingUserId, "TV vitrin ayarlarını değiştirme");
  const clean = (v, max) => String(v || "").trim().slice(0, max);
  const cfg = {
    featuredCode: clean(config?.featuredCode, 60),
    featuredName: clean(config?.featuredName, 120),
    featuredCategory: clean(config?.featuredCategory, 60),
    featuredFeatures: (Array.isArray(config?.featuredFeatures) ? config.featuredFeatures : [])
      .map((t) => clean(t, 300))
      .filter(Boolean)
      .slice(0, 16),
    featuredImages: (Array.isArray(config?.featuredImages) ? config.featuredImages : [])
      .filter((u) => /^https:\/\//i.test(String(u || "")))
      .slice(0, 8),
    featuredNote: clean(config?.featuredNote, 80),
    // Haftanın ürünü fiyatı (KDV dahil, TL) ve indirim oranı — TV'de fiyat
    // gösterilen TEK yer; boşsa fiyat gösterilmez.
    featuredPrice: parseTrPrice(config?.featuredPrice),
    featuredDiscount: Math.min(90, Math.max(0, Math.round(Number(config?.featuredDiscount) || 0))),
    collections: (Array.isArray(config?.collections) ? config.collections : []).filter((s) => /^[a-z0-9-]+$/.test(s)).slice(0, 12),
    services: {
      items: (config?.services?.items || [])
        .map((it) => ({ title: clean(it?.title, 40), text: clean(it?.text, 140), icon: SERVICE_ICONS.includes(it?.icon) ? it.icon : "auto" }))
        .filter((it) => it.title)
        .slice(0, 6),
    },
  };
  // Ürün VitrA dışından da olabilir: bilgiler formdan gelir (kod girilince
  // form siteden/stoktan doldurur, bkz. lookupTvFeatured). Ad yoksa sayfa yok.
  const previous = (await db.getTvShowcase()).config || {};
  let featured = null;
  if (cfg.featuredName) {
    featured = {
      id: cfg.featuredCode || cfg.featuredName,
      code: cfg.featuredCode,
      name: cfg.featuredName,
      category: cfg.featuredCategory,
      imageUrl: cfg.featuredImages[0] || "",
      images: cfg.featuredImages,
      features: cfg.featuredFeatures,
      unit: "",
      note: cfg.featuredNote,
      priceIncVat: cfg.featuredPrice,
      discountRate: cfg.featuredPrice ? cfg.featuredDiscount : 0,
    };
    // "7 gündür değişmedi" hatırlatması için: ürün değişince sayaç sıfırlanır.
    const same = previous.featuredName === cfg.featuredName && (previous.featuredCode || "") === cfg.featuredCode;
    cfg.featuredSince = (same && previous.featuredSince) || new Date().toISOString();
  } else {
    // Ad yoksa haftanın ürünü kaldırılmış sayılır: kalan bilgiler de silinir.
    Object.assign(cfg, {
      featuredCode: "",
      featuredCategory: "",
      featuredFeatures: [],
      featuredImages: [],
      featuredNote: "",
      featuredPrice: null,
      featuredDiscount: 0,
      featuredSince: null,
    });
  }
  const collections = [];
  for (const slug of cfg.collections) {
    try {
      collections.push(await lookupVitraCollection(slug));
    } catch {
      // sitede olmayan/değişmiş koleksiyon — atlanır
    }
  }
  const services = cfg.services.items.length > 0 ? cfg.services : null;
  const payload = { featured, collections, services, updatedAt: new Date().toISOString() };
  await db.saveTvShowcase({ config: cfg, payload }, actingUserId);
  return { config: cfg, summary: { featured: featured?.name || null, collections: collections.map((c) => c.name), services: services?.items.length || 0 } };
}

export function setTvTarget(tvId) {
  db.setTvTarget(tvId);
}

export function getTvTarget() {
  return db.getTvTarget();
}

export function clearTv() {
  return db.clearTv();
}

export function getCurrentTvPayload() {
  return db.getCurrentTvPayload();
}

// Ayarlar > Stok CSV'deki "VitrA fotoğraflarını eşle": kodu vitra.com.tr'de
// bulunan ve fotoğraf alanı BOŞ olan stok kalemlerine sitedeki ilk fotoğrafın
// linki yazılır (elle girilmiş fotoğraflara dokunulmaz). Şüpheli eşleşmeler
// (bkz. vitraCatalog.isConfidentImageMatch) atlanır. Sitede yeni ürün
// çıktıkça tekrar çalıştırılabilir.
export async function syncVitraStockImages(actingUserId) {
  await db.requireAdmin(actingUserId, "VitrA fotoğraflarını eşleme");
  const images = await loadFirstImagesByCode();
  const items = await db.getStockItems();
  const updates = [];
  let alreadyHasImage = 0;
  let skippedUncertain = 0;
  for (const item of items) {
    const entry = images.get(normalizeCode(item.code));
    if (!entry) continue;
    if (item.imageUrl) {
      alreadyHasImage++;
      continue;
    }
    if (!isConfidentImageMatch(item.code, item.name, entry)) {
      skippedUncertain++;
      continue;
    }
    updates.push({ id: item.id, imageUrl: entry.imageUrl });
  }
  const result = updates.length > 0 ? await db.setStockImageUrls(updates, actingUserId) : { updated: 0, failed: 0 };
  return { ...result, matched: updates.length + alreadyHasImage + skippedUncertain, alreadyHasImage, skippedUncertain, total: items.length };
}
