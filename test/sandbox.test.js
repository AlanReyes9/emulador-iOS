// El encierro de red solo existe en macOS: aquí se mide qué deja pasar de verdad.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import os from 'node:os';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { confined, isConfined } from '../src/android/sandbox.js';

const PROBE = `
const dgram = require('dgram'), net = require('net'), dns = require('dns');
const udp = (host, type = 'udp4') => new Promise((r) => { const s = dgram.createSocket(type); s.on('error', (e) => r(e.code)); s.send('x', 53, host, (e) => r(e ? e.code : 'sale')); });
const tcp = (host) => new Promise((r) => { const s = net.connect({ host, port: 443, timeout: 4000 }); s.on('connect', () => r('sale')); s.on('timeout', () => r('timeout')); s.on('error', (e) => r(e.code)); });
(async () => {
  const [lan, gateway] = process.argv.slice(1);
  console.log(JSON.stringify({
    local: await udp('127.0.0.1'), propia: await udp(lan), router: await udp(gateway), multicast: await udp('224.0.0.251'),
    udp: await udp('9.9.9.9'), udp6: await udp('2620:fe::fe', 'udp6'), tcp: await tcp('9.9.9.9'),
    dns: await new Promise((r) => dns.lookup('example.com', (e) => r(e ? e.code : 'resuelve'))),
  }));
  process.exit();
})();`;

test('solo se puede hablar con este equipo', { skip: process.platform !== 'darwin' }, async (t) => {
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal).address;
  const gateway = lan.replace(/\.\d+$/, '.1');
  const args = ['-e', PROBE, lan, gateway];
  const probe = async (command, all) => JSON.parse((await promisify(execFile)(command, all, { timeout: 30000 })).stdout);
  const free = await probe(process.execPath, args);
  const inside = await probe(...confined(process.execPath, args));
  t.diagnostic(`libre: ${JSON.stringify(free)}`);
  t.diagnostic(`encerrado: ${JSON.stringify(inside)}`);
  assert.equal(free.udp, 'sale', 'control: sin encierro sí sale');
  assert.equal(free.dns, 'resuelve');
  assert.equal(inside.local, 'sale', 'el puente local debe ser accesible');
  for (const way of ['router', 'multicast', 'udp', 'udp6', 'tcp', 'dns']) assert.doesNotMatch(inside[way], /sale|resuelve/, way);
  assert.equal(await isConfined(), true);
});
