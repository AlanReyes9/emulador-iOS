import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const BASE = 'https://dl.google.com/android/repository/';
const IMAGES = `${BASE}sys-img/google_apis_playstore/`;

// Android 14 con Play Store: la imagen más ligera de las recientes.
export const IMAGE = 'system-images/android-34/google_apis_playstore/x86_64';
const WANTED = [
  { id: 'platform-tools', dir: 'platform-tools', base: BASE, manifest: 'repository2-3.xml' },
  { id: 'emulator', dir: 'emulator', base: BASE, manifest: 'repository2-3.xml' },
  { id: 'system-images;android-34;google_apis_playstore;x86_64', dir: IMAGE, base: IMAGES, manifest: 'sys-img2-3.xml' },
];

const pick = (xml, tag) => xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`))?.[1].trim();
const decode = (text) => text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name]);

/** Busca un paquete estable en el catálogo de Google. */
export function findPackage(xml, id) {
  for (const [, attributes, body] of xml.matchAll(/<remotePackage\s([^>]*)>([\s\S]*?)<\/remotePackage>/g)) {
    if (!attributes.includes(`path="${id}"`) || !/<channelRef ref="channel-0"\s*\/>/.test(body)) continue;
    for (const [, archive] of body.matchAll(/<archive>([\s\S]*?)<\/archive>/g)) {
      const os = pick(archive, 'host-os');
      const arch = pick(archive, 'host-arch');
      if ((os && os !== 'macosx') || (arch && arch !== 'x64')) continue;
      const complete = pick(archive, 'complete');
      return {
        url: pick(complete, 'url'), size: Number(pick(complete, 'size')), sha1: pick(complete, 'checksum'),
        license: body.match(/<uses-license ref="([^"]+)"/)?.[1],
      };
    }
  }
  throw new Error(`Google ya no ofrece ${id} para Mac Intel.`);
}

export function findLicense(xml, id) {
  const text = xml.match(new RegExp(`<license id="${id}"[^>]*>([\\s\\S]*?)</license>`))?.[1];
  return text && decode(text).trim();
}

const marker = (root, item) => path.join(root, item.dir, '.completo');
export const isInstalled = (root) => WANTED.every((item) => fs.existsSync(marker(root, item)));

/** Qué falta por descargar, cuánto ocupa y las licencias que hay que aceptar. */
export async function planInstall(root) {
  const manifests = new Map();
  const missing = [];
  const licenses = new Map();
  for (const item of WANTED.filter((entry) => !fs.existsSync(marker(root, entry)))) {
    const url = item.base + item.manifest;
    if (!manifests.has(url)) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Google respondió ${res.status} al pedir el catálogo de Android.`);
      manifests.set(url, await res.text());
    }
    const found = findPackage(manifests.get(url), item.id);
    missing.push({ ...item, ...found, url: item.base + found.url });
    if (found.license && !licenses.has(found.license)) licenses.set(found.license, findLicense(manifests.get(url), found.license) ?? '');
  }
  return { missing, size: missing.reduce((sum, { size }) => sum + size, 0), license: [...licenses.values()].join('\n\n———\n\n') };
}

/** Descarga, comprueba y descomprime lo que falta. `onProgress` recibe bytes y fase. */
export async function install(root, plan, { onProgress = () => {}, signal } = {}) {
  await fs.promises.mkdir(path.join(root, 'platforms'), { recursive: true }); // el emulador exige que exista
  const { bavail, bsize } = await fs.promises.statfs(root);
  if (bavail * bsize < 12 * 2 ** 30) throw new Error('Hacen falta al menos 12 GB libres en el disco.');
  let done = 0;
  for (const item of plan.missing) {
    const zip = path.join(root, `${path.basename(item.dir)}.zip`);
    const temp = path.join(root, '.descomprimiendo');
    try {
      const res = await fetch(item.url, { signal });
      if (!res.ok) throw new Error(`Google respondió ${res.status} al descargar Android.`);
      const hash = crypto.createHash('sha1');
      await pipeline(Readable.fromWeb(res.body), new Transform({
        transform(chunk, _encoding, next) {
          hash.update(chunk);
          done += chunk.length;
          onProgress({ phase: 'download', done, total: plan.size });
          next(null, chunk);
        },
      }), fs.createWriteStream(zip), { signal });
      if (hash.digest('hex') !== item.sha1) throw new Error('La descarga llegó dañada. Vuelve a intentarlo.');

      onProgress({ phase: 'unpack', done, total: plan.size });
      await fs.promises.rm(temp, { recursive: true, force: true });
      await run('/usr/bin/ditto', ['-xk', zip, temp]);
      const [top] = (await fs.promises.readdir(temp, { withFileTypes: true })).filter((entry) => entry.isDirectory() && entry.name !== '__MACOSX');
      const target = path.join(root, item.dir);
      await fs.promises.rm(target, { recursive: true, force: true });
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.rename(path.join(temp, top.name), target);
      await fs.promises.writeFile(marker(root, item), item.sha1);
    } finally {
      await fs.promises.rm(zip, { force: true });
      await fs.promises.rm(temp, { recursive: true, force: true });
    }
  }
}
