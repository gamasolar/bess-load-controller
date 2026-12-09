#!/usr/bin/env python3
"""Barragem: informa ao painel a regra que a guarda está aplicando (GET /regra.json).

Só leitura. Não fala com relé nem com o logger, não mexe na guarda e não precisa reiniciá-la.
Lê três coisas que já existem no Pi:
  1. o ambiente do serviço "guarda" (systemctl show), que é de onde a guarda tira os limites;
  2. a última linha de /var/lib/bess/guarda.csv (estado de cada carga, modo, SOC do último ciclo);
  3. o horário em que a guarda subiu, para avisar quando a regra foi alterada e ainda não vale;
  4. /var/lib/bess/guarda.estado.json (hora da última manobra de cada carga e partidas dos poços no dia),
     para a tela dizer quando a próxima manobra fica liberada.
Os padrões abaixo repetem os de /opt/bess/guarda.py (v2.1) para o caso de faltar a variável.
"""
import http.server, json, os, subprocess, time, hashlib, glob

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


def ultima_linha():
    try:
        with open(CSV, "rb") as f:
            f.seek(0, 2); f.seek(max(0, f.tell() - 4096))
            linhas = f.read().decode("utf-8", "replace").strip().splitlines()
        hora, soc, estado, acao, rele, di, motivo = linhas[-1].split(",", 6)
        cargas = estado.split("/")
        return {"hora": hora, "soc": float(soc) if soc else None,
                "bombas": cargas[0] if cargas else None, "pocos": cargas[1] if len(cargas) > 1 else None,
                "manual": motivo.startswith("modo: manual"), "idade_s": round(time.time() - os.path.getmtime(CSV))}
    except Exception as e:
        return {"erro": str(e)[:80]}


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
        "bombas": {"liga": num("SOC_ARMA"), "desliga": num("SOC_PARA"), "ini": e["HORA_INI"], "fim": e["HORA_FIM"],
                   "min_entre_min": int(num("MIN_ENTRE_MANOBRAS"))},
        "pocos": None if e["POCOS_ATIVO"] != "1" else {
            "liga": num("POCOS_LIGA"), "desliga": num("POCOS_PARA"), "ini": e["POCOS_INI"], "fim": e["POCOS_FIM"],
            "min_entre_min": int(num("POCOS_MIN_ENTRE")), "max_partidas": int(num("POCOS_MAX_PARTIDAS")),
            "desliga_manual": num("POCOS_PARA_MANUAL")},
        "agora": ultima_linha(),
        "memoria": memoria(),
    }


class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/regra.json":
            self.send_error(404); return
        try:
            corpo, cod = json.dumps(montar(), ensure_ascii=False).encode(), 200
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
