import os, sys, importlib
os.environ.update({"SOC_ARMA": "36", "SOC_PARA": "25", "HORA_INI": "07:00", "HORA_FIM": "19:00"})
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
g = importlib.import_module("guarda")
B, P, d = g.BOMBAS, g.POCOS, g.decidir
H = lambda hh, mm=0: hh * 60 + mm
T = 100_000.0
def ok(c, msg):
    assert c, msg; print("ok -", msg)
ok(d(P, "OFF", 59.9, H(9), 0, T, True)[0] == "OFF", "poços não ligam abaixo de 60")
ok(d(P, "OFF", 60, H(9), 0, T, True)[0] == "ON", "poços ligam em 60 de dia")
ok(d(P, "OFF", 95, H(6, 59), 0, T, True)[0] == "OFF", "poços não ligam antes das 07:00")
ok(d(P, "ON", 95, H(18, 30), 0, T, True)[0] == "OFF", "poços desligam às 18:30 (só de dia)")
ok(d(P, "ON", 55, H(12), 0, T, True)[0] == "ON", "poços seguem ligados entre 50 e 60 (sem vaivém)")
ok(d(P, "ON", 50, H(12), 0, T, True)[0] == "OFF", "poços desligam em 50")
ok(d(P, "OFF", 70, H(12), T - 600, T, True)[0] == "OFF", "poços esperam 30 min entre manobras")
ok(d(P, "OFF", 70, H(12), 0, T, True, 3)[0] == "OFF", "poços param depois de 3 partidas no dia")
ok(d(P, "ON", 90, H(12), 0, T, False)[0] == "OFF", "sem leitura do logger: poços desligam")
ok(d(B, "ON", 26, H(17), 0, T, True)[0] == "ON" and d(B, "ON", 25, H(17), 0, T, True)[0] == "OFF", "bombas desligam em 25 (drop-in)")
ok(d(B, "OFF", 35.9, H(9), 0, T, True)[0] == "OFF" and d(B, "OFF", 36, H(9), 0, T, True)[0] == "ON", "bombas ligam em 36")
ok(d(B, "OFF", 90, H(6, 59), 0, T, True)[0] == "OFF" and d(B, "OFF", 90, H(7), 0, T, True)[0] == "ON", "bombas só a partir das 07:00")
ok(d(B, "ON", 90, H(18, 59), 0, T, True)[0] == "ON" and d(B, "ON", 90, H(19), 0, T, True)[0] == "OFF", "bombas param às 19:00")
ok(d(B, "OFF", 50, H(12), T - 600, T, True)[0] == "OFF", "bombas esperam 30 min entre manobras")
ok(P.para > B.para, "piso dos poços acima do das bombas")
try:
    g.Regra("x", 1, 50, 50, "07:00", "18:30", 30, 3); ok(False, "faixa inválida")
except ValueError:
    ok(True, "rejeita desliga >= liga")
M = g.POCOS_MANUAL
ok(d(M, "OFF", 60, H(2), 0, T, True)[0] == "ON", "manual: poços ligam de madrugada com sobra (60)")
ok(d(M, "ON", 31, H(23), 0, T, True)[0] == "ON" and d(M, "ON", 30, H(23), 0, T, True)[0] == "OFF", "manual: poços param no SOC mínimo (30)")
ok(M.para < P.para, "manual: piso noturno dos poços abaixo do diurno, acima da reserva de ~21 %")
import tempfile; f = tempfile.mktemp(); g.MODO_ARQ = f
ok(not g.modo_manual(None), "sem arquivo: automático")
open(f, "w").close(); ok(g.modo_manual(None), "com arquivo: manual"); os.remove(f)
g.MODO_DI = 3
ok(g.modo_manual(0b100) and not g.modo_manual(0b011), "chave na entrada 3 manda no modo")

# trava do relógio (v2.2)
class R:  # resultado falso do subprocess
    def __init__(self, out): self.stdout = out
seq = iter(["no\n", "no\n", "yes\n"])
chamadas = []
def falso(*a, **k):
    chamadas.append(a); return R(next(seq))
g.subprocess.run = falso
g._relogio_ok = False
ok(not g.relogio_confirmado() and not g.relogio_confirmado(), "relógio sem confirmação: trava ativa")
ok(g.relogio_confirmado(), "relógio confirmado pela internet: trava solta")
n = len(chamadas)
ok(g.relogio_confirmado() and len(chamadas) == n, "confirmado uma vez, não pergunta de novo (queda de internet depois não para as cargas)")
def quebra(*a, **k): raise FileNotFoundError("timedatectl")
g.subprocess.run = quebra; g._relogio_ok = False
ok(not g.relogio_confirmado(), "sem timedatectl: trava continua (falha segura = desligado)")

# leitura do SOC (v2.4)
ok(not g.soc_valido(0.0) and not g.soc_valido(None) and not g.soc_valido(100.1), "SOC 0, vazio ou >100 é leitura inválida")
ok(g.soc_valido(0.1) and g.soc_valido(36) and g.soc_valido(100), "SOC entre 0 e 100 vale")
ok(g.segurar("ON", T, T - 30, 300) == ("ON", "sem leitura válida há 30 s: mantém (limite 300 s)"), "leitura ruim por 30 s: bomba ligada segue ligada")
ok(g.segurar("OFF", T, T - 120, 300)[0] == "OFF", "leitura ruim: carga desligada não liga")
ok(g.segurar("ON", T, T - 300, 300) is None, "5 min sem leitura válida: deixa a regra desligar")
ok(g.segurar("ON", T, None, 300) is None, "sem nenhuma leitura válida desde a partida: desliga na hora")
ok(d(B, "ON", None, H(12), 0, T, False)[0] == "OFF", "regra sem leitura continua desligando (prazo vencido)")
