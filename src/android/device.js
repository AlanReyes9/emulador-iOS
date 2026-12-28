import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { lookupGeo, startForwarder } from '../proxy.js';
import { startDns } from './dns.js';
import { confined, isConfined } from './sandbox.js';
import { IMAGE } from './sdk.js';

const run = promisify(execFile);
const CHECK_EVERY_MS = 120_000;
const GPS_EVERY_MS = 20_000;
const NAME = 'telefono';
const IP_SERVICE = 'api.ipify.org';

const CONFIG = {
  'AvdId': NAME, 'avd.ini.displayname': 'Emulador Android', 'avd.ini.encoding': 'UTF-8',
  'PlayStore.enabled': 'true', 'abi.type': 'x86_64', 'tag.id': 'google_apis_playstore', 'image.sysdir.1': `${IMAGE}/`,
  'hw.cpu.arch': 'x86_64', 'hw.cpu.ncore': 4, 'hw.ramSize': 3072, 'disk.dataPartition.size': '8G',
  'hw.lcd.width': 1080, 'hw.lcd.height': 2340, 'hw.lcd.density': 440, 'hw.device.name': 'pixel_5', 'hw.device.manufacturer': 'Google',
  'hw.gpu.enabled': 'yes', 'hw.gpu.mode': 'auto', 'hw.keyboard': 'yes', 'hw.mainKeys': 'no', 'hw.gps': 'yes',
  // Ni cámara ni micrófono del Mac.
  'hw.camera.back': 'emulated', 'hw.camera.front': 'emulated', 'hw.audioInput': 'no', 'hw.audioOutput': 'yes',
  'hw.sdCard': 'no', 'fastboot.forceColdBoot': 'yes', 'showDeviceFrame': 'no',
};

const freePort = () => new Promise((done, fail) => {
  const server = net.createServer().once('error', fail);
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => done(port)); });
});

/** Busca una pareja de puertos libres para el emulador (consola y adb). */
async function emulatorPort() {
  const free = (port) => new Promise((done) => {
    const server = net.createServer().once('error', () => done(false));
    server.listen(port, '127.0.0.1', () => server.close(() => done(true)));
  });
  for (let port = 5580; port <= 5680; port += 2) if (await free(port) && await free(port + 1)) return port;
  throw new Error('No hay puertos libres para el emulador.');
}

/**
 * Un Android real encerrado detrás del proxy. Eventos: `step` (arranque),
 * `geo`, `health` y `closed`.
 */
export class Device extends EventEmitter {
  constructor({ sdk, home }) {
    super();
    this.sdk = sdk;
    this.home = home;
    this.log = '';
  }

  /** `extraArgs`, `geoOptions`, `confine` y `bootMinutes` existen para las pruebas. */
  async start(proxy, { extraArgs = [], geoOptions, confine = true, bootMinutes = 20 } = {}) {
    this.bootMinutes = bootMinutes;
    this.geoOptions = geoOptions;
    this.confine = confine;
    try {
      if (confine && !await isConfined()) throw new Error('macOS no está bloqueando las conexiones directas. Por seguridad, el teléfono no se enciende.');
      this.emit('step', 'Comprobando el proxy…');
      this.forwarder = await startForwarder(proxy);
      this.geo = await lookupGeo(this.forwarder, geoOptions);
      this.dns = await startDns(this.forwarder);
      await this.#writeAvd();
      this.port = await emulatorPort();
      this.env = {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? '/tmp', USER: process.env.USER ?? '',
        ANDROID_HOME: this.sdk, ANDROID_SDK_ROOT: this.sdk, ANDROID_EMULATOR_HOME: this.home, ANDROID_AVD_HOME: path.join(this.home, 'avd'),
        ANDROID_USER_HOME: this.home, ANDROID_ADB_SERVER_PORT: String(await freePort()), ADB_MDNS: '0', ADB_MDNS_OPENSCREEN: '0', ADB_MDNS_AUTO_CONNECT: '',
      };
      await this.adb('start-server');

      this.emit('step', 'Encendiendo Android… (la primera vez tarda varios minutos)');
      this.#launch(extraArgs);
      await this.#waitForBoot();
      if (this.closing) throw new Error('Cancelado.');
      this.emit('step', 'Aplicando la ubicación del proxy…');
      await this.#configure();
    } catch (error) {
      await this.close();
      throw error;
    }
    this.timers = [
      setInterval(() => this.checkProxy(), CHECK_EVERY_MS),
      setInterval(() => this.#fixGps().catch(() => {}), GPS_EVERY_MS),
    ];
    return this.geo;
  }

  async #writeAvd() {
    const dir = path.join(this.home, 'avd', `${NAME}.avd`);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(this.home, 'avd', `${NAME}.ini`), `avd.ini.encoding=UTF-8\npath=${dir}\npath.rel=avd/${NAME}.avd\ntarget=android-34\n`);
    await fs.writeFile(path.join(dir, 'config.ini'), Object.entries(CONFIG).map(([key, value]) => `${key}=${value}\n`).join(''));
  }

  #wrap(command, args) { return this.confine ? confined(command, args) : [command, args]; }

  #launch(extraArgs) {
    const { username, password, port } = this.forwarder;
    const [command, args] = this.#wrap(path.join(this.sdk, 'emulator', 'emulator'), [
      '-avd', NAME, '-port', String(this.port),
      '-http-proxy', `http://${username}:${password}@127.0.0.1:${port}`, '-dns-server', '127.0.0.1',
      '-timezone', this.geo.timezone,
      '-no-snapshot', '-no-boot-anim', '-no-metrics', ...extraArgs,
    ]);
    this.process = spawn(command, args, { env: this.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (data) => {
      const text = String(data).split('\n').filter((line) => !line.includes('screen_off_timeout')).join('\n');
      this.log = (this.log + text).slice(-20_000);
    };
    this.process.stdout.on('data', keep);
    this.process.stderr.on('data', keep);
    this.process.on('error', keep);
    this.process.on('exit', () => { this.exited = true; this.close(); });
  }

  async adb(...args) {
    const [command, all] = this.#wrap(path.join(this.sdk, 'platform-tools', 'adb'), args);
    const { stdout } = await run(command, all, { env: this.env, timeout: 180_000, maxBuffer: 2 ** 24 });
    return stdout.trim();
  }

  shell(command) { return this.adb('-s', `emulator-${this.port}`, 'shell', command); }

  async #waitForBoot() {
    const deadline = Date.now() + this.bootMinutes * 60_000;
    while (Date.now() < deadline) {
      if (this.exited) throw new Error(`El emulador se cerró al arrancar. ${this.#reason()}`);
      if (await this.shell('getprop sys.boot_completed').catch(() => '') === '1') return;
      await sleep(2000);
    }
    throw new Error('Android tardó demasiado en arrancar.');
  }

  #reason() {
    const lines = this.log.split('\n').filter((line) => /ERROR|FATAL|PANIC/.test(line));
    return (lines.at(-1) ?? '').replaceAll(this.forwarder.password, '***').slice(0, 300);
  }

  async #configure() {
    await this.#applyLocale();
    await this.shell([
      'settings put secure location_mode 3',
      // El DNS ya viaja cifrado por el proxy; así Android no intenta además su propio DNS privado.
      'settings put global private_dns_mode off',
      // Que la ubicación salga solo del GPS simulado y no de redes wifi o Bluetooth cercanas.
      'settings put global wifi_scan_always_enabled 0',
      'settings put global ble_scan_always_enabled 0',
    ].join('; '));
    await this.#applyTimezone();
    await this.#fixGps();
  }

  async #locale() {
    const config = await this.shell('am get-config');
    return config.match(/config: (?:mcc\d+-)?(?:mnc\d+-)?([a-z]{2,3})-r([A-Z]{2})/)?.slice(1).join('-');
  }

  /** Android con Play Store solo cambia de idioma desde fuera reiniciándose. */
  async #applyLocale() {
    if (await this.#locale() === this.geo.locale) return;
    this.emit('step', 'Cambiando el idioma del teléfono…');
    await this.shell(`settings put system system_locales ${this.geo.locale}; sleep 3; sync`);
    await this.shell('reboot').catch(() => {});
    for (let i = 0; i < 60 && await this.shell('getprop sys.boot_completed').catch(() => '') === '1'; i += 1) await sleep(1000);
    await this.#waitForBoot();
  }

  #applyTimezone() {
    return this.shell(`settings put global auto_time_zone 0; cmd alarm set-timezone ${this.geo.timezone}`);
  }

  #fixGps() {
    return this.adb('-s', `emulator-${this.port}`, 'emu', 'geo', 'fix', String(this.geo.longitude), String(this.geo.latitude));
  }

  /** Comprueba el proxy y, si la IP de salida cambió, mueve el teléfono. */
  async checkProxy() {
    try {
      const geo = await lookupGeo(this.forwarder, this.geoOptions);
      if (this.closing) return;
      if (geo.ip !== this.geo.ip) {
        this.geo = geo;
        await this.#applyTimezone();
        await this.#fixGps();
        this.emit('geo', geo);
      }
      this.emit('health', { ok: true });
    } catch (error) {
      if (!this.closing) this.emit('health', { ok: false, message: error.message });
    }
  }

  /** Lee del propio Android lo que verían las apps. */
  async audit() {
    const { geo } = this;
    const before = this.forwarder.passed(IP_SERVICE);
    const [zone, locale, location, seenIp, sealed] = await Promise.all([
      this.shell('getprop persist.sys.timezone'),
      this.#locale(),
      this.shell('dumpsys location'),
      this.httpGet(IP_SERVICE).then((reply) => reply.split(/\s+/).at(-1)).catch(() => ''),
      isConfined(),
    ]);
    const last = location.match(/last location=Location\[gps\s+(-?[\d.]+),(-?[\d.]+)/);
    const near = last && Math.abs(last[1] - geo.latitude) < 0.01 && Math.abs(last[2] - geo.longitude) < 0.01;
    return [
      {
        name: 'Android sale por el proxy',
        ok: net.isIP(seenIp) > 0 && this.forwarder.passed(IP_SERVICE) > before,
        // Un proxy rotativo puede dar otra IP en cada conexión: no es una fuga.
        detail: !seenIp ? 'sin conexión' : seenIp === geo.ip ? seenIp : `${seenIp} (el proxy cambia de IP; la ubicación es de ${geo.ip})`,
      },
      { name: 'Conexiones fuera del proxy bloqueadas', ok: sealed, detail: 'UDP, WebRTC, QUIC e IPv6 sin salida' },
      { name: 'Ubicación GPS del proxy', ok: last ? near : null, detail: last ? `${last[1]}, ${last[2]}` : 'ninguna app la ha pedido todavía' },
      { name: 'Zona horaria del proxy', ok: zone === geo.timezone, detail: zone },
      { name: 'Idioma del proxy', ok: locale === geo.locale, detail: locale || 'sin definir' },
    ];
  }

  /** Petición hecha desde dentro de Android, que no trae curl. */
  httpGet(host) {
    return this.shell(`(printf 'GET / HTTP/1.1\\r\\nHost: ${host}\\r\\nConnection: close\\r\\n\\r\\n'; sleep 10) | timeout 60 nc -w 30 ${host} 80`);
  }

  installApk(file) { return this.adb('-s', `emulator-${this.port}`, 'install', '-r', file); }

  async close() {
    if (this.closing) return this.closing;
    this.closing = this.#shutDown();
    return this.closing;
  }

  async #shutDown() {
    for (const timer of this.timers ?? []) clearInterval(timer);
    if (this.process && !this.exited) {
      // Apagado ordenado, para no perder sesiones; si no responde, se fuerza.
      await this.shell('reboot -p').catch(() => {});
      for (let i = 0; i < 40 && !this.exited; i += 1) await sleep(500);
      if (!this.exited) this.process.kill('SIGKILL');
    }
    if (this.env) await this.adb('kill-server').catch(() => {});
    this.dns?.close();
    await this.forwarder?.close();
    this.emit('closed');
  }
}

/** Borra apps, cuentas y datos: el próximo arranque será un teléfono nuevo. */
export const wipe = (home) => fs.rm(path.join(home, 'avd'), { recursive: true, force: true });
