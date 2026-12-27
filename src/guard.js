// Se ejecuta en cada página, iframe y worker antes que el código del sitio.
// Es la primera barrera; la de red (proxy obligatorio, sin DNS ni UDP) no depende de ella.
function guard() {
  // APIs que podrían abrir conexiones fuera del proxy (WebRTC y QUIC).
  for (const name of Object.getOwnPropertyNames(self)) {
    if (/^(webkit)?RTC|^WebTransport/.test(name)) delete self[name];
  }
  // En los workers Chromium instala WebTransport después de este script: se bloquea el nombre.
  if (typeof document === 'undefined') {
    for (const name of ['WebTransport', 'WebTransportBidirectionalStream', 'WebTransportDatagramDuplexStream', 'WebTransportError']) {
      Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false });
    }
  }
  // Workers compartidos: viven fuera de la página y no heredarían la zona horaria.
  delete self.SharedWorker;

  const proto = Object.getPrototypeOf(navigator);
  // Safari no tiene estas propiedades.
  for (const name of ['userAgentData', 'connection', 'deviceMemory', 'serviceWorker', 'getBattery']) {
    delete proto[name];
  }
  const fixed = { vendor: 'Apple Computer, Inc.', platform: 'iPhone' };
  for (const [name, value] of Object.entries(fixed)) {
    if (name in proto) Object.defineProperty(proto, name, { get: () => value, configurable: true, enumerable: true });
  }
}

export const GUARD_SOURCE = `(${guard})()`;
