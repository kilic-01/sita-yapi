# B2B Faz 1: Bayi girişi ve katalog

- **Dal:** `b2b`
- **Durum (11.12.2026):** Kod yazıldı. `faz0-dev.sql` ve `faz1-dev.sql` **DEV'e uygulandı** (Supabase SQL Editor, sita-servis-dev). Sonuç: VitrA 6.918, Artema 3.514 ürün; yedek parça 4.000 + 1.778 = 5.778.
- **DEV deneme bayisi:** B-0001 "Deneme Bayi (DEV)". Şifre repoda değil, yerel bir dosyada.
- **Uçtan uca deneme:** DEV'de geçti: giriş, yanlış şifre, katalog, arama, marka/stok filtresi, sıralama, KDV hesabı, depo bilgisinin bayiye gitmemesi, bayi anahtarıyla /api'ye girilememesi.
- **Masaüstü:** Kullanıcı kararıyla (11.12.2026) masaüstündeki B2B geliştirmesi durduruldu. Yalnız web tarafında devam ediliyor; web bitince masaüstüne uyarlanacak.

## Ne yapıldı

| Parça | Dosya |
|---|---|
| Ortak iş kuralları (bayi hesapları, katalog, fiyat, görsel) | `electron/b2b.js`, testleri `electron/b2b.test.js` |
| Bayi API'si (`/b2b-api`) | `server/b2b.js`, `server/index.js` |
| Bayi oturum anahtarı (çalışan anahtarından ayrı) | `server/auth.js`, testleri `server/b2bAuth.test.js` |
| Masaüstü "B2B" sekmesi: bayiler ve bayinin gördüğü katalog | `src/components/B2BPage.jsx`, `navTabs.jsx`, `App.jsx`, `electron/main.js`, `preload.cjs`, `handlers.js` |
| b2b.sitayapi.com web uygulaması: giriş ve ürünler | `b2b-web/` |
| Veritabanı (DEV'e uygulandı, PROD'a uygulanmadı) | `docs/b2b/faz0-dev.sql`, `docs/b2b/faz1-dev.sql` |
| Canlı kapsayıcı (B2B web derlemesi eklendi) | `Dockerfile` |

## Kurallar

- **Ayrı bayi hesapları:** Bayiler çalışanlardan ayrı bir tabloda tutulur (`b2bDealers`). Bayi masaüstüne ve mobile giremez.
- **Ayrı anahtarlar:** Bayi anahtarı `/api`'ye, çalışan anahtarı `/b2b-api`'ye giremez. İkisi de testli.
- **Bayi hesabı yönetimi:** Bayi açma, düzenleme ve şifre sıfırlama yalnız yönetici hesabıyla yapılır. Şifre yalnız oluşturulduğu an bir kez gösterilir, hiçbir yerde düz metin saklanmaz (scrypt).
- **Stok:** Bayi yalnız toplam stoğu görür (`stockItems.quantity`). Bayiye giden yanıtta depo bilgisi yoktur (testli).
- **Fiyat:** Veritabanındaki fiyat KDV hariçtir. KDV dahil fiyat ×1,20 ile hesaplanır. Fiyatsız ürün gizlenmez, "Fiyat için iletişime geçin" yazar.
- **Sıralama:** Varsayılan sıralama "yedek parçalar önce"dir.
- **Görseller:**
  - VitrA'nın "Image will be ready soon" yer tutucu görseli gösterilmez, yerine "Görsel yok" çıkar.
  - `http://images.salsify.com` adresleri https'e, `.tiff` dosyaları `.jpg`'ye çevrilir. Aksi halde tarayıcı göstermiyor (3.630 ürün).
- **Giriş denemesi sınırı:** Çalışan girişindekiyle aynı (IP başına 10, hesap başına 5 deneme / 15 dk).
- **Pasife alınan bayi:** En geç 1 dakika içinde B2B'den düşer. Web sunucusu bayi bilgisini 60 sn önbellekte tutar; masaüstünden yapılan değişiklik bu önbelleği boşaltamaz.

## Çalıştırma (yerel, DEV)

```bash
npm run build:b2b                                                  # web uygulamasını derle
kill $(lsof -tiTCP:4173 -sTCP:LISTEN); NODE_ENV=development nohup node server/index.js > /tmp/server.log 2>&1 &
# Tarayıcı: http://localhost:4173/b2b/
npm run dev:b2b   # geliştirirken: http://localhost:5174 (API 4173'e yönlenir)
node --test electron/b2b.test.js server/b2bAuth.test.js
```

## Kalan adımlar

1. ✅ **Web'de çalışan girişi ve yönetici paneli (2026-12-11):** `…/b2b/#/yonetim`. Masaüstü kullanıcı adı/şifresiyle girilir; bayi açma, düzenleme, şifre sıfırlama, pasife alma. Ekleme/düzenleme yalnız `admin` rolünde (sunucu da denetler).
2. **`isSparePart` kolonu:** Hesaplanan kolon (generated) olarak açılmadı. Masaüstü stok listesini satırları olduğu gibi geri yazdığı için (`replaceTable`) normal kolon + tetikleyici kullanıldı. Tetikleyici ayrıca markası boş yeni ürüne koddan marka verir.
3. **Marka logoları:** `brands.logoUrl` boş kalırsa web uygulaması kendi içindeki VitrA ve Artema logolarını kullanır (`b2b-web/public/brands/`).
4. **Canlıya alma** (ayrı onayla):
   - PROD'a SQL, masaüstü sürümü ve Render yeniden dağıtımı aynı gün yapılır.
   - DNS'e `b2b` alt alan adı Render'a yönlendirilir (CNAME). Render'da özel alan adı olarak `b2b.sitayapi.com` eklenir.

## Sonraki fazlar için alınan karar
**11.12.2026:** B2B devreye girince masaüstündeki **"Firmalardan Gelen Siparişler"** sekmesi tamamen kaldırılacak. Firma siparişleri bundan sonra B2B üzerinden gelecek.

Bu, Faz 3 (sipariş) canlıya çıktığında yapılır. O sırada iki konu netleşmeli:
- Mevcut `incomingOrders` kayıtları arşivlenecek mi, B2B siparişlerine mi aktarılacak?
- Yönetimde B2B'ye geçmeyen firmalar için elle sipariş girme ihtiyacı kalacak mı?

## ⚠️ Yayın öncesi yapılacak — şifre sistemi geri açılacak
2026-12-11 kullanıcı kararı: geliştirme sırasında B2B girişinde şifre aranmıyor ("Oturum Aç"a basınca giriliyor).
- `server/b2b.js` `/login` içindeki `NODE_ENV === "development"` bloğu ve `electron/b2b.js` `devLoginDealer` silinecek.
- `b2b-web/src/LoginPage.jsx` firma kodu ve şifre alanlarına `required` geri eklenecek.
- Canlıda (NODE_ENV=production) bu kısayol zaten çalışmaz, ama yayından önce kod tamamen temizlenecek.
- **Yönetici paneli de (2026-12-11):** `server/b2b.js` içindeki `/dev-staff-login` silinecek; `b2b-web/src/adminApi.js` içinde şifresiz dal kaldırılıp personel oturumu yeniden `sessionStorage`'a alınacak; `AdminApp.jsx` alanlarına `required` geri eklenecek.

## Faz 2 / Faz 3 durumu (2026-12-11)
- **Teklif (Faz 2) kullanıcı kararıyla kaldırıldı.** Bayi doğrudan sipariş verir. DEV'deki `b2bQuotes`/`b2bQuoteItems` tabloları kullanılmıyor.
- **Sipariş (Faz 3) DEV'de çalışıyor:** `docs/b2b/faz2-faz3-dev.sql` DEV'e uygulandı. Bayi sepetten sipariş verir (stok + risk limiti sunucuda denetlenir). Yönetici panelinden durum, tamamı/tek kalem iptal ve ödeme işlenir. Bayi Siparişlerim ve Cari Hesap'ta görür.
- **Stok:** sipariş "Sevk edildi" (ya da "Teslim edildi") olunca depo stoğundan otomatik düşer; en çok stoku olan depodan başlar, masaüstünün depo fonksiyonlarıyla (işlem geçmişine yazılır). Stok yetmezse sevk engellenir. Sevkten sonra iptal edilen kalem/sipariş stoğa aynı depolardan geri eklenir. **Kısmi sevk** de stok düşer: yönetici her kalemin gönderilen adedini girer (`b2bOrderItems.shippedQty`), yalnız yeni gönderilen fark düşülür; tüm kalemler tamamlanınca durum kendiliğinden "Sevk edildi" olur.
