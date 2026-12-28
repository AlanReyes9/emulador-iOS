// Android real en un Mac Intel, detrás de un proxy con contraseña. Se busca cualquier salida directa.
// SDK_DIR reutiliza una descarga anterior. CONFINE=0 (Linux, donde no existe el encierro de macOS)
// prueba todo lo demás y sirve de control: ahí el envío UDP directo sí debe detectarse.
import assert from 'node:assert/strict';
import { execFileSync, execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Server } from 'proxy-chain';
import { Device } from '../src/android/device.js';
import { install, isInstalled, planInstall } from '../src/android/sdk.js';

const confine = process.env.CONFINE !== '0';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'emu-android-'));
const sdk = process.env.SDK_DIR ?? path.join(work, 'sdk');
const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal).address;
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);

if (!isInstalled(sdk)) await install(sdk, await planInstall(sdk));
log('SDK listo');

// Proxy de prueba: exige contraseña y sale a internet de verdad.
const asked = [];
const upstream = new Server({
  host: '127.0.0.1', port: 0,
  prepareRequestFunction: ({ username, password, hostname, port }) => {
    if (username !== 'ana' || password !== 'cl@ve') return { requestAuthentication: true };
    asked.push(`${hostname}:${port}`);
    return {};
  },
});
upstream.on('requestFailed', () => {});
await upstream.listen();

// Todo el UDP que salga del equipo hacia un destino externo queda capturado. En macOS no vale
// un receptor en este mismo Mac: el encierro trata sus propias direcciones como locales.
const OUTSIDE = '9.9.9.9';
const udp = [];
const capture = spawn('sudo', ['-n', 'tcpdump', '-n', '-l', '-i', 'any', `udp and host ${OUTSIDE}`], { stdio: ['ignore', 'pipe', 'ignore'] });
capture.stdout.on('data', (data) => udp.push(...String(data).split('\n').filter(Boolean)));
const tcp = [];
const tcpServer = net.createServer((socket) => { tcp.push(socket.remoteAddress); socket.on('error', () => {}); socket.end('hola'); });
await new Promise((done) => tcpServer.listen(0, '0.0.0.0', done));

const proxy = { scheme: 'http', host: '127.0.0.1', port: upstream.port, username: 'ana', password: 'cl@ve' };
// Con GEO_URL se simula que el proxy está en otro país.
const geoOptions = process.env.GEO_URL ? { services: [process.env.GEO_URL] } : undefined;
const extraArgs = (process.env.EMULATOR_ARGS ?? '').split(' ').filter(Boolean);
const sendUdp = (device) => device.shell(`for i in 1 2 3; do echo fuga | timeout 3 nc -u -w 1 ${OUTSIDE} 53; done; true`).catch((e) => e.message);

let device;
const boot = async () => {
  device = new Device({ sdk, home: path.join(work, 'telefono') });
  device.on('step', (step) => log(step));
  try { return await device.start(proxy, { extraArgs, geoOptions, confine, bootMinutes: 40 }); } catch (error) { console.log(device.log.slice(-6000)); throw error; }
};

try {
  const geo = await boot();
  log('encendido', geo);
  log('CPU que admite:', await device.shell('getprop ro.product.cpu.abilist'), '· Play Store:', await device.shell('pm path com.android.vending'));

  await sleep(5000);
  const tiktok = (await device.httpGet('www.tiktok.com').catch((e) => String(e.stdout) + e.message)).split('\n')[0];
  log('TikTok desde Android:', tiktok, '· consultas DNS:', device.dns.stats.queries);
  log('por el proxy:', [...new Set(asked)].slice(0, 30));
  // Mapas pide la posición: así se ve qué coordenadas reciben las apps.
  await device.shell('for p in FINE COARSE; do pm grant com.google.android.apps.maps android.permission.ACCESS_${p}_LOCATION; done').catch((e) => log(e.message));
  let audit;
  for (let i = 0; i < 5; i += 1) {
    await device.shell('am force-stop com.google.android.apps.maps; monkey -p com.google.android.apps.maps 1').catch((e) => log(e.message));
    await sleep(20000);
    audit = await device.audit();
    if (audit.every((item) => item.ok !== null)) break;
  }
  log(audit);

  await sendUdp(device);
  await sleep(2000);
  const pids = execSync('pgrep -f qemu-system || true').toString().trim().split('\n').filter(Boolean);
  const connections = execSync(`lsof -nP -a -i -p ${pids.join(',')} || true`).toString().split('\n').slice(1).filter((l) => l.includes('->'));
  const outside = connections.filter((line) => !/->(127\.0\.0\.1|\[::1\]):/.test(line));
  log(`UDP que salió: ${udp.length} · conexiones del emulador: ${connections.length}, fuera de este equipo: ${outside.length}`, outside);
  if (process.env.SCREENSHOT) {
    fs.writeFileSync(process.env.SCREENSHOT, execFileSync(path.join(sdk, 'platform-tools/adb'), ['-s', `emulator-${device.port}`, 'exec-out', 'screencap', '-p'], { env: device.env, maxBuffer: 2 ** 26 }));
  }

  assert.ok(connections.length > 0, 'hay que estar mirando el proceso correcto');
  assert.match(tiktok, /^HTTP\/1\.1 [23]/);
  assert.match(audit[0].detail, /^\d+(\.\d+){3}$/, 'Android debe tener internet');
  assert.ok(asked.includes('1.1.1.1:443'), 'el DNS debe ir por el proxy');
  assert.deepEqual(audit.filter((item) => !item.ok && !(confine && item.ok === null) && (confine || !item.name.startsWith('Conexiones')) && !(geoOptions && item.name.includes('IP del proxy'))), []);
  if (confine) {
    assert.equal(udp.length, 0, 'UDP directo');
    assert.deepEqual(outside, []);
  } else {
    assert.ok(udp.length > 0, 'el detector de UDP debe funcionar');
  }

  // Sin proxy no hay red, ni siquiera por IP.
  await upstream.close(true);
  const dead = await device.shell(`for t in '1.1.1.1 80' '${lan} ${tcpServer.address().port}'; do (printf 'GET / HTTP/1.0\\r\\n\\r\\n'; sleep 3) | timeout 15 nc -w 8 $t 2>&1; done; true`);
  log('sin proxy:', dead);
  assert.equal(tcp.length, 0, 'TCP directo');
  assert.doesNotMatch(dead, /hola|<html/i);
  await device.checkProxy();
  await device.close();
  log('apagado ordenado');

  log('ANDROID E2E correcto');
} catch (error) {
  console.error(error);
  await device?.close();
  process.exitCode = 1;
} finally {
  spawn('sudo', ['-n', 'pkill', 'tcpdump']);
  tcpServer.close();
  fs.rmSync(work, { recursive: true, force: true });
}
process.exit();
