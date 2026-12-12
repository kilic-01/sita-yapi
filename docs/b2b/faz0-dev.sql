-- B2B Faz 0 — Veri hazırlığı (YALNIZ DEV: lwzijrhlceqpoydzpgua)
-- DURUM: ÖNERİ. Uygulanmadı. Kullanıcı onayı olmadan çalıştırılmayacak.
-- PROD'a ancak masaüstü/B2B sürümüyle aynı gün ve ayrıca onayla uygulanır.
--
-- Masaüstü uygulamanın kullandığı hiçbir kolonu silmez ya da yeniden adlandırmaz.
-- Yeni tablo + yeni kolon ekler, kategori yazımını düzeltir.

begin;

-- 1) Markalar tablosu. İleride Grohe, Geberit gibi markalar yalnız buraya
--    bir satır (ad + logo) eklenerek B2B'ye girer. B2B ürün kartının köşesinde
--    markanın logosu gösterilir.
create table if not exists "brands" (
  "id"        uuid primary key default gen_random_uuid(),
  "name"      text not null unique,
  "logoUrl"   text,
  "sortOrder" integer not null default 0,
  "active"    boolean not null default true,
  "createdAt" timestamptz not null default now()
);
-- Bayi ya da anonim erişim yok: B2B sunucusu kendi anahtarıyla okur.
alter table "brands" enable row level security;

insert into "brands" ("name", "sortOrder") values
  ('VitrA', 1),
  ('Artema', 2)
on conflict ("name") do nothing;

-- 2) Ürün → marka bağlantısı
alter table "stockItems" add column if not exists "brandId" uuid references "brands"("id");

-- 3) Markayı ürün kodundan doldur (2026-12-11 DEV denemesi):
--    kod "A" + rakam ile başlıyorsa Artema (3.514), diğerleri VitrA (6.919).
--    VitrA Fix ürünü yok; gömme rezervuarlar VitrA sayılır.
update "stockItems" s set "brandId" = b."id"
from "brands" b
where s."brandId" is null
  and b."name" = case when s."code" ~ '^A[0-9]' then 'Artema' else 'VitrA' end;

-- 4) Aynı görünen ama farklı Unicode ile yazılmış kategorileri birleştir
--    ("Özel ürünler" iki ayrı yazımla 17 + 6 ürün)
update "stockItems"
set "category" = normalize("category", NFC)
where "category" is not null and "category" <> normalize("category", NFC);

commit;

-- Kontrol sorguları (değişiklik yapmaz):
-- select b."name", count(*) from "stockItems" s left join "brands" b on b."id" = s."brandId" group by 1;
-- select "category", count(*) from "stockItems" group by 1 order by 2 desc;
