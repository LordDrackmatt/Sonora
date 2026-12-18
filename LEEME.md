# Sonora — Guía para subir el proyecto a GitHub y generar el APK

Este archivo **LEEME.md** incluye todas las **rutas exactas listas para copiar y pegar**, los pasos para subir el código a GitHub y cómo descargar el instalador **`Sonora.apk`** generado automáticamente.

---

## 1. Rutas exactas para copiar y pegar

### A. Rutas exactas de carpetas (12 carpetas)
```text
.github
.github/workflows
public
scripts
src
src/assets
src/assets/images
src/audio
src/components
src/data
src/lib
src/types
```

### B. Rutas exactas de todos los archivos (52 archivos)
```text
.env.example
.github/workflows/build.yml
.gitignore
DRAFT_firestore.rules
LEEME.md
bun.lock
capacitor.config.json
eslint.config.js
firebase-applet-config.example.json
firebase-blueprint.json
firestore.rules
index.html
metadata.json
package.json
public/apple-touch-icon.png
public/icon.svg
public/pwa-192x192.png
public/pwa-512x512.png
public/pwa-maskable-512x512.png
scripts/configure-android.mjs
scripts/sonora-debug.keystore
security_spec.md
server.ts
src/App.tsx
src/assets/images/cover_deep_focus_1797270671884.jpg
src/assets/images/cover_latin_groove_1797270671409.jpg
src/assets/images/cover_midnight_synth_1797270672135.jpg
src/assets/images/cover_rock_session_1797270673167.jpg
src/assets/images/cover_solar_chill_1797270672355.jpg
src/assets/images/cover_urban_pulse_1797270673507.jpg
src/audio/audioEngine.ts
src/components/CoverImage.tsx
src/components/ErrorBoundary.tsx
src/components/FullscreenPlayer.tsx
src/components/PWAInstallButton.tsx
src/components/PlayerBar.tsx
src/components/PlaylistModal.tsx
src/components/RightPanel.tsx
src/components/SpotifyImporter.tsx
src/components/TrackTable.tsx
src/data/catalog.ts
src/data/spanishRadio.ts
src/firebase.ts
src/index.css
src/lib/apkFallback.ts
src/lib/firestoreLibrary.ts
src/lib/formatters.ts
src/lib/nativeCatalog.ts
src/main.tsx
src/types/music.ts
tsconfig.json
vite.config.ts
```

> **Nota sobre seguridad:** Nunca subas `node_modules/`, `dist/`, `dev-dist/`, `android/`, `.env` privados ni `firebase-applet-config.json`.

---

## 2. Cómo descargar el instalador `Sonora.apk` en GitHub

Cuando subas los archivos actualizados (incluido `.github/workflows/build.yml`):
1. Entra en la pestaña **Actions** de tu repositorio y espera a que el flujo **Build Sonora APK** termine en verde (tarda unos 3–4 minutos).
2. Ve a la pestaña **Releases** (a la derecha en la página principal de tu repositorio) y abre **Sonora Android APK**.
3. Pulsa directamente sobre **`Sonora.apk`** para descargarlo en tu móvil Android y ábrelo para instalar la aplicación.

---

## 3. Cómo subirlo a GitHub paso a paso

### Opción A: Subida directa desde la web de GitHub
1. **Descomprime** `sonora-github.zip`.
2. Entra en tu repositorio en GitHub y pulsa **Add file > Upload files** para subir los archivos modificados/nuevos y pulsa **Commit changes**.
3. Para `.github/workflows/build.yml` o `scripts/configure-android.mjs`, si los creas a mano usa **Add file > Create new file**, pega la ruta exacta y su contenido, y pulsa **Commit changes**.

### Opción B: Subida con Git desde terminal
```bash
cd ruta/a/sonora-github
git init
git branch -M main
git add .
git commit -m "Subida inicial de Sonora con APK"
git remote add origin https://github.com/TU_USUARIO/Sonora.git
git push -u origin main
```

---

## 4. Cómo ejecutar el proyecto en tu ordenador

1. Instala Node.js 20 o superior.
2. Instala las dependencias:
   ```bash
   npm install --legacy-peer-deps
   ```
3. Inicia la aplicación en modo desarrollo (`http://localhost:3000`):
   ```bash
   npm run dev
   ```
4. Para compilar y ejecutar en producción:
   ```bash
   npm run build
   npm start
   ```
