// Açık / koyu tema. Masaüstü uygulamasıyla aynı mantık: "system" sistem
// ayarını izler, "light"/"dark" sabitler (<html data-theme="...">).
import { useEffect, useState } from "react";

const KEY = "sita-b2b-theme";
const ORDER = ["system", "light", "dark"];
const LABEL = { system: "Tema: sistem", light: "Tema: açık", dark: "Tema: koyu" };

function read() {
  try {
    const v = localStorage.getItem(KEY);
    return ORDER.includes(v) ? v : "system";
  } catch {
    return "system";
  }
}

export function applyTheme(theme) {
  if (theme === "light" || theme === "dark") document.documentElement.setAttribute("data-theme", theme);
  else document.documentElement.removeAttribute("data-theme");
}

// Sayfa ilk açılırken (React'ten önce) uygulanır ki beyaz yanıp sönme olmasın.
applyTheme(read());

export function ThemeButton() {
  const [theme, setTheme] = useState(read);

  useEffect(() => {
    applyTheme(theme);
    try {
      localStorage.setItem(KEY, theme);
    } catch {
      // depolama kapalıysa tercih yalnız bu oturumda geçerli
    }
  }, [theme]);

  const next = () => setTheme((t) => ORDER[(ORDER.indexOf(t) + 1) % ORDER.length]);

  return (
    <button type="button" className="theme-btn" onClick={next} aria-label={`${LABEL[theme]} (değiştirmek için tıklayın)`} title={LABEL[theme]}>
      {theme === "light" && (
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
      )}
      {theme === "dark" && (
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" /></svg>
      )}
      {theme === "system" && (
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" /></svg>
      )}
    </button>
  );
}

const NAMES = { system: "Sistem teması", light: "Açık tema", dark: "Koyu tema" };
const ic = (children) => (
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
);
const ICONS = {
  // ekran: sistem ayarını izler
  system: ic(<><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>),
  light: ic(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>),
  dark: ic(<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" />),
};

// Kenar çubuğunun altındaki üçlü seçici (Sistem / Açık / Koyu).
export function ThemeSwitch() {
  const [theme, setTheme] = useState(read);

  useEffect(() => {
    applyTheme(theme);
    try {
      localStorage.setItem(KEY, theme);
    } catch {
      // depolama kapalıysa tercih yalnız bu oturumda geçerli
    }
  }, [theme]);

  return (
    <div className="theme-switch" role="radiogroup" aria-label="Tema">
      {ORDER.map((t) => (
        <button key={t} type="button" role="radio" aria-checked={theme === t} aria-label={NAMES[t]} title={NAMES[t]} onClick={() => setTheme(t)}>
          {ICONS[t]}
        </button>
      ))}
    </div>
  );
}

export function Logo({ className, height }) {
  return (
    <>
      <img src="./logo.svg" alt="Sita Yapı" className={`logo-l ${className || ""}`} height={height} />
      <img src="./logo-white.svg" alt="Sita Yapı" className={`logo-d ${className || ""}`} height={height} />
    </>
  );
}
