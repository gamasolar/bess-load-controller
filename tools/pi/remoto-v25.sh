#!/bin/bash
# Roda NO PI, como root (sudo bash /tmp/remoto-v25.sh <sha16 da v2.5> <0|1 com carga> <instalar|voltar>).
set -e
NOVA="$1"; COM_CARGA="$2"; ACAO="${3:-instalar}"
S=$(timedatectl show -p NTPSynchronized --value); echo "relógio confirmado: $S"
[ "$S" = yes ] || { echo "ABORTADO: relógio sem confirmação"; exit 1; }
A=$(sha256sum /opt/bess/guarda.py | cut -c1-16); echo "guarda instalada: $A"
E=$(tail -1 /var/lib/bess/guarda.csv | cut -d, -f3); echo "cargas agora: $E"
if echo "$E" | grep -q ON && [ "$COM_CARGA" != 1 ]; then
  echo "ABORTADO: carga ligada ($E): reiniciar a guarda abriria o relé. Rode depois ou use --com-carga"; exit 1
fi
if [ "$ACAO" = voltar ]; then
  [ -f /opt/bess/guarda.py.antes-v25 ] || { echo "ABORTADO: sem backup /opt/bess/guarda.py.antes-v25"; exit 1; }
  install -m 644 -o root -g root /opt/bess/guarda.py.antes-v25 /opt/bess/guarda.py
else
  case "$A" in
    6c8f41e2e4c0649c|e43d6340909500cb) ;;
    "$NOVA") echo "já é a v2.5"; exit 0 ;;
    *) echo "ABORTADO: versão instalada desconhecida"; exit 1 ;;
  esac
  [ "$(sha256sum /tmp/guarda-v25.py | cut -c1-16)" = "$NOVA" ] || { echo "ABORTADO: cópia corrompida"; exit 1; }
  python3 -m py_compile /tmp/guarda-v25.py
  cp -n /opt/bess/guarda.py /opt/bess/guarda.py.antes-v25
  install -m 644 -o root -g root /tmp/guarda-v25.py /opt/bess/guarda.py
  rm -f /tmp/guarda-v25.py
fi
systemctl restart guarda; sleep 40
echo "serviço: $(systemctl is-active guarda) · programa: $(sha256sum /opt/bess/guarda.py | cut -c1-16)"
journalctl -u guarda -n 60 --no-pager | grep "guarda v2" | tail -1 || true
tail -2 /var/lib/bess/guarda.csv
