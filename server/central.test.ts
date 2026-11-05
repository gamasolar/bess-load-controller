/**
 * Entrada pela Central de Acesso: a central é simulada por `fetch`, o banco
 * por `./db`. Cobre o fluxo HTTP inteiro (Express de verdade) e a renovação.
 */
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CentralLink, InsertCentralLink, InsertUser, User } from "../drizzle/schema";

// ─── Banco falso em memória ────────────────────────────────────────────────
const usuarios = new Map<string, User>();
const vinculos = new Map<number, CentralLink>();
let proximoId = 1;

function usuario(parcial: Partial<User> & { openId: string }): User {
  const u: User = {
    id: proximoId++,
    openId: parcial.openId,
    name: parcial.name ?? null,
    email: parcial.email ?? parcial.openId,
    loginMethod: parcial.loginMethod ?? "local",
    passwordHash: parcial.passwordHash ?? null,
    role: parcial.role ?? "user",
    disabled: parcial.disabled ?? false,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
    avatarUrl: null,
  };
  usuarios.set(u.openId, u);
  return u;
}

vi.mock("./db", () => ({
  getDb: async () => ({}),
  getUserByOpenId: async (openId: string) => usuarios.get(openId),
  getUserById: async (id: number) => [...usuarios.values()].find((u) => u.id === id) ?? null,
  upsertUser: async (u: InsertUser) => {
    const atual = usuarios.get(u.openId);
    if (atual) {
      Object.assign(atual, Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined)));
      return;
    }
    usuario({ ...u, openId: u.openId } as Partial<User> & { openId: string });
  },
  getCentralLink: async (userId: number) => vinculos.get(userId) ?? null,
  getCentralLinkByCentralId: async (centralId: string) =>
    [...vinculos.values()].find((v) => v.centralId === centralId) ?? null,
  upsertCentralLink: async (l: InsertCentralLink) => {
    vinculos.set(l.userId, { userId: l.userId, centralId: l.centralId, refreshToken: l.refreshToken ?? null, checkedAt: l.checkedAt ?? new Date(), createdAt: new Date() });
  },
  deleteCentralLink: async (userId: number) => { vinculos.delete(userId); },
}));

// ─── Central falsa ─────────────────────────────────────────────────────────
type Chamada = { caminho: string; corpo: Record<string, unknown>; headers: Headers };
const chamadas: Chamada[] = [];
let respostaLogin: () => Response;
let respostaRefresh: () => Response;

function json(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
}
const perfilFernando = { id: "11111111-1111-1111-1111-111111111111", name: "Fernando", email: "fernando@gamasolar.com.br", sistemas: { bess: "admin", sigas: "admin" } };

beforeAll(() => {
  process.env.JWT_SECRET = "segredo-de-teste-com-mais-de-32-caracteres";
  process.env.GAMA360_TENANT_ID = "tenant-teste";
  process.env.GAMA360_API_URL = "http://central.teste";
  const fetchReal = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    // Só a central é simulada; o Express do teste é alcançado de verdade.
    if (!url.startsWith("http://central.teste/")) return fetchReal(url, init);
    const caminho = url.replace("http://central.teste/api/v1/auth/", "");
    chamadas.push({ caminho, corpo: JSON.parse(String(init.body)), headers: new Headers(init.headers as Record<string, string>) });
    if (caminho === "login") return respostaLogin();
    if (caminho === "refresh") return respostaRefresh();
    return new Response(null, { status: 204 });
  });
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(() => {
  usuarios.clear(); vinculos.clear(); proximoId = 1; chamadas.length = 0;
  delete process.env.BESS_LOGIN_LOCAL;
  respostaLogin = () => json(200, { refresh_token: "r1", user: perfilFernando });
  respostaRefresh = () => json(200, { refresh_token: "r2" });
});
afterEach(() => vi.useRealTimers());

// ─── Servidor Express de verdade ───────────────────────────────────────────
let baseUrl = "";
let fechar: () => void = () => {};
beforeAll(async () => {
  const { registerAuthRoutes } = await import("./auth");
  const app = express();
  app.use(express.json());
  registerAuthRoutes(app);
  const servidor = app.listen(0);
  baseUrl = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  fechar = () => servidor.close();
});
afterAll(() => fechar());

async function post(caminho: string, corpo: unknown) {
  const r = await fetch(`${baseUrl}${caminho}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) });
  return { status: r.status, dados: await r.json() as Record<string, unknown>, cookie: r.headers.get("set-cookie") };
}

describe("login pela central", () => {
  it("cria o usuário local na primeira entrada, com o papel da central, e guarda o vínculo", async () => {
    const r = await post("/api/auth/login", { email: "Fernando@GamaSolar.com.br", password: "x" });
    expect(r.status).toBe(200);
    expect(r.dados.via).toBe("central");
    expect(r.cookie).toContain("app_session_id=");
    const u = usuarios.get("fernando@gamasolar.com.br")!;
    expect(u.role).toBe("admin");
    expect(u.loginMethod).toBe("central");
    expect(u.passwordHash).toBeNull();
    expect(vinculos.get(u.id)?.refreshToken).toBe("r1");
    expect(chamadas[0].corpo).toMatchObject({ email: "fernando@gamasolar.com.br", senha: "x", sistema: "bess" });
    expect(chamadas[0].headers.get("x-tenant-id")).toBe("tenant-teste");
  });

  it("casa o usuário antigo pelo e-mail, apaga a senha local e segue o papel da central", async () => {
    const antigo = usuario({ openId: "fernando@gamasolar.com.br", name: "Fernando Local", passwordHash: "$2a$hash", role: "user" });
    const r = await post("/api/auth/login", { email: "fernando@gamasolar.com.br", password: "x" });
    expect(r.status).toBe(200);
    expect(antigo.id).toBe(1);
    expect(antigo.role).toBe("admin");
    expect(antigo.passwordHash).toBeNull();
    expect(antigo.name).toBe("Fernando Local");
    expect(usuarios.size).toBe(1);
  });

  it("operador e leitura viram 'user'", async () => {
    respostaLogin = () => json(200, { refresh_token: "r1", user: { ...perfilFernando, sistemas: { bess: "leitura" } } });
    await post("/api/auth/login", { email: "fernando@gamasolar.com.br", password: "x" });
    expect(usuarios.get("fernando@gamasolar.com.br")!.role).toBe("user");
  });

  it("sem liberação no bess recusa com 403, mesmo com senha certa", async () => {
    respostaLogin = () => json(200, { refresh_token: "r1", user: { ...perfilFernando, sistemas: { sigas: "admin" } } });
    const r = await post("/api/auth/login", { email: "fernando@gamasolar.com.br", password: "x" });
    expect(r.status).toBe(403);
    expect(usuarios.size).toBe(0);
  });

  it("troca de senha obrigatória barra a entrada e aponta a central", async () => {
    respostaLogin = () => json(200, { refresh_token: "r1", user: { ...perfilFernando, must_change_password: true } });
    const r = await post("/api/auth/login", { email: "fernando@gamasolar.com.br", password: "x" });
    expect(r.status).toBe(403);
    expect(String(r.dados.error)).toMatch(/Esqueci minha senha/);
    expect(usuarios.size).toBe(0);
    expect(vinculos.size).toBe(0);
  });

  it("senha errada na central é 401 e NÃO cai para a senha local", async () => {
    usuario({ openId: "fernando@gamasolar.com.br", passwordHash: "$2a$qualquer" });
    respostaLogin = () => json(401, { detail: "Credenciais inválidas" });
    const r = await post("/api/auth/login", { email: "fernando@gamasolar.com.br", password: "x" });
    expect(r.status).toBe(401);
    expect(chamadas.length).toBe(1);
  });

  it("central fora do ar é 502 com mensagem clara", async () => {
    respostaLogin = () => { throw new TypeError("fetch failed"); };
    const r = await post("/api/auth/login", { email: "fernando@gamasolar.com.br", password: "x" });
    expect(r.status).toBe(502);
    expect(String(r.dados.error)).toMatch(/indisponível/);
  });

  it("usuário desativado no BESS não entra, mesmo liberado na central", async () => {
    usuario({ openId: "fernando@gamasolar.com.br", disabled: true });
    const r = await post("/api/auth/login", { email: "fernando@gamasolar.com.br", password: "x" });
    expect(r.status).toBe(403);
  });

  it("cadastro local é recusado e o status avisa que é pela central", async () => {
    const r = await post("/api/auth/register", { email: "novo@x.com", password: "12345678", name: "Novo" });
    expect(r.status).toBe(403);
    const s = await (await fetch(`${baseUrl}/api/auth/status`)).json();
    expect(s).toMatchObject({ central: true, signupAllowed: false });
    expect(s.centralUrl).toMatch(/^https:\/\//);
  });
});

describe("sessão", () => {
  it("quem entrou por senha local deixa de valer com a central ligada", async () => {
    const { sessaoValida } = await import("./central");
    const local = usuario({ openId: "a@x.com", loginMethod: "local" });
    expect(await sessaoValida(local)).toBe(false);
    process.env.BESS_LOGIN_LOCAL = "1";
    expect(await sessaoValida(local)).toBe(true);
  });

  it("renova na central só depois de 15 min, e 401 lá derruba a sessão", async () => {
    const { sessaoValida } = await import("./central");
    await post("/api/auth/login", { email: "fernando@gamasolar.com.br", password: "x" });
    const u = usuarios.get("fernando@gamasolar.com.br")!;
    expect(await sessaoValida(u)).toBe(true);
    expect(chamadas.filter((c) => c.caminho === "refresh").length).toBe(0);

    vinculos.get(u.id)!.checkedAt = new Date(Date.now() - 16 * 60 * 1000);
    expect(await sessaoValida(u)).toBe(true);
    expect(chamadas.filter((c) => c.caminho === "refresh").length).toBe(1);
    expect(vinculos.get(u.id)!.refreshToken).toBe("r2");

    vinculos.get(u.id)!.checkedAt = new Date(Date.now() - 16 * 60 * 1000);
    respostaRefresh = () => json(401, { detail: "Sessão encerrada" });
    expect(await sessaoValida(u)).toBe(false);
    expect(vinculos.has(u.id)).toBe(false);
    expect(await sessaoValida(u)).toBe(false); // sem vínculo não entra mais
  });

  it("central fora do ar na renovação mantém a sessão", async () => {
    const { sessaoValida } = await import("./central");
    await post("/api/auth/login", { email: "fernando@gamasolar.com.br", password: "x" });
    const u = usuarios.get("fernando@gamasolar.com.br")!;
    vinculos.get(u.id)!.checkedAt = new Date(Date.now() - 16 * 60 * 1000);
    respostaRefresh = () => { throw new TypeError("fetch failed"); };
    expect(await sessaoValida(u)).toBe(true);
    expect(vinculos.get(u.id)!.refreshToken).toBe("r1");
  });

  it("sair avisa a central e apaga o vínculo", async () => {
    const { encerrar } = await import("./central");
    await post("/api/auth/login", { email: "fernando@gamasolar.com.br", password: "x" });
    const u = usuarios.get("fernando@gamasolar.com.br")!;
    await encerrar(u.id);
    expect(vinculos.has(u.id)).toBe(false);
    expect(chamadas.at(-1)).toMatchObject({ caminho: "logout", corpo: { refresh_token: "r1" } });
  });
});
