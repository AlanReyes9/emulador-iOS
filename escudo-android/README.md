# Escudo para Android

App para móviles con Android 10 o posterior. Crea una VPN local que lleva la red de **todas** las apps por tu proxy (HTTP, HTTPS o SOCKS5, con usuario y contraseña) y da la ubicación GPS de ese proxy.

## Instalar

1. Pasa el APK al móvil y ábrelo. Android pedirá permitir «instalar apps desconocidas» para la app con la que lo abres. Play Protect puede avisar de que no conoce al desarrollador.
2. Abre Escudo y escribe el proxy, o pégalo entero en «Servidor»: `servidor:puerto:usuario:contraseña` o `http://usuario:contraseña@servidor:puerto`.
3. Pulsa **Conectar** y acepta el permiso de VPN.
4. Resuelve la lista «Para parecer estar en ese país». Cada fila tiene un botón que abre el ajuste.

| Fila | Qué hacer |
|---|---|
| Bloqueo sin VPN | Rueda junto a Escudo → «VPN siempre activada» y «Bloquear conexiones sin VPN». **Imprescindible**: sin esto, una app puede saltarse cualquier VPN de Android |
| Ubicación GPS | Siete toques en «Número de compilación» → Opciones de desarrollador → «Elegir app de ubicación simulada» → Escudo |
| Hora | Quitar la zona horaria automática y elegir la del proxy |
| Idioma y región | Poner el habitual del país |
| Tarjeta SIM y antena | Quitar la SIM o eSIM, modo avión y solo wifi. El país de la SIM y el de la antena se leen sin pedir permiso |

Android 14 olvida la app de ubicación simulada cada vez que se reinicia el móvil. Escudo te avisa con «Tu GPS real está visible»: vuelve a elegirla.

Haz todo esto **antes** de instalar o abrir TikTok. Si ya lo usaste en ese móvil, TikTok puede recordar la ubicación anterior.

## Qué protege

- TCP, IPv6 y DNS van por el proxy; los dominios los resuelve el proxy.
- UDP (WebRTC y QUIC) no tiene salida. Las llamadas y algunos juegos no funcionan.
- Si el proxy falla, el móvil se queda sin red. No se conecta directo.

## Qué no puede tapar una app

- Las apps pueden ver que hay una VPN activa, y que la ubicación es simulada si tienen permiso de ubicación. No se lo des a TikTok.
- Una app con permiso de ubicación también puede ver las redes wifi cercanas.
- Una app puede leer las direcciones de red propias del móvil. Si tu wifi tiene IPv6, eso incluye una dirección pública real: desactiva IPv6 en el router.
- Si fuerzas el cierre de Escudo o la desactivas, el bloqueo corta las conexiones, pero Android deja salir los nombres que se consultan por DNS. Es un fallo de Android.
- Android hace algunas conexiones propias (comprobar si hay internet, por ejemplo) fuera de cualquier VPN.
- Al desconectar, las apps vuelven a ver tu IP y tu ubicación reales.
- La cuenta, el teléfono de registro y el historial de la app no cambian.

## Compilar

```bash
./preparar.sh && gradle assembleDebug
```

`test/e2e.js` maneja la app en un Android encendido y captura desde fuera los paquetes que salen. Usa [hev-socks5-tunnel](https://github.com/heiher/hev-socks5-tunnel) (licencia MIT) como motor del túnel.
