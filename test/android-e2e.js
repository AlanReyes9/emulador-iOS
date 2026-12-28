// Android real en un Mac Intel, detrás de un proxy con contraseña. Se busca cualquier salida directa.
// SDK_DIR reutiliza una descarga anterior.
import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Server } from 'proxy-chain';
import { Device } from '../src/android/device.js';
import { install, isInstalled, planInstall } from '../src/android/sdk.js';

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

// Receptores en la dirección de red del Mac: nada del teléfono debe llegar directo.
const udp = [];
const udpServer = dgram.createSocket('udp4').on('message', (data) => udp.push(String(data)));
await new Promise((done) => udpServer.bind(0, '0.0.0.0', done));
const tcp = [];
const tcpServer = net.createServer((socket) => { tcp.push(socket.remoteAddress); socket.on('error', () => {}); socket.end('hola'); });
await new Promise((done) => tcpServer.listen(0, '0.0.0.0', done));

const proxy = { scheme: 'http', host: '127.0.0.1', port: upstream.port, username: 'ana', password: 'cl@ve' };
const extraArgs = (process.env.EMULATOR_ARGS ?? '').split(' ').filter(Boolean);
const sendUdp = (device) => device.shell(`for i in 1 2 3; do echo fuga | nc -u -w 1 ${lan} ${udpServer.address().port}; done`).catch((e) => e.message);

let device;
const boot = async (options) => {
  device = new Device({ sdk, home: path.join(work, 'telefono') });
  device.on('step', (step) => log(step));
  try { return await device.start(proxy, { extraArgs, ...options }); } catch (error) { console.log(device.log.slice(-6000)); throw error; }
};

try {
  const geo = await boot();
  log('encendido', geo);
  log('CPU que admite:', await device.shell('getprop ro.product.cpu.abilist'), '· Play Store:', await device.shell('pm path com.android.vending'));

  await sleep(5000);
  const curl = await device.shell('curl -sS -m 25 https://www.tiktok.com/robots.txt -o /dev/null -w "%{http_code} %{remote_ip}" 2>&1').catch((e) => e.stdout + e.message);
  log('TikTok desde Android:', curl, '· consultas DNS:', device.dns.stats.queries);
  log('por el proxy:', [...new Set(asked)].slice(0, 30));
  const audit = await device.audit();
  log(audit);

  await sendUdp(device);
  const pids = execSync(`pgrep -f ${device.home} || true`).toString().trim().split('\n').filter(Boolean);
  const connections = execSync(`lsof -nP -a -i -p ${pids.join(',')} || true`).toString().split('\n').slice(1).filter((l) => l.includes('->'));
  const outside = connections.filter((line) => !/->(127\.0\.0\.1|\[::1\]):/.test(line));
  log(`UDP recibido: ${udp.length} · conexiones del emulador: ${connections.length}, fuera de este equipo: ${outside.length}`, outside);
  if (process.env.SCREENSHOT) {
    fs.writeFileSync(process.env.SCREENSHOT, execFileSync(path.join(sdk, 'platform-tools/adb'), ['-s', `emulator-${device.port}`, 'exec-out', 'screencap', '-p'], { env: device.env, maxBuffer: 2 ** 26 }));
  }

  assert.match(curl, /^200/);
  assert.ok(asked.includes('1.1.1.1:443'), 'el DNS debe ir por el proxy');
  assert.deepEqual(audit.filter((item) => !item.ok), []);
  assert.equal(udp.length, 0, 'UDP directo');
  assert.deepEqual(outside, []);

  // Sin proxy no hay red, ni siquiera por IP.
  await upstream.close(true);
  const dead = await device.shell(`curl -sS -m 8 https://1.1.1.1/ 2>&1; curl -sS -m 8 http://${lan}:${tcpServer.address().port}/ 2>&1; true`);
  log('sin proxy:', dead);
  assert.equal(tcp.length, 0, 'TCP directo');
  assert.doesNotMatch(dead, /hola|<html/i);
  await device.checkProxy();
  await device.close();
  log('apagado ordenado');

  // Control: sin el encierro, el mismo envío UDP sí llega. Demuestra que la prueba detecta fugas.
  await upstream.listen();
  proxy.port = upstream.port;
  await boot({ confine: false });
  await sleep(3000);
  await sendUdp(device);
  await sleep(1000);
  log('control sin encierro, UDP recibido:', udp.length);
  assert.ok(udp.length > 0, 'el detector debe funcionar');
  await device.close();
  log('ANDROID E2E correcto');
} catch (error) {
  console.error(error);
  await device?.close();
  process.exitCode = 1;
} finally {
  await upstream.close(true).catch(() => {});
  udpServer.close();
  tcpServer.close();
  fs.rmSync(work, { recursive: true, force: true });
}
process.exit();
