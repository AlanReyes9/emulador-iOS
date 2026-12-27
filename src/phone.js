import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { app, session, WebContentsView } from 'electron';
import { GUARD_SOURCE } from './guard.js';
import { lookupGeo, startForwarder } from './proxy.js';

const BLACKHOLE = 'http://127.0.0.1:9';
const CHECK_EVERY_MS = 120_000;

/** Debe llamarse antes de app.ready. Cierra a nivel de proceso las salidas sin proxy. */
export function lockDownProcess() {
  const flags = app.commandLine;
  // Chromium no puede resolver ni contactar nada salvo el puente local.
  flags.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
  flags.appendSwitch('proxy-server', BLACKHOLE);
  flags.appendSwitch('proxy-bypass-list', '<-loopback>');
  flags.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
  flags.appendSwitch('disable-quic');
  flags.appendSwitch('disable-background-networking');
}

const setProxy = (ses, proxyRules) => ses.setProxy({
  mode: 'fixed_servers', proxyRules, proxyBypassRules: '<-loopback>',
});

/**
 * Un teléfono conectado a un proxy. Eventos: `geo` (cambió la IP de salida),
 * `health` (el proxy responde o no), `page` (navegación) y `closed`.
 */
export class Phone extends EventEmitter {
  static async connect({ proxy, device, keepSession = false, geoOptions, unsafeSkipGuard = false }) {
    const phone = new Phone();
    phone.device = device;
    phone.geoOptions = geoOptions;
    // Solo para las pruebas: demuestra que la barrera de red aguanta por sí sola.
    phone.guardSource = unsafeSkipGuard ? '' : GUARD_SOURCE;
    phone.sessions = new Set([undefined]); // undefined = página principal
    phone.metrics = { width: device.width, height: device.height, scale: 1 };
    phone.forwarder = await startForwarder(proxy);
    try {
      // Sin ubicación no se abre el teléfono: mejor no navegar que hacerlo con datos reales.
      phone.geo = await lookupGeo(phone.forwarder, geoOptions);
      await phone.#open(proxy, keepSession);
    } catch (error) {
      await phone.close();
      throw error;
    }
    phone.timer = setInterval(() => phone.checkProxy(), CHECK_EVERY_MS);
    return phone;
  }

  async #open(proxy, keepSession) {
    // Las cookies nunca se comparten entre proxies distintos.
    const id = keepSession
      ? `persist:phone-${crypto.createHash('sha256').update(`${proxy.host}:${proxy.port}:${proxy.username}`).digest('hex').slice(0, 16)}`
      : `phone-${crypto.randomUUID()}`;
    const ses = this.session = session.fromPartition(id);
    await setProxy(ses, `http://127.0.0.1:${this.forwarder.port}`);
    await ses.closeAllConnections();
    ses.setSpellCheckerEnabled(false); // descargaría diccionarios
    ses.setUserAgent(this.device.userAgent, this.#languages());

    // Solo ubicación (la del proxy). Cámara, micro, abrir apps externas, etc. denegados.
    ses.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'geolocation'));
    ses.setPermissionCheckHandler((_wc, permission) => permission === 'geolocation');
    ses.webRequest.onBeforeSendHeaders((details, done) => {
      const headers = details.requestHeaders;
      for (const name of Object.keys(headers)) {
        if (/^sec-ch-/i.test(name)) delete headers[name];
      }
      done({ requestHeaders: headers });
    });

    this.onLogin = (event, _wc, _details, auth, reply) => {
      if (!auth.isProxy || auth.host !== '127.0.0.1' || auth.port !== this.forwarder.port) return;
      event.preventDefault();
      reply(this.forwarder.username, this.forwarder.password);
    };
    app.on('login', this.onLogin);

    this.view = new WebContentsView({
      webPreferences: {
        session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false,
      },
    });
    const wc = this.view.webContents;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setWindowOpenHandler(({ url }) => {
      // Un solo «Safari»: las ventanas nuevas se abren en la misma vista ya protegida.
      if (/^https?:/i.test(url)) setImmediate(() => this.navigate(url));
      return { action: 'deny' };
    });
    // La entrada 0 es la página en blanco con la que arranca el teléfono.
    const page = () => this.emit('page', {
      url: wc.getURL(), title: wc.getTitle(), loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.getActiveIndex() > 1, canGoForward: wc.navigationHistory.canGoForward(),
    });
    for (const name of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page', 'page-title-updated']) {
      wc.on(name, page);
    }
    wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== -3) this.emit('load-error', { code, description, url });
    });
    await wc.loadURL('about:blank');
    await this.#protect(wc);
  }

  async #protect(wc) {
    const dbg = this.debugger = wc.debugger;
    dbg.attach('1.3');
    // Si se pierde el control de la página, se corta la red.
    dbg.on('detach', () => { if (!this.closing) this.close(); });
    dbg.on('message', (_event, method, params) => {
      if (method === 'Target.attachedToTarget') this.#protectChild(params);
      if (method === 'Target.detachedFromTarget') this.sessions.delete(params.sessionId);
    });
    await this.#protectPage();
    await dbg.sendCommand('Emulation.setGeolocationOverride', this.#coords());
    await this.#applyMetrics();
    await dbg.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await dbg.sendCommand('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
  }

  async #protectPage(sessionId) {
    const send = (method, params) => this.debugger.sendCommand(method, params, sessionId);
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: this.guardSource, runImmediately: true });
    // Pausa cada iframe y worker nuevo hasta que esté protegido.
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    await this.#applyIdentity(sessionId);
  }

  async #protectChild({ sessionId, targetInfo }) {
    const send = (method, params) => this.debugger.sendCommand(method, params, sessionId);
    this.sessions.add(sessionId);
    try {
      if (targetInfo.type === 'iframe' || targetInfo.type === 'page') {
        await this.#protectPage(sessionId);
      } else {
        await send('Runtime.evaluate', { expression: this.guardSource });
        await this.#applyIdentity(sessionId);
        await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
          .catch(() => {}); // no todos los workers pueden tener hijos
      }
      await send('Runtime.runIfWaitingForDebugger');
    } catch {
      // Se cerró, o no se pudo proteger: queda en pausa y nunca llega a ejecutarse.
      this.sessions.delete(sessionId);
    }
  }

  async #applyIdentity(sessionId) {
    const send = (method, params) => this.debugger.sendCommand(method, params, sessionId);
    // Zona e idioma son globales por proceso: Chromium protesta si ya los fijó otra pestaña del mismo.
    const shared = (error) => { if (!/already in effect|wasn't found|not (supported|found)/i.test(error.message)) throw error; };
    await send('Emulation.setUserAgentOverride', {
      userAgent: this.device.userAgent, acceptLanguage: this.#languages(), platform: 'iPhone',
    });
    await send('Emulation.setTimezoneOverride', { timezoneId: this.geo.timezone }).catch(shared);
    await send('Emulation.setLocaleOverride', { locale: this.geo.locale }).catch(shared);
  }

  #languages() {
    return `${this.geo.locale},${this.geo.locale.split('-')[0]}`;
  }

  #coords() {
    return { latitude: this.geo.latitude, longitude: this.geo.longitude, accuracy: 100 };
  }

  #applyMetrics() {
    const { width, height, scale } = this.metrics;
    return this.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
      width, height, scale, deviceScaleFactor: this.device.dpr, mobile: true,
      screenWidth: this.device.width, screenHeight: this.device.height,
      screenOrientation: { type: 'portraitPrimary', angle: 0 },
    });
  }

  /** Coloca la página en la ventana. `scale` es el tamaño del teléfono en pantalla. */
  async setBounds({ x, y, width, height, scale }) {
    this.view.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
    this.metrics = { width: this.device.width, height: Math.round(height / scale), scale };
    await this.#applyMetrics();
  }

  async navigate(url) {
    if (this.closing) return;
    if (!/^https?:\/\//i.test(url)) throw new Error('Solo se pueden abrir direcciones http o https.');
    await this.view.webContents.loadURL(url).catch(() => {}); // lo notifica did-fail-load
  }

  /** Comprueba el proxy y, si la IP de salida cambió, actualiza la ubicación. */
  async checkProxy() {
    try {
      const geo = await lookupGeo(this.forwarder, this.geoOptions);
      if (this.closing) return;
      if (geo.ip !== this.geo.ip) {
        this.geo = geo;
        this.session.setUserAgent(this.device.userAgent, this.#languages());
        await this.debugger.sendCommand('Emulation.setGeolocationOverride', this.#coords());
        await Promise.all([...this.sessions].map((id) => this.#applyIdentity(id).catch(() => {})));
        this.emit('geo', geo);
      }
      this.emit('health', { ok: true });
    } catch (error) {
      if (!this.closing) this.emit('health', { ok: false, message: error.message });
    }
  }

  /** Lee desde la propia página lo que vería un sitio web. */
  async audit() {
    const seen = await this.view.webContents.executeJavaScript(`(async () => {
      const frame = document.createElement('iframe');
      (document.body || document.documentElement).append(frame);
      const rtc = (w) => Object.getOwnPropertyNames(w).some((n) => /RTC/.test(n));
      const webrtc = rtc(window) || rtc(frame.contentWindow);
      frame.remove();
      const position = window.isSecureContext && await new Promise((done) =>
        navigator.geolocation.getCurrentPosition(
          (p) => done([p.coords.latitude, p.coords.longitude]), () => done(null), { timeout: 5000 }));
      return { webrtc, position, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        language: navigator.language, userAgent: navigator.userAgent };
    })()`);
    const geo = this.geo;
    const route = await this.session.resolveProxy('https://example.com/');
    return [
      { name: 'Todo el tráfico va por el proxy', ok: route === `PROXY 127.0.0.1:${this.forwarder.port}`, detail: geo.ip },
      { name: 'WebRTC desactivado', ok: !seen.webrtc, detail: seen.webrtc ? 'disponible' : 'sin acceso' },
      { name: 'Zona horaria del proxy', ok: seen.timezone === geo.timezone, detail: seen.timezone },
      { name: 'Idioma del proxy', ok: seen.language === geo.locale, detail: seen.language },
      seen.position === false
        ? { name: 'Ubicación del proxy', ok: null, detail: 'abre una página https para medirla' }
        : {
          name: 'Ubicación del proxy',
          ok: !!seen.position && seen.position[0] === geo.latitude && seen.position[1] === geo.longitude,
          detail: seen.position ? seen.position.join(', ') : 'sin respuesta',
        },
    ];
  }

  async close() {
    if (this.closing) return;
    this.closing = true;
    clearInterval(this.timer);
    if (this.session) await setProxy(this.session, BLACKHOLE);
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close();
    await this.forwarder.close();
    if (this.onLogin) app.off('login', this.onLogin);
    this.emit('closed');
  }
}
