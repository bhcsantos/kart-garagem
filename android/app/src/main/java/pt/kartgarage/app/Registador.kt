package pt.kartgarage.app

import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.concurrent.thread

/**
 * Cliente SÓ DE LEITURA do registador por WiFi.
 *  - UDP "aim-ka" para a porta 36002 a cada ~0,4 s, senão o aparelho corta a ligação;
 *  - TCP 2000 com blocos '<h' TAG[4] LEN:u32 FLAG '>' dados '<' TAG SOMA:u16 '>'.
 * Só existem dois pedidos, listar pasta e ler ficheiro: nada aqui escreve ou apaga no aparelho.
 */
class Registador(
    private val abrirTcp: () -> Socket,
    private val abrirUdp: () -> DatagramSocket,
    private val endereco: InetAddress = InetAddress.getByName("10.0.0.1"),
    private val portaUdp: Int = 36002,
    private val esperaMs: Int = 5000,
) : Closeable {
    enum class Pedido(val a: Int, val b: Int) { LER(2, 4), LISTAR(5, 4) }
    class Entrada(val nome: String, val tamanho: Int)
    /** O que já chegou de um ficheiro: sobrevive a cortes, para continuar em vez de recomeçar. */
    class Parcial { internal var dados = ByteArray(0); var feito = 0; internal set }
    private class Bloco(val tag: String, val dados: ByteArray)

    @Volatile private var fechado = false
    @Volatile private var tcp: Socket? = null
    private lateinit var entrada: InputStream

    /** Número de série, tirado da resposta ao "aim-ka" (null enquanto o aparelho não responder). */
    @Volatile var serie: Long? = null
        private set

    /** Avisa que a ligação parou e que se está a ligar outra vez. */
    var aoReligar: () -> Unit = {}

    fun ligar(tentativas: Int = 5) {
        thread(isDaemon = true, name = "aim-ka") { manterAcordado() }
        abrir(tentativas)
    }

    private fun abrir(tentativas: Int) {
        var ultimo: Exception? = null
        for (i in 0 until tentativas) {
            if (fechado) break
            try {
                Thread.sleep(500L + 1500L * i) // o aparelho demora um pouco a acordar
                val s = abrirTcp()
                tcp = s
                s.tcpNoDelay = true
                s.soTimeout = esperaMs
                entrada = s.getInputStream().buffered(1 shl 16)
                enviar("STCP", byteArrayOf(0, 0, 0, 0, 6, 8, 0, 0))
                val r = receber()
                if (r.tag == "STCP" && r.dados.size == 8) return
                throw IOException("resposta inicial inesperada")
            } catch (e: IOException) {
                ultimo = e
                tcp?.fecharSemErro()
            }
        }
        throw IOException("O registador não respondeu", ultimo)
    }

    override fun close() {
        fechado = true
        tcp?.fecharSemErro()
    }

    private fun Socket.fecharSemErro() = try { close() } catch (_: IOException) {}

    private fun manterAcordado() {
        val ola = "aim-ka".toByteArray()
        try {
            abrirUdp().use { u ->
                u.soTimeout = 300
                val buf = ByteArray(2048)
                while (!fechado) {
                    try {
                        u.send(DatagramPacket(ola, ola.size, endereco, portaUdp))
                        val r = DatagramPacket(buf, buf.size)
                        u.receive(r)
                        if (r.address == endereco) lerSerie(buf.copyOf(r.length))?.let { serie = it }
                    } catch (_: IOException) {}
                    Thread.sleep(200)
                }
            }
        } catch (_: Exception) {}
    }

    // ---- blocos
    private fun soma(p: ByteArray) = p.sumOf { it.toInt() and 0xFF } and 0xFFFF

    private fun enviar(tag: String, p: ByteArray) {
        val t = tag.toByteArray(Charsets.ISO_8859_1)
        val b = le(20 + p.size)
        b.put('<'.code.toByte()).put('h'.code.toByte()).put(t).putInt(p.size).put(0).put('>'.code.toByte())
        b.put(p).put('<'.code.toByte()).put(t).putShort(soma(p).toShort()).put('>'.code.toByte())
        val s = tcp ?: throw IOException("sem ligação")
        s.getOutputStream().apply { write(b.array()); flush() }
    }

    /** Só deixa passar um tempo esgotado se ainda não chegou nada do bloco (aí é seguro repetir). */
    private fun lerExato(n: Int, inicio: Boolean = false): ByteArray {
        val out = ByteArray(n)
        var i = 0
        while (i < n) {
            val k = try {
                entrada.read(out, i, n - i)
            } catch (e: SocketTimeoutException) {
                if (inicio && i == 0) throw e
                throw IOException("a ligação ficou a meio", e)
            }
            if (k < 0) throw IOException("ligação fechada pelo registador")
            i += k
        }
        return out
    }

    private fun receber(): Bloco {
        val h = lerExato(12, inicio = true)
        if (h[0] != '<'.code.toByte() || h[1] != 'h'.code.toByte() || h[11] != '>'.code.toByte()) throw IOException("cabeçalho inválido")
        val n = le(h).getInt(6)
        if (n < 0 || n > 1 shl 20) throw IOException("bloco demasiado grande")
        val p = lerExato(n)
        val f = lerExato(8)
        if (!f.copyOfRange(1, 5).contentEquals(h.copyOfRange(2, 6)) || (le(f).getShort(5).toInt() and 0xFFFF) != soma(p)) throw IOException("bloco corrompido")
        return Bloco(String(h, 2, 4, Charsets.ISO_8859_1), p)
    }

    private fun puxar(pos: Int): ByteArray {
        repeat(4) {
            enviar("STCP", le(4).putInt(pos).array())
            try {
                repeat(65) {
                    val r = receber()
                    if (r.tag == "STCP" && r.dados.size >= 4 && le(r.dados).getInt(0) == pos) return r.dados.copyOfRange(4, r.dados.size)
                }
                throw IOException("só chegam blocos errados")
            } catch (_: SocketTimeoutException) { /* repete o pedido */ }
        }
        throw IOException("sem resposta na posição $pos")
    }

    private fun pedir(cmd: Pedido, caminho: String, parcial: Parcial, progresso: (Int, Int) -> Unit): ByteArray {
        require(caminho.length <= 31 && caminho.all { it.code in 32..126 }) { "caminho inválido" }
        val b = le(64)
        b.putShort(8, cmd.a.toShort()).putShort(10, cmd.b.toShort()).putInt(24, 1)
        caminho.forEachIndexed { i, c -> b.put(32 + i, c.code.toByte()) }
        enviar("STNC", b.array())
        var tamanho = -1
        var restos = 0
        while (tamanho < 0) {
            val p = receber().dados
            if (p.size != 64) throw IOException("resposta inesperada")
            val d = le(p)
            val fase = d.getShort(24).toInt() and 0xFFFF
            val n = d.getInt(16)
            val a = d.getShort(8).toInt()
            val c = d.getShort(10).toInt()
            if (n < 0 || n > 64 shl 20) throw IOException("ficheiro demasiado grande")
            when {
                fase == 0x0a09 -> {}
                fase == 0x0a11 && (a != 0 || c != 0) && (a != cmd.a || c != cmd.b) && restos < 3 -> {
                    restos++ // sobra de outro pedido: despeja-a
                    var lido = 0
                    while (lido < n) { val x = puxar(lido); if (x.isEmpty()) break; lido += x.size }
                }
                fase == 0x0a11 -> tamanho = n
                else -> throw IOException("fase inesperada ${fase.toString(16)}")
            }
        }
        if (parcial.dados.size != tamanho) { parcial.dados = ByteArray(tamanho); parcial.feito = 0 }
        val out = parcial.dados
        var i = parcial.feito
        while (i < tamanho) {
            val x = puxar(i)
            if (x.isEmpty()) throw IOException("bloco vazio")
            val k = minOf(x.size, tamanho - i)
            x.copyInto(out, i, 0, k)
            i += k
            parcial.feito = i
            progresso(i, tamanho)
        }
        return out
    }

    // ---- as duas únicas operações
    fun ler(caminho: String, parcial: Parcial = Parcial(), progresso: (Int, Int) -> Unit = { _, _ -> }) = insistir(Pedido.LER, caminho, parcial, progresso)

    /** Se a ligação parar, abre outra e continua onde ia. Só desiste ao fim de 4 falhas seguidas sem chegar nada de novo. */
    private fun insistir(cmd: Pedido, caminho: String, parcial: Parcial, progresso: (Int, Int) -> Unit = { _, _ -> }): ByteArray {
        var falhas = 0
        while (true) {
            val antes = parcial.feito
            try {
                return pedir(cmd, caminho, parcial, progresso)
            } catch (e: IOException) {
                falhas = if (parcial.feito > antes) 1 else falhas + 1
                if (fechado || falhas >= 4) throw e
                aoReligar()
                tcp?.fecharSemErro()
                abrir(4)
            }
        }
    }

    fun listar(pasta: String): List<Entrada> = partir(insistir(Pedido.LISTAR, pasta, Parcial())).filter { it.tag == "FLE" }.map { f ->
        val campos = partir(f.dados).associate { it.tag to String(it.dados, Charsets.ISO_8859_1).trim { c -> c == '\u0000' || c == ' ' } }
        Entrada(campos["N"].orEmpty(), campos["SZ"]?.toIntOrNull() ?: 0)
    }

    private fun partir(buf: ByteArray): List<Bloco> {
        val out = mutableListOf<Bloco>()
        val d = le(buf)
        var i = 0
        while (i < buf.size) {
            if (i + 12 > buf.size || buf[i] != '<'.code.toByte() || buf[i + 11] != '>'.code.toByte()) throw IOException("lista inválida")
            val n = d.getInt(i + 6)
            if (n < 0 || n > buf.size - i - 12) throw IOException("lista inválida")
            out += Bloco(String(buf, i + 2, 4, Charsets.ISO_8859_1).trimEnd('\u0000'), buf.copyOfRange(i + 12, i + 12 + n))
            i += 12 + n + 8
        }
        return out
    }

    companion object {
        private fun le(n: Int) = ByteBuffer.allocate(n).order(ByteOrder.LITTLE_ENDIAN)
        private fun le(b: ByteArray) = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN)
        private val SEGURO = Regex("^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$")
        fun lerSerie(b: ByteArray): Long? =
            if (b.size >= 100 && String(b, 84, 3, Charsets.ISO_8859_1) == "idn") le(b).getInt(96).toLong() and 0xFFFFFFFFL else null
        fun nomeSeguro(n: String) = SEGURO.matches(n) && ".." !in n
        private val SESSAO = Regex("^(a_\\d+)\\.(xrz|hrz|xri)$", RegexOption.IGNORE_CASE)
        /** Ficheiros que o summary1.csv diz terem menos de [minimo] voltas. Só conta se o tamanho bater certo com o da lista. */
        fun curtas(csv: String, lista: List<Entrada>, minimo: Int): Set<String> {
            val linhas = csv.lines().filter { it.isNotBlank() }.map { it.split(",") }
            val cab = linhas.firstOrNull() ?: return emptySet()
            val (nome, tam, voltas) = listOf("name", "size", "nlap").map { cab.indexOf(it) }
            if (nome < 0 || tam < 0 || voltas < 0) return emptySet()
            val tamanhos = lista.associate { it.nome.lowercase() to it.tamanho }
            return linhas.drop(1).filter { l ->
                val n = l.getOrNull(voltas)?.toIntOrNull()
                n != null && n in 1 until minimo && l.getOrNull(tam)?.toIntOrNull() == tamanhos[l[nome].lowercase()]
            }.mapNotNull { idSessao(it[nome]) }.toSet()
        }
        /** Uma rede WiFi já ligada é a do registador? 2: tudo indica que sim; 1: vale a pena espreitar; 0: não. */
        fun pareceRegistador(ips: List<String>, temInternet: Boolean): Int {
            val daGama = ips.any { it.startsWith("10.0.0.") }
            return if (daGama && !temInternet) 2 else if (daGama || !temInternet) 1 else 0
        }
        fun idSessao(n: String) = SESSAO.find(n)?.groupValues?.get(1)?.lowercase()
    }
}
