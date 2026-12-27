/** Entiende servidor:puerto:usuario:contraseña y esquema://usuario:contraseña@servidor:puerto. */
export function parsePaste(text) {
  text = text.trim();
  let match = text.match(/^(?:(https?|socks5)h?:\/\/)?([^:@\s]+):(.+)@([^:@\s]+):(\d+)\/?$/i);
  if (match) {
    const [, scheme, username, password, host, port] = match;
    return { ...(scheme && { scheme: scheme.toLowerCase() }), host, port, username: decode(username), password: decode(password) };
  }
  match = text.match(/^(?:(https?|socks5)h?:\/\/)?([^:@\s]+):(\d+):([^:\s]+):(\S+)$/i);
  if (!match) return null;
  const [, scheme, host, port, username, password] = match;
  return { ...(scheme && { scheme: scheme.toLowerCase() }), host, port, username, password };
}

function decode(text) {
  try { return decodeURIComponent(text); } catch { return text; }
}

/** Convierte lo escrito en la barra en una dirección, o en una búsqueda. */
export function toUrl(text) {
  text = text.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (/^[^\s/]+\.[^\s/.]{2,}(\/\S*)?$/.test(text)) return `https://${text}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;
}
