package app.escudo

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.DataInputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

class BridgeTest {
    private val local = InetAddress.getByName("127.0.0.1")
    private val asked = CopyOnWriteArrayList<String>()
    private val results = CopyOnWriteArrayList<String?>()
    private val closing = mutableListOf<AutoCloseable>()

    @After fun close() = closing.forEach { it.close() }

    /** Proxy falso: anota el destino pedido y luego devuelve lo que recibe. */
    private fun upstream(scheme: String): Int {
        val server = ServerSocket(0, 50, local).also(closing::add)
        thread(isDaemon = true) {
            while (true) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                thread(isDaemon = true) { runCatching { socket.use { if (scheme == "http") http(it) else socks(it) } } }
            }
        }
        return server.localPort
    }

    private fun http(socket: Socket) {
        val head = StringBuilder()
        while (!head.endsWith("\r\n\r\n")) head.append(socket.getInputStream().read().toChar())
        val good = Base64.getEncoder().encodeToString("ana:cla:ve".toByteArray())
        if ("Basic $good\r\n" !in head) return socket.getOutputStream().write("HTTP/1.1 407 No\r\n\r\n".toByteArray())
        val target = head.split(' ')[1]
        asked += target
        if (target.startsWith("roto")) return socket.getOutputStream().write("HTTP/1.1 502 No\r\n\r\n".toByteArray())
        socket.getOutputStream().write("HTTP/1.1 200 OK\r\nX: y\r\n\r\n".toByteArray())
        socket.getInputStream().copyTo(socket.getOutputStream())
    }

    private fun socks(socket: Socket) {
        val input = DataInputStream(socket.getInputStream())
        val output = socket.getOutputStream()
        input.readByte(); input.skipBytes(input.readUnsignedByte())
        output.write(byteArrayOf(5, 2))
        input.readByte()
        val user = String(ByteArray(input.readUnsignedByte()).also(input::readFully))
        val pass = String(ByteArray(input.readUnsignedByte()).also(input::readFully))
        if (user != "ana" || pass != "cla:ve") return output.write(byteArrayOf(1, 1))
        output.write(byteArrayOf(1, 0))
        input.skipBytes(3)
        val (host, port) = readTarget(input)
        asked += "$host:$port"
        output.write(byteArrayOf(5, if (host.startsWith("roto")) 4 else 0, 0, 3, 1, 'x'.code.toByte(), 0, 1))
        if (!host.startsWith("roto")) input.copyTo(output)
    }

    private fun bridge(scheme: String, port: Int, password: String = "cla:ve"): Bridge {
        val config = ProxyConfig.of(scheme, "127.0.0.1", "$port", "ana", password)
        return Bridge(Dialer(config) { h, p -> Socket(h, p) }) { results += it?.message }.also(closing::add)
    }

    /** Cliente SOCKS5 como el motor del túnel. Devuelve el estado y el socket. */
    private fun ask(bridge: Bridge, host: String, command: Int = 1, pass: String = bridge.password): Pair<Int, Socket> {
        val socket = Socket(local, bridge.port).also(closing::add)
        socket.soTimeout = 5000
        val input = DataInputStream(socket.getInputStream())
        val output = socket.getOutputStream()
        output.write(byteArrayOf(5, 1, 2)); input.readShort()
        output.write(byteArrayOf(1, bridge.username.length.toByte()) + bridge.username.toByteArray() + pass.length.toByte() + pass.toByteArray())
        input.readByte()
        if (input.readByte().toInt() != 0) return -1 to socket
        output.write(byteArrayOf(5, command.toByte(), 0) + address(host) + byteArrayOf(1, 0xBB.toByte()))
        input.readByte()
        val status = input.readUnsignedByte()
        input.readByte(); readTarget(input)
        return status to socket
    }

    @Test fun `el dominio llega entero al proxy y los datos van y vuelven`() {
        for (scheme in listOf("http", "socks5")) {
            asked.clear()
            val bridge = bridge(scheme, upstream(scheme))
            val (status, socket) = ask(bridge, "sitio.test")
            assertEquals(0, status)
            val data = ByteArray(300_000) { it.toByte() }
            thread { socket.getOutputStream().write(data); socket.shutdownOutput() }
            assertEquals(data.toList(), socket.getInputStream().readBytes().toList())
            assertEquals(listOf("sitio.test:443"), asked)
            assertEquals(0, ask(bridge, "2001:db8::1").first)
            assertEquals(0, ask(bridge, "1.2.3.4").first)
            assertEquals("1.2.3.4:443", asked.last())
        }
    }

    @Test fun `el UDP no tiene salida`() {
        val bridge = bridge("socks5", upstream("socks5"))
        for (command in listOf(2, 3, 5)) assertEquals(7, ask(bridge, "9.9.9.9", command).first)
        assertEquals(emptyList<String>(), asked)
    }

    @Test fun `otra app sin la clave no puede usar el puente`() {
        assertEquals(-1, ask(bridge("http", upstream("http")), "sitio.test", pass = "x").first)
        assertEquals(emptyList<String>(), asked)
    }

    @Test fun `si el proxy falla, la conexión falla`() {
        for (scheme in listOf("http", "socks5")) {
            val port = upstream(scheme)
            assertEquals(1, ask(bridge(scheme, port, "mala"), "sitio.test").first)
            assertEquals("El proxy rechazó el usuario o la contraseña.", results.last())
            // Un sitio caído no significa que el proxy esté mal.
            val before = results.size
            assertEquals(4, ask(bridge(scheme, port), "roto.test").first)
            assertEquals(before, results.size)
        }
        val dead = ServerSocket(0, 1, local).use { it.localPort }
        assertEquals(1, ask(bridge("http", dead), "sitio.test").first)
        assertEquals("No se puede conectar con el proxy.", results.last())
    }

    @Test fun `entiende los formatos de los proveedores`() {
        val expected = ProxyConfig("http", "p.test", 8000, "ana", "cla:ve")
        for (text in listOf("p.test:8000:ana:cla:ve", "ana:cla:ve@p.test:8000", " http://ana:cla%3Ave@p.test:8000/ ")) {
            assertEquals(expected, ProxyConfig.paste(text, "http"))
        }
        assertEquals("a+b", ProxyConfig.paste("socks5h://u:a+b@p.test:1", "http")!!.password)
        assertNull(ProxyConfig.paste("p.test", "http"))
        assertNull(ProxyConfig.paste("p.test:80", "http"))
        assertThrows(IllegalArgumentException::class.java) { ProxyConfig.of("http", "p.test", "99999", "a", "b") }
        assertThrows(IllegalArgumentException::class.java) { ProxyConfig.of("http", "p.test", "80", "", "") }
    }
}
