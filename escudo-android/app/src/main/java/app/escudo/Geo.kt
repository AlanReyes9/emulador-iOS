package app.escudo

import android.icu.util.ULocale
import android.net.Network
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.TimeZone

data class Geo(
    val ip: String,
    val latitude: Double,
    val longitude: Double,
    val timezone: String,
    val city: String,
    val country: String,
) {
    /** Idioma principal del país: MX → es, BR → pt. */
    val language: String get() = ULocale.addLikelySubtags(ULocale("und_$country")).language
    val place: String get() = listOf(city, ULocale("", country).displayCountry).filter { it.isNotEmpty() }.joinToString(", ")

    companion object {
        private val SERVICES = listOf("https://ipwho.is/", "https://ipapi.co/json/")

        /** Pregunta desde dentro de la VPN: es la IP que ven las demás apps. */
        fun lookup(vpn: Network): Geo {
            var last: Exception? = null
            for (url in SERVICES) {
                try {
                    return parse(JSONObject(get(vpn, url)))
                } catch (e: Exception) {
                    last = e
                }
            }
            throw last!!
        }

        private fun get(vpn: Network, url: String): String {
            val connection = vpn.openConnection(URL(url)) as HttpURLConnection
            connection.connectTimeout = 15_000
            connection.readTimeout = 15_000
            connection.setRequestProperty("User-Agent", "Mozilla/5.0")
            try {
                return connection.inputStream.bufferedReader().readText()
            } finally {
                connection.disconnect()
            }
        }

        private fun parse(data: JSONObject): Geo {
            val zone = data.optJSONObject("timezone")?.getString("id") ?: data.getString("timezone")
            require(zone in TimeZone.getAvailableIDs()) { "Zona horaria desconocida." }
            return Geo(
                data.getString("ip"), data.getDouble("latitude"), data.getDouble("longitude"),
                zone, data.optString("city"), data.getString("country_code"),
            )
        }
    }
}
