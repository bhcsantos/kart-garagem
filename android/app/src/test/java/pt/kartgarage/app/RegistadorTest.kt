package pt.kartgarage.app

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/** Registador a fingir, com o mesmo protocolo (blocos de 1 KB, soma de controlo, fases). */
private class Falso(val ficheiros: Map<String, ByteArray>, val estragar: Boolean = false, val calarUmaVez: Boolean = false, val cortarDe: Int = 0) : AutoCloseable {
    val srv = ServerSocket(0, 5, InetAddress.getLoopbackAddress())
    val udp = DatagramSocket(0, InetAddress.getLoopbackAddress())
    val blocos = AtomicInteger()
    val pings = AtomicInteger()
    val comandos = CopyOnWriteArrayList<Pair<Int, Int>>()

    init {
        thread(isDaemon = true) { try { while (true) { val p = DatagramPacket(ByteArray(64), 64); udp.receive(p); pings.incrementAndGet()
            val r = ByteBuffer.allocate(236).order(ByteOrder.LITTLE_ENDIAN); r.position(84); r.put("idn".toByteArray()); r.putInt(96, -2) // série > 2^31
            udp.send(DatagramPacket(r.array(), 236, p.socketAddress)) } } catch (_: Exception) {} }
        thread(isDaemon = true) { try { while (true) srv.accept().let { s -> thread(isDaemon = true) { try { atender(s) } catch (_: Exception) {} } } } catch (_: Exception) {} }
    }
    override fun close() { srv.close(); udp.close() }

    fun bloco(tag: String, p: ByteArray, mau: Boolean = false): ByteArray {
        val t = tag.padEnd(4, '\u0000').toByteArray()
        val soma = p.sumOf { it.toInt() and 255 } + if (mau) 1 else 0
        return ByteBuffer.allocate(20 + p.size).order(ByteOrder.LITTLE_ENDIAN).put("<h".toByteArray()).put(t).putInt(p.size).put(0).put(62)
            .put(p).put(60).put(t).putShort(soma.toShort()).put(62).array()
    }

    private fun lista() = ByteArrayOutputStream().also { o ->
        ficheiros.forEach { (c, d) -> o.write(bloco("FLE", bloco("N", c.substringAfterLast('/').toByteArray()) + bloco("SZ", "${d.size}".toByteArray()))) }
    }.toByteArray()

    private fun atender(s: Socket) {
        val i = DataInputStream(s.getInputStream()); val o = s.getOutputStream()
        var dados = ByteArray(0); var ola = true; var calado = calarUmaVez
        while (true) {
            val h = ByteArray(12); i.readFully(h)
            val n = ByteBuffer.wrap(h).order(ByteOrder.LITTLE_ENDIAN).getInt(6)
            val p = ByteArray(n); i.readFully(p); i.readFully(ByteArray(8))
            val d = ByteBuffer.wrap(p).order(ByteOrder.LITTLE_ENDIAN)
            if (String(h, 2, 4) == "STNC") {
                val a = d.getShort(8).toInt(); val b = d.getShort(10).toInt()
                comandos += a to b
                val caminho = String(p, 32, 32).trimEnd('\u0000')
                dados = if (a == 5) lista() else ficheiros.getValue(caminho)
                for (fase in listOf(0x0a09, 0x0a11)) {
                    val r = ByteBuffer.allocate(64).order(ByteOrder.LITTLE_ENDIAN)
                    r.putShort(8, a.toShort()).putShort(10, b.toShort()).putInt(16, dados.size).putShort(24, fase.toShort())
                    o.write(bloco("STNC", r.array()))
                }
            } else if (ola) { ola = false; o.write(bloco("STCP", ByteArray(8))) }
            else {
                val pos = d.getInt(0)
                if (calado && pos > 0) { calado = false; continue }
                val b = blocos.incrementAndGet()
                if (cortarDe > 0 && b % cortarDe == 0) { // ora fecha a ligação, ora para a meio de um bloco
                    if (b / cortarDe % 2 == 0) { s.close(); return }
                    o.write(bloco("STCP", ByteArray(500)), 0, 100); continue
                }
                o.write(bloco("STCP", p.copyOf(4) + dados.copyOfRange(pos, minOf(pos + 1024, dados.size)), estragar))
            }
        }
    }
    fun cliente(esperaMs: Int = 5000) = Registador({ Socket(InetAddress.getLoopbackAddress(), srv.localPort) }, { DatagramSocket() }, InetAddress.getLoopbackAddress(), udp.localPort, esperaMs)
}

class RegistadorTest {
    private val grande = ByteArray(300_123) { (it * 31 + it / 7).toByte() }
    private val fich = mapOf("1:/mem/a_1.xrz" to grande, "1:/mem/a_1.xri" to "ola".toByteArray())

    @Test fun listaELe() = Falso(fich).use { f ->
        f.cliente().use { r ->
            r.ligar()
            assertEquals(listOf("a_1.xrz" to 300_123, "a_1.xri" to 3), r.listar("1:/mem").map { it.nome to it.tamanho })
            var ult = 0
            assertArrayEquals(grande, r.ler("1:/mem/a_1.xrz") { n, _ -> ult = n })
            assertEquals(300_123, ult)
            assertEquals("ola", String(r.ler("1:/mem/a_1.xri")))
            Thread.sleep(900)
            assertEquals(4294967294L, r.serie)
        }
        assertTrue("mantém o aparelho acordado", f.pings.get() >= 2)
        assertTrue("só lê: ${f.comandos}", f.comandos.all { it == (5 to 4) || it == (2 to 4) })
    }

    @Test fun continuaDepoisDeCortes() = Falso(fich, cortarDe = 70).use { f ->
        f.cliente(300).use { r ->
            var religou = 0
            r.aoReligar = { religou++ }
            r.ligar()
            var ult = 0
            assertArrayEquals(grande, r.ler("1:/mem/a_1.xrz") { n, _ -> assertTrue("nunca recua", n > ult); ult = n })
            assertTrue("religou $religou", religou >= 4)
            assertTrue("continua em vez de recomeçar: ${f.blocos.get()}", f.blocos.get() < 310)
        }
        assertTrue("só lê: ${f.comandos}", f.comandos.all { it == (5 to 4) || it == (2 to 4) })
    }

    @Test fun continuaNoutraLigacao() = Falso(fich).use { f ->
        val p = Registador.Parcial()
        f.cliente().use { r -> r.ligar(); assertThrows(IOException::class.java) { r.ler("1:/mem/a_1.xrz", p) { n, _ -> if (n > 100_000) r.close() } } }
        val meio = p.feito
        assertTrue(meio in 100_001..200_000)
        f.cliente().use { r ->
            r.ligar()
            var primeiro = 0
            assertArrayEquals(grande, r.ler("1:/mem/a_1.xrz", p) { n, _ -> if (primeiro == 0) primeiro = n })
            assertTrue(primeiro > meio)
        }
    }

    @Test fun repeteSeOAparelhoNaoResponder() = Falso(fich, calarUmaVez = true).use { f ->
        f.cliente().use { r -> r.ligar(); assertArrayEquals(grande, r.ler("1:/mem/a_1.xrz")) }
    }

    @Test fun recusaDadosCorrompidos() = Falso(fich, estragar = true).use { f ->
        f.cliente().use { r -> r.ligar(); assertThrows(IOException::class.java) { r.ler("1:/mem/a_1.xri") } }
        Unit
    }

    @Test fun soExistemPedidosDeLeitura() = assertEquals(listOf(2 to 4, 5 to 4), Registador.Pedido.entries.map { it.a to it.b })

    @Test fun saltaAsCurtasDoResumo() {
        val l = listOf("a_1.xrz" to 10, "a_2.hrz" to 20, "a_3.xrz" to 30, "a_4.xrz" to 40, "a_5.xrz" to 50).map { Registador.Entrada(it.first, it.second) }
        // a_3 tem voltas, a_4 cresceu desde o resumo, a_5 não diz as voltas: essas descarregam-se.
        val csv = "name,size,date,nlap,\r\na_1.xrz,10,x,1,\r\na_2.hrz,20,x,2,\r\na_3.xrz,30,x,3,\r\na_4.xrz,39,x,1,\r\na_5.xrz,50,x,,\r\n"
        assertEquals(setOf("a_1", "a_2"), Registador.curtas(csv, l, 3))
        assertEquals(emptySet<String>(), Registador.curtas(csv, l, 0))
        assertEquals(emptySet<String>(), Registador.curtas("", l, 3))
    }

    @Test fun reconheceARedeJaLigada() {
        assertEquals(2, Registador.pareceRegistador(listOf("fe80::1", "10.0.0.12"), false))
        assertEquals(1, Registador.pareceRegistador(listOf("10.0.0.12"), true)) // um router de casa também pode usar 10.0.0.x
        assertEquals(1, Registador.pareceRegistador(listOf("192.168.1.5"), false))
        assertEquals(0, Registador.pareceRegistador(listOf("192.168.1.5"), true))
    }

    @Test fun nomes() {
        assertFalse(Registador.nomeSeguro("../x")); assertFalse(Registador.nomeSeguro("a/b")); assertTrue(Registador.nomeSeguro("_odo_.bin"))
        assertEquals("a_2453", Registador.idSessao("a_2453.xrz")); assertNull(Registador.idSessao("summary1.csv"))
    }
}
