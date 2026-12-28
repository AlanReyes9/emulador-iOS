# Emulador iOS

App para Mac Intel que simula un iPhone y abre las versiones web de TikTok, Instagram o YouTube a pantalla completa, como apps. Todo el tráfico sale por un proxy con usuario y contraseña, y el teléfono toma la ubicación, la zona horaria y el idioma de la IP de ese proxy.

¿Buscas apps nativas? Mira el [emulador de Android](ANDROID.md). ¿Un móvil Android de verdad? Mira [Escudo](escudo-android/README.md).

## Usar

Necesitas macOS 13 o posterior y Node 22 o posterior.

```bash
npm install
```

```bash
npm start
```

Haz scroll con dos dedos en el trackpad, con la rueda o arrastrando. La barra inferior vuelve al inicio; las apps siguen abiertas donde las dejaste.

Rellena los datos del proxy (o pega `servidor:puerto:usuario:contraseña`) y pulsa **Conectar**. Admite HTTP, HTTPS y SOCKS5.

GitHub Actions crea el instalador `.dmg` en un Mac Intel con cada cambio (pestaña Actions → última ejecución → Artifacts). Para crearlo en tu Mac, en `dist/`:

```bash
npm run dist
```

La app no lleva firma de Apple. Si la descargas y macOS no la deja abrir, muévela a Aplicaciones y ejecuta:

```bash
xattr -cr "/Applications/Emulador iOS.app"
```

## Qué protege

| Fuga | Protección |
|---|---|
| WebRTC | API eliminada en páginas, iframes y workers; además, UDP sin proxy bloqueado en el motor |
| DNS | Los dominios los resuelve el proxy; el navegador no puede hacer consultas propias |
| QUIC / WebTransport | Desactivados |
| Caída del proxy | No hay conexión directa de reserva: la página simplemente no carga |
| Ubicación | Coordenadas, zona horaria e idioma de la IP de salida; se revisan cada 2 minutos |
| Cookies | Se borran al desconectar, salvo que marques recordarlas; nunca se comparten entre proxies |

La contraseña se guarda cifrada con el llavero del sistema.

## Límites

- **No es iOS.** Simula un iPhone (pantalla, táctil, identidad de Safari) sobre Chromium. No ejecuta apps nativas ni de la App Store: lo que abre son sus versiones web. Además, un sitio que analice a fondo el navegador puede notar que no es Safari.
- **La ubicación es la de la IP**, con precisión de ciudad. Se consulta a ipwho.is (o ipapi.co) a través del proxy.
- **Solo protege lo que se abre dentro del teléfono**, no el resto del Mac. Tu proveedor de internet ve que te conectas al servidor del proxy, y el proxy ve qué sitios visitas.
- Las videollamadas web no funcionan, porque dependen de WebRTC.
- Con proxies que cambian de IP en cada petición, la ubicación puede ir por detrás. Usa una sesión fija («sticky»).

## Pruebas

```bash
npm test
```

Arrancan proxies HTTP y SOCKS5 con contraseña y un detector de paquetes UDP, y comprueban la app real. Incluyen WebRTC reactivado a propósito y la caída del proxy.
