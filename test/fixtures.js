// Proxies de prueba con usuario y contraseña. Llevan cualquier dominio a servidores
// locales y apuntan qué se les pidió, para comprobar que el nombre llega sin resolver.
import dgram from 'node:dgram';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const USER = 'ana@empresa';
export const PASS = 'p:a/s s#1';

const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));

export async function startWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emu-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=geo.test',
    '-addext', 'subjectAltName=DNS:geo.test,DNS:ipwho.is', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const ca = fs.readFileSync(cert);

  const world = {
    ca,
    asked: [], // destinos pedidos a los proxies
    requests: [], // cabeceras que vio el sitio web
    direct: [], // conexiones que llegaron sin pasar por un proxy
    udp: [], // paquetes UDP (WebRTC/QUIC) recibidos
    pages: {},
    geo: { ip: '203.0.113.7', latitude: 19.4326, longitude: -99.1332, timezone: { id: 'America/Mexico_City' }, city: 'Ciudad de México', country_code: 'MX' },
  };
  const viaProxy = new Set();

  const web = http.createServer((req, res) => {
    if (!viaProxy.has(req.socket.remotePort)) world.direct.push(req.url);
    world.requests.push({ url: req.url, headers: req.headers });
    const { pathname } = new URL(req.url, 'http://x');
    res.setHeader('content-type', pathname.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8');
    res.end(world.pages[pathname] ?? '<title>vacía</title>');
  });
  const geo = https.createServer({ key: fs.readFileSync(key), cert: ca }, (_req, res) => res.end(JSON.stringify(world.geo)));
  world.webPort = await listen(web);
  const geoPort = await listen(geo);

  const open = (host, port) => {
    world.asked.push(`${host}:${port}`);
    const socket = net.connect(port == 443 ? geoPort : world.webPort, '127.0.0.1');
    socket.on('connect', () => viaProxy.add(socket.localPort));
    socket.on('error', () => {});
    return socket;
  };
  const pipe = (a, b) => { a.on('error', () => b.destroy()); b.on('error', () => a.destroy()); a.pipe(b).pipe(a); };

  const expected = `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`;
  const httpProxy = http.createServer((req, res) => {
    if (req.headers['proxy-authorization'] !== expected) return res.writeHead(407).end();
    const target = new URL(req.url);
    const { 'proxy-authorization': _drop, ...headers } = req.headers;
    const socket = open(target.hostname, target.port || 80);
    const forward = http.request({ createConnection: () => socket, method: req.method, path: target.pathname + target.search, headers }, (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    forward.on('error', () => res.destroy());
    req.pipe(forward);
  });
  httpProxy.on('connect', (req, socket) => {
    if (req.headers['proxy-authorization'] !== expected) return socket.end('HTTP/1.1 407 Auth\r\n\r\n');
    const [host, port] = req.url.split(':');
    const upstream = open(host, port);
    upstream.on('connect', () => { socket.write('HTTP/1.1 200 OK\r\n\r\n'); pipe(socket, upstream); });
  });

  const socksProxy = net.createServer((socket) => {
    let step = 0;
    socket.on('error', () => {});
    const onData = (data) => {
      if (step === 0) { step = 1; return socket.write(Buffer.from([5, 2])); }
      if (step === 1) {
        const user = data.subarray(2, 2 + data[1]).toString();
        const pass = data.subarray(3 + data[1]).toString();
        step = 2;
        if (user !== USER || pass !== PASS) return socket.end(Buffer.from([1, 1]));
        return socket.write(Buffer.from([1, 0]));
      }
      const named = data[3] === 3;
      const end = named ? 5 + data[4] : 8;
      const host = named ? data.subarray(5, end).toString() : [...data.subarray(4, 8)].join('.');
      const upstream = open(host, data.readUInt16BE(end));
      socket.off('data', onData);
      upstream.on('connect', () => { socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); pipe(socket, upstream); });
    };
    socket.on('data', onData);
  });

  const udp = dgram.createSocket('udp4');
  udp.on('message', (message) => world.udp.push(message));
  await new Promise((done) => udp.bind(0, '0.0.0.0', done));
  world.udpPort = udp.address().port;

  world.proxies = {
    http: { scheme: 'http', host: '127.0.0.1', port: await listen(httpProxy), username: USER, password: PASS },
    socks5: { scheme: 'socks5', host: '127.0.0.1', port: await listen(socksProxy), username: USER, password: PASS },
  };
  world.geoOptions = { services: ['https://geo.test/'], ca };
  world.stopProxies = () => { for (const s of [httpProxy, socksProxy]) { s.close(); s.closeAllConnections?.(); } };
  world.close = () => {
    world.stopProxies();
    for (const s of [web, geo]) { s.close(); s.closeAllConnections(); }
    udp.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return world;
}
