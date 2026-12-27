package pt.kartgarage.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiManager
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

/** [recusado]: a pessoa fechou a janela de escolha da rede (em vez de o tempo se esgotar). */
private class SemWifi(texto: String, val recusado: Boolean) : IOException(texto)

class Resultado(val sessoes: Int, val noAparelho: Int, val serie: Long?)

/** Liga ao WiFi do registador, copia o que falta para o telemóvel e larga a rede. */
class Descarga(private val ctx: Context, private val pasta: File) : Closeable {
    private val cm = ctx.getSystemService(ConnectivityManager::class.java)
    private var pedido: ConnectivityManager.NetworkCallback? = null
    @Volatile private var reg: Registador? = null
    @Volatile private var cancelado = false

    /** Rede em uso; null quando ainda não há ou se perdeu. */
    @Volatile private var rede: Network? = null
    @Volatile private var aEspera: CompletableFuture<Network>? = null
    private val parciais = HashMap<String, Registador.Parcial>()
    private val pedidas = LinkedHashSet<String>()
    private val falhasDe = HashMap<String, Int>()
    private var aLer: String? = null
    private var ultimoAvanco = 0L // System.nanoTime() da última vez que chegou alguma coisa
    private var totalGeral = 0L

    /** Vai tentando até trazer tudo. Só para se cancelarem, se não houver WiFi do registador ou ao fim de [DESISTIR] sem chegar nada. */
    fun correr(saltar: Set<String>, minVoltas: Int, estado: (String, Long, Long) -> Unit): Resultado {
        // Sem poupança de energia no WiFi enquanto descarrega: é uma causa comum de pausas na ligação.
        @Suppress("DEPRECATION")
        val trinco = try {
            ctx.getSystemService(WifiManager::class.java).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "kartgarage").apply { setReferenceCounted(false); acquire() }
        } catch (_: Exception) { null }
        ultimoAvanco = System.nanoTime()
        try {
            while (true) {
                aLer = null
                try {
                    return umaVez(saltar, minVoltas, estado)
                } catch (e: IOException) {
                    if (cancelado) throw IOException("Cancelado.")
                    if (e is SemWifi && (e.recusado || totalGeral == 0L)) throw e
                    aLer?.let { falhasDe.merge(it, 1, Int::plus) }
                    if (System.nanoTime() - ultimoAvanco > DESISTIR) throw IOException("O registador não responde há 5 minutos. Confirma que está ligado e perto do telemóvel, desliga e volta a ligar o WiFi e tenta outra vez.", e)
                    estado("A ligação parou. A tentar outra vez… Aproxima o telemóvel do registador.", totalGeral - emFalta, totalGeral)
                    repeat(10) { if (!cancelado) Thread.sleep(200) }
                } finally { reg?.close() }
            }
        } finally {
            largar()
            try { trinco?.release() } catch (_: Exception) {}
        }
    }

    private var emFalta = 0L

    private fun umaVez(saltar: Set<String>, minVoltas: Int, estado: (String, Long, Long) -> Unit): Resultado {
        val r = ligar(estado)
        r.aoReligar = { estado("A ligação parou. A ligar outra vez…", totalGeral - emFalta, totalGeral) }
        estado("A ler contadores…", totalGeral - emFalta, totalGeral)
        r.listar("0:/").firstOrNull { it.nome.equals("_odo_.bin", true) && it.tamanho in 1..300_000 }
            ?.let { guardar("_odo_.bin", r.ler("0:/" + it.nome)) }
        estado("A ver que sessões há…", totalGeral - emFalta, totalGeral)
        val lista = r.listar("1:/mem")
        // O resumo diz quantas voltas tem cada sessão: as saídas curtas, que o site descarta, nem se descarregam.
        var curtas = emptySet<String>()
        lista.firstOrNull { it.nome.equals("summary1.csv", true) && it.tamanho > 0 }?.let {
            val csv = r.ler("1:/mem/" + it.nome)
            guardar(it.nome, csv)
            curtas = Registador.curtas(String(csv, Charsets.ISO_8859_1), lista, minVoltas)
        }
        // As mais recentes primeiro; as que já falharam vão para o fim, para não prenderem as outras.
        val quero = lista.filter { e ->
            val id = Registador.idSessao(e.nome)
            Registador.nomeSeguro(e.nome) && e.tamanho > 0 && when {
                id == null || id in saltar || id in curtas -> false
                else -> File(pasta, e.nome).length() != e.tamanho.toLong()
            }
        }.sortedWith(compareBy<Registador.Entrada> { falhasDe[it.nome] ?: 0 }.thenByDescending { Registador.idSessao(it.nome) }.thenBy { it.nome })
        quero.forEach { pedidas += Registador.idSessao(it.nome)!! }
        emFalta = quero.sumOf { it.tamanho.toLong() }
        totalGeral = maxOf(totalGeral, emFalta)
        for (e in quero) {
            val txt = "A descarregar sessão ${pedidas.indexOf(Registador.idSessao(e.nome)) + 1} de ${pedidas.size}"
            val parcial = parciais.getOrPut(e.nome) { Registador.Parcial() }
            aLer = e.nome
            var ultimo = parcial.feito.toLong()
            estado(txt, totalGeral - emFalta + ultimo, totalGeral)
            val dados = r.ler("1:/mem/" + e.nome, parcial) { n, _ ->
                ultimoAvanco = System.nanoTime()
                if (n - ultimo > 40_000) { ultimo = n.toLong(); estado(txt, totalGeral - emFalta + n, totalGeral) }
            }
            guardar(e.nome, dados)
            parciais.remove(e.nome)
            aLer = null
            emFalta -= e.tamanho
        }
        return Resultado(pedidas.size, lista.mapNotNull { Registador.idSessao(it.nome) }.distinct().size, r.serie)
    }

    private var falhasRede = 0      // voltas seguidas sem conseguir falar com o registador na mesma rede
    private var redeDoTelemovel = false // a ligação foi feita nas definições do telemóvel, não por esta app

    /** A janela do Android para escolher a rede só abre quando não há mesmo ligação ao WiFi do registador. */
    private fun ligar(estado: (String, Long, Long) -> Unit): Registador {
        val feito = totalGeral - emFalta
        fun diz(t: String) = estado(t, feito, totalGeral)
        diz("À procura do WiFi do registador…")
        // Se a ligação do telemóvel caiu, ele costuma voltar a ligar-se sozinho: dá-lhe uns segundos.
        var ligadas = redesJaLigadas()
        var espera = if (redeDoTelemovel && rede == null) 75 else 0
        while (ligadas.none { it.second == 2 } && espera-- > 0 && !cancelado) { Thread.sleep(200); ligadas = redesJaLigadas() }
        val certa = rede ?: ligadas.firstOrNull { it.second == 2 }?.first
        if (certa != null && (rede == null || falhasRede < 3)) { // a ligação feita pela pessoa nunca se troca
            if (rede == null) redeDoTelemovel = true
            diz(if (redeDoTelemovel) "Já estás no WiFi do registador. A ligar…" else "A ligar ao registador…")
            falhasRede++
            return ligarPor(certa, 3).also { falhasRede = 0 }
        }
        for ((n, _) in ligadas.filter { it.second == 1 }) try { return ligarPor(n, 1) } catch (e: IOException) { if (cancelado) throw e }
        if (cancelado) throw IOException("Cancelado.")
        largar()
        falhasRede = 0
        redeDoTelemovel = false
        diz("Escolhe a rede do registador na janela do Android…")
        val n = pedirRede()
        rede = n
        diz("A ligar ao registador…")
        return ligarPor(n, 5)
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

    /** Redes WiFi já ligadas que podem ser a do registador (ver [Registador.pareceRegistador]). */
    @Suppress("DEPRECATION")
    private fun redesJaLigadas(): List<Pair<Network, Int>> = cm.allNetworks.mapNotNull { n ->
        val c = cm.getNetworkCapabilities(n)
        if (c == null || !c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return@mapNotNull null
        val ips = cm.getLinkProperties(n)?.linkAddresses.orEmpty().map { it.address.hostAddress.orEmpty() }
        val p = Registador.pareceRegistador(ips, c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED))
        if (p > 0) n to p else null
    }

    private fun guardar(nome: String, dados: ByteArray) {
        pasta.mkdirs()
        val tmp = File(pasta, "$nome.parte")
        tmp.writeBytes(dados)
        if (!tmp.renameTo(File(pasta, nome))) throw IOException("Não consegui guardar $nome no telemóvel.")
    }

    private fun pedirRede(): Network {
        val achada = CompletableFuture<Network>()
        aEspera = achada
        if (cancelado) throw IOException("Cancelado.")
        val inicio = System.nanoTime()
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { achada.complete(network) }
            override fun onUnavailable() { achada.completeExceptionally(SemWifi("Não encontrei o WiFi do registador. Liga o aparelho, confirma que o WiFi dele está ativo e tenta outra vez.", System.nanoTime() - inicio < 55_000_000_000L)) }
            override fun onLost(network: Network) { if (rede == network) { rede = null; reg?.close() } }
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
            throw SemWifi("O WiFi do registador não respondeu a tempo.", false)
        }
    }

    @Synchronized private fun largar() {
        reg?.close()
        pedido?.let { try { cm.unregisterNetworkCallback(it) } catch (_: IllegalArgumentException) {} }
        pedido = null
        rede = null
    }

    override fun close() { cancelado = true; aEspera?.completeExceptionally(IOException("Cancelado.")); reg?.close() }

    private companion object { const val DESISTIR = 300_000_000_000L } // 5 minutos
}
