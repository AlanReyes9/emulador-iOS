import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { Server } from 'proxy-chain';

const SCHEMES = ['http', 'https', 'socks5'];

/** Valida lo que escribe el usuario y devuelve una configuración normalizada. */
export function parseProxy({ scheme = 'http', host = '', port, username = '', password = '' }) {
  host = String(host).trim();
  const portNumber = Number(port);
  if (!SCHEMES.includes(scheme)) throw new Error('Tipo de proxy no válido.');
  if (!/^[a-z0-9._-]+$/i.test(host)) throw new Error('El servidor del proxy no es válido.');
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
    throw new Error('El puerto debe ser un número entre 1 y 65535.');
  }
  if (!username || !password) throw new Error('Escribe el usuario y la contraseña del proxy.');
  return { scheme, host, port: portNumber, username: String(username), password: String(password) };
}

export function proxyUrl({ scheme, host, port, username, password }) {
  // «socks5h»: el dominio lo resuelve el proxy. Con «socks5», proxy-chain haría la
  // consulta DNS desde este equipo en las páginas http:// y la vería el proveedor de internet.
  const protocol = scheme === 'socks5' ? 'socks5h' : scheme;
  return `${protocol}://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}`;
}

/**
 * Proxy local por el que pasa TODO el tráfico del teléfono. Chromium no sabe
 * autenticarse en SOCKS5, así que este puente pone las credenciales reales.
 * Nunca conecta directo: si el proxy remoto falla, la petición falla.
 * Tiene su propia clave aleatoria para que otros programas no puedan usarlo.
 */
export async function startForwarder(proxy) {
  const upstreamProxyUrl = proxyUrl(proxy);
  const username = 'phone';
  const password = crypto.randomBytes(24).toString('hex');
  const passed = new Map(); // peticiones por destino, para comprobar que algo pasó por aquí
  const server = new Server({
    host: '127.0.0.1',
    port: 0,
    prepareRequestFunction: (req) => {
      if (req.username !== username || req.password !== password) return { requestAuthentication: true };
      // Chromium añade Proxy-Connection en http:// y proxy-chain la dejaría llegar al sitio.
      const raw = req.request.rawHeaders;
      for (let i = raw.length - 2; i >= 0; i -= 2) {
        if (raw[i].toLowerCase() === 'proxy-connection') raw.splice(i, 2);
      }
      if (passed.size > 5000) passed.clear();
      passed.set(req.hostname, (passed.get(req.hostname) ?? 0) + 1);
      return { upstreamProxyUrl };
    },
  });
  server.on('requestFailed', () => {}); // el error ya llega al cliente como 5xx
  await server.listen();
  return {
    port: server.port,
    username,
    password,
    passed: (host) => passed.get(host) ?? 0,
    close: () => server.close(true),
  };
}

/** Abre una conexión TCP con el destino a través del puente. */
export function openTunnel(forwarder, host, port, { timeout = 15000 } = {}) {
  const auth = Buffer.from(`${forwarder.username}:${forwarder.password}`).toString('base64');
  return new Promise((resolve, reject) => {
    const connect = http.request({
      host: '127.0.0.1',
      port: forwarder.port,
      method: 'CONNECT',
      path: `${host}:${port}`,
      headers: { 'Proxy-Authorization': `Basic ${auth}` },
      agent: false,
    });
    const timer = setTimeout(() => connect.destroy(new Error('El proxy no respondió a tiempo.')), timeout);
    connect.on('error', (error) => { clearTimeout(timer); reject(error); });
    connect.on('connect', (res, socket) => {
      clearTimeout(timer);
      if (res.statusCode === 200) return resolve(socket);
      socket.destroy();
      reject(proxyError(res.statusCode));
    });
    connect.end();
  });
}

/** Agente https cuyas conexiones van siempre por el puente. */
export function tunnelAgent(forwarder, { ca, ...options } = {}) {
  const agent = new https.Agent(options);
  agent.createConnection = (target, done) => {
    openTunnel(forwarder, target.host, target.port).then((socket) => {
      const secure = tls.connect({ socket, servername: net.isIP(target.host) ? undefined : target.host, host: target.host, ca });
      socket.on('error', (error) => secure.destroy(error));
      done(null, secure);
    }).catch(done);
  };
  return agent;
}

/** GET https a través del puente. Devuelve el cuerpo como texto. */
export function getThrough(forwarder, url, { timeout = 15000, ca } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      agent: tunnelAgent(forwarder, { ca }),
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
    }, (reply) => {
      let body = '';
      reply.setEncoding('utf8');
      reply.on('data', (chunk) => { body += chunk; });
      reply.on('error', reject);
      reply.on('end', () => {
        clearTimeout(timer);
        if (reply.statusCode === 200) resolve(body);
        else reject(new Error(`${new URL(url).hostname} respondió ${reply.statusCode}.`));
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('El proxy no respondió a tiempo.')), timeout);
    req.on('error', (error) => { clearTimeout(timer); reject(error); });
  });
}

function proxyError(status) {
  // 597 es el código con el que el puente señala credenciales rechazadas.
  if (status === 597 || status === 407) return new Error('El proxy rechazó el usuario o la contraseña.');
  if (status === 593) return new Error('No se encontró el servidor del proxy.');
  if (status === 594) return new Error('El proxy rechazó la conexión. Revisa servidor y puerto.');
  return new Error(`No se pudo conectar a través del proxy (código ${status}).`);
}

export const GEO_SERVICES = [
  'https://ipwho.is/',
  'https://ipapi.co/json/',
];

/** Unifica las respuestas de los servicios de geolocalización. */
export function normalizeGeo(data) {
  const timezone = typeof data.timezone === 'object' ? data.timezone?.id : data.timezone;
  const latitude = Number(data.latitude ?? NaN);
  const longitude = Number(data.longitude ?? NaN);
  if (!data.ip || !Number.isFinite(latitude) || !Number.isFinite(longitude) || !timezone) {
    throw new Error('Respuesta de geolocalización incompleta.');
  }
  new Intl.DateTimeFormat('es', { timeZone: timezone }); // lanza si la zona no existe
  return {
    ip: data.ip,
    latitude,
    longitude,
    timezone,
    city: data.city || '',
    country: data.country_code || '',
    locale: localeFor(data.country_code),
  };
}

/** Idioma principal del país: MX → es-MX, BR → pt-BR. */
export function localeFor(country) {
  if (!/^[A-Z]{2}$/.test(country || '')) return 'en-US';
  return `${new Intl.Locale(`und-${country}`).maximize().language}-${country}`;
}

/** Ubicación de la IP de salida, preguntada siempre a través del proxy. */
export async function lookupGeo(forwarder, { services = GEO_SERVICES, ...options } = {}) {
  let lastError;
  for (const url of services) {
    try {
      return normalizeGeo(JSON.parse(await getThrough(forwarder, url, options)));
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof SyntaxError
    ? new Error('El servicio de ubicación devolvió una respuesta no válida.')
    : lastError;
}
