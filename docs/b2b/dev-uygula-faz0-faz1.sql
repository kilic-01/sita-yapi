-- B2B Faz 0 + Faz 1 — YALNIZ DEV (lwzijrhlceqpoydzpgua). 2026-12-11, kullanıcı onaylı.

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

-- B2B Faz 1 — Bayi hesapları ve katalog (YALNIZ DEV: lwzijrhlceqpoydzpgua)
-- DURUM: ÖNERİ. Uygulanmadı. Kullanıcı kararı (2026-12-11): faz0-dev.sql ile
-- birlikte, Faz 1 bitince DEV'e TEK SEFERDE uygulanacak. Önce faz0-dev.sql,
-- sonra bu dosya çalıştırılır.
--
-- Masaüstü uygulamanın kullandığı hiçbir kolonu silmez ya da değiştirmez.

begin;

-- 1) Bayi hesapları. Bayiler masaüstü uygulamadaki "users" tablosundan
--    tamamen ayrıdır: bir bayi hesabı masaüstüne / mobil uygulamaya giremez.
create table if not exists "b2bDealers" (
  "id"           uuid primary key default gen_random_uuid(),
  "code"         text not null unique,            -- bayi kodu, ör. B-0001
  "companyName"  text not null,
  "contactName"  text,
  "email"        text unique,
  "phone"        text,
  "taxOffice"    text,
  "taxNumber"    text,
  "passwordHash" text not null,                   -- scrypt (electron/auth.js hashPassword)
  "active"       boolean not null default true,
  "notes"        text,
  "lastLoginAt"  timestamptz,
  "createdAt"    timestamptz not null default now(),
  "createdBy"    uuid,
  "updatedAt"    timestamptz,
  "updatedBy"    uuid
);
-- Tarayıcıdan/anonim anahtarla HİÇ erişilemez: yalnız sunucu (servis
-- anahtarı) ve masaüstü uygulaması okur/yazar. Politika bilerek tanımlanmadı.
alter table "b2bDealers" enable row level security;

-- 2) "Yedek parçalar önce" sıralaması için kolon + yeni ürüne marka.
--    NOT: "generated always" KULLANILMADI — masaüstü (canlıdaki 1.1.18 dahil)
--    stok listesini replaceTable/upsert ile satırları olduğu gibi geri yazıyor;
--    hesaplanan kolona değer yazmaya çalışınca Postgres hata verir ve stok
--    kaydı bozulurdu. Normal kolon + tetikleyici: masaüstü eski değeri geri
--    yazsa bile tetikleyici her kayıtta doğrusunu koyar.
alter table "stockItems" add column if not exists "isSparePart" boolean not null default false;

create or replace function "b2b_stock_item_defaults"() returns trigger
language plpgsql as $$
begin
  new."isSparePart" := coalesce(new."category" = 'Yedek Parçalar', false);
  -- Markası seçilmemiş ürüne koddan marka: "A" + rakam → Artema, diğerleri VitrA.
  if new."brandId" is null then
    select b."id" into new."brandId" from "brands" b
    where b."name" = case when new."code" ~ '^A[0-9]' then 'Artema' else 'VitrA' end;
  end if;
  return new;
end $$;

drop trigger if exists "stockItems_b2b_defaults" on "stockItems";
create trigger "stockItems_b2b_defaults"
  before insert or update on "stockItems"
  for each row execute function "b2b_stock_item_defaults"();

-- Mevcut satırlar için bir kez doldur.
update "stockItems" set "isSparePart" = coalesce("category" = 'Yedek Parçalar', false);

create index if not exists "stockItems_isSparePart_code_idx" on "stockItems" ("isSparePart" desc, "code");

commit;

-- Kontrol (değişiklik yapmaz):
-- select count(*) filter (where "isSparePart") as yedek_parca, count(*) from "stockItems";
-- select "code", "companyName", "active" from "b2bDealers" order by "code";
