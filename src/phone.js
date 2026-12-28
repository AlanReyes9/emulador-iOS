import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { app, session, WebContentsView } from 'electron';
import { GUARD_SOURCE } from './guard.js';
import { lookupGeo, startForwarder } from './proxy.js';

const BLACKHOLE = 'http://127.0.0.1:9';
// Una web abierta desde la pantalla de inicio de un iPhone se identifica así.
const STANDALONE = "; Object.defineProperty(navigator, 'standalone', { get: () => true, configurable: true });";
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

/** Una app abierta: su propia página, protegida antes de cargar nada. */
class Tab extends EventEmitter {
  constructor(phone, id, standalone) {
    super();
    this.phone = phone;
    this.id = id;
    this.standalone = standalone;
    this.sessions = new Set([undefined]); // undefined = página principal
    this.metrics = { width: phone.device.width, height: phone.device.height, scale: 1 };
    this.swipes = Promise.resolve();
  }

  async open() {
    this.view = new WebContentsView({
      webPreferences: {
        session: this.phone.session, sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false,
        preload: path.join(import.meta.dirname, 'gestures.cjs'),
      },
    });
    const wc = this.view.webContents;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setWindowOpenHandler(({ url }) => {
      // Las ventanas nuevas se abren en la misma vista, que ya está protegida.
      if (/^https?:/i.test(url)) setImmediate(() => this.navigate(url));
      return { action: 'deny' };
    });
    for (const name of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page', 'page-title-updated']) {
      wc.on(name, () => this.emit('page'));
    }
    wc.on('did-change-theme-color', (_event, color) => { this.color = color; this.emit('page'); });
    wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== -3) this.emit('load-error', { code, description, url });
    });
    wc.ipc.on('swipe', (event, gesture) => {
      if (event.senderFrame !== wc.mainFrame) return;
      this.swipes = this.swipes.then(() => this.#swipe(gesture)).catch(() => {});
    });
    await wc.loadURL('about:blank');
    await this.#protect(wc);
  }

  get state() {
    const wc = this.view.webContents;
    return {
      app: this.id, url: wc.getURL(), title: wc.getTitle(), loading: wc.isLoading(), color: this.color ?? null,
      // La entrada 0 es la página en blanco con la que arranca la app.
      canGoBack: wc.navigationHistory.getActiveIndex() > 1, canGoForward: wc.navigationHistory.canGoForward(),
    };
  }

  /** Desliza un dedo por la pantalla: para páginas que ignoran la rueda y el trackpad. */
  async #swipe({ x, y, axis, direction }) {
    if (![x, y].every(Number.isFinite) || !['x', 'y'].includes(axis) || ![1, -1].includes(direction)) return;
    const { width, height } = this.metrics;
    const size = axis === 'y' ? height : width;
    const travel = size * 0.5;
    const start = size / 2 + (direction * travel) / 2;
    const steps = 10;
    const send = (type, touchPoints) => this.debugger.sendCommand('Input.dispatchTouchEvent', { type, touchPoints });
    const at = (step) => {
      const moved = start - direction * travel * (step / steps);
      return [axis === 'y'
        ? { x: Math.min(Math.max(x, 1), width - 1), y: moved }
        : { x: moved, y: Math.min(Math.max(y, 1), height - 1) }];
    };
    await send('touchStart', at(0));
    for (let step = 1; step <= steps; step += 1) {
      await sleep(12);
      await send('touchMove', at(step));
    }
    await send('touchEnd', []);
  }

  async #protect(wc) {
    const dbg = this.debugger = wc.debugger;
    dbg.attach('1.3');
    // Si se pierde el control de la página, se corta la red.
    dbg.on('detach', () => { this.phone.close(); });
    dbg.on('message', (_event, method, params) => {
      if (method === 'Target.attachedToTarget') this.#protectChild(params);
      if (method === 'Target.detachedFromTarget') this.sessions.delete(params.sessionId);
    });
    await this.#protectPage();
    await dbg.sendCommand('Emulation.setGeolocationOverride', this.phone.coords);
    await this.#applyMetrics();
    await dbg.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await dbg.sendCommand('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
  }

  async #protectPage(sessionId) {
    const send = (method, params) => this.debugger.sendCommand(method, params, sessionId);
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: this.phone.guardSource + (this.standalone ? STANDALONE : ''), runImmediately: true });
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
        await send('Runtime.evaluate', { expression: this.phone.guardSource });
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
      userAgent: this.phone.device.userAgent, acceptLanguage: this.phone.languages, platform: 'iPhone',
    });
    await send('Emulation.setTimezoneOverride', { timezoneId: this.phone.geo.timezone }).catch(shared);
    await send('Emulation.setLocaleOverride', { locale: this.phone.geo.locale }).catch(shared);
  }

  #applyMetrics() {
    const { width, height, scale } = this.metrics;
    const { device } = this.phone;
    return this.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
      width, height, scale, deviceScaleFactor: device.dpr, mobile: true,
      screenWidth: device.width, screenHeight: device.height,
      screenOrientation: { type: 'portraitPrimary', angle: 0 },
    });
  }

  /** Coloca la página en la ventana. `scale` es el tamaño del teléfono en pantalla. */
  async setBounds({ x, y, width, height, scale }) {
    this.view.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
    this.metrics = { width: this.phone.device.width, height: Math.round(height / scale), scale };
    await this.#applyMetrics();
  }

  async navigate(url) {
    if (this.phone.closing) return;
    if (!/^https?:\/\//i.test(url)) throw new Error('Solo se pueden abrir direcciones http o https.');
    await this.view.webContents.loadURL(url).catch(() => {}); // lo notifica did-fail-load
  }

  /** En segundo plano la app sigue abierta pero callada, como en iOS. */
  setActive(active) {
    this.view.setVisible(active);
    this.view.webContents.setAudioMuted(!active);
  }

  async updateGeo() {
    await this.debugger.sendCommand('Emulation.setGeolocationOverride', this.phone.coords);
    await Promise.all([...this.sessions].map((id) => this.#applyIdentity(id).catch(() => {})));
  }
}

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
    phone.tabs = new Map();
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
    ses.setUserAgent(this.device.userAgent, this.languages);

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

    await this.openApp('safari');
  }

  get languages() {
    return `${this.geo.locale},${this.geo.locale.split('-')[0]}`;
  }

  get coords() {
    return { latitude: this.geo.latitude, longitude: this.geo.longitude, accuracy: 100 };
  }

  get view() { return this.current.view; }

  /** Trae una app al frente. Si ya estaba abierta, sigue donde se quedó. */
  async openApp(id, url) {
    let tab = this.tabs.get(id);
    const isNew = !tab;
    if (isNew) {
      tab = new Tab(this, id, id !== 'safari');
      await tab.open();
      if (this.closing) return;
      this.tabs.set(id, tab);
      tab.on('page', () => { if (this.current === tab) this.emit('page', tab.state); });
      tab.on('load-error', (data) => { if (this.current === tab) this.emit('load-error', data); });
    }
    for (const other of this.tabs.values()) if (other !== tab) other.setActive(false);
    this.current = tab;
    this.emit('app', tab.view);
    if (isNew && url) tab.navigate(url).catch(() => {});
    else this.emit('page', tab.state);
  }

  setBounds(bounds) { return this.current.setBounds(bounds); }

  navigate(url) { return this.current.navigate(url); }

  /** Comprueba el proxy y, si la IP de salida cambió, actualiza la ubicación. */
  async checkProxy() {
    try {
      const geo = await lookupGeo(this.forwarder, this.geoOptions);
      if (this.closing) return;
      if (geo.ip !== this.geo.ip) {
        this.geo = geo;
        this.session.setUserAgent(this.device.userAgent, this.languages);
        await Promise.all([...this.tabs.values()].map((tab) => tab.updateGeo()));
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
    for (const { view } of this.tabs.values()) {
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
    await this.forwarder.close();
    if (this.onLogin) app.off('login', this.onLogin);
    this.emit('closed');
  }
}
