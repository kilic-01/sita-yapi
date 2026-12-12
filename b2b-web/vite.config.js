// b2b.sitayapi.com web uygulaması (bayi tarafı).
// Derleme: npx vite build --config b2b-web/vite.config.js
// Çıktı b2b-web/dist → server/index.js bunu canlıda b2b.* alan adından,
// yerelde /b2b altından sunar. API aynı kökenden: /b2b-api.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root,
  plugins: [react()],
  base: "./",
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    port: 5174,
    // Geliştirirken API'yi yerel DEV sunucusuna (4173) yönlendir.
    proxy: { "/b2b-api": "http://localhost:4173" },
  },
});
