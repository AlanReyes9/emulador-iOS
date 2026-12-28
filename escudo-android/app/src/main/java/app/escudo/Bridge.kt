package app.escudo

import java.io.Closeable
import java.io.DataInputStream
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

/**
 * Servidor SOCKS5 local entre el túnel y el proxy real. Solo acepta conexiones TCP con dominio
 * o IP; el UDP se rechaza, así que WebRTC y QUIC no tienen por dónde salir. Lleva una clave
 * aleatoria para que otras apps del móvil no puedan usarlo ni descubrir el proxy.
 */
class Bridge(private val dialer: Dialer, private val onResult: (ProxyException?) -> Unit = {}) : Closeable {
    val username = "escudo"
    val password = ByteArray(24).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(it) }
    private val server = ServerSocket().apply { bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 256) }
    val port: Int = server.localPort
    private val open = ConcurrentHashMap.newKeySet<Socket>()

    init {
        run("puente") {
            while (!server.isClosed) {
                val client = try { server.accept() } catch (e: IOException) { break }
                open += client
                run("conexión") { client.use(::serve); open -= client }
            }
        }
    }

    private fun run(name: String, body: () -> Unit) = thread(name = name, isDaemon = true) {
        try { body() } catch (_: IOException) { } catch (_: OutOfMemoryError) { }
    }

    private fun serve(client: Socket) {
        client.tcpNoDelay = true
        client.soTimeout = 15_000
        val input = DataInputStream(client.getInputStream())
        val output = client.getOutputStream()
        if (input.readByte().toInt() != 5) return
        val methods = ByteArray(input.readUnsignedByte()).also(input::readFully)
        if (2 !in methods) { output.write(byteArrayOf(5, -1)); return }
        output.write(byteArrayOf(5, 2))
        input.readByte()
        val user = String(ByteArray(input.readUnsignedByte()).also(input::readFully))
        val pass = String(ByteArray(input.readUnsignedByte()).also(input::readFully))
        if (user != username || pass != password) { output.write(byteArrayOf(1, 1)); return }
        output.write(byteArrayOf(1, 0))

        input.readByte()
        val command = input.readUnsignedByte()
        input.readByte()
        val (host, port) = readTarget(input)
        val reply = { status: Int -> output.write(byteArrayOf(5, status.toByte(), 0, 1, 0, 0, 0, 0, 0, 0)) }
        if (command != 1) { reply(7); return }

        val remote = try {
            dialer.open(host, port).also { onResult(null) }
        } catch (e: ProxyException) {
            onResult(e); reply(1); return
        } catch (e: IOException) {
            reply(4); return
        }
        open += remote
        remote.use {
            reply(0)
            client.soTimeout = 0
            val upload = run("subida") { pump(client, remote) }
            pump(remote, client)
            upload.join()
        }
        open -= remote
    }

    private fun pump(from: Socket, to: Socket) {
        try {
            from.getInputStream().copyTo(to.getOutputStream(), 32 * 1024)
            to.shutdownOutput()
        } catch (_: IOException) {
            from.close(); to.close()
        } catch (_: UnsupportedOperationException) {
            to.close()
        }
    }

    override fun close() {
        server.close()
        open.forEach { runCatching { it.close() } }
    }
}
