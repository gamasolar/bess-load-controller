#!/bin/bash
# Instala (ou atualiza) o serviço que só informa ao painel a regra da guarda e o último estado do relé
# e do contator (porta 8091: /regra.json, /rele.json, /manobras.json). Rodar no Pi, com sudo, na pasta
# onde estão regra-http.py e regra-http.service:
#     sudo bash instalar-regra-http.sh
# Não mexe na guarda, não fala com o relé e não reinicia nada além do próprio regra-http.
set -euo pipefail
cd "$(dirname "$0")"
python3 -m py_compile regra-http.py
[ -f /opt/bess/regra-http.py ] && cp -n /opt/bess/regra-http.py "/opt/bess/regra-http.py.antes-$(date +%Y%m%d)"
install -m 644 regra-http.py /opt/bess/regra-http.py
install -m 644 regra-http.service /etc/systemd/system/regra-http.service
systemctl daemon-reload
systemctl enable regra-http >/dev/null 2>&1
systemctl restart regra-http
sleep 2
echo "regra-http: $(systemctl is-active regra-http)   guarda: $(systemctl is-active guarda) (não foi tocada)"
echo "--- /rele.json:";  curl -s -m 5 http://127.0.0.1:8091/rele.json;  echo
echo "--- /regra.json:"; curl -s -m 5 http://127.0.0.1:8091/regra.json | head -c 300; echo
