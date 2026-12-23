#!/bin/bash
# Guarda v2.5 (23/12/2026): ordem remota pelo WhatsApp (gama-agentes docs/14). Só troca o programa;
# a regra (drop-in regra-painel.conf) NÃO muda.
#   instalar-guarda-v25.sh barragem|piscinao [--com-carga]      instala
#   instalar-guarda-v25.sh barragem|piscinao voltar [--com-carga] volta ao programa anterior (backup no Pi)
#  · O sudo do Pi pede senha: rodar num TERMINAL DE VERDADE no gamaserver (não pelo "!").
#  · Reiniciar a guarda abre os relés na partida. Sem --com-carga só segue com todas as cargas desligadas.
#    Piscinão (rede 24 h) costuma estar ligado: com --com-carga a rede abre e religa no 1º ciclo (~30 s,
#    conta 1 partida). Barragem: rodar depois das 19:00 (bombas e poços fora da janela).
#  · Travas no Pi: relógio confirmado; versão instalada conhecida (v2.2 Barragem, v2.4 Piscinão);
#    cópia conferida por sha256 (v2.5 = f477a40fd568d233). Backup em /opt/bess/guarda.py.antes-v25.
set -e
case "$1" in
  barragem) H=192.168.88.248 ;;
  piscinao) H=192.168.89.253 ;;
  *) echo "uso: $0 barragem|piscinao [voltar] [--com-carga]"; exit 2 ;;
esac
ACAO=instalar; COM=0
for a in "${@:2}"; do case "$a" in voltar) ACAO=voltar ;; --com-carga) COM=1 ;; esac; done
D=$(dirname "$(readlink -f "$0")")
[ "$(sha256sum "$D/guarda.py" | cut -c1-16)" = f477a40fd568d233 ] || { echo "ABORTADO: guarda.py local não é a v2.5 revisada"; exit 1; }
K="-i $HOME/.ssh/id_bess_pi -o ConnectTimeout=8"
scp -q $K "$D/guarda.py" gama@$H:/tmp/guarda-v25.py
scp -q $K "$D/remoto-v25.sh" gama@$H:/tmp/remoto-v25.sh
ssh -t $K gama@$H "sudo bash /tmp/remoto-v25.sh f477a40fd568d233 $COM $ACAO; rm -f /tmp/remoto-v25.sh /tmp/guarda-v25.py"
