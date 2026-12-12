-- B2B Faz 2 (teklif) + Faz 3 (sipariş) + cari (Mikro YOK — kullanıcı kararı 2026-12-11):
--   • Bayi sepetinden teklif ister; satış ekibi yönetici panelinden kalem kalem
--     fiyat verir (geçerlilik tarihiyle); bayi onaylar/reddeder. Onaylanan teklif
--     Faz 3'te siparişe çevrilir (b2bQuotes.orderId).
--   • Bayi sepetten sipariş gönderir.
--   • Yönetici panelinden sipariş durumu (alındı/onaylandı/hazırlanıyor/sevk/teslim/iptal)
--     ve ÖDEME işlenir ("ödendi" işaretlenir). Stok hatalıysa sipariş TAMAMEN ya da
--     TEK KALEM iptal edilebilir (nedeniyle; bayi görür).
--   • Cari = bayinin siparişleri (borç) − aldığımız ödemeler (alacak). Bayi kendi
--     ekranında bakiyesini, vadesi geçenleri ve ekstresini görür.
-- YALNIZ DEV (lwzijrhlceqpoydzpgua). Kullanıcı onayı olmadan uygulanmaz. PROD'a dokunulmaz.
-- Hazırlandı ve DEV'e UYGULANDI: 2026-12-11 (Supabase SQL Editor, "Success"). PROD'a UYGULANMADI.

-- 1) Bayi başına ticari koşullar
alter table "b2bDealers"
  add column if not exists "riskLimit"   numeric(14,2),                                         -- TL, null = limit yok
  add column if not exists "paymentDays" integer not null default 30 check ("paymentDays" between 0 and 365); -- vade (gün)

-- 2) Sipariş başlığı
create table if not exists "b2bOrders" (
  "id"             uuid primary key default gen_random_uuid(),
  "orderNo"        text not null unique,                    -- S-2026-0001
  "dealerId"       uuid not null references "b2bDealers"("id"),
  "status"         text not null default 'received'
                   check ("status" in ('received','confirmed','preparing','partially_shipped','shipped','delivered','cancelled')),
  "paymentStatus"  text not null default 'unpaid' check ("paymentStatus" in ('unpaid','partial','paid')),
  "deliveryMethod" text not null default 'address' check ("deliveryMethod" in ('address','pickup','cargo')),
  "deliveryAddress" text,
  "customerRef"    text,                                    -- bayinin kendi sipariş/PO numarası
  "requestedDate"  date,
  "note"           text,
  "totalExVat"     numeric(14,2) not null,
  "totalVat"       numeric(14,2) not null,
  "totalIncVat"    numeric(14,2) not null,
  "paidAmount"     numeric(14,2) not null default 0,
  "dueDate"        date,                                    -- sipariş tarihi + bayinin vadesi
  "shippingNote"   text,                                    -- irsaliye/fatura/kargo bilgisi (yönetici yazar)
  "cancelReason"   text,                                    -- sipariş tamamen iptal edilirse nedeni (bayi görür)
  "createdAt"      timestamptz not null default now(),
  "updatedAt"      timestamptz,
  "updatedBy"      uuid
);
create index if not exists "b2bOrders_dealer_created" on "b2bOrders" ("dealerId", "createdAt" desc);
create index if not exists "b2bOrders_status" on "b2bOrders" ("status");

-- 3) Sipariş kalemleri (fiyat sipariş anında sabitlenir)
create table if not exists "b2bOrderItems" (
  "id"            uuid primary key default gen_random_uuid(),
  "orderId"       uuid not null references "b2bOrders"("id") on delete cascade,
  "stockItemId"   uuid,
  "code"          text not null,
  "name"          text not null,
  "qty"           integer not null check ("qty" > 0),
  "shippedQty"    integer not null default 0 check ("shippedQty" >= 0),
  "unitExVat"     numeric(14,2),                            -- null = fiyatsız ürün
  "lineExVat"     numeric(14,2),
  "lineIncVat"    numeric(14,2),
  -- Kalem bazında iptal (ör. stok hatalı): iptal edilen kalem toplama/cariye girmez,
  -- sipariş toplamları sunucuda yeniden hesaplanır. Bayi nedeni görür.
  "status"        text not null default 'active' check ("status" in ('active','cancelled')),
  "cancelReason"  text,
  "cancelledAt"   timestamptz,
  "cancelledBy"   uuid
);
create index if not exists "b2bOrderItems_order" on "b2bOrderItems" ("orderId");

-- 4) Ödemeler (yönetici girer; "ödendi" işareti = kalan tutar kadar ödeme kaydı)
create table if not exists "b2bPayments" (
  "id"         uuid primary key default gen_random_uuid(),
  "dealerId"   uuid not null references "b2bDealers"("id"),
  "orderId"    uuid references "b2bOrders"("id"),            -- null = siparişe bağlı olmayan tahsilat
  "amount"     numeric(14,2) not null check ("amount" > 0),
  "method"     text not null default 'transfer' check ("method" in ('transfer','cash','card','check','other')),
  "paidOn"     date not null default current_date,
  "note"       text,
  "createdAt"  timestamptz not null default now(),
  "createdBy"  uuid
);
create index if not exists "b2bPayments_dealer" on "b2bPayments" ("dealerId", "paidOn");

-- 5) Sipariş geçmişi (durum değişiklikleri, ödeme işaretleri — bayi süreç çizgisinde görür)
create table if not exists "b2bOrderEvents" (
  "id"        uuid primary key default gen_random_uuid(),
  "orderId"   uuid not null references "b2bOrders"("id") on delete cascade,
  "type"      text not null,                                -- status | payment | note
  "value"     text,
  "note"      text,
  "at"        timestamptz not null default now(),
  "by"        uuid
);
create index if not exists "b2bOrderEvents_order" on "b2bOrderEvents" ("orderId", "at");

-- 6) Teklifler (Faz 2)
create table if not exists "b2bQuotes" (
  "id"           uuid primary key default gen_random_uuid(),
  "quoteNo"      text not null unique,                      -- T-2026-0001
  "dealerId"     uuid not null references "b2bDealers"("id"),
  "status"       text not null default 'requested'
                 check ("status" in ('requested','answered','accepted','rejected','cancelled','ordered')),
                 -- süresi dolan teklif ayrıca saklanmaz: answered + validUntil < bugün = "süresi doldu"
  "note"         text,                                      -- bayinin notu
  "staffNote"    text,                                      -- satış ekibinin notu (bayi görür)
  "validUntil"   date,
  "totalListExVat"  numeric(14,2),                          -- istek anındaki liste toplamı
  "totalOfferExVat" numeric(14,2),                          -- verilen teklif toplamı
  "orderId"      uuid references "b2bOrders"("id"),         -- siparişe çevrilince
  "createdAt"    timestamptz not null default now(),
  "answeredAt"   timestamptz,
  "answeredBy"   uuid,
  "decidedAt"    timestamptz,                               -- bayi onay/ret anı
  "updatedAt"    timestamptz
);
create index if not exists "b2bQuotes_dealer_created" on "b2bQuotes" ("dealerId", "createdAt" desc);
create index if not exists "b2bQuotes_status" on "b2bQuotes" ("status");

create table if not exists "b2bQuoteItems" (
  "id"           uuid primary key default gen_random_uuid(),
  "quoteId"      uuid not null references "b2bQuotes"("id") on delete cascade,
  "stockItemId"  uuid,
  "code"         text not null,
  "name"         text not null,
  "qty"          integer not null check ("qty" > 0),
  "listExVat"    numeric(14,2),                             -- istek anındaki liste fiyatı (null = fiyatsız)
  "offerExVat"   numeric(14,2)                              -- satış ekibinin verdiği birim fiyat (KDV hariç)
);
create index if not exists "b2bQuoteItems_quote" on "b2bQuoteItems" ("quoteId");

-- 7) Belge numarası sayacı (yıl başına): b2b_next_no('S') → S-2026-0001, b2b_next_no('T') → T-2026-0001
create table if not exists "b2bCounters" ("name" text primary key, "value" integer not null default 0);
create or replace function b2b_next_no(prefix text) returns text language plpgsql set search_path = public as $$
declare y text := to_char(now() at time zone 'Europe/Istanbul', 'YYYY'); n integer;
begin
  if prefix not in ('S','T') then raise exception 'geçersiz önek'; end if;
  insert into "b2bCounters" ("name","value") values (prefix || '-' || y, 1)
  on conflict ("name") do update set "value" = "b2bCounters"."value" + 1
  returning "value" into n;
  return prefix || '-' || y || '-' || lpad(n::text, 4, '0');
end $$;
-- Yalnız sunucu (service_role) çağırabilir:
revoke all on function b2b_next_no(text) from public, anon, authenticated;

-- RLS açık, politika yok: yalnız sunucu (service key) erişir; bayi tarayıcısı doğrudan erişemez.
alter table "b2bOrders"      enable row level security;
alter table "b2bOrderItems"  enable row level security;
alter table "b2bPayments"    enable row level security;
alter table "b2bOrderEvents" enable row level security;
alter table "b2bCounters"    enable row level security;
alter table "b2bQuotes"      enable row level security;
alter table "b2bQuoteItems"  enable row level security;
