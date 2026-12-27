package pt.kartgarage.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiNetworkSpecifier
import android.os.PatternMatcher
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

class Resultado(val sessoes: Int, val noAparelho: Int, val serie: Long?)

/** Liga ao WiFi do registador, copia o que falta para o telemóvel e larga a rede. */
class Descarga(private val ctx: Context, private val pasta: File) : Closeable {
    private val cm = ctx.getSystemService(ConnectivityManager::class.java)
    private var pedido: ConnectivityManager.NetworkCallback? = null
    @Volatile private var reg: Registador? = null
    @Volatile private var cancelado = false

    fun correr(saltar: Set<String>, minVoltas: Int, estado: (String, Long, Long) -> Unit): Resultado {
        try {
            estado("À procura do WiFi do registador…", 0, 0)
            // Se o telemóvel já está no WiFi do registador, usa essa ligação: pedir outra ao Android deitava-a abaixo.
            val r = redesJaLigadas().firstNotNullOfOrNull { rede ->
                estado("A ligar ao registador…", 0, 0)
                try { ligarPor(rede, 3) } catch (e: IOException) { if (cancelado) throw e; null }
            } ?: run {
                if (cancelado) throw IOException("Cancelado.")
                val rede = pedirRede()
                estado("A ligar ao registador…", 0, 0)
                ligarPor(rede, 5)
            }
            estado("A ler contadores…", 0, 0)
            r.listar("0:/").firstOrNull { it.nome.equals("_odo_.bin", true) && it.tamanho in 1..300_000 }
                ?.let { guardar("_odo_.bin", r.ler("0:/" + it.nome)) }
            estado("A ver que sessões há…", 0, 0)
            val lista = r.listar("1:/mem")
            // O resumo diz quantas voltas tem cada sessão: as saídas curtas, que o site descarta, nem se descarregam.
            var curtas = emptySet<String>()
            lista.firstOrNull { it.nome.equals("summary1.csv", true) && it.tamanho > 0 }?.let {
                val csv = r.ler("1:/mem/" + it.nome)
                guardar(it.nome, csv)
                curtas = Registador.curtas(String(csv, Charsets.ISO_8859_1), lista, minVoltas)
            }
            val quero = lista.filter { e ->
                val id = Registador.idSessao(e.nome)
                Registador.nomeSeguro(e.nome) && e.tamanho > 0 && when {
                    id == null || id in saltar || id in curtas -> false
                    else -> File(pasta, e.nome).length() != e.tamanho.toLong()
                }
            }.sortedBy { it.nome }
            val ids = quero.mapNotNull { Registador.idSessao(it.nome) }.distinct()
            val total = quero.sumOf { it.tamanho.toLong() }
            var feito = 0L
            quero.forEach { e ->
                val txt = "A descarregar sessão ${ids.indexOf(Registador.idSessao(e.nome)) + 1} de ${ids.size}"
                var ultimo = 0L
                estado(txt, feito, total)
                val dados = r.ler("1:/mem/" + e.nome) { n, _ ->
                    if (n - ultimo > 40_000) { ultimo = n.toLong(); estado(txt, feito + n, total) }
                }
                guardar(e.nome, dados)
                feito += e.tamanho
            }
            fun contar(l: List<Registador.Entrada>) = l.mapNotNull { Registador.idSessao(it.nome) }.distinct().size
            return Resultado(ids.size, contar(lista), r.serie)
        } catch (e: IOException) {
            throw if (cancelado) IOException("Cancelado. O que já foi descarregado ficou guardado no telemóvel.") else e
        } finally {
            largar()
        }
    }

    /** Só estas ligações usam o WiFi do registador; o resto da app continua nos dados móveis. */
    private fun ligarPor(rede: Network, tentativas: Int): Registador {
        val r = Registador(
            abrirTcp = { rede.socketFactory.createSocket().apply { connect(InetSocketAddress("10.0.0.1", 2000), 5000) } },
            abrirUdp = { DatagramSocket().also { rede.bindSocket(it) } },
        )
        reg = r
        try {
            if (cancelado) throw IOException("Cancelado.")
            r.ligar(tentativas)
            return r
        } catch (e: IOException) { r.close(); throw e }
    }

    /** Redes WiFi já ligadas que podem ser a do registador: endereço 10.0.0.x e sem internet. */
    @Suppress("DEPRECATION")
    private fun redesJaLigadas() = cm.allNetworks.filter { n ->
        val c = cm.getNetworkCapabilities(n)
        c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && !c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
            cm.getLinkProperties(n)?.linkAddresses.orEmpty().any { it.address.hostAddress.orEmpty().startsWith("10.0.0.") }
    }

    private fun guardar(nome: String, dados: ByteArray) {
        pasta.mkdirs()
        val tmp = File(pasta, "$nome.parte")
        tmp.writeBytes(dados)
        if (!tmp.renameTo(File(pasta, nome))) throw IOException("Não consegui guardar $nome no telemóvel.")
    }

    private fun pedirRede(): Network {
        val achada = CompletableFuture<Network>()
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { achada.complete(network) }
            override fun onUnavailable() { achada.completeExceptionally(IOException("Não encontrei o WiFi do registador. Liga o aparelho, confirma que o WiFi dele está ativo e tenta outra vez.")) }
            override fun onLost(network: Network) { reg?.close() }
        }
        val spec = WifiNetworkSpecifier.Builder().setSsidPattern(PatternMatcher("AiM-MYC", PatternMatcher.PATTERN_PREFIX)).build()
        val req = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).setNetworkSpecifier(spec).build()
        pedido = cb
        cm.requestNetwork(req, cb, 60_000)
        try {
            return achada.get(70, TimeUnit.SECONDS)
        } catch (e: java.util.concurrent.ExecutionException) {
            throw e.cause as? IOException ?: IOException(e.cause)
        } catch (e: TimeoutException) {
            throw IOException("O WiFi do registador não respondeu a tempo.")
        }
    }

    @Synchronized private fun largar() {
        reg?.close()
        pedido?.let { try { cm.unregisterNetworkCallback(it) } catch (_: IllegalArgumentException) {} }
        pedido = null
    }

    override fun close() { cancelado = true; reg?.close() }
}
