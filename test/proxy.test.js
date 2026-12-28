import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { localeFor, lookupGeo, normalizeGeo, parseProxy, startForwarder } from '../src/proxy.js';
import { parsePaste, toUrl } from '../ui/input.js';
import { startWorld } from './fixtures.js';

let world;
before(async () => { world = await startWorld(); });
after(() => world.close());

test('valida los datos del proxy', () => {
  const good = { scheme: 'socks5', host: ' proxy.ejemplo.com ', port: '1080', username: 'u', password: 'p' };
  assert.equal(parseProxy(good).host, 'proxy.ejemplo.com');
  assert.equal(parseProxy(good).port, 1080);
  for (const bad of [{ port: '0' }, { port: 'x' }, { host: 'a b' }, { host: '' }, { username: '' }, { password: '' }, { scheme: 'ftp' }]) {
    assert.throws(() => parseProxy({ ...good, ...bad }));
  }
});

test('deduce el idioma del país', () => {
  assert.equal(localeFor('MX'), 'es-MX');
  assert.equal(localeFor('BR'), 'pt-BR');
  assert.equal(localeFor('DE'), 'de-DE');
  assert.equal(localeFor(undefined), 'en-US');
});

test('acepta los formatos de ambos servicios y rechaza respuestas incompletas', () => {
  const base = { ip: '1.2.3.4', latitude: 1, longitude: 2, country_code: 'ES' };
  assert.equal(normalizeGeo({ ...base, timezone: { id: 'Europe/Madrid' } }).timezone, 'Europe/Madrid');
  assert.equal(normalizeGeo({ ...base, timezone: 'Europe/Madrid' }).timezone, 'Europe/Madrid');
  assert.throws(() => normalizeGeo({ success: false }));
  assert.throws(() => normalizeGeo({ ...base, timezone: 'No/Existe' }));
});

for (const kind of ['http', 'socks5']) {
  test(`${kind}: autentica, y el dominio llega al proxy sin resolver`, async () => {
    const forwarder = await startForwarder(world.proxies[kind]);
    world.asked.length = 0;
    const geo = await lookupGeo(forwarder, world.geoOptions);
    assert.equal(geo.ip, '203.0.113.7');
    assert.deepEqual(world.asked, ['geo.test:443']);
    assert.equal(forwarder.passed('geo.test'), 1);
    assert.equal(forwarder.passed('otro.test'), 0);
    await forwarder.close();
  });

  test(`${kind}: http plano tampoco resuelve DNS en local ni delata el proxy`, async () => {
    const forwarder = await startForwarder(world.proxies[kind]);
    world.asked.length = world.requests.length = 0;
    const auth = Buffer.from(`${forwarder.username}:${forwarder.password}`).toString('base64');
    const status = await new Promise((done, fail) => http.get({
      host: '127.0.0.1', port: forwarder.port, path: 'http://solo-en-el-proxy.test/',
      headers: { host: 'solo-en-el-proxy.test', 'proxy-authorization': `Basic ${auth}`, 'proxy-connection': 'keep-alive' },
    }, (res) => { res.resume(); done(res.statusCode); }).on('error', fail));
    assert.equal(status, 200);
    assert.deepEqual(world.asked, ['solo-en-el-proxy.test:80']);
    assert.doesNotMatch(Object.keys(world.requests[0].headers).join(' '), /proxy|via|forwarded/);
    await forwarder.close();
  });

  test(`${kind}: una contraseña incorrecta se explica`, async () => {
    const forwarder = await startForwarder({ ...world.proxies[kind], password: 'mala' });
    await assert.rejects(lookupGeo(forwarder, world.geoOptions), /usuario o la contraseña/);
    await forwarder.close();
  });
}

test('otros programas no pueden usar el puente local', async () => {
  const forwarder = await startForwarder(world.proxies.http);
  const status = await new Promise((done) => http.get(
    { host: '127.0.0.1', port: forwarder.port, path: 'http://sitio.test/' }, (res) => { res.resume(); done(res.statusCode); }));
  assert.equal(status, 407);
  await forwarder.close();
});

test('entiende los formatos habituales al pegar un proxy', () => {
  assert.deepEqual(parsePaste('p.com:8000:ana:cl:ave'), { host: 'p.com', port: '8000', username: 'ana', password: 'cl:ave' });
  assert.deepEqual(parsePaste('socks5://ana:cl%40ve@p.com:1080'), { scheme: 'socks5', host: 'p.com', port: '1080', username: 'ana', password: 'cl@ve' });
  assert.equal(parsePaste('p.com:8000'), null);
});

test('la barra distingue direcciones de búsquedas', () => {
  assert.equal(toUrl('ejemplo.com/a'), 'https://ejemplo.com/a');
  assert.equal(toUrl('http://x.com'), 'http://x.com');
  assert.equal(toUrl('tacos al pastor'), 'https://duckduckgo.com/?q=tacos%20al%20pastor');
  assert.equal(toUrl(' '), null);
});
