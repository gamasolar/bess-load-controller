# Guarda v2.3 na configuração do Piscinão: só a rede dos poços, no relé 1 (canal 0).
import os, sys, importlib, tempfile, struct
os.environ.update({"BOMBAS_ATIVO": "0", "POCOS_CANAL": "0", "POCOS_LIGA": "60", "POCOS_PARA": "35",
                   "POCOS_INI": "00:00", "POCOS_FIM": "24:00", "POCOS_MAX_PARTIDAS": "3", "POCOS_MIN_ENTRE": "30",
                   "RELOGIO_CHECK": "0", "MODO_ARQ": "/nao/existe"})
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
g = importlib.import_module("guarda")
def ok(c, msg):
    assert c, msg; print("ok -", msg)
P, d, H, T = g.POCOS, g.decidir, (lambda hh, mm=0: hh * 60 + mm), 100_000.0
ok(not g.BOMBAS_ATIVO and P.canal == 0, "Piscinão: sem bombas, rede dos poços no relé 1")
ok(d(P, "OFF", 60, H(2), 0, T, True)[0] == "ON", "rede liga com 60% a qualquer hora (24 h)")
ok(d(P, "ON", 36, H(3), 0, T, True)[0] == "ON" and d(P, "ON", 35, H(3), 0, T, True)[0] == "OFF", "rede para em 35%")
ok(d(P, "OFF", 59, H(10), 0, T, True)[0] == "OFF", "entre 35 e 60 não religa (sem vaivém)")
# ciclo completo com relé e logger falsos: liga, renova, desliga no piso, grava só o canal 0
tmp = tempfile.mkdtemp(); g.CSV = tmp + "/g.csv"; g.ESTADO_ARQ = tmp + "/e.json"
socs = iter([92, 92, 40, 35, 35]); escritas = []
class Fake:
    def __init__(s, host, unit): pass
    def holding(s, a, n): return struct.pack(">H", int(next(socs) * 10))
    def coil(s, a, v): escritas.append((a, v))
    def bits(s, fc, a, n): return 0
g.Modbus = Fake
n = {"c": 0}
def dorme(_):
    n["c"] += 1
    if n["c"] >= 4: raise SystemExit
g.time.sleep = dorme
try: g.main()
except SystemExit: pass
linhas = open(g.CSV).read().strip().splitlines()[1:]
print("\n".join(linhas))
ok([l.split(",")[3] for l in linhas] == ["P:LIGA", "P:ARMA", "P:ARMA", "P:DESLIGA"], "liga em 92, renova em 92 e 40, desliga no piso de 35")
ok(all(a in (0x0000, 0x0200) for a, _ in escritas), "só escreve no relé 1 (coil 0 e Flash ON 0x0200), nunca no relé 2")
ok((0x0000, 0x0000) == escritas[0], "na partida abre o relé 1 antes de tudo")
