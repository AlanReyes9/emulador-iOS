// Prueba de extremo a extremo: Electron real, proxies reales, detector de paquetes UDP.
import assert from 'node:assert/strict';
import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { app, BaseWindow } from 'electron';
import { DEVICES } from '../src/devices.js';
import { lockDownProcess, Phone } from '../src/phone.js';
import { startWorld } from './fixtures.js';

lockDownProcess();
app.on('window-all-closed', () => {});

const identity = `({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, language: navigator.language,
  platform: navigator.platform, userAgent: navigator.userAgent, vendor: navigator.vendor,
  rtc: Object.getOwnPropertyNames(self).filter((n) => /RTC|^WebTransport|^SharedWorker/.test(n) && self[n]) })`;

async function run() {
  const world = await startWorld();
  const cross = `http://127.0.0.1:${world.webPort}`; // otro sitio que localhost: iframe en otro proceso
  world.pages = {
    '/': `<title>Prueba</title><meta name="viewport" content="width=device-width">
      <script>
        const early = document.createElement('iframe'); document.documentElement.append(early);
        window.earlyLeaks = Object.getOwnPropertyNames(early.contentWindow).filter((n) => /RTC/.test(n));
        window.frames_ = {}; addEventListener('message', (e) => { frames_[e.data.from] = e.data; });
      </script>
      <iframe src="${cross}/frame"></iframe>
      <script>new Worker('/worker.js').onmessage = (e) => { frames_.worker = e.data; };</script>`,
    // Feed que solo entiende el dedo, y una app con estado propio.
    '/feed': `<style>body{margin:0;overflow:hidden;height:100vh;touch-action:none}</style><script>
      let start, last; window.video = 0;
      addEventListener('touchstart', (e) => { start = last = e.touches[0].clientY; });
      addEventListener('touchmove', (e) => { last = e.touches[0].clientY; });
      addEventListener('touchend', () => { if (start - last > 80) video++; if (last - start > 80) video--; });</script>`,
    '/largo': '<body style="margin:0;height:9000px">',
    '/frame': `<script>parent.postMessage({ from: 'cross', ...${identity} }, '*')</script>`,
    '/worker.js': `postMessage(${identity.replace('vendor: navigator.vendor,', '')})`,
  };
  const window = new BaseWindow({ width: 600, height: 900 });

  const check = (seen, where) => {
    assert.equal(seen.timezone, 'America/Mexico_City', where);
    assert.equal(seen.language, 'es-MX', where);
    assert.equal(seen.platform, 'iPhone', where);
    assert.match(seen.userAgent, /iPhone/, where);
    assert.deepEqual(seen.rtc, [], where);
  };

  for (const kind of ['http', 'socks5']) {
    world.asked.length = world.requests.length = 0;
    const phone = await Phone.connect({ proxy: world.proxies[kind], device: DEVICES['iphone-17-pro'], geoOptions: world.geoOptions });
    window.contentView.addChildView(phone.view);
    phone.on('app', (view) => { window.contentView.addChildView(view); phone.current.setActive(true); });
    await phone.setBounds({ x: 0, y: 0, width: 402, height: 740, scale: 1 });
    const js = (code) => phone.view.webContents.executeJavaScript(code);

    await phone.navigate(`http://localhost:${world.webPort}/`);
    await sleep(1000);
    check(await js(identity), 'página');
    assert.deepEqual(await js('earlyLeaks'), [], 'iframe vacío leído al instante');
    const frames = await js('frames_');
    check(frames.cross, 'iframe de otro sitio');
    check(frames.worker, 'worker');
    assert.equal(await js('navigator.vendor'), 'Apple Computer, Inc.');
    assert.deepEqual(await js('[innerWidth, screen.width, screen.height, devicePixelRatio, navigator.maxTouchPoints]'), [402, 402, 874, 3, 5]);

    // Ubicación, vista por la auditoría que usa la interfaz.
    const audit = await phone.audit();
    assert.deepEqual(audit.filter((item) => item.ok !== true), []);

    // El sitio no recibe pistas de Chromium ni del proxy.
    for (const { headers } of world.requests) {
      const names = Object.keys(headers).join(' ');
      assert.doesNotMatch(names, /sec-ch-|forwarded|via|proxy/i);
      assert.match(headers['user-agent'], /iPhone/);
      assert.match(headers['accept-language'], /^es-MX,es/);
    }

    // DNS: el dominio va al proxy tal cual.
    await phone.navigate('http://sitio-inexistente.test/');
    assert.ok(world.asked.includes('sitio-inexistente.test:80'), 'el dominio debe llegar al proxy');

    // Trackpad: en un feed táctil cada gesto pasa un vídeo; en una página normal, scroll normal.
    const wheel = async (deltaY) => {
      for (let i = 0; i < 6; i += 1) {
        phone.view.webContents.sendInputEvent({ type: 'mouseWheel', x: 200, y: 300, deltaX: 0, deltaY, canScroll: true });
        await sleep(20);
      }
      await sleep(700);
    };
    await phone.openApp('feed', `http://localhost:${world.webPort}/feed`);
    await phone.setBounds({ x: 0, y: 0, width: 402, height: 781, scale: 1 });
    await sleep(700);
    assert.equal(await js('navigator.standalone'), true);
    check(await js(identity), 'app');
    await wheel(-40);
    await wheel(-40);
    assert.equal(await js('video'), 2, 'dos gestos, dos vídeos');
    await wheel(40);
    assert.equal(await js('video'), 1, 'gesto hacia atrás');
    await phone.openApp('safari');
    await phone.navigate(`http://localhost:${world.webPort}/largo`);
    await wheel(-40);
    assert.ok(await js('scrollY') > 100, 'scroll normal');
    await phone.openApp('feed', 'http://no-debe-recargar.test/');
    assert.equal(await js('video'), 1, 'la app sigue donde se quedó');
    await phone.openApp('safari');

    // Cambio de IP de salida (proxy rotativo).
    const mexico = world.geo;
    world.geo = { ip: '198.51.100.4', latitude: 48.8566, longitude: 2.3522, timezone: 'Europe/Paris', city: 'París', country_code: 'FR' };
    await phone.checkProxy();
    await phone.navigate(`http://localhost:${world.webPort}/`);
    assert.deepEqual((await phone.audit()).filter((item) => item.ok !== true), [], 'tras rotar la IP');
    world.geo = mexico;

    window.contentView.removeChildView(phone.view);
    await phone.close();
  }

  // Aunque un sitio recuperase WebRTC, la red lo bloquea: se prueba SIN el script de protección.
  {
    const phone = await Phone.connect({ proxy: world.proxies.http, device: DEVICES['iphone-17-pro'], geoOptions: world.geoOptions, unsafeSkipGuard: true });
    await phone.navigate(`http://localhost:${world.webPort}/`);
    const local = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address ?? '127.0.0.1';
    const result = await phone.view.webContents.executeJavaScript(`(async () => {
      const candidates = [];
      const pc = new RTCPeerConnection({ iceServers: [{ urls: ['stun:${local}:${world.udpPort}', 'stun:127.0.0.1:${world.udpPort}'] }] });
      pc.onicecandidate = (e) => { if (e.candidate) candidates.push(e.candidate.candidate); };
      pc.createDataChannel('x');
      await pc.setLocalDescription(await pc.createOffer());
      const quic = await Promise.race([
        new WebTransport('https://${local}:${world.udpPort}/').ready.then(() => 'abierto', () => 'bloqueado'),
        new Promise((r) => setTimeout(r, 3000, 'sin respuesta'))]);
      await new Promise((r) => setTimeout(r, 2500));
      return { candidates, quic };
    })()`);
    console.log('sin script de protección:', result);
    assert.equal(world.udp.length, 0, 'no debe salir ni un paquete UDP');
    for (const candidate of result.candidates) assert.ok(!candidate.includes(local), candidate);
    await phone.close();
  }

  // Si el proxy cae, no se navega directo.
  {
    const phone = await Phone.connect({ proxy: world.proxies.http, device: DEVICES['iphone-17-pro'], geoOptions: world.geoOptions });
    let health;
    phone.on('health', (h) => { health = h; });
    world.stopProxies();
    const before = world.requests.length;
    await phone.navigate(`http://localhost:${world.webPort}/`);
    await phone.navigate(`http://127.0.0.1:${world.webPort}/`);
    await phone.checkProxy();
    assert.equal(world.requests.length, before, 'sin proxy no debe llegar nada al sitio');
    assert.equal(health.ok, false);
    await phone.close();
    await assert.rejects(Phone.connect({ proxy: world.proxies.http, device: DEVICES['iphone-17-pro'], geoOptions: world.geoOptions }));
  }

  assert.deepEqual(world.direct, [], 'ninguna conexión directa');
  world.close();
}

app.whenReady().then(run).then(
  () => { console.log('E2E correcto'); app.exit(0); },
  (error) => { console.error(error); app.exit(1); },
);
