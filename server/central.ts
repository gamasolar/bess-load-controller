/**
 * BESS · entrada pela Central de Acesso da Gama (API do Gama 360).
 *
 * O e-mail e a senha são conferidos na central (`POST /api/v1/auth/login` com
 * `sistema: "bess"`). Quem aprova é a central; a sessão continua sendo a do
 * BESS (cookie JWT próprio), e o refresh da central fica guardado em
 * `central_links`: a cada 15 minutos de uso o BESS renova lá — liberação
 * retirada, pessoa desativada ou sessão encerrada pela central derruba a
 * pessoa daqui em até 15 minutos.
 *
 * ⚠️ COM A CENTRAL CONFIGURADA NÃO EXISTE OUTRO CAMINHO. Cadastro, convite e
 * troca de senha locais ficam recusados, e sessão antiga de quem entrou por
 * senha local deixa de valer (`sessaoValida`). `BESS_LOGIN_LOCAL=1` é a
 * exceção de emergência, só para o dia em que a central estiver fora.
 *
 * Mapa de papéis (a central decide a cada entrada):
 *   admin → admin · operador → user · leitura → user  (o BESS não tem só-leitura)
 *
 * Mesmo desenho do SIGAS (/opt/sigas-backend/central.js) e do CRM
 * (~/crm-gama/app/server/central-auth.ts).
 */

import type { User } from "../drizzle/schema";
import * as db from "./db";

export const SISTEMA = "bess";
const REVALIDA_MS = 15 * 60 * 1000;
const TIMEOUT_MS = 10_000;

export type PerfilCentral = {
  id: string;
  name?: string | null;
  email?: string | null;
  sistemas?: Record<string, string>;
  must_change_password?: boolean;
};

type Resposta = { status: number; dados: Record<string, unknown> | null };

function base(): string {
  return (process.env.GAMA360_API_URL || "http://127.0.0.1:8010").replace(/\/$/, "");
}
function tenant(): string {
  return (process.env.GAMA360_TENANT_ID || "").trim();
}

/** A central está configurada neste servidor? */
export function configurada(): boolean {
  return tenant().length > 0;
}

/** Senha local ainda vale? Só sem central, ou com `BESS_LOGIN_LOCAL=1` (emergência). */
export function loginLocalPermitido(): boolean {
  if (!configurada()) return true;
  return (process.env.BESS_LOGIN_LOCAL || "").trim() === "1";
}

/** Endereço público da central, para a tela de login apontar. */
export function urlCentral(): string {
  return (process.env.CENTRAL_URL || "https://central.gamasolar.com.br").replace(/\/$/, "");
}

export function papelLocal(papelCentral: string | undefined): "admin" | "user" {
  return papelCentral === "admin" ? "admin" : "user";
}

async function chamar(caminho: string, corpo: unknown, ip?: string, ua?: string): Promise<Resposta> {
  const r = await fetch(`${base()}/api/v1/auth/${caminho}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Tenant-Id": tenant(),
      "CF-Connecting-IP": ip || "",
      "User-Agent": ua || "bess-dashboard",
    },
    body: JSON.stringify(corpo),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let dados: Record<string, unknown> | null = null;
  try {
    dados = (await r.json()) as Record<string, unknown>;
  } catch {
    dados = null;
  }
  return { status: r.status, dados };
}

export type ResultadoEntrada =
  | { ok: true; user: User; refresh: string | null; criado: boolean }
  | { ok: false; status: number; erro: string };

/**
 * Garante o usuário local para quem a central aprovou. Casa primeiro pelo
 * vínculo (id da central), depois pelo e-mail; quem não existe é criado. A
 * central manda o papel; a senha local é apagada — ninguém entra mais por ela.
 */
async function usuarioLocal(perfil: PerfilCentral, papelCentral: string): Promise<ResultadoEntrada> {
  const email = String(perfil.email || "").trim().toLowerCase();
  if (!email) return { ok: false, status: 502, erro: "A Central não informou o e-mail." };
  const role = papelLocal(papelCentral);

  let user: User | undefined;
  const vinculo = await db.getCentralLinkByCentralId(perfil.id);
  if (vinculo) user = await db.getUserById(vinculo.userId) ?? undefined;
  if (!user) user = await db.getUserByOpenId(email);

  if (user?.disabled) {
    return { ok: false, status: 403, erro: "Seu usuário está desativado no BESS. Fale com a administração." };
  }

  let criado = false;
  if (!user) {
    await db.upsertUser({
      openId: email,
      email,
      name: (perfil.name || email).trim(),
      loginMethod: "central",
      passwordHash: null,
      role,
      lastSignedIn: new Date(),
    });
    user = await db.getUserByOpenId(email);
    criado = true;
    if (!user) return { ok: false, status: 500, erro: "Não foi possível criar o usuário local." };
  } else {
    const patch: Parameters<typeof db.upsertUser>[0] = { openId: user.openId, lastSignedIn: new Date() };
    if (user.loginMethod !== "central") patch.loginMethod = "central";
    if (user.passwordHash) patch.passwordHash = null;
    if (user.role !== role) patch.role = role;
    if (!user.name && perfil.name) patch.name = perfil.name.trim();
    if (user.email !== email) patch.email = email;
    await db.upsertUser(patch);
    user = { ...user, loginMethod: "central", passwordHash: null, role, email, name: user.name || perfil.name || email };
  }
  return { ok: true, user, refresh: null, criado };
}

/**
 * Login por e-mail. Nunca lança: falha de rede vira status 502.
 */
export async function entrar(email: string, senha: string, ip?: string, ua?: string): Promise<ResultadoEntrada> {
  if (!configurada()) return { ok: false, status: 503, erro: "Entrada pela Central não configurada neste servidor." };
  let r: Resposta;
  try {
    r = await chamar("login", { email, senha, sistema: SISTEMA }, ip, ua);
  } catch (e) {
    console.error("[Central] indisponível no login:", (e as Error).message);
    return { ok: false, status: 502, erro: "Central de Acesso indisponível. Tente de novo em instantes." };
  }
  return concluir(r);
}

// ─── Tela única da central (plano central/docs/plano-login-unico-central.md, etapa C)
//
// A pessoa entra em central.gamasolar.com.br/entrar?sistema=bess&estado=<nonce>
// e volta com um CÓDIGO de uso único (60 s); o BESS troca o código pela mesma
// sessão que o login acima recebe. A tela única só é oferecida quando o
// catálogo da central diz que o BESS está pronto (core.sistema.url_retorno):
// é o interruptor — NULL lá e a tela volta ao formulário, sem reiniciar nada.

let telaUnicaCache: { em: number; valor: boolean } | null = null;
const TELA_UNICA_CACHE_MS = 60_000;

/** O BESS já entra pela tela única da central? (cache de 60 s) */
export async function telaUnica(): Promise<boolean> {
  if (!configurada()) return false;
  if (telaUnicaCache && Date.now() - telaUnicaCache.em < TELA_UNICA_CACHE_MS) return telaUnicaCache.valor;
  let valor = false;
  try {
    const r = await fetch(`${base()}/api/v1/auth/entrada/${SISTEMA}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (r.ok) valor = Boolean(((await r.json()) as { pronto?: boolean }).pronto);
  } catch (e) {
    console.warn("[Central] catálogo indisponível; tela única tratada como desligada:", (e as Error).message);
  }
  telaUnicaCache = { em: Date.now(), valor };
  return valor;
}
export function esquecerTelaUnica(): void { telaUnicaCache = null; }

/** Para onde mandar a pessoa entrar. */
export function urlEntrada(estado: string): string {
  return `${urlCentral()}/entrar?sistema=${SISTEMA}&estado=${encodeURIComponent(estado)}`;
}

/** Onde a pessoa redefine a senha (a recuperação mora na tela única). */
export function urlRecuperarSenha(): string {
  return `${urlCentral()}/entrar?recuperar=1`;
}

/**
 * Troca o código de uso único pela sessão. O `estado` devolvido pela central
 * é o que foi mandado no /entrar: a rota compara com o cookie do navegador.
 */
export async function entrarComCodigo(codigo: string, ip?: string, ua?: string): Promise<ResultadoEntrada & { estado?: string | null }> {
  if (!configurada()) return { ok: false, status: 503, erro: "Entrada pela Central não configurada neste servidor." };
  if (!/^[A-Za-z0-9_-]{20,96}$/.test(codigo)) return { ok: false, status: 401, erro: "Código inválido ou vencido. Entre de novo." };
  let r: Resposta;
  try {
    r = await chamar("trocar-codigo", { codigo, sistema: SISTEMA }, ip, ua);
  } catch (e) {
    console.error("[Central] indisponível na troca do código:", (e as Error).message);
    return { ok: false, status: 502, erro: "Central de Acesso indisponível. Tente de novo em instantes." };
  }
  if (r.status === 401) return { ok: false, status: 401, erro: "Código inválido ou vencido. Entre de novo pela Central." };
  const res = await concluir(r);
  if (!res.ok) return res;
  const estado = r.dados && typeof r.dados.estado === "string" ? r.dados.estado : null;
  return { ...res, estado };
}

/** O que acontece depois de a central responder ao login ou à troca do código. */
async function concluir(r: Resposta): Promise<ResultadoEntrada> {
  const d = r.dados ?? {};
  const detail = typeof d.detail === "string" ? d.detail : undefined;
  if (r.status === 401) return { ok: false, status: 401, erro: "E-mail ou senha incorretos." };
  if (r.status === 403) return { ok: false, status: 403, erro: detail || "Seu usuário não está liberado no BESS. Peça o acesso na Central." };
  if (r.status === 429) return { ok: false, status: 429, erro: detail || "Muitas tentativas. Aguarde 15 minutos." };
  if (r.status !== 200) return { ok: false, status: 502, erro: `Central respondeu ${r.status}.` };
  if (d.requer_2fa) return { ok: false, status: 400, erro: "A dupla verificação ainda não é suportada no BESS." };

  const perfil = (d.user ?? {}) as PerfilCentral;
  const papel = perfil.sistemas?.[SISTEMA];
  if (!perfil.id || !papel) return { ok: false, status: 403, erro: "Seu usuário não está liberado no BESS. Peça o acesso na Central." };
  // A central só avisa; quem barra é cada sistema. A troca é pelo "Esqueci
  // minha senha" da central (código no e-mail), que limpa a obrigação.
  if (perfil.must_change_password) {
    return { ok: false, status: 403, erro: `Você precisa trocar a senha antes de entrar: em ${urlCentral()}/login use "Esqueci minha senha", crie a nova e volte aqui.` };
  }

  const res = await usuarioLocal(perfil, papel);
  if (!res.ok) return res;
  const refresh = typeof d.refresh_token === "string" ? d.refresh_token : null;
  await db.upsertCentralLink({ userId: res.user.id, centralId: perfil.id, refreshToken: refresh, checkedAt: new Date() });
  return { ...res, refresh };
}

/** Renovação na central. `ok: false` só quando a central NEGA (401). */
async function renovar(refresh: string): Promise<{ ok: true; refresh: string } | { ok: false; motivo: string }> {
  let r: Resposta;
  try {
    r = await chamar("refresh", { refresh_token: refresh });
  } catch (e) {
    // Central fora do ar não derruba quem está trabalhando; o refresh antigo
    // continua válido lá e será usado na próxima renovação.
    console.warn("[Central] indisponível na renovação; mantendo sessão:", (e as Error).message);
    return { ok: true, refresh };
  }
  const novo = r.dados?.refresh_token;
  if (r.status === 200 && typeof novo === "string") return { ok: true, refresh: novo };
  if (r.status === 401) {
    const detail = r.dados?.detail;
    return { ok: false, motivo: typeof detail === "string" ? detail : "Acesso encerrado pela Central." };
  }
  console.warn("[Central] resposta inesperada na renovação; mantendo sessão:", r.status);
  return { ok: true, refresh };
}

const emCurso = new Map<number, Promise<boolean>>();

/**
 * A sessão deste usuário ainda vale? Chamado a cada requisição autenticada.
 *
 * - Sem central: vale.
 * - Com central: só quem entrou pela central (tem vínculo) vale; sessão de
 *   senha local morre aqui, a não ser em `BESS_LOGIN_LOCAL=1`.
 * - A cada 15 min renova na central; 401 lá apaga o vínculo e derruba.
 */
export async function sessaoValida(user: User): Promise<boolean> {
  if (!configurada()) return true;
  const link = await db.getCentralLink(user.id);
  if (!link) return loginLocalPermitido() && user.loginMethod !== "central";
  if (Date.now() - link.checkedAt.getTime() < REVALIDA_MS) return true;
  if (!link.refreshToken) return true; // vínculo sem refresh: nada a renovar

  const pendente = emCurso.get(user.id);
  if (pendente) return pendente;
  const trabalho = (async () => {
    const r = await renovar(link.refreshToken!);
    if (!r.ok) {
      console.info(`[Central] sessão de ${user.email} encerrada: ${r.motivo}`);
      await db.deleteCentralLink(user.id);
      return false;
    }
    await db.upsertCentralLink({ userId: user.id, centralId: link.centralId, refreshToken: r.refresh, checkedAt: new Date() });
    return true;
  })().finally(() => emCurso.delete(user.id));
  emCurso.set(user.id, trabalho);
  return trabalho;
}

/** Saída: avisa a central (melhor esforço) e apaga o vínculo. */
export async function encerrar(userId: number): Promise<void> {
  if (!configurada()) return;
  const link = await db.getCentralLink(userId);
  if (!link) return;
  if (link.refreshToken) {
    try {
      await chamar("logout", { refresh_token: link.refreshToken });
    } catch {
      /* melhor esforço */
    }
  }
  await db.deleteCentralLink(userId);
}
