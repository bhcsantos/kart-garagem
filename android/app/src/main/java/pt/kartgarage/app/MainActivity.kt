package pt.kartgarage.app

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.view.WindowManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.lifecycle.lifecycleScope
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import kotlin.concurrent.thread

/** Abre o site e dá-lhe o que o browser não consegue: falar com o registador por WiFi e entrar com a conta Google. */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private val pasta by lazy { File(filesDir, "registador") }
    private var descarga: Descarga? = null
    private var aEscolher: ValueCallback<Array<Uri>>? = null
    private var aExportar: String? = null

    private val escolher = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) {
        aEscolher?.onReceiveValue(it.toTypedArray()); aEscolher = null
    }
    private val exportar = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val texto = aExportar; aExportar = null
        if (uri != null && texto != null) contentResolver.openOutputStream(uri)?.use { it.write(texto.toByteArray()) }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        web.setBackgroundColor(getColor(R.color.fundo))
        setContentView(web)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.allowFileAccess = false
        // O site lê daqui a versão instalada, para avisar quando há uma mais recente.
        web.settings.userAgentString += " KartGarage/" + packageManager.getPackageInfo(packageName, 0).longVersionCode
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                if (!req.isForMainFrame || (req.url.scheme == "https" && req.url.host in ANFITRIOES)) return false
                try { startActivity(Intent(Intent.ACTION_VIEW, req.url)) } catch (_: Exception) {}
                return true
            }
            override fun onReceivedError(view: WebView, req: WebResourceRequest, erro: WebResourceError) {
                if (req.isForMainFrame) view.loadDataWithBaseURL(null, SEM_REDE, "text/html", "utf-8", null)
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(v: WebView, cb: ValueCallback<Array<Uri>>, p: FileChooserParams): Boolean {
                aEscolher?.onReceiveValue(null)
                aEscolher = cb
                escolher.launch(arrayOf("*/*"))
                return true
            }
        }
        // A ponte só existe para as páginas deste site; nenhuma outra origem a vê.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "KartNativo", ANFITRIOES.map { "https://$it" }.toSet()) { _, msg, origem, principal, resposta ->
                // O site já respondeu no endereço novo: daqui em diante abre logo esse (o antigo só redireciona, e isso precisa de rede).
                if (principal && origem.host == NOVO) getPreferences(MODE_PRIVATE).edit().putBoolean("novo", true).apply()
                if (principal) try { tratar(JSONObject(msg.data ?: "{}"), resposta) } catch (e: Exception) { resposta.erro(e) }
            }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() { if (web.canGoBack()) web.goBack() else moveTaskToBack(true) }
        })
        web.loadUrl(if (getPreferences(MODE_PRIVATE).getBoolean("novo", false)) "https://$NOVO/" else SITE)
    }

    override fun onDestroy() { descarga?.close(); web.destroy(); super.onDestroy() }

    private fun JavaScriptReplyProxy.enviar(tipo: String, vararg campos: Pair<String, Any?>) {
        val o = JSONObject().put("tipo", tipo)
        campos.forEach { (k, v) -> o.put(k, v) }
        runOnUiThread { if (!isDestroyed) postMessage(o.toString()) }
    }
    private fun JavaScriptReplyProxy.erro(e: Throwable) = enviar("erro", "texto" to (e.message ?: "Erro inesperado."))

    private fun ids(a: JSONArray?) = (0 until (a?.length() ?: 0)).map { a!!.getString(it).lowercase() }.toSet()

    private fun tratar(m: JSONObject, r: JavaScriptReplyProxy) {
        when (m.optString("cmd")) {
            "descarregar" -> descarregar(ids(m.optJSONArray("saltar")), m.optInt("minVoltas", 0), r)
            "cancelar" -> descarga?.close()
            "guardados" -> r.enviar("guardados", "ficheiros" to JSONArray(guardados()))
            "ler" -> {
                val nome = m.getString("nome")
                require(Registador.nomeSeguro(nome))
                thread {
                    try { r.enviar("ficheiro", "nome" to nome, "b64" to Base64.encodeToString(File(pasta, nome).readBytes(), Base64.NO_WRAP)) }
                    catch (e: Exception) { r.erro(e) }
                }
            }
            // Apaga só a cópia no telemóvel, depois de o site a ter gravado. No registador nunca se apaga nada.
            "limpar" -> { val a = m.getJSONArray("nomes"); for (i in 0 until a.length()) a.getString(i).let { if (Registador.nomeSeguro(it)) File(pasta, it).delete() } }
            "entrar" -> entrar(m.getString("cliente"), r)
            "partilhar", "guardarImagem" -> {
                val cmd = m.getString("cmd")
                val nome = m.getString("nome")
                require(Registador.nomeSeguro(nome) && nome.endsWith(".jpg"))
                val b64 = m.getString("b64")
                thread {
                    try {
                        val dados = Base64.decode(b64, Base64.DEFAULT)
                        if (cmd == "partilhar") partilhar(nome, dados) else guardarImagem(nome, dados)
                        r.enviar(cmd)
                    } catch (e: Exception) { r.erro(e) }
                }
            }
            "exportar" -> { aExportar = m.getString("texto"); exportar.launch(m.optString("nome", "kart-garage.json")) }
        }
    }

    /** Abre a janela de partilha do Android com a imagem. */
    private fun partilhar(nome: String, dados: ByteArray) {
        val dir = File(cacheDir, "partilha").apply { mkdirs() }
        dir.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86_400_000 }?.forEach { it.delete() }
        val f = File(dir, nome).apply { writeBytes(dados) }
        val uri = FileProvider.getUriForFile(this, "$packageName.partilha", f)
        val envio = Intent(Intent.ACTION_SEND).setType("image/jpeg").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        envio.clipData = ClipData.newRawUri(null, uri) // para a pré-visualização também poder ler
        runOnUiThread { startActivity(Intent.createChooser(envio, null)) }
    }

    /** Guarda a imagem no álbum Kart Garage. Não precisa de permissão: a app só mexe no que ela própria cria. */
    private fun guardarImagem(nome: String, dados: ByteArray) {
        val v = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, nome)
            put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
            put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Kart Garage")
        }
        val uri = contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v)
        val saida = uri?.let { contentResolver.openOutputStream(it) } ?: throw IOException("Não consegui guardar a imagem.")
        saida.use { it.write(dados) }
    }

    private fun guardados() = pasta.list()?.filter { Registador.nomeSeguro(it) && !it.endsWith(".parte") }?.sorted().orEmpty()

    private fun descarregar(saltar: Set<String>, minVoltas: Int, r: JavaScriptReplyProxy) {
        if (descarga != null) return r.enviar("erro", "texto" to "Já há uma descarga a decorrer.")
        val d = Descarga(applicationContext, pasta)
        descarga = d
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        thread(name = "descarga") {
            var erro: Exception? = null
            var n: Resultado? = null
            try { n = d.correr(saltar, minVoltas) { txt, feito, total -> r.enviar("estado", "texto" to txt, "feito" to feito, "total" to total) } }
            catch (e: Exception) { erro = e }
            runOnUiThread {
                descarga = null
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                if (erro != null) r.erro(erro) else r.enviar("fim", "sessoes" to n!!.sessoes, "noAparelho" to n!!.noAparelho, "serie" to n!!.serie, "ficheiros" to JSONArray(guardados()))
            }
        }
    }

    /** A Google não deixa entrar dentro de um WebView: usa-se o ecrã de contas do Android e o site recebe o token. */
    private fun entrar(cliente: String, r: JavaScriptReplyProxy) {
        val pedido = GetCredentialRequest.Builder().addCredentialOption(GetSignInWithGoogleOption.Builder(cliente).build()).build()
        lifecycleScope.launch {
            try {
                val c = CredentialManager.create(this@MainActivity).getCredential(this@MainActivity, pedido).credential
                check(c is CustomCredential && c.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) { "Conta não suportada." }
                r.enviar("token", "token" to GoogleIdTokenCredential.createFrom(c.data).idToken)
            } catch (_: GetCredentialCancellationException) { r.enviar("erro", "texto" to "Entrada cancelada.") }
            catch (e: Exception) { r.erro(e) }
        }
    }

    companion object {
        const val ANFITRIAO = "bhcsantos.github.io"
        const val NOVO = "kart.enchemais.pt"
        val ANFITRIOES = setOf(ANFITRIAO, NOVO)
        const val SITE = "https://$ANFITRIAO/kart-garagem/"
        const val SEM_REDE = """<meta name="viewport" content="width=device-width"><body style="background:#111418;color:#e5e7eb;font:17px sans-serif;padding:32px;text-align:center">
            <h2>Sem ligação à internet</h2><p>A primeira abertura precisa de rede. Depois disso a app também abre sem rede.</p>
            <p><a style="color:#22a6c5" href="$SITE">Tentar outra vez</a></p>"""
    }
}
