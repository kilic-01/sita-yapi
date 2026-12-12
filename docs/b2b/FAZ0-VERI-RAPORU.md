# B2B Faz 0: Veri hazırlığı raporu

- **Tarih:** 11 Aralık 2026
- **Kaynak:** DEV veritabanı, yalnız okundu, hiçbir değişiklik yapılmadı.

## Kararlar (kullanıcı, 11.12.2026)
- B2B'de **yedek parçalar önde** gösterilir, ama tüm ürünler satılır.
- **VitrA Fix** ürünü yok, hesaba katılmaz. Gömme rezervuarlar VitrA sayılır.
- İleride **Grohe, Geberit** gibi başka markalar da eklenecek. Bu yüzden marka ayrı bir tablo olur. B2B'de ürün kartının köşesinde markanın **logosu** görünür.
- **Ödeme yok:** B2B'de şimdilik ödeme altyapısı olmayacak. Bayiye **liste fiyatları** ve **cari bilgileri** gösterilir; ödeme konusu ileride ele alınır.
- **Fiyat:** Masaüstü uygulamadaki fiyatlar doğru kabul edilir. Masaüstü kodu (stok sayfası, ana sayfa, hızlı satış, randevu formu, parça çıkışı) veritabanındaki `price` değerini **KDV hariç** kabul ediyor ve KDV dahil fiyatı ×1,20 ile hesaplıyor. B2B de aynı kuralı izler: liste fiyatı KDV hariç gösterilir, KDV dahil fiyat altında yazar.

### Ek kararlar (11.12.2026, Faz 0 kapanışı)
- **Fiyat gösterimi:** Her üründe KDV hariç ve KDV dahil fiyat birlikte gösterilir.
- **Stok:** B2B'de **tüm depoların** (Maya, Ümraniye, Deniz Apt., Dükkan) stoğu sayılır. Bayi yalnız **toplam adedi** görür. Hangi depoda kaç adet olduğunu yalnız Sita Yapı (masaüstü ve yönetici paneli) görür. Depo dağılımı B2B sunucusundan bayiye hiç gönderilmez.
- **Fiyatsız 70 ürün** gizlenmez. B2B'de fiyat yerine "Fiyat için iletişime geçin" yazar.
- **SQL:** `faz0-dev.sql` şimdi uygulanmıyor. Faz 1'in veritabanı değişiklikleriyle birlikte, Faz 1 bitince DEV'e tek seferde uygulanır.

## 1. Genel tablo

| | Sayı |
|---|---|
| Toplam ürün | 10.433 |
| **Yedek parça** | **5.778** |
| Banyo mobilyası | 1.792 |
| Armatür ve duş sistemleri | 1.444 |
| Seramik sağlık gereçleri | 908 |
| Banyo aksesuarı | 275 |
| Gömme rezervuar | 119 |
| Tamamlayıcı ürün | 93 |
| Özel ürünler | 23 (iki farklı yazımla 17 + 6) |
| Kategorisi boş | 1 (A42446) |

Depolar: Maya Depo, Ümraniye Depo, Deniz Apt. Depo, Dükkan.

## 2. Yedek parçalar

| | Durum |
|---|---|
| Fiyatlı | 5.778 / 5.778 (%100) |
| Barkodlu | 4.454 / 5.778 (%77) |
| Görsel kaydı olan | 4.711 |
| Görsel kaydı VitrA'nın "Image will be ready soon" yer tutucusu olan | **1.693** |
| **Gerçek görseli olan** | **≈ 3.018 (%52)** |
| Fiyat aralığı | 10 ₺ – 481.536 ₺ (ortanca 1.025 ₺, KDV hariç) |

- Fiyat ve barkod tarafı iyi durumda. B2B'de kod, barkod ve ad ile arama doğrudan çalışır.
- **Yer tutucu görsel:** 1.693 parçada görsel olarak VitrA'nın "yakında" resmi kayıtlı. B2B'de bunlar ve görseli hiç olmayan 1.067 parça kendi "görsel yok" simgemizle gösterilmeli. VitrA sitesinde yedek parça görseli yayınlanmadığı için bunlar oradan doldurulamıyor.
- **Uyumlu ürün bilgisi yok.** Parça adından seri adı yalnız %16'sında çıkarılabiliyor. B2B'de ana arama parça kodu ve barkod olmalı.

## 3. Marka

| Kural | Marka | Ürün sayısı |
|---|---|---|
| Kod `A` + rakam ile başlıyor | Artema | 3.514 (1.778'i yedek parça) |
| Diğer hepsi | VitrA | 6.919 (4.000'i yedek parça) |

Markalar ayrı bir tabloda (`brands`: ad, logo, sıra) tutulur. Yeni marka eklemek bu tabloya bir satır eklemekle olur.

## 4. Diğer bulgular
- Yedek parça dışında **fiyatı olmayan 70 ürün** var.
- DEV'de yalnız 18 üründe stok var (test verisi). Gerçek stok PROD'da.
- Tekrarlanan ürün kodu yok, birimlerin hepsi "adet".

## 5. Önerilen değişiklik (yalnız DEV, onay bekliyor)

`docs/b2b/faz0-dev.sql`:
1. `brands` tablosu: VitrA ve Artema; logo alanı var, ileride yeni markalar eklenir.
2. `stockItems` tablosuna `brandId` kolonu eklenir ve koddan doldurulur.
3. "Özel ürünler" kategorisinin iki yazımı birleştirilir.

Masaüstü uygulamanın kullandığı kolonlara dokunulmaz.

## 6. Açık konular
1. Önerilen değişiklik DEV'e uygulansın mı?
2. B2B'de hangi depoların stoğu görünsün?
3. Fiyatı olmayan 70 ürün B2B'de gizlensin mi?
