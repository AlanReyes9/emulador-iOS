// Diagnóstico temporal: MODO = encierro | libre | sinproxy
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path'; import { setTimeout as sleep } from 'node:timers/promises';
import { Server } from 'proxy-chain';
import { CONFIG } from '../src/android/device.js';
import { confined } from '../src/android/sandbox.js';
import { install, isInstalled, planInstall } from '../src/android/sdk.js';
const mode = process.env.MODO; const sdk = process.env.SDK_DIR; const home = path.resolve('.tel');
const sh = (c) => { try { return execSync(c, { env, timeout: 15000 }).toString().trim(); } catch (e) { return `ERR ${e.stdout ?? ''}${e.stderr ?? ''}`.trim().slice(0, 300); } };
const env = { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, ANDROID_EMULATOR_HOME: home, ANDROID_AVD_HOME: `${home}/avd`, ANDROID_USER_HOME: home };
if (!isInstalled(sdk)) await install(sdk, await planInstall(sdk));
console.log(mode, sh('sysctl kern.hv_support hw.ncpu hw.memsize machdep.cpu.brand_string'), sh(`${sdk}/emulator/emulator -accel-check`), sh(`${sdk}/emulator/emulator -version | head -2`));
const dir = `${home}/avd/telefono.avd`; fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(`${home}/avd/telefono.ini`, `path=${dir}\ntarget=android-34\n`);
fs.writeFileSync(`${dir}/config.ini`, Object.entries(CONFIG).map(([k, v]) => `${k}=${v}\n`).join(''));
const up = new Server({ host: '127.0.0.1', port: 0, prepareRequestFunction: () => ({}) }); await up.listen();
const args = ['-avd', 'telefono', '-port', '5580', '-no-snapshot', '-no-boot-anim', '-no-metrics', '-no-window', '-no-audio', '-gpu', 'swiftshader', '-show-kernel', '-verbose',
  ...(mode === 'sinproxy' ? [] : ['-http-proxy', `http://127.0.0.1:${up.port}`])];
const [cmd, all] = mode === 'encierro' ? confined(`${sdk}/emulator/emulator`, args) : [`${sdk}/emulator/emulator`, args];
const out = fs.openSync('emu.log', 'w'); const t0 = Date.now();
const p = spawn(cmd, all, { env, stdio: ['ignore', out, out] }); let dead = false; p.on('exit', (c, s) => { dead = true; console.log('salió', c, s); });
const adb = `${sdk}/platform-tools/adb`;
for (let i = 0; i < 48 && !dead; i += 1) {
  await sleep(10000); const boot = sh(`${adb} -s emulator-5580 shell getprop sys.boot_completed`);
  if (i % 3 === 0 || boot === '1') console.log(Math.round((Date.now() - t0) / 1000), 's', JSON.stringify(boot), sh(`${adb} devices`).split('\n').slice(1).join(), sh('ps -Ao %cpu,rss,comm | sort -rn | head -3').replace(/\s+/g, ' ').slice(0, 200));
  if (boot === '1') { console.log('ARRANCÓ', mode, sh(`${adb} -s emulator-5580 shell getprop ro.product.cpu.abilist`)); break; }
}
const log = fs.readFileSync('emu.log', 'utf8').split('\n').filter((l) => !/screen_off_timeout/.test(l));
console.log('--- INICIO\n' + log.slice(0, 110).join('\n').slice(0, 14000)); console.log('--- FINAL\n' + log.slice(-60).join('\n').slice(-7000));
p.kill('SIGKILL'); sh('pkill -9 qemu'); process.exit(0);
