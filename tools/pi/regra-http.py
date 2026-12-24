#!/usr/bin/env python3
"""Informa ao painel a regra que a guarda está aplicando (GET /regra.json) e o último estado do relé
e do contator que a guarda leu (GET /rele.json). Serve à Barragem e ao Piscinão.

Só leitura. Não fala com relé nem com o logger, não mexe na guarda e não precisa reiniciá-la.
Lê três coisas que já existem no Pi:
  1. o ambiente do serviço "guarda" (systemctl show), que é de onde a guarda tira os limites;
  2. a última linha de /var/lib/bess/guarda.csv (estado de cada carga, modo, SOC do último ciclo);
  3. o horário em que a guarda subiu, para avisar quando a regra foi alterada e ainda não vale;
  4. /var/lib/bess/guarda.estado.json (hora da última manobra de cada carga e partidas dos poços no dia),
     para a tela dizer quando a próxima manobra fica liberada.
GET /rele.json devolve a última leitura do relé e das entradas que a guarda gravou no guarda.csv, para o
painel mostrar o contator sem abrir uma segunda conexão ao relé (o relé do Piscinão perde a rede com
dois clientes; teste de 22–23/12/2026). Nada novo é lido do relé: é a linha que a guarda já escreveu.
GET /manobras.json?dias=N (1–31, padrão 2) devolve as manobras do guarda.csv (LIGA e DESLIGA de cada
carga), lendo o arquivo do fim para o começo só até o dia pedido.
Os padrões abaixo repetem os de /opt/bess/guarda.py (v2.1) para o caso de faltar a variável.
"""
import http.server, json, os, subprocess, time, hashlib, glob, datetime, urllib.parse

PORTA = int(os.environ.get("REGRA_PORTA", "8091"))
CSV = "/var/lib/bess/guarda.csv"
GUARDA_PY = "/opt/bess/guarda.py"
ESTADO = "/var/lib/bess/guarda.estado.json"
DROPINS = "/etc/systemd/system/guarda.service.d/*.conf"
PADRAO = {"SOC_ARMA": "85", "SOC_PARA": "60", "HORA_INI": "09:00", "HORA_FIM": "16:30", "MIN_ENTRE_MANOBRAS": "30",
          "POCOS_LIGA": "60", "POCOS_PARA": "50", "POCOS_INI": "07:00", "POCOS_FIM": "18:30", "POCOS_MIN_ENTRE": "30",
          "POCOS_MAX_PARTIDAS": "3", "POCOS_PARA_MANUAL": "30", "POCOS_ATIVO": "1"}


def sh(*args):
    return subprocess.run(args, capture_output=True, text=True, timeout=5).stdout.strip()


def ambiente():
    env = dict(PADRAO)
    for par in sh("systemctl", "show", "guarda", "-p", "Environment", "--value").split():
        if "=" in par:
            k, v = par.split("=", 1)
            env[k] = v
    return env


def cargas_ativas(env):
    """Cargas na ordem em que a guarda grava a coluna estado ("bombas/poços"), com o canal de cada uma."""
    c = []
    if env.get("BOMBAS_ATIVO", "1") == "1":
        c.append(("bombas", 0))
    if env.get("POCOS_ATIVO", "1") == "1":
        c.append(("pocos", int(env.get("POCOS_CANAL", "1"))))
    return c


def ler_ultima():
    with open(CSV, "rb") as f:
        f.seek(0, 2); f.seek(max(0, f.tell() - 4096))
        linhas = f.read().decode("utf-8", "replace").strip().splitlines()
    return linhas[-1].split(",", 6)


def ultima_linha(env=None):
    try:
        hora, soc, estado, acao, rele, di, motivo = ler_ultima()
        nomes = [n for n, _ in cargas_ativas(env or ambiente())]
        por_carga = dict(zip(nomes, estado.split("/")))
        return {"hora": hora, "soc": float(soc) if soc else None,
                "bombas": por_carga.get("bombas"), "pocos": por_carga.get("pocos"),
                "manual": motivo.startswith("modo: manual"), "idade_s": round(time.time() - os.path.getmtime(CSV))}
    except Exception as e:
        return {"erro": str(e)[:80]}


def bits(txt):
    """"10" -> [True, False]; "?" (a guarda não conseguiu ler) -> None."""
    return [c == "1" for c in txt] if txt and all(c in "01" for c in txt) else None


def rele():
    """Última leitura do relé e das entradas gravada pela guarda. Só lê o guarda.csv."""
    env = ambiente()
    try:
        hora, soc, estado, acao, rl, di, motivo = ler_ultima()
    except Exception as e:
        return {"erro": str(e)[:80]}
    reles, entradas = bits(rl.strip()), bits(di.strip())
    nomes = cargas_ativas(env)
    por_carga = dict(zip([n for n, _ in nomes], estado.split("/")))
    return {
        "hora": hora, "idade_s": round(time.time() - os.path.getmtime(CSV)),
        "ok": reles is not None and entradas is not None,
        "reles": reles, "entradas": entradas,
        # Na guarda, a entrada n é o retorno do contator do relé n.
        "cargas": {n: {"canal": c, "estado": por_carga.get(n)} for n, c in nomes},
    }


def memoria():
    """Mesma leitura de carregar_estado() da guarda. As partidas só contam se o dia gravado é hoje:
    a guarda zera a contagem na virada do dia mas só grava o arquivo na manobra seguinte."""
    try:
        with open(ESTADO) as f:
            d = json.load(f)
        p = d.get("pocos") or {}
        hoje = time.strftime("%Y-%m-%d")
        return {"bombas_ultima_s": float(d.get("ultima_manobra_s", 0.0)) or None,
                "pocos_ultima_s": float(p.get("ultima_manobra_s", 0.0)) or None,
                "pocos_partidas_hoje": int(p.get("partidas", 0)) if p.get("dia") == hoje else 0}
    except FileNotFoundError:
        return {"bombas_ultima_s": None, "pocos_ultima_s": None, "pocos_partidas_hoje": 0}
    except Exception as e:
        return {"erro": str(e)[:80]}


CARGA = {"B": "bombas", "P": "pocos"}
MAX_EVENTOS = 3000
# O Pi não tem relógio próprio: num reinício ele pode gravar algumas linhas com a hora velha até acertar
# pela internet. Por isso uma linha anterior ao corte não encerra a leitura; só uma sequência delas.
ANTIGAS_SEGUIDAS = 720   # ~6 h de ciclos de 30 s


def linhas_do_fim(caminho, bloco=65536):
    """Linhas do arquivo da última para a primeira, sem carregar o arquivo inteiro."""
    with open(caminho, "rb") as f:
        f.seek(0, 2)
        pos, resto = f.tell(), b""
        while pos > 0:
            ler = min(bloco, pos)
            pos -= ler
            f.seek(pos)
            partes = (f.read(ler) + resto).split(b"\n")
            resto = partes[0]
            for l in reversed(partes[1:]):
                if l.strip():
                    yield l.decode("utf-8", "replace")
        if resto.strip():
            yield resto.decode("utf-8", "replace")


def manobras(dias):
    """LIGA/DESLIGA do guarda.csv desde o começo do dia (hoje - dias + 1). v1 (só bombas): acao sem prefixo."""
    corte = (datetime.date.today() - datetime.timedelta(days=dias - 1)).strftime("%Y-%m-%d") + " 00:00:00"
    eventos, truncado, antigas = [], False, 0
    limite_futuro = (datetime.datetime.now() + datetime.timedelta(days=1)).strftime("%Y-%m-%d %H:%M:%S")
    for linha in linhas_do_fim(CSV):
        if linha.startswith("hora,"):
            continue
        campos = linha.split(",", 6)
        if len(campos) < 7:
            continue
        hora, soc, estado, acao, rele, di, motivo = campos
        if hora < corte:
            antigas += 1
            if antigas >= ANTIGAS_SEGUIDAS:
                break
            continue
        antigas = 0
        if hora > limite_futuro:
            continue
        partes = [p.strip() for p in motivo.split(" | ")]
        modo = "manual" if motivo.startswith("modo: manual") else "auto" if motivo.startswith("modo: automático") else None
        for tok in reversed(acao.split()):  # a lista inteira é invertida no fim
            letra, _, a = tok.rpartition(":")
            carga = CARGA.get(letra) if letra else "bombas"
            if a not in ("LIGA", "DESLIGA") or carga is None:
                continue
            m = next((p.split(":", 1)[1].strip() for p in partes if p.startswith(carga + ":")), motivo if not letra else "")
            eventos.append({"hora": hora, "carga": carga, "acao": a, "soc": float(soc) if soc else None,
                            "motivo": m.replace(";", ","), "modo": modo})
        if len(eventos) >= MAX_EVENTOS:
            truncado = True
            break
    eventos.reverse()
    eventos.sort(key=lambda e: e["hora"])   # estável: mantém bombas antes de poços no mesmo ciclo
    return {"desde": corte, "eventos": eventos, "truncado": truncado}


def montar():
    e = ambiente()
    num = lambda k: float(e[k])
    ativo = sh("systemctl", "is-active", "guarda")
    try:
        inicio = float(sh("systemctl", "show", "guarda", "-p", "ExecMainStartTimestamp", "--value", "--timestamp=unix").lstrip("@"))
    except ValueError:
        inicio = None
    pendente = inicio is not None and any(os.path.getmtime(p) > inicio for p in glob.glob(DROPINS))
    with open(GUARDA_PY, "rb") as f:
        sha = hashlib.sha256(f.read()).hexdigest()[:16]
    return {
        "guarda": {"ativa": ativo == "active", "sha16": sha, "desde": inicio, "regra_pendente": pendente},
        # Planta sem bombas na guarda (Piscinão, BOMBAS_ATIVO=0): null, para o painel não mostrar os padrões do programa.
        "bombas": None if e.get("BOMBAS_ATIVO", "1") != "1" else {
            "liga": num("SOC_ARMA"), "desliga": num("SOC_PARA"), "ini": e["HORA_INI"], "fim": e["HORA_FIM"],
            "min_entre_min": int(num("MIN_ENTRE_MANOBRAS"))},
        "pocos": None if e["POCOS_ATIVO"] != "1" else {
            "liga": num("POCOS_LIGA"), "desliga": num("POCOS_PARA"), "ini": e["POCOS_INI"], "fim": e["POCOS_FIM"],
            "min_entre_min": int(num("POCOS_MIN_ENTRE")), "max_partidas": int(num("POCOS_MAX_PARTIDAS")),
            "desliga_manual": num("POCOS_PARA_MANUAL")},
        "agora": ultima_linha(e),
        "memoria": memoria(),
    }


class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path == "/regra.json":
            gerar = montar
        elif url.path == "/rele.json":
            gerar = rele
        elif url.path == "/manobras.json":
            try:
                dias = int(urllib.parse.parse_qs(url.query).get("dias", ["2"])[0])
            except ValueError:
                dias = 2
            dias = max(1, min(31, dias))
            gerar = lambda: manobras(dias)
        else:
            self.send_error(404); return
        try:
            corpo, cod = json.dumps(gerar(), ensure_ascii=False).encode(), 200
        except Exception as e:
            corpo, cod = json.dumps({"erro": str(e)[:80]}).encode(), 503
        self.send_response(cod)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(corpo)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(corpo)

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    http.server.ThreadingHTTPServer(("0.0.0.0", PORTA), H).serve_forever()
