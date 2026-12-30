# Guarda v2.5: ordem remota (cliente pelo WhatsApp, gama-agentes docs/14). Configuração da Barragem.
import os, sys, importlib, tempfile, struct, json, datetime
os.environ.update({"SOC_ARMA": "36", "SOC_PARA": "25", "HORA_INI": "07:00", "HORA_FIM": "19:00",
                   "POCOS_LIGA": "60", "POCOS_PARA": "50", "POCOS_INI": "07:00", "POCOS_FIM": "18:30",
                   "RELOGIO_CHECK": "0", "MODO_ARQ": "/nao/existe"})
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
g = importlib.import_module("guarda")


def ok(c, msg):
    assert c, msg; print("ok -", msg)


tz = datetime.timezone(datetime.timedelta(hours=-3))
AGORA = datetime.datetime(2026, 12, 23, 22, 0, tzinfo=tz)

# ── regra pura ──
v, ov, do = g.ordem_vigente, g.ordem_vigente, g.decidir_ordem
ok(v(None, AGORA, []) == (None, None), "sem ordem: a regra manda")
ok(v({"acao": "girar", "id": "a"}, AGORA, [])[1] == "invalida", "ação desconhecida é ignorada")
ok(v({"acao": "ligar", "id": " "}, AGORA, [])[1] == "invalida", "ordem sem id é ignorada")
ok(v({"acao": "ligar", "id": "a", "em": "2026-12-23T11:00:00-03:00"}, AGORA, ["a"])[1] == "concluida", "ordem já concluída não volta")
ok(v({"acao": "desligar", "id": "b", "ate": "2026-12-24T06:00:00-03:00"}, AGORA, [])[1] == "vigente", "desligar até amanhã 06:00 vale hoje à noite")
ok(v({"acao": "desligar", "id": "b", "ate": "2026-12-23T21:59:00-03:00"}, AGORA, [])[1] == "expirada", "desligar com prazo vencido: a regra volta")
ok(v({"acao": "desligar", "id": "b", "ate": "amanhã"}, AGORA, [])[1] == "invalida", "prazo ilegível é ignorado")
ok(v({"acao": "desligar", "id": "z", "ate": "2026-12-24T09:00:00Z"}, AGORA, [])[1] == "vigente", "prazo com Z (UTC) vale em qualquer Python")
ok(v({"acao": "ligar", "id": "e1"}, AGORA, [])[1] == "invalida", "ligar sem hora (em) não vale")
ok(v({"acao": "ligar", "id": "e2", "em": "2026-12-22T21:00:00-03:00"}, AGORA, [])[1] == "expirada", "ligar de mais de 24 h expira")
ok(v({"acao": "ligar", "id": "e3", "em": "2026-12-23T12:00:00Z"}, AGORA, [])[1] == "vigente", "ligar de hoje vale")
ok(do({"acao": "desligar", "id": "c"}, 25, 90, True)[0] == "OFF", "desligar sem prazo: desligada mesmo com bateria cheia")
ok("até nova ordem" in do({"acao": "desligar", "id": "c"}, 25, 90, True)[1], "motivo diz que é até nova ordem")
ok(do({"acao": "desligar", "id": "c"}, 25, None, False)[0] == "OFF", "desligar vale sem leitura")
ok(do({"acao": "ligar", "id": "d", "em": "2026-12-23T11:00:00-03:00"}, 25, 26, True) == ("ON", "ordem d: ligada até o piso 25%", False), "ligar acima do piso liga")
ok(do({"acao": "ligar", "id": "d", "em": "2026-12-23T11:00:00-03:00"}, 25, 25, True)[0::2] == ("OFF", True), "ligar no piso: desliga e conclui")
ok(do({"acao": "ligar", "id": "d", "em": "2026-12-23T11:00:00-03:00"}, 25, None, False)[0::2] == ("OFF", False), "ligar sem leitura: desligada, ordem segue esperando")

# ── ciclo completo com relé e logger falsos ──
tmp = tempfile.mkdtemp()
g.CSV, g.ESTADO_ARQ = tmp + "/g.csv", tmp + "/e.json"
g.ORDEM_ARQ, g.ORDEM_ESTADO_ARQ = tmp + "/ordem.json", tmp + "/ordem.estado.json"
escritas = []


def rodar(socs, ordens, ciclos, hora=(22, 0), manter_estado=False, depois_do_1o=None):
    """Roda `ciclos` voltas do main() às `hora` com os SOC dados; devolve as linhas do CSV desta rodada.
    Cada cenário começa sem manobras recentes, salvo `manter_estado` (ordens concluídas antes)."""
    global escritas
    escritas = []
    if not manter_estado and os.path.exists(g.ESTADO_ARQ):
        os.remove(g.ESTADO_ARQ)
    if os.path.exists(g.CSV):
        os.remove(g.CSV)
    if ordens is None:
        if os.path.exists(g.ORDEM_ARQ):
            os.remove(g.ORDEM_ARQ)
    else:
        with open(g.ORDEM_ARQ, "w") as f:
            f.write(ordens if isinstance(ordens, str) else json.dumps(ordens))
    it = iter(socs)
    reles = {"v": 0}

    class Fake:
        def __init__(s, host, unit): pass
        def holding(s, a, n): return struct.pack(">H", int(next(it) * 10))
        def coil(s, a, val):
            escritas.append((a, val))
            canal = a - 0x0200 if a >= 0x0200 else a
            reles["v"] = (reles["v"] | (1 << canal)) if (a >= 0x0200 or val) else (reles["v"] & ~(1 << canal))
        def bits(s, fc, a, n): return reles["v"] if fc == 1 else 0

    class Hora(datetime.datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.datetime(2026, 12, 23, hora[0], hora[1])
    g.datetime.datetime = Hora
    g.Modbus = Fake
    n = {"c": 0}

    def dorme(_):
        n["c"] += 1
        if n["c"] == 1 and depois_do_1o is not None:
            with open(g.ORDEM_ARQ, "w") as f:
                json.dump(depois_do_1o, f)
        if n["c"] >= ciclos:
            raise SystemExit
    g.time.sleep = dorme
    try:
        g.main()
    except SystemExit:
        pass
    finally:
        g.datetime.datetime = datetime.datetime
    return [l.split(",") for l in open(g.CSV).read().strip().splitlines()[1:]]


# 1. noite, sem ordem: nada liga (fora da janela)
l = rodar([80, 80], None, 2)
ok([x[3] for x in l] == ["B:- P:-", "B:- P:-"], "22h sem ordem: bombas e poços ficam desligados")

# 2. noite, ordem de ligar as bombas: liga, segue até o piso de 25, conclui, a regra volta
l = rodar([80, 40, 25.5, 25, 60], {"bombas": {"acao": "ligar", "id": "o1", "em": "2026-12-23T11:00:00-03:00", "por": "Daniel (WhatsApp)"}}, 5)
ok([x[3] for x in l] == ["B:LIGA P:-", "B:ARMA P:-", "B:ARMA P:-", "B:DESLIGA P:-", "B:- P:-"],
   "ordem de ligar à noite: liga, fica até o piso de 25 e desliga")
ok("ordem o1 concluída" in l[3][6] and "o1" in json.load(open(g.ESTADO_ARQ))["ordens_concluidas"], "no piso a ordem acaba e fica registrada")
ok("fora da janela" in l[4][6], "depois do piso a regra volta a mandar (fora da janela, segue desligada)")
est = json.load(open(g.ORDEM_ESTADO_ARQ))
ok(est["cargas"]["bombas"]["situacao"] == "concluida", "estado das ordens diz que a ordem foi concluída")

# 3. a mesma ordem gravada de novo (o servidor não apagou) não religa
l = rodar([80, 80], {"bombas": {"acao": "ligar", "id": "o1", "em": "2026-12-23T11:00:00-03:00"}}, 2, manter_estado=True)
ok([x[3] for x in l] == ["B:- P:-", "B:- P:-"], "ordem concluída não religa quando a bateria sobe")

# 4. ordem para as duas cargas: não partem no mesmo ciclo
l = rodar([90, 90, 90], {"bombas": {"acao": "ligar", "id": "o2", "em": "2026-12-23T11:00:00-03:00"}, "pocos": {"acao": "ligar", "id": "o3", "em": "2026-12-23T11:00:00-03:00"}}, 3)
ok([x[3] for x in l][:2] == ["B:LIGA P:-", "B:ARMA P:LIGA"], "duas ordens de ligar: os poços partem 30 s depois das bombas")
ok("aguardando a outra carga partir" in l[0][6], "o motivo explica a espera")

# 5. de dia, ordem de desligar até amanhã: a regra ligaria (SOC 90, janela), a ordem segura desligado
l = rodar([90, 90], {"bombas": {"acao": "desligar", "id": "o4", "ate": "2026-12-24T06:00:00-03:00"}}, 2, hora=(12, 0))
ok([x[3].split()[0] for x in l] == ["B:-", "B:-"], "desligar até amanhã: bombas não ligam ao meio-dia com 90 %")
ok("desligada até 24/12 06:00" in l[0][6], "o motivo mostra até quando")
ok(l[0][3].split()[1] == "P:LIGA", "a ordem das bombas não mexe nos poços")

# 6. ordem de desligar sem prazo com as bombas ligadas pela regra: abre o relé
l = rodar([90, 90], {"bombas": {"acao": "desligar", "id": "o5"}}, 2, hora=(12, 0))
ok(all(x[3].startswith("B:-") for x in l) and all(x[4][0] == "0" for x in l), "desligar até nova ordem: relé das bombas aberto com bateria cheia ao meio-dia")
ok(l[0][3] == "B:- P:LIGA", "e os poços seguem a regra deles")

# 6b. bombas ligadas pela regra e a ordem de desligar chega no meio: abre o relé no ciclo seguinte
l = rodar([90, 90, 90], None, 3, hora=(12, 0), depois_do_1o={"bombas": {"acao": "desligar", "id": "o8"}})
ok([x[3].split()[0] for x in l] == ["B:LIGA", "B:DESLIGA", "B:-"], "ordem de desligar com a bomba rodando: abre o relé em até 30 s")
ok(escritas.count((0x0000, 0x0000)) >= 2, "o desligamento é um OFF imediato no relé 1 (não espera o dead-man)")

# 6c. bombas no manual (poço baixo): ordem de ligar não liga; o estado publica o modo
mf = tmp + "/bombas-manual"; open(mf, "w").close(); g.MODO_ARQ = mf
l = rodar([90, 90], {"bombas": {"acao": "ligar", "id": "o9", "em": "2026-12-23T11:00:00-03:00"}}, 2, hora=(12, 0))
ok(all(x[3].startswith("B:-") for x in l) and "manual" in l[0][6], "bombas no manual: a ordem de ligar não liga")
ok(json.load(open(g.ORDEM_ESTADO_ARQ))["manual"] is True, "o estado das ordens diz que as bombas estão no manual")
os.remove(mf); g.MODO_ARQ = "/nao/existe"

# 7. arquivo ilegível e carga que a planta não tem: a regra manda e o motivo avisa
l = rodar([90], "{isto não é json", 1, hora=(12, 0))
ok(l[0][3] == "B:LIGA P:LIGA" and "ordem ilegível" in l[0][6], "ordem ilegível: a regra manda e o log avisa")
l = rodar([90], {"bomba100cv": {"acao": "ligar", "id": "o6", "em": "2026-12-23T11:00:00-03:00"}}, 1, hora=(12, 0))
ok(json.load(open(g.ORDEM_ESTADO_ARQ))["cargas"]["bomba100cv"]["situacao"] == "invalida", "carga que a planta não tem: ordem ignorada")

# 8. trava do relógio vale por cima da ordem
g._relogio_ok, g.RELOGIO_CHECK = False, True
g.subprocess.run = lambda *a, **k: (_ for _ in ()).throw(FileNotFoundError())
l = rodar([90], {"bombas": {"acao": "ligar", "id": "o7", "em": "2026-12-23T11:00:00-03:00"}}, 1)
ok(l[0][3] == "B:- P:-" and "relógio" in l[0][6], "relógio sem confirmação: nem a ordem liga")
print("todas as verificações da ordem remota passaram")
