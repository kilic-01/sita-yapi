import { useEffect, useState } from "react";
import { login } from "./api.js";
import { Logo, ThemeButton } from "./theme.jsx";

// VitrA ürün sayfalarındaki ortam fotoğrafları (2560 px). 20 sn'de bir değişir.
const CDN = "https://img-salsify.mncdn.com/mnresize/2560/2560/images/q_auto:good/";
const BACKGROUNDS = [
  "8da8ae3ba60fc68cb157d09687dfff2bf859bc23/Archiplan_medium_bathroom_horizontal___Archiplan_orta_banyo_yatay_2022_03_96683b3e8c5ba7cf3d00594442986db589eb83fb-1.jpg",
  "8a264cbfd9ba686e125607ce437e2a3b153120db/stanbul_Big_Bathroom_Horizontal__stanbul_B_y_k_Banyo_Yatay_2022_01_8a3cc5be43450f153ecd277de146ee554b24b2a4-1.jpg",
  "hsyd7e2qpq5kxcphtzmb/Liquid_Big_Bathroom_horizontal_Liquid_B_y_k_Banyo_yatay_2023-1.jpg",
  "d8ec4921582fbed6295fe500785f418f816d341d/Plural_medium_bathroom_with_bidet_horizontal___Plural_orta_banyo_bideli_yatay_2022_0cd27aff3b6d71e0f6b988fada02303be18adfba-1.jpg",
  "2d538e50fb1c6bea57be7fef8289e018ac1025d2/Tom_Dixon_medium_bathroom_horizontal___Tom_Dixon_orta_banyo_yatay_2021_01_faa82b201b90cfbb9a9b1b8f7f0c7cbd8ee08876-1.jpg",
].map((p) => CDN + p);
const SLIDE_MS = 20000;

export default function LoginPage({ onLoggedIn }) {
  const [slide, setSlide] = useState(0);
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [forgot, setForgot] = useState(false);
  // ⚠️ GEÇİCİ: alanlardaki "required" kaldırıldı (DEV şifresiz giriş). YAYINDAN ÖNCE geri eklenecek.
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setSlide((s) => (s + 1) % BACKGROUNDS.length), SLIDE_MS);
    return () => clearInterval(t);
  }, []);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onLoggedIn(await login(loginId.trim(), password, remember));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="login-bg" aria-hidden="true">
        {BACKGROUNDS.map((src, i) => (
          <img key={src} src={src} alt="" className="login-slide" style={{ opacity: i === slide ? 1 : 0 }} />
        ))}
        <div className="login-shade" />
      </div>

      <header className="shellbar">
        <div className="shellbar-brand">
          <Logo height="30" />
          <span className="shellbar-sep" aria-hidden="true" />
          <span className="shellbar-title">B2B</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <a className="shellbar-link" href="tel:+902123517633">Yardım: 0212 351 76 33</a>
          <ThemeButton />
        </div>
      </header>

      <main className="login-main">
        <div className="login-wrap">
          <form className="login-card" onSubmit={submit}>
            <div className="login-head">
              <Logo className="login-logo" />
              <h1>B2B Girişi</h1>
              <p>Firma hesabınızla oturum açın</p>
            </div>

            <div className="field">
              <label htmlFor="kullanici">Firma kodu veya e-posta <span className="req" aria-hidden="true">*</span></label>
              <input id="kullanici" className="fld" autoComplete="username" placeholder="ör. B-0001" value={loginId} onChange={(e) => setLoginId(e.target.value)} />
            </div>

            <div className="field">
              <label htmlFor="sifre">Şifre <span className="req" aria-hidden="true">*</span></label>
              <div className="pw">
                <input id="sifre" className="fld" type={showPassword ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                <button type="button" className="pw-eye" aria-label={showPassword ? "Şifreyi gizle" : "Şifreyi göster"} onClick={() => setShowPassword((v) => !v)}>
                  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
                </button>
              </div>
            </div>

            <div className="login-row">
              <label className="check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />Beni hatırla</label>
              <button type="button" className="linkbtn" onClick={() => setForgot((v) => !v)}>Şifremi unuttum</button>
            </div>

            {error && <div className="msg msg-error" role="alert">{error}</div>}

            {forgot && <div className="msg msg-info" role="note">Şifrenizi sıfırlamak için satış temsilcinizi arayın: <a href="tel:+902123517633">0212 351 76 33</a>. Yeni şifreniz size iletilir; girişten sonra Hesabım'dan değiştirebilirsiniz.</div>}
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Giriş yapılıyor…" : "Oturum Aç"}</button>

            <div className="msg msg-info" role="note">
              Hesabınız yoksa veya şifreniz kilitlendiyse satış temsilcinizle görüşün: <a href="tel:+902123517633">0212 351 76 33</a>
            </div>
          </form>
        </div>
      </main>

      <div className="dots" aria-hidden="true">
        {BACKGROUNDS.map((src, i) => <span key={src} className={i === slide ? "on" : ""} />)}
      </div>

      <footer className="login-foot">
        <span>Bağlantınız şifrelidir · © 1995 – 2026 Sita Büro ve İnşaat Malzemeleri Ltd. Şti.</span>
      </footer>
    </div>
  );
}
