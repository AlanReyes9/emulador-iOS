package app.escudo

import android.content.Context

/** Guarda el proxy en el almacén privado de la app, excluido de las copias de seguridad. */
class Settings(context: Context) {
    private val store = context.getSharedPreferences("proxy", Context.MODE_PRIVATE)

    fun load(): ProxyConfig? = runCatching {
        ProxyConfig.of(get("scheme"), get("host"), get("port"), get("username"), get("password"))
    }.getOrNull()

    fun save(config: ProxyConfig) = store.edit()
        .putString("scheme", config.scheme).putString("host", config.host).putString("port", "${config.port}")
        .putString("username", config.username).putString("password", config.password).apply()

    /** Si la ubicación simulada llegó a funcionar; sirve para avisar cuando deja de hacerlo. */
    var usesLocation: Boolean
        get() = store.getBoolean("location", false)
        set(value) = store.edit().putBoolean("location", value).apply()

    private fun get(key: String) = store.getString(key, "")!!
}
