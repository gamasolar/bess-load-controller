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

Ordem remota (v2.5, 23/12/2026) — o cliente pelo WhatsApp (gama-agentes docs/14), decisão do operador:
  o servidor grava ORDEM_ARQ (JSON, uma entrada por carga: {"acao", "id", "por", "em", "ate"}) e a
  guarda segue a ordem no lugar da regra daquela carga:
  · ligar   : liga já, a qualquer hora, sem esperar o limiar de liga, o intervalo nem o limite de
              partidas, e fica ligada até o PISO da regra da carga (o mesmo SOC de desliga). No piso
              desliga, a ordem acaba (o id vai para a lista de concluídas) e a regra volta a mandar.
  · desligar: desligada até "ate" (ISO com fuso; depois a regra volta) ou, sem "ate", até nova ordem.
  Bombas fora do automático (modo manual: poço/reservatório baixo) não ligam nem por ordem. Uma ordem de
  ligar vale no máximo ORDEM_LIGAR_MAX_H (24 h) desde "em": depois expira (protege contra ordem velha
  que voltasse a valer se a memória das concluídas se perdesse).
  Continua valendo por cima de qualquer ordem: relógio sem confirmação não liga nada; leitura inválida
  segue a tolerância de TOLERA_LEITURA_S e depois desliga; dead-man de 300 s; partida com relés
  abertos. Duas cargas não partem no mesmo ciclo por ordem (a segunda espera 30 s). Ordem ilegível,
  de carga que a planta não tem ou com ação desconhecida é ignorada (a regra manda) e aparece no
  motivo. O que a guarda fez com cada ordem vai para ORDEM_ESTADO_ARQ, que o servidor lê.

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
VERSAO = "v2.5-20261223"
ORDEM_ARQ = os.environ.get("ORDEM_ARQ", "/home/gama/ordem.json")
ORDEM_ESTADO_ARQ = os.environ.get("ORDEM_ESTADO_ARQ", "/var/lib/bess/ordem.estado.json")
ACOES_ORDEM = ("ligar", "desligar")
ORDEM_LIGAR_MAX_H = float(os.environ.get("ORDEM_LIGAR_MAX_H", "24"))
MAX_CONCLUIDAS = 50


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


def ler_ordens(caminho: str = None):
    """Devolve (ordens por carga, erro). Arquivo ausente = nenhuma ordem, sem erro."""
    caminho = caminho or ORDEM_ARQ
    try:
        with open(caminho) as f:
            d = json.load(f)
    except FileNotFoundError:
        return {}, None
    except Exception as e:
        return {}, f"ordem ilegível: {str(e)[:40]}"
    if not isinstance(d, dict):
        return {}, "ordem ilegível: não é um objeto"
    return d, None


def _quando(texto):
    """ISO 8601 com fuso → datetime com fuso; sem fuso vale a hora local do Pi."""
    t = str(texto).strip()
    if t.endswith("Z"):                 # fromisoformat só aceita "Z" a partir do Python 3.11
        t = t[:-1] + "+00:00"
    t = datetime.datetime.fromisoformat(t)
    return t if t.tzinfo else t.astimezone()


def ordem_vigente(ordem, agora: datetime.datetime, concluidas):
    """A ordem desta carga, se vale agora. Devolve (ordem | None, situação para o estado/log)."""
    if ordem is None:
        return None, None
    if not isinstance(ordem, dict) or ordem.get("acao") not in ACOES_ORDEM or not str(ordem.get("id") or "").strip():
        return None, "invalida"
    if ordem["id"] in concluidas:
        return None, "concluida"
    if ordem.get("ate"):
        try:
            ate = _quando(ordem["ate"])
        except Exception:
            return None, "invalida"
        if ordem["acao"] == "desligar" and agora >= ate:
            return None, "expirada"
    if ordem["acao"] == "ligar":
        try:
            em = _quando(ordem.get("em"))
        except Exception:
            return None, "invalida"     # ligar sem hora não tem prazo: não vale
        if (agora - em).total_seconds() > ORDEM_LIGAR_MAX_H * 3600:
            return None, "expirada"
    return ordem, "vigente"


def _hora_curta(texto) -> str:
    try:
        return _quando(texto).astimezone().strftime("%d/%m %H:%M")
    except Exception:
        return str(texto)


def decidir_ordem(ordem: dict, piso: float, soc, leitura_ok: bool):
    """Regra pura da ordem remota. Devolve (novo_estado, motivo, concluiu)."""
    quem = f" ({ordem.get('por')})" if ordem.get("por") else ""
    if ordem["acao"] == "desligar":
        ate = f"até {_hora_curta(ordem['ate'])}" if ordem.get("ate") else "até nova ordem"
        return "OFF", f"ordem {ordem['id']}: desligada {ate}{quem}", False
    if not leitura_ok or soc is None:
        return "OFF", f"ordem {ordem['id']}: sem leitura válida do logger", False
    if soc <= piso:
        return "OFF", f"ordem {ordem['id']} concluída: SOC {soc:.1f}% <= piso {piso:.0f}%", True
    return "ON", f"ordem {ordem['id']}: ligada até o piso {piso:.0f}%{quem}", False


def gravar_estado_ordens(estado: dict, caminho: str = None):
    caminho = caminho or ORDEM_ESTADO_ARQ
    os.makedirs(os.path.dirname(caminho), exist_ok=True)
    tmp = caminho + ".tmp"
    with open(tmp, "w") as f:
        json.dump(estado, f, ensure_ascii=False)
    os.replace(tmp, caminho)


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
            "pocos_dia": p.get("dia", ""), "pocos_partidas": int(p.get("partidas", 0)),
            "concluidas": [str(x) for x in (d.get("ordens_concluidas") or [])][-MAX_CONCLUIDAS:]}


def salvar_estado(e: dict):
    """Grava num temporário e troca: uma queda de energia no meio não deixa o arquivo pela metade."""
    os.makedirs(os.path.dirname(ESTADO_ARQ), exist_ok=True)
    tmp = ESTADO_ARQ + ".tmp"
    with open(tmp, "w") as f:
        json.dump({"ultima_manobra_s": e["bombas"],
                   "pocos": {"ultima_manobra_s": e["pocos"], "dia": e["pocos_dia"], "partidas": e["pocos_partidas"]},
                   "ordens_concluidas": e.get("concluidas", [])[-MAX_CONCLUIDAS:]}, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, ESTADO_ARQ)


def main():
    ws, sl = Modbus(WS_HOST, 1), Modbus(SL_HOST, 0)
    cargas = ([BOMBAS] if BOMBAS_ATIVO else []) + ([POCOS] if POCOS_ATIVO else [])
    if not cargas:
        raise SystemExit("nenhuma carga ativa (BOMBAS_ATIVO=0 e POCOS_ATIVO=0)")
    estado = {r.nome: "OFF" for r in cargas}
    mem = carregar_estado()
    ultima_leitura_ok_s = None      # só conta leituras desta execução
    estado_ordens_antes = None
    print(f"guarda {VERSAO}: " + "; ".join(
        f"{r.nome} relé {r.canal + 1} liga>={r.arma:.0f} desliga<={r.para:.0f} {r.ini}-{r.fim}" for r in cargas)
        + f"; manual: poços liga>={POCOS_MANUAL.arma:.0f} desliga<={POCOS_MANUAL.para:.0f} 24 h; "
        + (f"chave na entrada {MODO_DI}" if MODO_DI else f"arquivo {MODO_ARQ}")
        + f"; ordens remotas em {ORDEM_ARQ}", flush=True)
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
        ordens, erro_ordem = ler_ordens()
        if erro_ordem:
            partes.append(erro_ordem)
        estado_ordens, partiu_por_ordem = {}, False
        agora_tz = agora.astimezone()
        nomes = {r.nome for r in cargas}
        for nome in ordens:
            if nome not in nomes:
                estado_ordens[nome] = {"id": str((ordens[nome] or {}).get("id") or "") if isinstance(ordens[nome], dict) else "",
                                       "situacao": "invalida", "motivo": "a planta não tem esta carga"}
        for r in cargas:
            partidas = mem["pocos_partidas"] if r is POCOS else 0
            regra = POCOS_MANUAL if (manual and r is POCOS) else r
            ordem, situacao = ordem_vigente(ordens.get(r.nome), agora_tz, mem["concluidas"])
            concluiu = False
            if not relogio:
                novo, motivo = "OFF", "relógio do Pi sem confirmação pela internet"
            elif ordem is not None and ordem["acao"] == "ligar" and manual and r is BOMBAS:
                novo, motivo = "OFF", f"ordem {ordem['id']}: bombas fora do automático (manual), não ligam por ordem"
            elif ordem is not None and ordem["acao"] == "desligar":
                novo, motivo, _ = decidir_ordem(ordem, r.para, soc if ok else None, ok)
            elif ordem is not None and not ok and segurar(estado[r.nome], t0, ultima_leitura_ok_s):
                novo, motivo = segurar(estado[r.nome], t0, ultima_leitura_ok_s)
                motivo = f"ordem {ordem['id']}: {motivo}"
            elif ordem is not None and estado[r.nome] == "OFF" and partiu_por_ordem:
                novo, motivo = "OFF", f"ordem {ordem['id']}: aguardando a outra carga partir"
            elif ordem is not None:
                novo, motivo, concluiu = decidir_ordem(ordem, r.para, soc if ok else None, ok)
                if concluiu:
                    mem["concluidas"] = (mem["concluidas"] + [ordem["id"]])[-MAX_CONCLUIDAS:]
                    mudou, situacao = True, "concluida"
            elif manual and r is BOMBAS:
                novo, motivo = "OFF", "bombas fora do automático"
            elif not ok and segurar(estado[r.nome], t0, ultima_leitura_ok_s):
                novo, motivo = segurar(estado[r.nome], t0, ultima_leitura_ok_s)
            else:
                novo, motivo = decidir(regra, estado[r.nome], soc if ok else None, agora.hour * 60 + agora.minute, mem[r.nome], t0, ok, partidas)
            if not ok:
                motivo = f"{motivo} ({motivo_leitura})"
            if ordens.get(r.nome) is not None:
                o = ordens[r.nome] if isinstance(ordens[r.nome], dict) else {}
                estado_ordens[r.nome] = {"id": str(o.get("id") or ""), "acao": o.get("acao"), "situacao": situacao,
                                         "motivo": motivo if (ordem is not None or concluiu) else situacao}
            acao = "-"
            try:
                if novo == "ON":
                    armar(ws, r.canal); acao = "ARMA" if estado[r.nome] == "ON" else "LIGA"
                    if acao == "LIGA" and ordem is not None:
                        partiu_por_ordem = True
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
        if (estado_ordens, manual) != estado_ordens_antes:
            try:
                gravar_estado_ordens({"em": agora_tz.isoformat(timespec="seconds"), "versao": VERSAO,
                                      "manual": manual, "cargas": estado_ordens})
                estado_ordens_antes = (estado_ordens, manual)
            except Exception as e:
                partes.append(f"estado das ordens: {str(e)[:40]}")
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
