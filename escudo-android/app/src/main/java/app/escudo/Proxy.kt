package app.escudo

import java.io.DataInputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.Socket
import java.net.URLDecoder
import java.util.Base64
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/** El proxy no sirve (caído, clave incorrecta…). Distinto de que un sitio concreto no responda. */
class ProxyException(message: String) : IOException(message)

class TargetException(message: String) : IOException(message)

data class ProxyConfig(val scheme: String, val host: String, val port: Int, val username: String, val password: String) {
    companion object {
        val SCHEMES = listOf("http", "https", "socks5")

        fun of(scheme: String, host: String, port: String, username: String, password: String): ProxyConfig {
            require(scheme in SCHEMES) { "Tipo de proxy no válido." }
            require(Regex("[A-Za-z0-9._-]+").matches(host.trim())) { "El servidor del proxy no es válido." }
            val number = port.trim().toIntOrNull()
            require(number != null && number in 1..65535) { "El puerto debe ser un número entre 1 y 65535." }
            require(username.isNotEmpty() && password.isNotEmpty()) { "Escribe el usuario y la contraseña del proxy." }
            require(username.toByteArray().size <= 255 && password.toByteArray().size <= 255) { "El usuario o la contraseña son demasiado largos." }
            return ProxyConfig(scheme, host.trim(), number, username, password)
        }

        /** Entiende lo que suelen dar los proveedores; null si no es una línea completa. */
        fun paste(text: String, defaultScheme: String): ProxyConfig? {
            val match = Regex("^(?:(\\w+)://)?(.+)$").find(text.trim()) ?: return null
            val scheme = match.groupValues[1].lowercase().replace("socks5h", "socks5").ifEmpty { defaultScheme }
            val rest = match.groupValues[2].trimEnd('/')
            val hasScheme = match.groupValues[1].isNotEmpty()
            val decode = { s: String -> if (hasScheme) URLDecoder.decode(s.replace("+", "%2B"), "UTF-8") else s }
            return runCatching {
                if ('@' in rest) {
                    val (host, port) = rest.substringAfterLast('@').split(':')
                    val login = rest.substringBeforeLast('@')
                    of(scheme, host, port, decode(login.substringBefore(':')), decode(login.substringAfter(':', "")))
                } else {
                    val parts = rest.split(':', limit = 4)
                    of(scheme, parts[0], parts[1], parts[2], parts[3])
                }
            }.getOrNull()
        }
    }
}

/** Abre conexiones a través del proxy. [connect] da un socket que ya sale fuera de la VPN. */
class Dialer(
    private val config: ProxyConfig,
    private val tls: SSLSocketFactory = SSLSocketFactory.getDefault() as SSLSocketFactory,
    private val connect: (host: String, port: Int) -> Socket,
) {
    fun open(host: String, port: Int): Socket {
        var socket = try {
            connect(config.host, config.port)
        } catch (e: IOException) {
            throw ProxyException("No se puede conectar con el proxy.")
        }
        try {
            socket.soTimeout = 30_000
            socket.tcpNoDelay = true
            if (config.scheme == "https") socket = secure(socket)
            if (config.scheme == "socks5") socks(socket, host, port) else tunnel(socket, host, port)
            socket.soTimeout = 0
            return socket
        } catch (e: IOException) {
            socket.close()
            throw if (e is ProxyException || e is TargetException) e else ProxyException("El proxy no respondió bien.")
        }
    }

    private fun secure(plain: Socket): Socket {
        val socket = tls.createSocket(plain, config.host, config.port, true) as SSLSocket
        socket.sslParameters = socket.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
        try {
            socket.startHandshake()
        } catch (e: IOException) {
            throw ProxyException("El certificado del proxy HTTPS no es válido.")
        }
        return socket
    }

    private fun tunnel(socket: Socket, host: String, port: Int) {
        val target = if (':' in host) "[$host]:$port" else "$host:$port"
        val login = Base64.getEncoder().encodeToString("${config.username}:${config.password}".toByteArray())
        socket.getOutputStream().write("CONNECT $target HTTP/1.1\r\nHost: $target\r\nProxy-Authorization: Basic $login\r\n\r\n".toByteArray())
        val head = readHead(socket.getInputStream())
        when (val status = Regex("^HTTP/1\\.\\d (\\d{3})").find(head)?.groupValues?.get(1)?.toInt()) {
            in 200..299 -> Unit
            407 -> throw ProxyException("El proxy rechazó el usuario o la contraseña.")
            null -> throw ProxyException("Eso no responde como un proxy HTTP. Revisa el tipo.")
            else -> throw TargetException("El proxy respondió $status.")
        }
    }

    // Byte a byte: lo que venga después de la cabecera ya pertenece al destino.
    private fun readHead(input: InputStream): String {
        val head = StringBuilder()
        while (!head.endsWith("\r\n\r\n")) {
            val byte = input.read()
            if (byte < 0 || head.length > 16_384) throw ProxyException("El proxy cortó la conexión. Revisa el tipo.")
            head.append(byte.toChar())
        }
        return head.toString()
    }

    private fun socks(socket: Socket, host: String, port: Int) {
        val input = DataInputStream(socket.getInputStream())
        val output = socket.getOutputStream()
        output.write(byteArrayOf(5, 1, 2))
        if (input.read() != 5) throw ProxyException("Eso no responde como un proxy SOCKS5. Revisa el tipo.")
        if (input.read() != 2) throw ProxyException("El proxy no acepta usuario y contraseña.")
        val user = config.username.toByteArray()
        val pass = config.password.toByteArray()
        output.write(byteArrayOf(1, user.size.toByte()) + user + pass.size.toByte() + pass)
        input.readByte()
        if (input.readByte().toInt() != 0) throw ProxyException("El proxy rechazó el usuario o la contraseña.")
        output.write(byteArrayOf(5, 1, 0) + address(host) + byteArrayOf((port shr 8).toByte(), port.toByte()))
        input.readByte()
        val status = input.readUnsignedByte()
        input.readByte()
        readTarget(input)
        if (status != 0) throw TargetException("El proxy respondió $status.")
    }
}

/** Dirección SOCKS5. Los dominios se mandan como texto: los resuelve el proxy, no este móvil. */
internal fun address(host: String): ByteArray {
    val literal = ':' in host || Regex("\\d+(\\.\\d+){3}").matches(host)
    if (literal) {
        val bytes = InetAddress.getByName(host).address
        return byteArrayOf(if (bytes.size == 4) 1 else 4) + bytes
    }
    val name = host.toByteArray()
    if (name.size > 255) throw TargetException("Dominio demasiado largo.")
    return byteArrayOf(3, name.size.toByte()) + name
}

internal fun readTarget(input: DataInputStream): Pair<String, Int> {
    val host = when (input.readUnsignedByte()) {
        1 -> InetAddress.getByAddress(ByteArray(4).also(input::readFully)).hostAddress!!
        4 -> InetAddress.getByAddress(ByteArray(16).also(input::readFully)).hostAddress!!
        3 -> String(ByteArray(input.readUnsignedByte()).also(input::readFully))
        else -> throw IOException("Dirección no válida.")
    }
    return host to input.readUnsignedShort()
}
