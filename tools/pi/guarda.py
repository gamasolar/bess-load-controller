#!/usr/bin/env python3
"""Guarda da Barragem, versão 2 (09/12/2026): bombas (relé 1) + rede dos poços (relé 2).

Lê o SOC direto do SmartLogger (Modbus TCP, só leitura) e arma cada relé do Waveshare com
"Flash ON 300 s" a cada ciclo enquanto a decisão for LIGAR. Se este programa, o Pi ou a rede
pararem, os relés abrem sozinhos em até 5 min: o jeito de falhar é sempre "carga desligada".

Bombas (relé 1, retorno na entrada 1) — regra de 17/10/2026, janela ampliada em 09/12:
  liga   : SOC >= SOC_ARMA, dentro de HORA_INI..HORA_FIM, e >= MIN_ENTRE_MANOBRAS desde a última manobra
  desliga: SOC <= SOC_PARA, ou fora da janela, ou sem leitura válida do logger (na hora)

Rede dos poços (relé 2, retorno na entrada 2) — nova em 09/12/2026, "poços só de dia" (operador):
  liga   : SOC >= POCOS_LIGA, dentro de POCOS_INI..POCOS_FIM, >= POCOS_MIN_ENTRE desde a última
           manobra dos poços, e menos de POCOS_MAX_PARTIDAS partidas no dia
  desliga: SOC <= POCOS_PARA, ou fora da janela, ou sem leitura válida do logger (na hora)
  O piso dos poços fica acima do das bombas: quando a energia aperta, os poços saem primeiro.
  A faixa larga (liga 60, desliga 50) e o limite de partidas evitam o liga-desliga.

Bombas fora do automático ("manual", ex.: poço/reservatório baixo) — pedido do operador em 09/12:
  as bombas não são ligadas pelo Pi (relé 1 aberto) e a rede dos poços pode rodar a qualquer hora,
  inclusive à noite, enquanto sobrar bateria: liga >= POCOS_LIGA, desliga <= POCOS_PARA_MANUAL.
  O modo manual vem de uma chave no quadro ligada a uma entrada do relé (MODO_DI=n, fechada =
  manual) ou, sem a chave, da existência do arquivo MODO_ARQ (criado/apagado a pedido do operador).

Relógio (v2.2, 09/12/2026): o Pi não tem relógio próprio. Ao religar ele volta para a última hora
salva (17/10 15:29) até acertar pela internet, e a guarda decidia a janela por essa hora errada: um
reinício de madrugada com bateria alta podia ligar as cargas à noite. Agora nenhuma carga liga
enquanto o relógio não for confirmado pela internet (timedatectl NTPSynchronized=yes). Confirmado
uma vez, vale até a guarda reiniciar: uma queda longa de internet depois disso não para as cargas.
RELOGIO_CHECK=0 desliga a trava.

Leitura do SOC (v2.4, 10/12/2026): o SmartLogger às vezes responde SOC 0,0 por 1–2 min com a bateria
em 36 % (10/12 08:34, e 08/12 13:19–14:12). A v2.3 aceitava o 0 e desligava a bomba à toa, e o
intervalo de 30 min ainda segurava a religada. Agora SOC fora de 0 < SOC <= 100 é leitura inválida,
igual a falha de comunicação. Leitura inválida não muda nada por até TOLERA_LEITURA_S (padrão 300 s):
a carga ligada segue ligada (o relé continua sendo re-armado) e a desligada não liga. Passado esse
prazo sem leitura válida, desliga como antes. Sem nenhuma leitura válida desde a partida, desliga na hora.

Outra planta (v2.3, 09/12/2026): o mesmo programa serve ao Piscinão, que só tem a rede dos poços
(2 poços + bomba centrífuga) no relé 1. BOMBAS_ATIVO=0 tira as bombas e POCOS_CANAL=0 põe os poços
no relé 1. Na Barragem nada muda (padrões: bombas no relé 1, poços no relé 2).

Sem projeção, sem margem, sem ETA (DECISION-RESPECT-CONFIG.md). Os limites vêm do ambiente
(drop-in do systemd); os padrões abaixo são os aprovados.
"""
import socket, struct, time, datetime, os, sys, json, subprocess

WS_HOST = os.environ.get("WS_HOST", "192.168.88.20")      # Waveshare (B)
SL_HOST = os.environ.get("SL_HOST", "192.168.88.250")     # SmartLogger
CICLO_S = 30
FLASH_DS = 3000            # 300 s em unidades de 100 ms (dead-man)
CSV = "/var/lib/bess/guarda.csv"
ESTADO_ARQ = "/var/lib/bess/guarda.estado.json"
VERSAO = "v2.4-20261210"


def minutos(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


class Regra:
    """Limites de uma carga. Tudo vem do ambiente, com prefixo."""

    def __init__(self, nome, canal, arma, para, ini, fim, min_entre_min, max_partidas):
        self.nome, self.canal = nome, canal
        self.arma, self.para = float(arma), float(para)
        self.ini, self.fim = ini, fim
        self.min_entre = int(min_entre_min) * 60
        self.max_partidas = int(max_partidas)       # 0 = sem limite
        if self.para >= self.arma:
            raise ValueError(f"{nome}: desliga ({self.para}) precisa ser menor que liga ({self.arma})")

    def na_janela(self, hora_min: int) -> bool:
        return minutos(self.ini) <= hora_min < minutos(self.fim)


BOMBAS = Regra("bombas", 0,
               os.environ.get("SOC_ARMA", "85"), os.environ.get("SOC_PARA", "60"),
               os.environ.get("HORA_INI", "09:00"), os.environ.get("HORA_FIM", "16:30"),
               os.environ.get("MIN_ENTRE_MANOBRAS", "30"), 0)
BOMBAS_ATIVO = os.environ.get("BOMBAS_ATIVO", "1") == "1"
POCOS_CANAL = int(os.environ.get("POCOS_CANAL", "1"))          # 0 = relé 1, 1 = relé 2
POCOS = Regra("pocos", POCOS_CANAL,
              os.environ.get("POCOS_LIGA", "60"), os.environ.get("POCOS_PARA", "50"),
              os.environ.get("POCOS_INI", "07:00"), os.environ.get("POCOS_FIM", "18:30"),
              os.environ.get("POCOS_MIN_ENTRE", "30"), os.environ.get("POCOS_MAX_PARTIDAS", "3"))
POCOS_MANUAL = Regra("pocos", POCOS_CANAL,
                     os.environ.get("POCOS_LIGA", "60"), os.environ.get("POCOS_PARA_MANUAL", "30"),
                     "00:00", "24:00",
                     os.environ.get("POCOS_MIN_ENTRE", "30"), os.environ.get("POCOS_MAX_PARTIDAS", "3"))
POCOS_ATIVO = os.environ.get("POCOS_ATIVO", "1") == "1"
MODO_DI = int(os.environ.get("MODO_DI", "0"))                     # 0 = sem chave; 3 = entrada 3
MODO_ARQ = os.environ.get("MODO_ARQ", "/home/gama/bombas-manual")


TOLERA_LEITURA_S = int(os.environ.get("TOLERA_LEITURA_S", "300"))


def soc_valido(soc) -> bool:
    """O LUNA nunca opera em 0 %: 0 (ou acima de 100) é resposta ruim do logger, não a bateria."""
    return soc is not None and 0 < soc <= 100


def segurar(estado: str, agora_s: float, ultima_leitura_ok_s, tolera_s: int = None):
    """Sem leitura válida: mantém o estado atual dentro do prazo. Devolve (estado, motivo) ou None (prazo vencido)."""
    tolera_s = TOLERA_LEITURA_S if tolera_s is None else tolera_s
    if ultima_leitura_ok_s is None:
        return None
    sem = agora_s - ultima_leitura_ok_s
    if sem >= tolera_s:
        return None
    return estado, f"sem leitura válida há {sem:.0f} s: mantém (limite {tolera_s} s)"


RELOGIO_CHECK = os.environ.get("RELOGIO_CHECK", "1") == "1"
_relogio_ok = not RELOGIO_CHECK


def relogio_confirmado() -> bool:
    """True depois que o relógio do sistema foi acertado pela internet nesta execução (fica travado em True)."""
    global _relogio_ok
    if not _relogio_ok:
        try:
            r = subprocess.run(["timedatectl", "show", "-p", "NTPSynchronized", "--value"],
                               capture_output=True, text=True, timeout=3)
            _relogio_ok = r.stdout.strip() == "yes"
        except Exception:
            pass
    return _relogio_ok


def modo_manual(di_bits) -> bool:
    """Bombas fora do automático: chave no quadro (se cabeada) ou arquivo de sinalização."""
    if MODO_DI and di_bits is not None:
        return bool((di_bits >> (MODO_DI - 1)) & 1)
    return os.path.exists(MODO_ARQ)


def decidir(regra: Regra, estado: str, soc, hora_min: int, ultima_manobra_s: float, agora_s: float,
            leitura_ok: bool, partidas_hoje: int = 0):
    """Regra pura e determinística. Devolve (novo_estado, motivo)."""
    if not leitura_ok or soc is None:
        return "OFF", "sem leitura válida do logger"
    janela = regra.na_janela(hora_min)
    if estado == "ON":
        if soc <= regra.para:
            return "OFF", f"SOC {soc:.1f}% <= {regra.para:.0f}%"
        if not janela:
            return "OFF", f"fora da janela {regra.ini}-{regra.fim}"
        return "ON", "mantém"
    # estado OFF
    if not janela:
        return "OFF", "fora da janela"
    if soc < regra.arma:
        return "OFF", f"SOC {soc:.1f}% < {regra.arma:.0f}%"
    if agora_s - ultima_manobra_s < regra.min_entre:
        return "OFF", "aguardando intervalo mínimo entre manobras"
    if regra.max_partidas and partidas_hoje >= regra.max_partidas:
        return "OFF", f"limite de {regra.max_partidas} partidas no dia"
    return "ON", f"SOC {soc:.1f}% >= {regra.arma:.0f}% e janela"


# ── Modbus TCP mínimo (quadros montados à mão) ──
class Modbus:
    def __init__(self, host, unit):
        self.host, self.unit, self.tid = host, unit, 1

    def _tx(self, pdu: bytes) -> bytes:
        self.tid = self.tid % 60000 + 1
        with socket.create_connection((self.host, 502), timeout=5) as s:
            s.sendall(struct.pack(">HHHB", self.tid, 0, len(pdu) + 1, self.unit) + pdu)
            r = s.recv(300)
        if len(r) < 9:
            raise RuntimeError("resposta curta")
        if r[7] & 0x80:
            raise RuntimeError(f"exceção Modbus {r[8]}")
        return r[7:]

    def holding(self, addr, n):
        return self._tx(struct.pack(">BHH", 3, addr, n))[2:]

    def bits(self, fc, addr, n):
        return self._tx(struct.pack(">BHH", fc, addr, n))[2]

    def coil(self, addr, valor):
        return self._tx(struct.pack(">BHH", 5, addr, valor))


def ler_soc(sl: Modbus):
    return struct.unpack(">H", sl.holding(40515, 1))[0] / 10


def armar(ws: Modbus, canal: int):
    ws.coil(0x0200 + canal, FLASH_DS)          # Flash ON 300 s (re-armado a cada ciclo)


def desligar(ws: Modbus, canal: int):
    ws.coil(canal, 0x0000)                     # OFF imediato


def reles(ws: Modbus) -> int:
    return ws.bits(1, 0, 8)


def entradas(ws: Modbus) -> int:
    return ws.bits(2, 0, 8)


def registrar(linha: dict):
    os.makedirs(os.path.dirname(CSV), exist_ok=True)
    novo = not os.path.exists(CSV)
    with open(CSV, "a") as f:
        if novo:
            f.write("hora,soc,estado,acao,rele,di1,motivo\n")
        f.write("{hora},{soc},{estado},{acao},{rele},{di1},{motivo}\n".format(**linha))
    sys.stdout.write(json.dumps(linha, ensure_ascii=False) + "\n"); sys.stdout.flush()


def carregar_estado() -> dict:
    """Formato v1: {"ultima_manobra_s": x}. v2 acrescenta "pocos": {...}."""
    try:
        with open(ESTADO_ARQ) as f:
            d = json.load(f)
    except Exception:
        d = {}
    p = d.get("pocos") or {}
    return {"bombas": float(d.get("ultima_manobra_s", 0.0)),
            "pocos": float(p.get("ultima_manobra_s", 0.0)),
            "pocos_dia": p.get("dia", ""), "pocos_partidas": int(p.get("partidas", 0))}


def salvar_estado(e: dict):
    os.makedirs(os.path.dirname(ESTADO_ARQ), exist_ok=True)
    with open(ESTADO_ARQ, "w") as f:
        json.dump({"ultima_manobra_s": e["bombas"],
                   "pocos": {"ultima_manobra_s": e["pocos"], "dia": e["pocos_dia"], "partidas": e["pocos_partidas"]}}, f)


def main():
    ws, sl = Modbus(WS_HOST, 1), Modbus(SL_HOST, 0)
    cargas = ([BOMBAS] if BOMBAS_ATIVO else []) + ([POCOS] if POCOS_ATIVO else [])
    if not cargas:
        raise SystemExit("nenhuma carga ativa (BOMBAS_ATIVO=0 e POCOS_ATIVO=0)")
    estado = {r.nome: "OFF" for r in cargas}
    mem = carregar_estado()
    ultima_leitura_ok_s = None      # só conta leituras desta execução
    print(f"guarda {VERSAO}: " + "; ".join(
        f"{r.nome} relé {r.canal + 1} liga>={r.arma:.0f} desliga<={r.para:.0f} {r.ini}-{r.fim}" for r in cargas)
        + f"; manual: poços liga>={POCOS_MANUAL.arma:.0f} desliga<={POCOS_MANUAL.para:.0f} 24 h; "
        + (f"chave na entrada {MODO_DI}" if MODO_DI else f"arquivo {MODO_ARQ}"), flush=True)
    # Estado seguro na partida: relés abertos antes de qualquer leitura.
    for r in cargas:
        try:
            desligar(ws, r.canal)
        except Exception as e:
            print(f"partida: não consegui abrir o relé {r.canal + 1}:", e, flush=True)
    while True:
        t0 = time.time()
        agora = datetime.datetime.now()
        hoje = agora.strftime("%Y-%m-%d")
        if mem["pocos_dia"] != hoje:
            mem["pocos_dia"], mem["pocos_partidas"] = hoje, 0
        soc, ok, motivo_leitura = None, False, ""
        try:
            soc = ler_soc(sl)
            if soc_valido(soc):
                ok, ultima_leitura_ok_s = True, t0
            else:
                motivo_leitura = f"SOC {soc:.1f}% inválido"
        except Exception as e:
            motivo_leitura = str(e)[:60]
        try:
            di_agora = entradas(ws) if MODO_DI else None
        except Exception:
            di_agora = None
        manual = modo_manual(di_agora)
        relogio = relogio_confirmado()
        partes, acoes, mudou = ["modo: manual" if manual else "modo: automático"], [], False
        for r in cargas:
            partidas = mem["pocos_partidas"] if r is POCOS else 0
            regra = POCOS_MANUAL if (manual and r is POCOS) else r
            if not relogio:
                novo, motivo = "OFF", "relógio do Pi sem confirmação pela internet"
            elif manual and r is BOMBAS:
                novo, motivo = "OFF", "bombas fora do automático"
            elif not ok and segurar(estado[r.nome], t0, ultima_leitura_ok_s):
                novo, motivo = segurar(estado[r.nome], t0, ultima_leitura_ok_s)
            else:
                novo, motivo = decidir(regra, estado[r.nome], soc if ok else None, agora.hour * 60 + agora.minute, mem[r.nome], t0, ok, partidas)
            if not ok:
                motivo = f"{motivo} ({motivo_leitura})"
            acao = "-"
            try:
                if novo == "ON":
                    armar(ws, r.canal); acao = "ARMA" if estado[r.nome] == "ON" else "LIGA"
                else:
                    if estado[r.nome] == "ON" or (reles(ws) >> r.canal) & 1:
                        desligar(ws, r.canal); acao = "DESLIGA"
                if novo != estado[r.nome]:
                    mem[r.nome] = t0; mudou = True
                    if r is POCOS and novo == "ON":
                        mem["pocos_partidas"] += 1
                estado[r.nome] = novo
            except Exception as e:
                motivo = f"{motivo}; relé: {str(e)[:50]}"
            partes.append(f"{r.nome}: {motivo}")
            acoes.append(f"{r.nome[0].upper()}:{acao}")
        if mudou:
            salvar_estado(mem)
        try:
            rl, di = reles(ws), entradas(ws)
            rele = format(rl & 0b11, "02b")[::-1]   # "10" = relé 1 fechado, relé 2 aberto
            di12 = format(di & 0b11, "02b")[::-1]
        except Exception as e:
            rele, di12 = "?", "?"
            partes.append(f"leitura do relé: {str(e)[:40]}")
        # Colunas mantidas da v1 (estado, rele, di1 agora valem para os dois canais: "bombas/poços").
        registrar({"hora": agora.strftime("%Y-%m-%d %H:%M:%S"), "soc": soc if ok else "",
                   "estado": "/".join(estado[r.nome] for r in cargas), "acao": " ".join(acoes),
                   "rele": rele, "di1": di12, "motivo": " | ".join(partes).replace(",", ";")})
        time.sleep(max(1, CICLO_S - (time.time() - t0)))


if __name__ == "__main__":
    main()
