package app.escudo

import android.location.Criteria
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.SystemClock
import android.util.Log

/** Da a todo el móvil la ubicación del proxy. Requiere elegir Escudo en las opciones de desarrollador. */
class MockLocation(private val manager: LocationManager) {
    private val providers = buildList {
        add(LocationManager.GPS_PROVIDER)
        add(LocationManager.NETWORK_PROVIDER)
        if (Build.VERSION.SDK_INT >= 31) add(LocationManager.FUSED_PROVIDER)
    }
    private var active = false

    /** Devuelve si la ubicación simulada quedó aplicada. */
    fun push(geo: Geo): Boolean {
        try {
            if (!active) {
                providers.forEach(::replace)
                active = true
            }
            providers.forEach { provider ->
                manager.setTestProviderLocation(provider, Location(provider).apply {
                    latitude = geo.latitude
                    longitude = geo.longitude
                    altitude = 0.0
                    accuracy = 20f
                    time = System.currentTimeMillis()
                    elapsedRealtimeNanos = SystemClock.elapsedRealtimeNanos()
                })
            }
            return true
        } catch (e: SecurityException) {
            active = false // Escudo no es (o dejó de ser) la app de ubicación simulada
            Log.w("Escudo", "Ubicación: ${e.message}")
        } catch (e: IllegalArgumentException) {
            active = false
            Log.w("Escudo", "Ubicación: ${e.message}")
        }
        return false
    }

    @Suppress("DEPRECATION")
    private fun replace(provider: String) {
        runCatching { manager.removeTestProvider(provider) }
        manager.addTestProvider(provider, false, false, false, false, true, true, true, Criteria.POWER_LOW, Criteria.ACCURACY_FINE)
        manager.setTestProviderEnabled(provider, true)
    }

    fun stop() {
        if (active) providers.forEach { runCatching { manager.removeTestProvider(it) } }
        active = false
    }
}
