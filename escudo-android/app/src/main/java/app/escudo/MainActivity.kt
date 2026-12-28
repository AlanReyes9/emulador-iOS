package app.escudo

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS
import android.provider.Settings.ACTION_DATE_SETTINGS
import android.provider.Settings.ACTION_DEVICE_INFO_SETTINGS
import android.provider.Settings.ACTION_LOCALE_SETTINGS
import android.provider.Settings.ACTION_VPN_SETTINGS
import android.provider.Settings.ACTION_WIRELESS_SETTINGS
import android.telephony.TelephonyManager
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import java.util.TimeZone

class MainActivity : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var form: LinearLayout
    private lateinit var type: Spinner
    private lateinit var host: EditText
    private lateinit var port: EditText
    private lateinit var user: EditText
    private lateinit var pass: EditText
    private lateinit var title: TextView
    private lateinit var detail: TextView
    private lateinit var toggle: Button
    private lateinit var checks: LinearLayout
    private var shown: Any? = null

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        val page = column().apply { setPadding(dp(20), dp(20), dp(20), dp(32)) }
        setContentView(ScrollView(this).apply { fitsSystemWindows = true; addView(page) })

        val status = card(page)
        title = text("", 22f, bold = true).also(status::addView)
        detail = text("", 15f, R.color.suave).also(status::addView)

        form = card(page)
        type = Spinner(this).apply {
            adapter = ArrayAdapter(context, android.R.layout.simple_spinner_dropdown_item, listOf("HTTP", "HTTPS", "SOCKS5"))
            minimumHeight = dp(48)
        }
        form.addView(text("Tipo de proxy", 13f, R.color.suave))
        form.addView(type)
        val plain = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        host = field("Servidor, o pega aquí el proxy completo", plain or InputType.TYPE_TEXT_VARIATION_URI)
        port = field("Puerto", InputType.TYPE_CLASS_NUMBER)
        user = field("Usuario", plain or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD)
        pass = field("Contraseña", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        Settings(this).load()?.let(::fill)
        host.addTextChangedListener(object : TextWatcher {
            private var pasted = false
            // Al teclear no se completa nada: «servidor:8» ya parecería una línea terminada.
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) { pasted = count - before > 3 }
            override fun afterTextChanged(value: Editable) { if (pasted) ProxyConfig.paste("$value", scheme())?.let(::fill) }
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
        })

        toggle = Button(this).apply {
            isAllCaps = false
            textSize = 17f
            setTextColor(getColor(R.color.tarjeta))
            background = GradientDrawable().apply { setColor(getColor(R.color.accion)); cornerRadius = dp(12).toFloat() }
            minHeight = dp(54)
            setOnClickListener { if (State.running) EscudoService.stop(context) else connect() }
        }
        page.addView(toggle, space(16))
        page.addView(text("Para parecer estar en ese país", 18f, bold = true), space(28))
        checks = column().also(page::addView)
    }

    override fun onResume() {
        super.onResume()
        refresh()
    }

    override fun onPause() {
        handler.removeCallbacksAndMessages(null)
        super.onPause()
    }

    private fun connect() {
        ProxyConfig.paste("${host.text}", scheme())?.let(::fill)
        val config = try {
            ProxyConfig.of(scheme(), "${host.text}", "${port.text}", "${user.text}", "${pass.text}")
        } catch (e: IllegalArgumentException) {
            return toast(e.message!!)
        }
        Settings(this).save(config)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != 0) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)
        } else askVpn()
    }

    // Con o sin notificaciones, la VPN funciona igual.
    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) = askVpn()

    private fun askVpn() {
        val permission = VpnService.prepare(this)
        if (permission != null) @Suppress("DEPRECATION") startActivityForResult(permission, VPN) else EscudoService.start(this)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        if (code != VPN) return
        if (result == RESULT_OK) EscudoService.start(this)
        else toast("Sin el permiso de VPN no se puede proteger la conexión. Si tienes otra VPN permanente, desactívala.")
    }

    private fun refresh() {
        val geo = State.geo
        val error = State.error
        val rows = rows(geo)
        val now = listOf(State.running, geo, error, State.lockdown, rows.map { it.copy(open = null) })
        if (now != shown) {
            shown = now
            title.setTextColor(getColor(if (error != null) R.color.mal else R.color.texto))
            title.text = when {
                State.running && error != null -> "Red bloqueada"
                State.running && geo != null -> geo.place
                State.running -> "Conectando…"
                else -> "Desconectado"
            }
            detail.text = when {
                State.running && error != null -> "$error Se sigue intentando; mientras tanto, nada sale del móvil."
                error != null -> error
                State.running && geo != null -> "Las apps salen con la IP ${geo.ip}." +
                    if (State.lockdown) "" else " Falta activar el bloqueo: sin él, una app podría saltarse Escudo."
                State.running -> "Comprobando el proxy…"
                else -> "Tus apps usan tu conexión y tu ubicación reales."
            }
            toggle.text = if (State.running) "Desconectar" else "Conectar"
            form.visibility = if (State.running) View.GONE else View.VISIBLE
            checks.removeAllViews()
            rows.forEach(::addRow)
        }
        handler.postDelayed(::refresh, 500)
    }

    /** [ok] null: aún no se puede saber. */
    private data class Row(val ok: Boolean?, val name: String, val help: String, val button: String, val open: (() -> Unit)?)

    private fun rows(geo: Geo?): List<Row> {
        val phone = getSystemService(TelephonyManager::class.java)
        val countries = listOf(phone.simCountryIso, phone.networkCountryIso).map { it.uppercase() }.filter { it.isNotEmpty() }.distinct()
        val zone = TimeZone.getDefault()
        val language = resources.configuration.locales[0]
        val now = System.currentTimeMillis()
        val sameZone = geo?.let { TimeZone.getTimeZone(it.timezone).let { z -> z.id == zone.id || (z.rawOffset == zone.rawOffset && z.getOffset(now) == zone.getOffset(now)) } }
        return listOf(
            Row(
                State.lockdown.takeIf { State.running }, "Bloqueo sin VPN",
                if (State.running && State.lockdown) "Si Escudo se cierra, el móvil se queda sin red."
                else "Imprescindible. Toca la rueda junto a Escudo y activa «VPN siempre activada» y «Bloquear conexiones sin VPN».",
                "Abrir ajustes de VPN", { launch(ACTION_VPN_SETTINGS) },
            ),
            Row(
                if (geo == null) null else State.located, "Ubicación GPS",
                if (State.located) "Las apps reciben la ubicación del proxy. Aun así, no des permiso de ubicación a TikTok: no lo necesita."
                else "En Opciones de desarrollador, toca «Elegir app de ubicación simulada» y elige Escudo. Si no tienes ese menú, toca siete veces «Número de compilación» en Información del teléfono.",
                "Abrir ajustes", ::openDeveloper,
            ),
            Row(
                sameZone, "Hora",
                if (geo == null) "Se comprueba al conectar." else if (sameZone == true) "Coincide: ${zone.id}." else "Quita la zona automática y elige ${geo.timezone}.",
                "Abrir fecha y hora", { launch(ACTION_DATE_SETTINGS) },
            ),
            Row(
                geo?.let { it.language == language.language && it.country == language.country }, "Idioma y región",
                if (geo == null) "Se comprueba al conectar." else "El móvil dice ${language.displayName}; lo habitual allí es ${java.util.Locale(geo.language, geo.country).displayName}.",
                "Abrir idiomas", { launch(ACTION_LOCALE_SETTINGS) },
            ),
            Row(
                if (geo == null) null else countries.all { it == geo.country }, "Tarjeta SIM y antena",
                when {
                    countries.isEmpty() -> "Las apps no ven ningún país. Así está bien."
                    geo != null && countries.all { it == geo.country } -> "Coincide con el proxy."
                    else -> "Las apps pueden ver ${countries.joinToString(" y ")} sin pedir permiso. Quita la SIM o eSIM, activa el modo avión y usa solo wifi."
                },
                "Abrir ajustes de red", { launch(ACTION_WIRELESS_SETTINGS) },
            ),
        )
    }

    private fun addRow(row: Row) {
        val card = card(checks, 10)
        val (mark, color) = when (row.ok) {
            true -> "Listo" to R.color.accion
            false -> "Falta" to R.color.mal
            null -> "Pendiente" to R.color.aviso
        }
        card.addView(text(mark, 13f, color, bold = true))
        card.addView(text(row.name, 17f, bold = true))
        card.addView(text(row.help, 15f, R.color.suave))
        if (row.ok != true) card.addView(Button(this, null, android.R.attr.borderlessButtonStyle).apply {
            text = row.button
            isAllCaps = false
            textSize = 15f
            setTextColor(getColor(R.color.accion))
            minHeight = dp(48)
            setPadding(0, 0, 0, 0)
            gravity = android.view.Gravity.START or android.view.Gravity.CENTER_VERTICAL
            setOnClickListener { row.open?.invoke() }
        })
    }

    private fun openDeveloper() {
        val enabled = android.provider.Settings.Global.getInt(contentResolver, android.provider.Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) == 1
        launch(if (enabled) ACTION_APPLICATION_DEVELOPMENT_SETTINGS else ACTION_DEVICE_INFO_SETTINGS)
    }

    private fun launch(action: String) = try {
        startActivity(Intent(action))
    } catch (e: ActivityNotFoundException) {
        toast("Este móvil no permite abrir ese ajuste desde aquí. Búscalo en Ajustes.")
    }

    private fun scheme() = ProxyConfig.SCHEMES[type.selectedItemPosition]

    private fun fill(config: ProxyConfig) {
        type.setSelection(ProxyConfig.SCHEMES.indexOf(config.scheme))
        port.setText("${config.port}")
        user.setText(config.username)
        pass.setText(config.password)
        host.setText(config.host)
        host.setSelection(host.length())
    }

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    private fun space(top: Int) = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(top) }

    private fun card(parent: LinearLayout, top: Int = 12) = column().apply {
        background = GradientDrawable().apply { setColor(getColor(R.color.tarjeta)); cornerRadius = dp(14).toFloat() }
        setPadding(dp(16), dp(14), dp(16), dp(14))
        parent.addView(this, space(top))
    }

    private fun text(value: String, size: Float, color: Int = R.color.texto, bold: Boolean = false) = TextView(this).apply {
        text = value
        textSize = size
        setTextColor(getColor(color))
        if (bold) typeface = Typeface.DEFAULT_BOLD
        setPadding(0, dp(2), 0, dp(2))
    }

    private fun field(label: String, kind: Int) = EditText(this).apply {
        hint = label
        inputType = kind
        textSize = 16f
        setHintTextColor(getColor(R.color.suave))
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        minHeight = dp(52)
        form.addView(this, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }

    private companion object { const val VPN = 1 }
}
