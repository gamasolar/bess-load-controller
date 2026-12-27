/**
 * Sonda do cartão da câmera — SOMENTE LEITURA.
 *
 *   npx tsx server/tools/camera-sd-probe.ts [id]               o que a câmera oferece e as gravações das últimas 24 h
 *   npx tsx server/tools/camera-sd-probe.ts [id] --horas 48    outro período (1 a 168 h)
 *   npx tsx server/tools/camera-sd-probe.ts [id] --amostra     além disso lê o começo de uma gravação (até 2 MB ou 10 s)
 *                                                              e descarta, para medir o link da usina e ver o formato
 *
 * Não move, não grava, não apaga e não muda configuração na câmera. No protocolo
 * nativo entra uma vez só: se a senha for recusada, para (a câmera bloqueia quem insiste).
 * A saída não traz senha nem número de série e pode ser colada no chamado.
 * O que cada passo faz está em `server/camera-sd.ts`.
 */
import "dotenv/config";
import { endpoints, getCamera, onvifClient } from "../camera-store";
import { lerArgs, linhas, retratoDoCartao } from "../camera-sd";

(async () => {
  const args = lerArgs(process.argv.slice(2));
  const c = await getCamera(args.id);
  if (!c) { console.error(`câmera ${args.id} não cadastrada`); process.exit(1); }
  console.log(`câmera ${c.id} "${c.name}" em ${c.host}; período: ${args.horas} h; leitura de teste: ${args.amostra ? "sim" : "não"}`);
  if (c.viaHost) console.log("aviso: câmera cadastrada com túnel; portas e protocolo nativo são conferidos no endereço direto, que pode não responder daqui");
  const r = await retratoDoCartao(
    { host: c.host, httpBase: endpoints(c).httpBase, rtspPort: c.rtspPort, username: c.username, password: c.password, onvif: onvifClient(c) },
    { horas: args.horas, amostra: args.amostra },
  );
  for (const l of linhas(r)) console.log(l);
  console.log("\nRetrato completo (JSON):");
  console.log(JSON.stringify(r));
  process.exit(0);
})().catch((e) => { console.error("ERRO:", e instanceof Error ? e.message : e); process.exit(1); });
