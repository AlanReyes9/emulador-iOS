import dgram from 'node:dgram';
import https from 'node:https';
import { tunnelAgent } from '../proxy.js';

// Se usa la IP para no tener que resolver ningún nombre desde este equipo.
const DOH_URL = 'https://1.1.1.1/dns-query';
const AAAA = 28;

/** Tipo de la pregunta (A, AAAA…) o -1 si el paquete no es una consulta válida. */
export function questionType(packet) {
  let at = 12;
  while (at < packet.length && packet[at] !== 0) at += packet[at] + 1;
  return at + 5 <= packet.length ? packet.readUInt16BE(at + 1) : -1;
}

/** Respuesta sin registros a partir de la consulta. */
export function emptyAnswer(query, rcode = 0) {
  let end = 12;
  while (query[end] !== 0) end += query[end] + 1;
  const reply = Buffer.from(query.subarray(0, end + 5));
  reply[2] = 0x80 | (query[2] & 0x01);
  reply[3] = 0x80 | rcode;
  reply.writeUInt16BE(1, 4);
  reply.fill(0, 6, 12);
  return reply;
}

/**
 * Servidor DNS para el teléfono: cada consulta viaja cifrada (DoH) por el proxy.
 * El emulador solo admite el puerto 53, y macOS solo deja abrirlo sin permisos de
 * administrador en todas las interfaces; por eso se ignora lo que no venga de este equipo.
 */
export async function startDns(forwarder, { port = 53, url = DOH_URL, ca } = {}) {
  const agent = tunnelAgent(forwarder, { ca, keepAlive: true, maxSockets: 6 });
  const server = dgram.createSocket('udp4');
  const stats = { queries: 0 };

  const resolve = (query) => new Promise((done, fail) => {
    const req = https.request(url, {
      agent, method: 'POST', timeout: 8000,
      headers: { 'content-type': 'application/dns-message', accept: 'application/dns-message', 'content-length': query.length },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', fail);
      res.on('end', () => (res.statusCode === 200 ? done(Buffer.concat(chunks)) : fail(new Error(`DNS ${res.statusCode}`))));
    });
    req.on('timeout', () => req.destroy(new Error('DNS sin respuesta')));
    req.on('error', fail);
    req.end(query);
  });

  server.on('message', async (query, from) => {
    if (!from.address.startsWith('127.')) return;
    const type = questionType(query);
    if (type < 0) return;
    stats.queries += 1;
    // Sin IPv6: el teléfono solo sale por IPv4 a través del proxy.
    const reply = type === AAAA ? emptyAnswer(query) : await resolve(query).catch(() => emptyAnswer(query, 2));
    server.send(reply, from.port, from.address, () => {});
  });

  await new Promise((done, fail) => {
    server.once('error', (error) => fail(error.code === 'EADDRINUSE'
      ? new Error('Otro programa usa el puerto 53 (por ejemplo dnsmasq o «Compartir Internet»). Ciérralo y vuelve a intentarlo.')
      : error));
    server.bind(port, '0.0.0.0', done);
  });
  server.on('error', () => {});
  return { port: server.address().port, stats, close: () => { server.close(); agent.destroy(); } };
}
