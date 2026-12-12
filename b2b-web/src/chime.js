// Yeni sipariş sesi — masaüstündeki yeni randevu zilinin aynısı (src/components/homeWidgets.jsx):
// üç nota (Do–Mi–Sol), yumuşak.
let lastChimeAt = 0;
let ctx = null;

// Tarayıcı, sayfaya bir kez tıklanmadan ses çalmaya izin vermez; ilk tıklamada hazırla.
function unlock() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx && !ctx) ctx = new AudioCtx();
    ctx?.resume?.();
  } catch {
    // yok say
  }
}
window.addEventListener("pointerdown", unlock, { once: true });
window.addEventListener("keydown", unlock, { once: true });

export function playNewOrderChime() {
  const now = Date.now();
  if (now - lastChimeAt < 2000) return;
  lastChimeAt = now;
  try {
    unlock();
    if (!ctx) return;
    const notes = [
      { freq: 1046.5, at: 0, dur: 0.6 },
      { freq: 1318.5, at: 0.11, dur: 0.6 },
      { freq: 1568, at: 0.22, dur: 0.9 },
    ];
    for (const { freq, at, dur } of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const t0 = ctx.currentTime + at;
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(0.14, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.05);
    }
  } catch {
    // ses çalınamazsa sessiz geç
  }
}
