import { test } from "node:test";
import assert from "node:assert/strict";
import { issueToken, issueDealerToken, verifyDealerToken, verifyStaffToken } from "./auth.js";

test("bayi anahtarı çalışan oturumu yerine geçemez", () => {
  const dealer = issueDealerToken("bayi-1");
  assert.equal(verifyDealerToken(dealer), "bayi-1");
  assert.equal(verifyStaffToken(dealer), null);
});

test("çalışan anahtarı bayi API'sine giremez", () => {
  const staff = issueToken("kullanici-1");
  assert.equal(verifyStaffToken(staff), "kullanici-1");
  assert.equal(verifyDealerToken(staff), null);
});

test("imzası bozulmuş bayi anahtarı reddedilir", () => {
  const [payload, sig] = issueDealerToken("bayi-1").split(".");
  const forged = Buffer.from(JSON.stringify({ did: "bayi-2", k: "d", exp: Date.now() + 1e9 })).toString("base64url");
  assert.equal(verifyDealerToken(`${forged}.${sig}`), null);
  assert.equal(verifyDealerToken(`${payload}.x${sig.slice(1)}`), null);
  assert.equal(verifyDealerToken(null), null);
});
