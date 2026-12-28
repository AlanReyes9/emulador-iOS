import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { after, before, test } from 'node:test';
import { emptyAnswer, questionType, startDns } from '../src/android/dns.js';
import { findLicense, findPackage } from '../src/android/sdk.js';
import { startForwarder } from '../src/proxy.js';
import { startWorld } from './fixtures.js';

const query = (name, type) => Buffer.concat([
  Buffer.from([0x12, 0x34, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
  ...name.split('.').map((label) => Buffer.from([label.length, ...Buffer.from(label)])),
  Buffer.from([0, 0, type, 0, 1]),
]);

let world;
before(async () => { world = await startWorld(); });
after(() => world.close());

test('entiende las consultas DNS', () => {
  assert.equal(questionType(query('tiktok.com', 1)), 1);
  assert.equal(questionType(query('tiktok.com', 28)), 28);
  assert.equal(questionType(Buffer.from([1, 2, 3])), -1);
  const reply = emptyAnswer(query('a.com', 28));
  assert.equal(reply.readUInt16BE(0), 0x1234);
  assert.equal(reply[2] & 0x80, 0x80);
  assert.equal(reply.readUInt16BE(6), 0);
});

test('el DNS del teléfono viaja por el proxy y falla cerrado', async () => {
  const forwarder = await startForwarder(world.proxies.socks5);
  world.asked.length = 0;
  const dns = await startDns(forwarder, { port: 0, url: 'https://geo.test/dns-query', ca: world.ca });
  const client = dgram.createSocket('udp4');
  const ask = (packet) => new Promise((done) => { client.once('message', done); client.send(packet, dns.port, '127.0.0.1'); });
  // El servidor de prueba contesta JSON; basta con ver que la respuesta llega tal cual por el proxy.
  assert.equal(JSON.parse(await ask(query('tiktok.com', 1))).ip, '203.0.113.7');
  assert.deepEqual(world.asked, ['geo.test:443']);
  assert.equal((await ask(query('tiktok.com', 28))).readUInt16BE(6), 0, 'IPv6 vacío');
  await forwarder.close();
  assert.equal((await ask(query('otra.com', 1)))[3] & 0x0f, 2, 'sin proxy, error');
  client.close();
  dns.close();
});

test('elige del catálogo la versión estable para Mac Intel', () => {
  const xml = `<license id="lic" type="text">Texto &amp; condiciones</license>
    <remotePackage path="emulator"><uses-license ref="lic"/><channelRef ref="channel-2"/><archives><archive><complete><url>beta.zip</url></complete></archive></archives></remotePackage>
    <remotePackage path="emulator"><uses-license ref="lic"/><channelRef ref="channel-0"/><archives>
      <archive><complete><size>1</size><checksum type="sha1">a</checksum><url>arm.zip</url></complete><host-os>macosx</host-os><host-arch>aarch64</host-arch></archive>
      <archive><complete><size>2</size><checksum type="sha1">b</checksum><url>x64.zip</url></complete><host-os>macosx</host-os><host-arch>x64</host-arch></archive>
    </archives></remotePackage>`;
  assert.deepEqual(findPackage(xml, 'emulator'), { url: 'x64.zip', size: 2, sha1: 'b', license: 'lic' });
  assert.equal(findLicense(xml, 'lic'), 'Texto & condiciones');
  assert.throws(() => findPackage(xml, 'otro'));
});
