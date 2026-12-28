# Emulador Android

App para Mac Intel que enciende un teléfono Android 14 real, con Play Store y apps nativas, encerrado detrás de un proxy con usuario y contraseña.

## Usar

Necesitas un Mac Intel con macOS 13 o posterior, 12 GB libres y, mejor, 16 GB de memoria.

1. Abre la app, lee la licencia de Android y acéptala. Descarga unos 2 GB de Google, una sola vez y con tu conexión normal.
2. Escribe o pega tu proxy (HTTP, HTTPS o SOCKS5) y pulsa **Encender teléfono**. El primer arranque tarda varios minutos.
3. Instala las apps desde Play Store, dentro del teléfono. También puedes instalar un archivo APK.
4. Pulsa **Comprobar fugas** para ver lo que ven las apps.

La app no lleva firma de Apple. Si macOS no la deja abrir:

```bash
xattr -cr "/Applications/Emulador Android.app"
```

## Qué protege

| Fuga | Protección |
|---|---|
| WebRTC, QUIC, IPv6 | macOS solo deja que el emulador hable con este mismo equipo, donde está el puente del proxy. Lo demás no tiene salida |
| DNS | Cifrado (DoH) y enviado por el proxy |
| Caída del proxy | El teléfono se queda sin red; nunca sale directo |
| Ubicación | GPS, zona horaria e idioma de la IP del proxy. GPS y hora se actualizan si la IP cambia; el idioma, al volver a encender |
| Cámara y micrófono | Desconectados del Mac |

Si macOS no aplica el bloqueo, el teléfono no se enciende.

## Límites

- Las apps pueden detectar que es un emulador, y algunas (bancos, y a veces redes sociales) se niegan a funcionar o limitan la cuenta.
- La tarjeta SIM simulada es siempre de Estados Unidos. Una app que mire el país de la SIM verá ese, no el del proxy.
- La ubicación es la de la IP, con precisión de ciudad.
- Las videollamadas y los juegos que exigen UDP no funcionan.
- Las apps pueden llegar a servicios abiertos en tu propio Mac, como en cualquier emulador de Android.
- Mientras está encendido se usa el puerto 53. Si lo ocupa otro programa (dnsmasq, «Compartir Internet»), la app avisa.

## Desarrollo

```bash
npm run start:android
```

`npm run test:android` enciende un Android de verdad detrás de un proxy y captura los paquetes que salgan del equipo.
