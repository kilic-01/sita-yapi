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
