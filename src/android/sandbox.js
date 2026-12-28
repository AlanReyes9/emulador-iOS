import { execFile } from 'node:child_process';

// Regla de red de macOS para el emulador: solo puede hablar con este mismo equipo,
// donde están el puente del proxy y el DNS. La aplica el sistema, así que todo lo demás
// (UDP, WebRTC, QUIC, IPv6, estadísticas del propio emulador) no tiene por dónde salir.
export const PROFILE = `(version 1)
(allow default)
(deny network-outbound)
(allow network-outbound (remote unix-socket))
(allow network-outbound (remote ip "localhost:*"))
(deny network-outbound (literal "/private/var/run/mDNSResponder"))
(deny network-outbound (literal "/var/run/mDNSResponder"))
(deny mach-lookup (global-name "com.apple.dnssd.service"))`;

export const confined = (command, args) => ['/usr/bin/sandbox-exec', ['-p', PROFILE, command, ...args]];

/** Intenta salir desde dentro del encierro. Solo es seguro si macOS lo impide. */
export const isConfined = () => new Promise((done) => {
  const [command, args] = confined('/usr/bin/nc', ['-v', '-z', '-w', '3', '1.1.1.1', '443']);
  execFile(command, args, { timeout: 8000 }, (_error, _out, stderr) => done(/not permitted/i.test(stderr)));
});
