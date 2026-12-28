// Prueba de Escudo en un Android encendido (adb). Maneja la app tocando la pantalla y captura
// desde fuera los paquetes que salen. Uso: node escudo-android/test/e2e.js <app.apk>
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { RequestError, Server } from 'proxy-chain';

const APK = process.argv[2];
const OUTSIDE = '9.9.9.9'; // destino «prohibido»: con Escudo encendido no debe verse ni un paquete
const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);
const adb = async (...args) => (await run('adb', args, { timeout: 120_000, maxBuffer: 1e8 })).stdout.trim();
const shell = (command) => adb('shell', command).catch((e) => `${e.stdout ?? ''}${e.stderr ?? ''}`.trim());

const packets = [];
const dump = spawn('sudo', ['-n', 'tcpdump', '-n', '-l', '-i', 'any', `host ${OUTSIDE} or udp port 53`], { stdio: ['ignore', 'pipe', 'ignore'] });
dump.stdout.on('data', (data) => packets.push(...String(data).split('\n').filter(Boolean)));

const asked = [];
const password = crypto.randomBytes(8).toString('hex');
const startProxy = async (port = 0) => {
  const server = new Server({
    port,
    host: '0.0.0.0',
    prepareRequestFunction: ({ username, password: given, hostname, port: target }) => {
      const good = username === 'ana' && given === password;
      if (good) asked.push(`${hostname}:${target}`);
      // El proxy corre en este mismo equipo: si visitara ese destino, sus paquetes parecerían fugas.
      if (good && hostname === OUTSIDE) throw new RequestError('No', 403);
      return { requestAuthentication: !good };
    },
  });
  server.on('requestFailed', () => {});
  await server.listen();
  return server;
};

/**
 * Intenta salir por todas las vías y devuelve los paquetes vistos fuera. Con [bound], el programa
 * se ata además a la red real para esquivar la VPN: eso solo lo impide el bloqueo de Android.
 */
async function attempt(bound) {
  packets.length = 0;
  const name = `fuga-${crypto.randomBytes(4).toString('hex')}.example.com`;
  const wifi = (await shell('ip -o -4 addr')).split('\n').map((l) => l.split(/\s+/)[1]).find((i) => /^(wlan|eth|radio)/.test(i));
  await Promise.all([
    ...[53, 443, 3478].map((port) => shell(`echo fuga | timeout 3 nc -u -w 1 ${OUTSIDE} ${port}`)),
    shell(`echo fuga | timeout 4 nc -w 2 ${OUTSIDE} 443`),
    shell(`ping -c 2 -W 1 ${OUTSIDE}`),
    ...(bound ? [shell(`ping -c 3 -W 1 -I ${wifi} ${OUTSIDE}`)] : []),
    shell(`ping -c 1 -W 1 ${name}`),
  ]);
  await sleep(2000);
  return { direct: packets.filter((l) => l.includes(OUTSIDE)), dns: packets.filter((l) => l.includes(name)), wifi };
}
async function sealed(moment, bound = false) {
  const { direct, dns, wifi } = await attempt(bound);
  log(`${moment}: paquetes directos ${direct.length}, consultas DNS fuera ${dns.length} (red real: ${wifi})`);
  assert.deepEqual(direct, [], moment);
  assert.deepEqual(dns, [], moment);
}
const web = (host) => shell(`(printf 'GET / HTTP/1.1\\r\\nHost: ${host}\\r\\nConnection: close\\r\\n\\r\\n'; sleep 4) | timeout 20 nc -w 10 ${host} 80 | head -1`);

async function screen() {
  // Si uiautomator falla no se debe leer la pantalla anterior como si fuera la actual.
  let xml = '';
  for (let i = 0; i < 2 && !xml.includes('<node'); i += 1) xml = await shell('rm -f /sdcard/v.xml; uiautomator dump /sdcard/v.xml >/dev/null; cat /sdcard/v.xml');
  return [...xml.matchAll(/<node [^>]*>/g)].map(([node]) => {
    const get = (key) => (node.match(` ${key}="([^"]*)"`) ?? [])[1] ?? '';
    const [a, b, c, d] = get('bounds').match(/\d+/g).map(Number);
    return { text: get('text'), desc: get('content-desc'), hint: get('hint'), type: get('class'), pkg: get('package'), x: (a + c) >> 1, y: (b + d) >> 1 };
  });
}
async function waitFor(what, pattern, seconds = 60) {
  let nodes = [];
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) {
    nodes = await screen();
    const found = nodes.find((n) => pattern.test(n.text));
    if (found) return found;
    // El emulador de pruebas va justo de potencia y a veces Android mismo se atasca.
    const wait = nodes.find((n) => n.text === 'Wait');
    if (wait && nodes.some((n) => /isn't responding/.test(n.text))) await tap(wait);
  }
  throw new Error(`No apareció ${what}. En pantalla: ${nodes.map((n) => n.text).filter(Boolean).join(' | ')}`);
}
const tap = async (node) => { await shell(`input tap ${node.x} ${node.y}`); await sleep(1200); };
const open = () => shell('am start -n app.escudo/.MainActivity');
const shot = async (name) => fs.writeFileSync(`escudo-${name}.png`, (await run('adb', ['exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 1e8 })).stdout);
async function booted() {
  await adb('wait-for-device');
  while (await shell('getprop sys.boot_completed') !== '1') await sleep(1000);
  await sleep(5000);
  await shell('settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global hide_error_dialogs 1; input keyevent 82; wm dismiss-keyguard');
}

let proxy = await startProxy();
const { port } = proxy;
let failed = false;
try {
  await booted();
  const sdk = Number(await shell('getprop ro.build.version.sdk'));
  log('Android', await shell('getprop ro.build.version.release'));
  while (!/ 0% packet loss/.test(await shell('ping -c 1 -W 2 10.0.2.2'))) await sleep(1000);
  await sleep(5000);
  const control = await attempt(true);
  log('control sin Escudo:', control.direct.length, 'directos,', control.dns.length, 'DNS');
  assert.ok(control.direct.some((l) => /UDP|udp/.test(l)) && control.direct.some((l) => /Flags/.test(l)) && control.direct.some((l) => /ICMP/.test(l)), 'el detector debe funcionar');
  assert.ok(control.dns.length > 0);

  await adb('install', '-r', APK);
  if (sdk >= 33) await shell('pm grant app.escudo android.permission.POST_NOTIFICATIONS');
  // Como lo hace la persona, siguiendo las instrucciones de la app.
  const find = async (pattern) => {
    for (let i = 0; i < 45; i += 1) {
      const found = (await screen()).find((n) => pattern.test(n.text));
      if (found) return found;
      await shell('input swipe 500 1600 500 900 900');
    }
    throw new Error(`No se encontró ${pattern} en los ajustes`);
  };
  // «Información del teléfono» cambia cada segundo («Uptime») y uiautomator no logra leerla: el
  // número de compilación es la última fila, y se comprueba que los toques hicieron efecto.
  const developer = () => shell('settings get global development_settings_enabled');
  for (let i = 0; i < 5 && await developer() !== '1'; i += 1) {
    await shell('am force-stop com.android.settings; am start -a android.settings.DEVICE_INFO_SETTINGS');
    await sleep(5000);
    for (let k = 0; k < 5; k += 1) await shell('input swipe 500 1500 500 400 300');
    await sleep(1500);
    await shell(Array(7).fill('input tap 226 2096').join('; '));
    await sleep(2000);
  }
  assert.equal(await developer(), '1', 'siete toques en el número de compilación');
  await shell('am start -a android.settings.APPLICATION_DEVELOPMENT_SETTINGS');
  await sleep(3000);
  const entry = await find(/^Select mock location app$/i);
  await tap(entry);
  await tap(await waitFor('Escudo en la lista', /^Escudo$/, 20));
  log('ubicación simulada:', await shell('appops get app.escudo android:mock_location'));
  await open();
  const fields = async () => (await screen()).filter((n) => n.type.endsWith('EditText'));
  await waitFor('el formulario', /^Conectar$/);
  // Con contraseña incorrecta: la red queda bloqueada, nunca directa.
  const line = (pass) => `http://ana:${pass}@10.0.2.2.nip.io:${port}`;
  await tap((await fields())[0]);
  await shell(`input text '${line('mala')}'`);
  await shell('input keyevent 4');
  await sleep(1000);
  await shot('formulario');
  await tap(await waitFor('Conectar', /^Conectar$/));
  await tap(await waitFor('el permiso de VPN', /^(OK|Allow|Aceptar)$/i, 20));
  const wrong = await waitFor('el error de contraseña', /rechazó el usuario/, 60);
  log('contraseña mala →', wrong.text);
  await sealed('con la contraseña mala');

  await tap(await waitFor('Desconectar', /^Desconectar$/));
  await waitFor('Conectar', /^Conectar$/);
  await tap((await fields())[0]);
  await shell(`input keyevent 123; input keyevent ${Array(40).fill(67).join(' ')}`);
  await shell(`input text '${line(password)}'`);
  await shell('input keyevent 4');
  await sleep(1000);
  await tap(await waitFor('Conectar', /^Conectar$/));
  const ip = (await waitFor('la IP', /salen con la IP/)).text.match(/IP ([\d.a-f:]*[\da-f])/)[1];
  await shot('conectado');
  log('conectado con', ip);

  asked.length = 0;
  const reply = await web('example.com');
  log('web:', reply, '·', asked.filter((a) => a.startsWith('example')));
  assert.match(reply, /^HTTP\/1\.1 \d/);
  assert.ok(asked.includes('example.com:80'), 'el proxy recibe el dominio, no una IP');
  await sealed('encendido');
  assert.ok(asked.includes(`${OUTSIDE}:443`), 'lo directo también se le pide al proxy');
  log('atándose a la red real, sin bloqueo:', (await attempt(true)).direct.length, 'paquetes');

  const place = await (await fetch(`https://ipwho.is/${ip}`)).json();
  const last = (await shell('dumpsys location')).split('\n').filter((l) => /last (mock )?location=Location\[/.test(l)).map((l) => l.trim());
  log(`esperado ${place.latitude}, ${place.longitude}:`, last);
  const points = last.map((l) => l.match(/\[\w+ (-?[\d.]+),(-?[\d.]+)/)).filter(Boolean);
  assert.ok(points.length > 0);
  for (const [, lat, lon] of points) assert.ok(Math.abs(lat - place.latitude) < 0.01 && Math.abs(lon - place.longitude) < 0.01, 'GPS del proxy');

  await proxy.close(true);
  assert.doesNotMatch(await web('example.org'), /HTTP/);
  await sealed('con el proxy caído');
  proxy = await startProxy(port);

  // VPN permanente con bloqueo, como la activa la persona en Ajustes.
  await shell('am start -a android.settings.VPN_SETTINGS');
  const row = await waitFor('Escudo en los ajustes de VPN', /^Escudo$/, 20);
  await tap({ x: 990, y: row.y + 20 }); // la rueda de su fila
  for (const option of [/^Always-on VPN$/, /^Block connections without VPN$/]) {
    await tap(await waitFor(`${option}`, option, 20));
    const confirm = (await screen()).find((n) => /^(turn on|connect|set|ok|replace)$/i.test(n.text));
    if (confirm) await tap(confirm);
  }
  await sleep(2000);
  log('VPN permanente:', await shell('settings get secure always_on_vpn_app'), '· bloqueo:', await shell('settings get secure always_on_vpn_lockdown'));
  await shot('ajustes');
  assert.match(await web('example.com'), /HTTP/);
  await sealed('con bloqueo, sin reiniciar', true);
  await adb('reboot');
  await sleep(10_000);
  // Ventana de arranque: ¿deja Android salir algo antes de que la VPN permanente esté lista?
  await adb('wait-for-device');
  asked.length = 0;
  const started = Date.now();
  const early = [];
  for (let safe = 0; safe < 3 && Date.now() - started < 150_000; await sleep(500)) {
    packets.length = 0;
    await shell(`echo fuga | timeout 2 nc -w 1 ${OUTSIDE} 443; echo fuga | timeout 2 nc -u -w 1 ${OUTSIDE} 53`);
    await sleep(300);
    const second = Math.round((Date.now() - started) / 1000);
    if (packets.some((l) => l.includes(OUTSIDE))) { early.push(second); safe = 0; }
    if (asked.includes(`${OUTSIDE}:443`)) { safe += 1; asked.length = 0; }
  }
  log('ventana de arranque: salidas directas en los segundos', early, '· protegido a los', Math.round((Date.now() - started) / 1000));
  await booted();
  const after = await web('example.net');
  log('tras reiniciar, sin abrir la app:', after, '·', asked.includes('example.net:80'));
  assert.match(after, /HTTP/);
  assert.ok(asked.includes('example.net:80'));
  await sealed('tras reiniciar, con bloqueo', true);
  await open();
  await waitFor('la IP', /salen con la IP/);
  await waitFor('el bloqueo activo', /Si Escudo se cierra/, 15);
  log('permiso de ubicación simulada:', await shell('appops get app.escudo android:mock_location'), '·', await shell('logcat -d -s Escudo | grep Ubicaci | tail -1'));
  await shot('bloqueo');
  // Android 14 olvida la app elegida al reiniciar. No se puede evitar: Escudo tiene que avisar.
  const kept = /allow/.test(await shell('appops get app.escudo android:mock_location'));
  const alert = /Tu GPS real está visible/.test(await shell('dumpsys notification --noredact'));
  log('tras reiniciar, ubicación simulada conservada:', kept, '· aviso:', alert);
  if (kept) await waitFor('la ubicación tras reiniciar', /Las apps reciben la ubicación del proxy/, 15);
  assert.equal(alert, !kept, 'aviso de GPS real');

  // Cierre inesperado: Android la vuelve a encender sola.
  asked.length = 0;
  await shell('kill -9 $(pidof app.escudo)');
  const crashed = await attempt(true);
  log('durante un cierre inesperado:', crashed.direct.length, 'directos,', crashed.dns.length, 'DNS');
  assert.deepEqual(crashed.direct, []);
  let back = '';
  for (let i = 0; i < 20 && !/HTTP/.test(back); i += 1) back = await web('example.com');
  log('se recupera sola:', back);
  assert.ok(/HTTP/.test(back) && asked.includes('example.com:80'));
  await sealed('tras recuperarse', true);

  // Desactivada del todo. Android no abre conexiones, pero sí deja salir los nombres consultados
  // por DNS: es un fallo suyo que ninguna app puede tapar estando cerrada (ver README).
  await shell('am force-stop app.escudo; pm disable-user --user 0 app.escudo');
  await sleep(2000);
  assert.doesNotMatch(await web('example.com'), /HTTP/);
  const off = await attempt(true);
  log('con Escudo desactivado:', off.direct.length, 'directos,', off.dns.length, 'DNS');
  assert.deepEqual(off.direct, []);
  log('ESCUDO E2E correcto');
} catch (error) {
  failed = true;
  console.error(error);
  await shot('fallo').catch(() => {});
  console.error(await shell('logcat -d | grep -E " (Escudo|Vpn|VpnManagerService) *:|FATAL|E AndroidRuntime" | tail -40'));
} finally {
  await proxy.close(true).catch(() => {});
  spawn('sudo', ['-n', 'pkill', 'tcpdump']);
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
}
