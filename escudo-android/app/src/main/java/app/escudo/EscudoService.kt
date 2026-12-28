package app.escudo

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.VpnService
import android.os.Build
import android.os.ParcelFileDescriptor
import android.util.Log
import hev.htproxy.TProxyService
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import kotlin.concurrent.thread

/** Lo que la pantalla enseña. Lo escribe solo el servicio. */
object State {
    @Volatile var running = false
    @Volatile var geo: Geo? = null
    @Volatile var error: String? = null
    @Volatile var located = false
    @Volatile var lockdown = false
}

/**
 * VPN local que captura toda la red del móvil y la manda por el proxy. Si el proxy falla, el túnel
 * sigue en pie y el móvil se queda sin red: nunca se conecta directo mientras esté encendido.
 */
class EscudoService : VpnService() {
    private class Session(val bridge: Bridge, val tunnel: ParcelFileDescriptor)

    private val connectivity by lazy { getSystemService(ConnectivityManager::class.java) }
    private var session: Session? = null
    private var worker: Thread? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            shutdown()
            stopSelf()
            return START_NOT_STICKY
        }
        // Sin acción propia es Android quien enciende la VPN permanente, por ejemplo al arrancar.
        // Si ya está encendida no se toca: rehacer el túnel dejaría un hueco.
        if (session != null) return START_STICKY
        showNotification("Conectando…")
        val config = Settings(this).load()
        try {
            start(requireNotNull(config) { "Configura primero el proxy." })
        } catch (e: Exception) {
            shutdown()
            State.error = e.message ?: "No se pudo crear la VPN."
            stopSelf()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    private fun start(config: ProxyConfig) {
        var proxyError: String? = null
        val bridge = Bridge(Dialer(config, connect = ::connectOutside)) { proxyError = it?.message }
        val tunnel = try {
            Builder()
                .setSession("Escudo")
                .setMtu(MTU)
                .addAddress("198.18.0.1", 32).addRoute("0.0.0.0", 0)
                // IPv6 también entra: si no, saldría directo por la red real.
                .addAddress("fc00::1", 128).addRoute("::", 0)
                .addDnsServer(DNS)
                .setMetered(false)
                .setConfigureIntent(openApp())
                .establish() ?: throw IllegalStateException("Android no ha dado permiso para la VPN.")
        } catch (e: Exception) {
            bridge.close()
            throw e
        }
        session = Session(bridge, tunnel)
        val file = File(filesDir, "tunel.yml").apply { writeText(engineConfig(bridge)) }
        check(TProxyService.TProxyStartService(file.path, tunnel.fd)) { "El motor del túnel no arrancó." }
        State.running = true
        worker = thread(name = "ubicación") { watch { proxyError } }
    }

    /** El motor responde al DNS con direcciones internas y pide al proxy el dominio original. */
    private fun engineConfig(bridge: Bridge) = """
        tunnel:
          mtu: $MTU
          ipv4: 198.18.0.1
          ipv6: 'fc00::1'
        socks5:
          address: 127.0.0.1
          port: ${bridge.port}
          username: '${bridge.username}'
          password: '${bridge.password}'
          udp: 'tcp'
        mapdns:
          address: $DNS
          port: 53
          network: 100.64.0.0
          netmask: 255.192.0.0
          cache-size: 10000
        misc:
          log-level: error
          connect-timeout: 30000
    """.trimIndent() + "\n"

    /** Mantiene al día la IP, la ubicación simulada y el estado del bloqueo. */
    private fun watch(proxyError: () -> String?) {
        val location = MockLocation(getSystemService(LocationManager::class.java))
        var nextCheck = 0L
        try {
            while (!Thread.currentThread().isInterrupted) {
                val now = android.os.SystemClock.elapsedRealtime()
                State.lockdown = isLockdownEnabled
                if (now >= nextCheck) {
                    try {
                        val geo = Geo.lookup(vpnNetwork() ?: throw IOException("Esperando a la VPN…"))
                        if (geo != State.geo) showNotification("${geo.place} · ${geo.ip}")
                        State.geo = geo
                        State.error = null
                        nextCheck = now + 5 * 60_000
                    } catch (e: Exception) {
                        if (Thread.currentThread().isInterrupted) break
                        State.error = proxyError() ?: "Sin respuesta a través del proxy."
                        showNotification("Red bloqueada: ${State.error}")
                        nextCheck = now + 4_000
                    }
                }
                State.geo?.let { watchLocation(location.push(it)) }
                Thread.sleep(1000)
            }
        } catch (_: InterruptedException) {
        } finally {
            location.stop()
        }
    }

    /** Android 14 olvida la app de ubicación simulada al reiniciar: hay que avisar, no fallar callando. */
    private fun watchLocation(applied: Boolean) {
        val manager = getSystemService(NotificationManager::class.java)
        val settings = Settings(this)
        if (applied && !State.located) {
            settings.usesLocation = true
            manager.cancel(GPS_ALERT)
        }
        if (!applied && settings.usesLocation && manager.activeNotifications.none { it.id == GPS_ALERT }) {
            manager.createNotificationChannel(NotificationChannel(ALERTS, "Avisos de protección", NotificationManager.IMPORTANCE_HIGH))
            manager.notify(GPS_ALERT, notification(ALERTS, "Tu GPS real está visible", "Vuelve a elegir Escudo como app de ubicación simulada."))
        }
        State.located = applied
    }

    @Suppress("DEPRECATION")
    private fun vpnNetwork(): Network? = connectivity.allNetworks.firstOrNull {
        val capabilities = connectivity.getNetworkCapabilities(it) ?: return@firstOrNull false
        capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
            connectivity.getLinkProperties(it)?.dnsServers?.any { dns -> dns.hostAddress == DNS } == true
    }

    /** Red real del móvil (wifi o datos), para llegar al proxy. */
    @Suppress("DEPRECATION")
    private fun realNetwork(): Network? = connectivity.allNetworks
        .mapNotNull { network -> connectivity.getNetworkCapabilities(network)?.let { network to it } }
        .filter { (_, c) -> c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) && c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) }
        .maxByOrNull { (_, c) ->
            (if (c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) 2 else 0) +
                (if (c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) 1 else 0)
        }?.first

    /** Única salida fuera de la VPN de toda la app, y solo hacia el servidor del proxy. */
    private fun connectOutside(host: String, port: Int): Socket {
        val network = realNetwork() ?: throw IOException("Sin red.")
        val addresses: Array<InetAddress> = network.getAllByName(host)
        var last = IOException("Sin direcciones.")
        for (address in addresses.sortedBy { it.address.size }) {
            val socket = Socket()
            try {
                socket.bind(InetSocketAddress(0)) // crea el descriptor que protect() necesita
                if (!protect(socket)) throw IOException("Android no permitió salir de la VPN.")
                network.bindSocket(socket)
                socket.connect(InetSocketAddress(address, port), 15_000)
                return socket
            } catch (e: IOException) {
                Log.w("Escudo", "Conexión con el proxy: ${e.message}")
                socket.close()
                last = e
            }
        }
        throw last
    }

    private fun shutdown() {
        worker?.interrupt()
        worker = null
        session?.let {
            it.bridge.close()
            TProxyService.TProxyStopService()
            it.tunnel.close()
        }
        session = null
        getSystemService(NotificationManager::class.java).cancel(GPS_ALERT)
        State.running = false
        State.geo = null
        State.located = false
        State.error = null
    }

    override fun onRevoke() {
        shutdown()
        State.error = "Otra VPN tomó el control o se quitó el permiso."
        stopSelf()
    }

    override fun onDestroy() {
        val error = State.error
        shutdown()
        State.error = error
        super.onDestroy()
    }

    private fun openApp() = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)

    private fun showNotification(text: String) {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Estado de la conexión", NotificationManager.IMPORTANCE_LOW))
        val notification = notification(CHANNEL, "Escudo", text)
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED)
        else startForeground(1, notification)
    }

    private fun notification(channel: String, title: String, text: String) = Notification.Builder(this, channel)
        .setSmallIcon(R.drawable.aviso)
        .setContentTitle(title)
        .setContentText(text)
        .setContentIntent(openApp())
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .build()

    companion object {
        private const val ALERTS = "avisos"
        private const val GPS_ALERT = 2
        private const val CHANNEL = "estado"
        private const val STOP = "app.escudo.PARAR"
        private const val DNS = "198.18.0.2"
        private const val MTU = 8500

        fun start(context: Context) = context.startForegroundService(Intent(context, EscudoService::class.java))
        fun stop(context: Context) = context.startService(Intent(context, EscudoService::class.java).setAction(STOP))
    }
}
