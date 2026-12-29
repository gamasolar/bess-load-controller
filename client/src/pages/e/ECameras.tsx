/**
 * Câmeras da planta no front E (/planta/<planta>/cameras e /cameras/<id>).
 *
 * Mesma barra, cores e cartões das outras telas da planta. Planta com uma câmera abre o vídeo direto;
 * com mais de uma, mostra a grade e cada câmera tem endereço próprio.
 *
 * No celular a câmera aberta vira um console: vídeo de borda a borda, preso no alto da tela, e os comandos
 * logo abaixo em abas (Mover, Posições, Recursos, Ajustes), para comandar sem rolar e sem perder a imagem.
 * Com o aparelho deitado o vídeo toma a tela inteira, com os comandos por cima.
 * Lógica de câmera (vídeo, movimento, posições, som, falar, foto, imagem) é a mesma de antes, em
 * components/camera: adapter.tsx (trpc.camera.*), useMotion (parada ao soltar), useTalk, PtzDial.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertTriangle, ArrowRight, Camera as CameraIcon, Expand, Focus, Home, Image, LayoutGrid, Lightbulb, LoaderCircle, Mic,
  Minimize, Minus, Moon, Pencil, Plus, RefreshCw, Sun, Trash2, VideoOff, Volume2, VolumeX, Waves, ZoomIn, ZoomOut,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useBessCameraAdapter, usePlayerPrefs } from "@/components/camera/adapter";
import type { Camera, CameraState, Imaging, IrMode, Preset, StreamMode, StreamStats, StreamStatus } from "@/components/camera/types";
import { useMotion } from "@/components/camera/useMotion";
import { useTalk } from "@/components/camera/useTalk";
import PtzDial from "@/components/camera/PtzDial";
import { Barra, useFundo, useJanela, useNav } from "./e-tela";
import type { Slug } from "./usePlantE";
import "./e-abas.css";
import "./e-cameras.css";

const STATE_POLL_MS = 20_000; // cada leitura do estado faz 4–5 chamadas à câmera; não vale ler a cada segundo
const TILE_MS = 10_000;
const imagingNames = { brightness: "Brilho", contrast: "Contraste", saturation: "Saturação", sharpness: "Nitidez" } as const;
const irLabel: Record<IrMode, string> = { auto: "Automático", day: "Dia", night: "Noite" };
const plantName = (n: string) => n.replace(/^BESS\s*\((.+)\)$/i, "$1");
type Aba = "mover" | "posicoes" | "recursos" | "ajustes";
const ABAS: ReadonlyArray<readonly [Aba, string]> = [["mover", "Mover"], ["posicoes", "Posições"], ["recursos", "Recursos"], ["ajustes", "Ajustes"]];

/** Aparelho de toque deitado e baixo (celular na horizontal): o vídeo toma a tela, com os comandos por cima. */
function useDeitado(): boolean {
  const q = "(orientation: landscape) and (max-height: 520px) and (pointer: coarse)";
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return m;
}
const AMPLIADO_KEY = "cam-ampliado";
const lerAmpliado = (): boolean => { try { return localStorage.getItem(AMPLIADO_KEY) === "1"; } catch { return false; } };
type Giro = { lock?: (o: string) => Promise<void>; unlock?: () => void };
const giro = (): Giro => (screen.orientation ?? {}) as unknown as Giro;

/* ───────────────────────────── Página ───────────────────────────── */

export default function ECameras({ slug, camera }: { slug: Slug; camera?: string }) {
  const { nav } = useNav();
  useFundo(nav.escuro);
  const list = trpc.camera.list.useQuery(undefined, { refetchInterval: 60_000 });
  const site = list.data?.find((s) => s.slug === slug);
  const cams = site?.cameras ?? [];
  const name = site ? plantName(site.name) : nav.plants.find((p) => p.slug === slug)?.name ?? "Planta";
  const chosen = camera ?? (cams.length === 1 ? String(cams[0].id) : undefined);
  const deOutra = !!camera && !!list.data && !cams.some((c) => String(c.id) === camera);
  const atual = cams.find((c) => String(c.id) === chosen);
  const tema = `cx${nav.escuro ? " dk" : ""}`;
  // Celular com a câmera aberta: console, sem o topo e sem o título (o nome fica no seletor ou sobre o vídeo).
  const { celular } = useJanela();
  const emConsole = celular && !!chosen && !deOutra;
  const picker = cams.length > 1 ? (
    <nav className="cam-pick cx-chips" aria-label="Câmeras da planta">
      {cams.map((c) => (
        <button key={c.id} type="button" aria-pressed={String(c.id) === chosen} onClick={() => nav.go(`/planta/${slug}/cameras/${c.id}`)}>{c.name}</button>
      ))}
      {chosen && (emConsole
        ? <button type="button" className="cam-todas" aria-pressed={false} aria-label="Ver todas as câmeras" onClick={() => nav.go(`/planta/${slug}/cameras`)}><LayoutGrid size={18} /></button>
        : <button type="button" aria-pressed={false} onClick={() => nav.go(`/planta/${slug}/cameras`)}>Ver todas</button>)}
    </nav>
  ) : null;

  useEffect(() => {
    document.title = `${name}: ${atual ? atual.name.toLowerCase() : "câmeras"} · BESS Gama Solar`;
  }, [name, atual]);

  return (
    <div className={`${tema}${emConsole ? " cam-raiz" : ""}`}>
      <Barra slug={slug} secao="cameras" nav={nav} semTopo={emConsole} />
      <main className={`cx-main${emConsole ? " cam-main" : ""}`}>
        <header className={`cx-title${emConsole ? " cam-sr" : ""}`}>
          <p className="d">{name} · {cams.length === 1 ? "1 câmera" : `${cams.length} câmeras`}</p>
          <h1 className="d">{atual ? atual.name : "Câmeras"}</h1>
        </header>
        {!emConsole && picker}
        {list.isLoading && <p className="cx-note" role="status">Carregando as câmeras…</p>}
        {list.isError && (
          <p className="cx-note" data-tone="crit" role="alert">
            Não foi possível carregar as câmeras. <button type="button" className="cx-mut" style={{ textDecoration: "underline" }} onClick={() => void list.refetch()}>Tentar de novo</button>
          </p>
        )}
        {list.data && cams.length === 0 && <p className="cx-note">{name} ainda não tem câmera cadastrada.</p>}
        {deOutra && <p className="cx-note" data-tone="warn">Esta câmera não é de {name}. Escolha uma das câmeras da planta.</p>}
        {list.data && !chosen && cams.length > 1 && <Grade slug={slug} cams={cams} go={nav.go} />}
        {chosen && !deOutra && <Visor key={chosen} id={chosen} tema={tema} celular={celular} picker={emConsole ? picker : null} />}
      </main>
    </div>
  );
}

function Grade({ slug, cams, go }: { slug: string; cams: Array<{ id: number; name: string }>; go: (p: string) => void }) {
  const [t, setT] = useState(() => Date.now());
  useEffect(() => {
    const i = window.setInterval(() => { if (!document.hidden) setT(Date.now()); }, TILE_MS);
    return () => window.clearInterval(i);
  }, []);
  return (
    <div className="cam-grid">
      {cams.map((c) => {
        const href = `/planta/${slug}/cameras/${c.id}`;
        return (
          <a key={c.id} className="cam-tile" href={href} onClick={(e) => { e.preventDefault(); go(href); }}>
            <img src={`/api/camera/${c.id}/frame.jpg?t=${t}`} alt={`Quadro atual de ${c.name}`} />
            <div><b>{c.name}</b><small>Quadro renovado a cada 10 s. Toque para abrir o vídeo.</small></div>
          </a>
        );
      })}
    </div>
  );
}

/* ───────────────────────────── Visor ───────────────────────────── */

type Janela = { k: "save" } | { k: "edit"; p: Preset } | { k: "delete"; p: Preset } | null;

function Visor({ id, tema, celular, picker }: { id: string; tema: string; celular: boolean; picker: ReactNode }) {
  const adapter = useBessCameraAdapter();
  const prefs = usePlayerPrefs();
  const [camera, setCamera] = useState<Camera | null>(null);
  const [state, setState] = useState<CameraState | null>(null);
  const [loadError, setLoadError] = useState("");
  const [stateError, setStateError] = useState(false);
  const [janela, setJanela] = useState<Janela>(null);
  const [nome, setNome] = useState("");
  const [organizar, setOrganizar] = useState(false);
  const [aviso, setAviso] = useState("");
  const [pending, setPending] = useState("");
  const [speed, setSpeed] = useState(0.6);
  const [full, setFull] = useState(false);
  const [stream, setStream] = useState<StreamStatus>("connecting");
  const [mode, setMode] = useState<StreamMode>("—");
  const [stats, setStats] = useState<StreamStats>({ loss: null, fellBack: false, stalling: false, reduced: false });
  const [reloadKey, setReloadKey] = useState(0);
  const [draft, setDraft] = useState<Imaging | null>(null);
  const [dirty, setDirty] = useState(false);
  const [wiping, setWiping] = useState(false);
  const [aba, setAba] = useState<Aba>("mover");
  // Celular em pé: a imagem pode crescer até 4:3, cortando as laterais (a escolha fica guardada no aparelho).
  const [ampliado, setAmpliadoS] = useState(lerAmpliado);
  const setAmpliado = (v: boolean) => { setAmpliadoS(v); try { localStorage.setItem(AMPLIADO_KEY, v ? "1" : "0"); } catch { /* sem armazenamento */ } };
  const deitado = useDeitado();
  const imerso = full || deitado;
  const stage = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const vivo = useRef(true);
  const avisoT = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wipeT = useRef<ReturnType<typeof setTimeout>>(undefined);

  const enabled = !!camera && camera.enabled && !janela && !pending;
  const { controller, view, hold, stop, owner } = useMotion(adapter, id, enabled, speed);
  const talkSrc = camera ? `/api/camera/g/ws?src=${camera.streams.sub.replace(/_sub$/, "_talk")}` : "";
  const talk = useTalk(talkSrc, !!camera && camera.capabilities.talk);

  const avisar = useCallback((t: string) => {
    if (!vivo.current) return;
    setAviso(t);
    clearTimeout(avisoT.current);
    avisoT.current = setTimeout(() => { if (vivo.current) setAviso(""); }, 6000);
  }, []);
  const onStream = useCallback((s: StreamStatus, m: StreamMode, st: StreamStats) => {
    setStream(s);
    setMode(m);
    setStats((p) => (p.loss === st.loss && p.fellBack === st.fellBack && p.stalling === st.stalling && p.reduced === st.reduced ? p : st));
  }, []);
  const reduzido = useRef(false);
  useEffect(() => {
    if (stats.reduced && !reduzido.current) { reduzido.current = true; avisar("Conexão instável: o vídeo passou para SD sozinho. Em Vídeo dá para voltar a HD."); }
    if (!stats.reduced) reduzido.current = false;
  }, [stats.reduced, avisar]);
  useEffect(() => { if (talk.error) { avisar(talk.error); talk.clearError(); } }, [talk.error, talk, avisar]);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const [c, s] = await Promise.all([adapter.get(id), adapter.state(id)]);
      if (vivo.current) { setCamera(c); setState(s); setDraft(s.imaging); }
    } catch {
      if (vivo.current) setLoadError("Não foi possível falar com esta câmera.");
    }
  }, [adapter, id]);
  useEffect(() => {
    vivo.current = true;
    void load();
    return () => { vivo.current = false; clearTimeout(avisoT.current); clearTimeout(wipeT.current); };
  }, [load]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!document.hidden && !controller.view.active) {
        try { const s = await adapter.state(id); if (alive) { setState(s); setStateError(false); } } catch { if (alive) setStateError(true); }
      }
      if (alive) timer = setTimeout(poll, STATE_POLL_MS);
    };
    timer = setTimeout(poll, STATE_POLL_MS);
    return () => { alive = false; clearTimeout(timer); };
  }, [adapter, id, controller]);
  useEffect(() => {
    const changed = () => { if (!document.fullscreenElement) setFull(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { stop(); setFull(false); } };
    document.addEventListener("fullscreenchange", changed);
    window.addEventListener("keydown", esc);
    return () => { document.removeEventListener("fullscreenchange", changed); window.removeEventListener("keydown", esc); };
  }, [controller]); // eslint-disable-line react-hooks/exhaustive-deps
  // Deitar ou levantar o aparelho troca os comandos de lugar: a câmera para antes.
  useEffect(() => { stop(); }, [deitado]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (label: string, task: () => Promise<void>, refresh = true) => {
    if (lock.current || view.active || view.phase === "stopping") return false;
    if (view.phase === "error") { avisar("Confirme a parada antes de continuar."); return false; }
    lock.current = true;
    setPending(label);
    try {
      await task();
      if (refresh) { const s = await adapter.state(id); if (vivo.current) { setState(s); setStateError(false); } }
      return true;
    } catch (e) {
      avisar(e instanceof Error ? e.message : "A câmera não respondeu. Tente de novo.");
      return false;
    } finally {
      lock.current = false;
      if (vivo.current) setPending("");
    }
  };

  const goHome = () => void run("Voltando à posição inicial…", async () => { await adapter.home(id); avisar("Posição inicial pedida. A imagem acompanha em 1 a 2 s."); });
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!enabled || e.repeat || e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable="true"]')) return;
      if (e.key.toLowerCase() === "h") { e.preventDefault(); goHome(); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  const toggleFull = async () => {
    stop();
    if (full) {
      try { giro().unlock?.(); } catch { /* sem trava */ }
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      setFull(false);
      return;
    }
    // Tela cheia do palco, com os comandos por cima; no iPhone (sem a API) vira tela cheia por CSS.
    try { if (stage.current?.requestFullscreen) await stage.current.requestFullscreen(); } catch { /* CSS */ }
    // No celular a tela cheia deita a imagem onde o navegador deixa (Android); no iPhone basta deitar o aparelho.
    if (celular) { try { await giro().lock?.("landscape"); } catch { /* sem trava: fica como está */ } }
    setFull(true);
  };
  const changeQuality = async (target: "sub" | "hd" | "uhd") => {
    if (!camera) return;
    if (target === "sub") { adapter.setQuality(id, "sub"); return; }
    if ((target === "uhd" ? "uhd" : "hd") !== camera.info.mainQuality) {
      const ok = await run(target === "uhd" ? "Mudando para 4K, alguns segundos…" : "Mudando para HD, alguns segundos…", async () => { await adapter.setMainQuality(id, target); await load(); });
      if (!ok) return;
      setReloadKey((k) => k + 1);
    }
    adapter.setQuality(id, "main");
  };
  const goPreset = (p: Preset) => void run(`Indo para ${p.name}…`, async () => { await adapter.gotoPreset(id, p.id); avisar(`Indo para ${p.name}. A imagem acompanha em 1 a 2 s.`); }, false);
  const foto = () => void run("Preparando a foto…", async () => {
    if (!camera) return;
    const r = await adapter.snapshot(id, camera.name);
    const a = document.createElement("a");
    a.href = r.url; a.download = r.filename; a.rel = "noopener"; a.click();
    avisar("Foto em 4K pedida à câmera. O download começa em seguida.");
  }, false);
  const som = () => void run("Ajustando o som…", () => adapter.setMuted(id, !prefs.muted), false);
  const limpar = () => void run("Acionando o limpador…", async () => {
    await adapter.aux(id, "wiper");
    setWiping(true);
    wipeT.current = setTimeout(() => { if (vivo.current) setWiping(false); }, 8000);
    avisar("Limpador acionado por alguns segundos.");
  }, false);
  const noite = () => {
    if (!state) return;
    const next = state.irModes[(state.irModes.indexOf(state.ir) + 1) % state.irModes.length] ?? "auto";
    void run("Mudando o modo noturno…", () => adapter.aux(id, "ir", next));
  };
  const reconectar = () => { setStream("connecting"); setReloadKey((k) => k + 1); void load(); };

  if (loadError) {
    return (
      <section className="cx-card" role="alert">
        <h2>{loadError}</h2>
        <p className="cx-sub">A câmera pode levar até 2 minutos para voltar depois de um reinício ou de uma queda de energia na usina.</p>
        <div className="cam-card-acts"><button type="button" className="cx-btn" data-k="main" onClick={() => void load()}><RefreshCw size={18} />Tentar de novo</button></div>
      </section>
    );
  }
  if (!camera || !state) {
    return <div className="cam-stage" role="status"><div className="cam-center"><LoaderCircle className="cam-spin" size={28} /><b>Preparando a câmera…</b></div></div>;
  }

  const locked = !!pending || view.phase === "moving" || view.phase === "stopping" || view.phase === "error";
  const cap = camera.capabilities;
  const qual = prefs.quality === "sub" ? "sub" : camera.info.mainQuality === "uhd" ? "uhd" : "hd";
  const qualTxt = qual === "sub" ? (stats.reduced ? "SD, reduzido sozinho" : "SD") : qual === "uhd" ? "4K" : "HD";
  const via = mode === "webrtc" ? "atraso ~1 s" + (stats.loss != null && stats.loss >= 2 ? `, perdendo ${stats.loss}%` : "")
    : mode === "mse" ? "atraso 1,5 a 3 s" : mode === "hls" ? "atraso maior" : mode === "mjpeg" ? "só quadros" : "";
  const fala = pending || (view.phase !== "idle" ? view.message : "") || aviso;
  const movDisabled = !enabled || !cap.ptz || view.phase === "error";
  const focDisabled = !enabled || !cap.focus || view.phase === "error";

  const pares = (
    <div className="cam-pairs">
      <div className="cam-pair">
        <span>Zoom</span>
        <HoldBtn label="Aproximar: pressione e segure" disabled={movDisabled} on={view.active?.kind === "ptz" && view.active.zoom === 1} h={hold({ kind: "ptz", x: 0, y: 0, zoom: 1, speed })}><Plus /></HoldBtn>
        <HoldBtn label="Afastar: pressione e segure" disabled={movDisabled} on={view.active?.kind === "ptz" && view.active.zoom === -1} h={hold({ kind: "ptz", x: 0, y: 0, zoom: -1, speed })}><Minus /></HoldBtn>
      </div>
      <div className="cam-pair">
        <span>Foco</span>
        <HoldBtn label="Foco mais perto: pressione e segure" disabled={focDisabled} on={view.active?.kind === "focus" && view.active.direction === -1} h={hold({ kind: "focus", direction: -1 })}><Focus /><small>−</small></HoldBtn>
        <HoldBtn label="Foco mais longe: pressione e segure" disabled={focDisabled} on={view.active?.kind === "focus" && view.active.direction === 1} h={hold({ kind: "focus", direction: 1 })}><Focus /><small>+</small></HoldBtn>
      </div>
    </div>
  );
  const dial = <PtzDial controller={controller} view={view} owner={owner} speed={speed} disabled={movDisabled} />;

  // As partes da tela. No monitor ficam em cartões ao lado e abaixo do vídeo; no celular, nas abas do console.
  const velocidade = (
    <div className="cx-seg" role="group" aria-label="Velocidade">
      {([[0.3, "Lenta"], [0.6, "Normal"], [1, "Rápida"]] as const).map(([v, t]) => (
        <button key={v} type="button" aria-pressed={speed === v} disabled={locked} onClick={() => setSpeed(v)}>{t}</button>
      ))}
    </div>
  );
  const inicio = <button type="button" className="cam-home" disabled={locked || !cap.ptz} onClick={goHome} title="Voltar à posição inicial (H)"><Home size={18} />Início</button>;
  const organizarBtn = state.presets.length > 0 ? <div className="cx-seg"><button type="button" aria-pressed={organizar} onClick={() => setOrganizar(!organizar)}>Organizar</button></div> : null;
  const grade = state.presets.length > 0 ? (
    <div className="cam-presets">
      {state.presets.map((p) => (
        <div className="cam-preset" key={p.id}>
          <button type="button" disabled={locked} onClick={() => goPreset(p)} aria-label={`Ir para ${p.name}`}>
            {p.thumbnail ? <img src={p.thumbnail} alt="" /> : <i className="cam-blank" />}
            <span>{p.name}</span>
          </button>
          {organizar && (
            <div className="cam-preset-acts">
              <button type="button" aria-label={`Renomear ${p.name}`} onClick={() => { stop(); setNome(p.name); setJanela({ k: "edit", p }); }}><Pencil size={14} /></button>
              <button type="button" aria-label={`Apagar ${p.name}`} onClick={() => { stop(); setJanela({ k: "delete", p }); }}><Trash2 size={14} /></button>
            </div>
          )}
        </div>
      ))}
    </div>
  ) : <p className="cx-note">Nenhuma vista gravada. Aponte a câmera e grave a primeira.</p>;
  const gravar = <button type="button" className="cx-btn" data-k="main" disabled={locked} onClick={() => { stop(); setNome(""); setJanela({ k: "save" }); }}><Plus size={18} />Gravar esta vista</button>;
  const recursos = (
    <div className="cam-tools">
      <Tool label={prefs.muted ? "Ligar o som" : "Desligar o som"} on={!prefs.muted} disabled={locked || !cap.audio} onClick={som} icon={prefs.muted ? <VolumeX /> : <Volume2 />} txt="Som" sub={prefs.muted ? "desligado" : "ligado"} />
      {cap.talk && <Tool label={talk.talking ? "Parar de falar" : "Falar na câmera (computador ou Wi-Fi)"} on={talk.talking} disabled={locked} onClick={talk.toggle} icon={<Mic />} txt={talk.talking ? (talk.connected ? "Falando" : "Conectando…") : "Falar"} sub={talk.talking ? "toque para parar" : "pelo alto-falante"} />}
      <Tool label="Baixar foto em 4K" disabled={locked || !cap.snapshot} onClick={foto} icon={<CameraIcon />} txt="Foto" sub="4K" />
      <Tool label="Acionar o limpador da lente" on={wiping} disabled={locked || !cap.wiper || wiping} onClick={limpar} icon={<Waves />} txt="Limpar lente" sub={wiping ? "limpando" : undefined} />
      {cap.light && <Tool label={state.light ? "Desligar o holofote" : "Ligar o holofote (acende quando está escuro)"} on={state.light} disabled={locked} onClick={() => void run("Mudando o holofote…", () => adapter.aux(id, "light", !state.light))} icon={<Lightbulb />} txt="Holofote" sub={state.light ? "ligado" : "desligado"} />}
      <Tool
        label={cap.irManual ? `Modo noturno: ${irLabel[state.ir].toLowerCase()}. Trocar.` : "Visão noturna automática: a câmera troca sozinha ao escurecer"}
        on={cap.irManual && state.ir === "night"} disabled={locked || !cap.ir || !cap.irManual} onClick={cap.irManual ? noite : undefined}
        icon={state.ir === "day" ? <Sun /> : <Moon />} txt="Visão noturna" sub={!cap.irManual || state.ir === "auto" ? "automática" : irLabel[state.ir].toLowerCase()} />
    </div>
  );
  const sobre = (
    <>
      <dl className="cx-facts">
        <div><dt>Modelo</dt><dd data-na={!camera.info.model}>{[camera.info.manufacturer, camera.info.model].filter(Boolean).join(" ") || "sem informação"}</dd></div>
        <div><dt>Resolução</dt><dd data-na={!camera.info.resolutionMain}>{camera.info.resolutionMain ?? "sem informação"}{camera.info.resolutionSub ? <small>leve {camera.info.resolutionSub}</small> : null}</dd></div>
        <div><dt>Relógio da câmera</dt><dd data-na={state.clockOffsetSeconds === null}>{state.clockOffsetSeconds === null ? "sem leitura" : Math.abs(state.clockOffsetSeconds) < 60 ? "certo" : `${state.clockOffsetSeconds > 0 ? "adiantado" : "atrasado"} ${Math.round(Math.abs(state.clockOffsetSeconds) / 60)} min`}</dd></div>
        <div><dt>Firmware</dt><dd data-na={!camera.info.firmware}>{camera.info.firmware ?? "sem informação"}</dd></div>
        <div><dt>Caminho</dt><dd>{camera.info.hasTunnel ? "túnel provisório" : "rede da usina"}</dd></div>
        <div><dt>Posição</dt><dd data-na={!state.position}>{state.position ? `${state.position.pan?.toFixed(2) ?? "–"} / ${state.position.tilt?.toFixed(2) ?? "–"} / ${state.position.zoom?.toFixed(2) ?? "–"}` : "sem leitura"}{state.position ? <small>giro / inclinação / zoom</small> : null}</dd></div>
      </dl>
      <div className="cam-card-acts">
        <button type="button" className="cx-btn" disabled={!!pending || !cap.ptz}
          onClick={() => void run("Gravando a posição inicial…", async () => { await adapter.setHome(id); avisar("A vista atual virou a posição inicial."); }, false)}><Home size={16} />Vista atual como início</button>
        <button type="button" className="cx-btn" disabled={!!pending}
          onClick={() => void run("Relendo os recursos…", async () => { await adapter.probe(id); const c = await adapter.get(id); setCamera(c); avisar("Recursos relidos da câmera."); })}><RefreshCw size={16} />Reler recursos</button>
      </div>
      <div className="cam-keys">
        <p style={{ margin: 0 }}><kbd>↑ ↓ ← →</kbd>mover · <kbd>+</kbd><kbd>−</kbd>zoom · <kbd>H</kbd>início · <kbd>Esc</kbd>sair da tela cheia</p>
        <p style={{ margin: 0 }}>A imagem leva de 1 a 1,5 s para acompanhar o comando: é o tempo do codificador da câmera somado ao link da usina.</p>
      </div>
    </>
  );
  const video = (
    <>
      <div className="cam-field">
        <b>Qualidade</b>
        <div className="cx-seg" role="group" aria-label="Qualidade do vídeo">
          {([["sub", "SD"], ["hd", "HD"], ["uhd", "4K"]] as const).map(([q, t]) => (
            <button key={q} type="button" aria-pressed={qual === q} disabled={!!pending} onClick={() => void changeQuality(q)}>{t}</button>
          ))}
        </div>
        <p className="cx-sub">HD (1080p) é o padrão. 4K pesa mais, vale para telas grandes e muda o vídeo para todos por alguns segundos. Se a conexão travar, o vídeo desce sozinho para SD; volte aqui para subir.</p>
      </div>
      <div className="cam-field">
        <b>Transmissão</b>
        <div className="cx-seg" role="group" aria-label="Transmissão">
          {(["auto", "stable"] as const).map((t) => (
            <button key={t} type="button" aria-pressed={prefs.transport === t} onClick={() => adapter.setTransport(id, t)}>{t === "auto" ? "Rápida" : "Estável"}</button>
          ))}
        </div>
        <p className="cx-sub">Rápida: cerca de 1 s de atraso. Estável: 1,5 a 3 s, mas abre em qualquer rede. Use a Estável se a Rápida ficar sem imagem, como em alguns 4G.</p>
      </div>
      {cap.irManual && (
        <div className="cam-field">
          <b>Modo noturno</b>
          <div className="cx-seg" role="group" aria-label="Modo noturno">
            {state.irModes.map((v) => (
              <button key={v} type="button" aria-pressed={state.ir === v} disabled={!!pending || !cap.ir} onClick={() => void run("Mudando o modo noturno…", () => adapter.aux(id, "ir", v))}>{irLabel[v]}</button>
            ))}
          </div>
        </div>
      )}
    </>
  );
  const imagem = (
    <>
      {draft && (Object.keys(imagingNames) as Array<keyof typeof imagingNames>).map((k) => (
        <label className="cam-range" key={k}>
          <span>{imagingNames[k]}<output>{draft[k]}%</output></span>
          <input type="range" min={0} max={100} step={1} value={draft[k]} disabled={!cap.imaging || !!pending}
            onChange={(e) => { setDraft({ ...draft, [k]: Number(e.target.value) }); setDirty(true); }} />
        </label>
      ))}
      {draft && draft.wdr !== null && (
        <label className="cam-check"><span>Faixa dinâmica ampla<small>Equilibra partes muito claras e muito escuras.</small></span>
          <input type="checkbox" checked={!!draft.wdr} onChange={(e) => { setDraft({ ...draft, wdr: e.target.checked }); setDirty(true); }} /></label>
      )}
      {draft && draft.blc !== null && (
        <label className="cam-check"><span>Compensar contraluz<small>Realça o que está na frente de um fundo claro.</small></span>
          <input type="checkbox" checked={!!draft.blc} onChange={(e) => { setDraft({ ...draft, blc: e.target.checked }); setDirty(true); }} /></label>
      )}
      <div className="cam-card-acts">
        <button type="button" className="cx-btn" data-k="main" disabled={!dirty || !!pending || !cap.imaging}
          onClick={() => { if (draft) void run("Aplicando a imagem…", async () => { await adapter.setImaging(id, draft); setDirty(false); avisar("Ajustes de imagem aplicados."); }); }}>Aplicar</button>
        {dirty && <button type="button" className="cx-btn" onClick={() => { setDraft(state.imaging); setDirty(false); }}>Desfazer</button>}
      </div>
    </>
  );
  const semEstado = stateError ? <p className="cx-note" data-tone="warn" role="status">A câmera não confirmou o estado na última leitura. Som, luz e modo noturno podem estar desatualizados.</p> : null;

  const palco = (
    <div
      ref={stage}
      className="cam-stage"
      data-full={imerso}
      style={wiping ? { filter: "blur(1px)" } : undefined}
    >
      {adapter.renderStream(camera, onStream, reloadKey)}
      {stream === "offline" && (
        <div className="cam-center" role="alert">
          <VideoOff size={30} />
          <b>Imagem indisponível</b>
          <span>A câmera pode levar até 2 minutos para liberar o vídeo depois de um reinício. Os comandos continuam funcionando.</span>
          <button type="button" className="cx-btn" data-k="main" onClick={reconectar}>Reconectar</button>
        </div>
      )}
      {stream === "connecting" && <div className="cam-center" role="status"><LoaderCircle className="cam-spin" size={28} /><b>Aguardando a imagem…</b></div>}
      <div className="cam-hud top">
        <span className="cam-tag" data-tone={stream === "live" ? "live" : stream === "offline" ? "off" : undefined}>
          <i />{celular && !picker && !imerso ? <b>{camera.name} · </b> : null}{stream === "live" ? "Ao vivo" : stream === "offline" ? "Sem vídeo" : "Conectando"} · {qualTxt}{via && <small>{via}</small>}
        </span>
        {imerso && state.presets.length > 0 && (
          <div className="cam-quick" role="group" aria-label="Posições gravadas">
            {state.presets.map((p) => <button key={p.id} type="button" disabled={locked} onClick={() => goPreset(p)}>{p.name}</button>)}
          </div>
        )}
        {celular && !imerso && (
          <button type="button" className="cam-icon" aria-pressed={ampliado} aria-label={ampliado ? "Mostrar a imagem inteira" : "Ampliar a imagem: corta as laterais"} onClick={() => setAmpliado(!ampliado)}>
            {ampliado ? <ZoomOut size={20} /> : <ZoomIn size={20} />}
          </button>
        )}
        <button type="button" className="cam-icon" aria-label={full ? "Sair da tela cheia" : "Tela cheia"} title={full ? "Sair da tela cheia" : "Tela cheia"} onClick={() => void toggleFull()}>
          {full ? <Minimize size={20} /> : <Expand size={20} />}
        </button>
      </div>
      {imerso && (
        <div className="cam-full">
          <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
            {pares}
            <button type="button" className="cam-icon" aria-label="Voltar à posição inicial (H)" disabled={locked || !cap.ptz} onClick={goHome}><Home size={20} /></button>
            <button type="button" className="cam-icon" aria-label="Baixar foto em 4K" disabled={locked || !cap.snapshot} onClick={foto}><CameraIcon size={20} /></button>
          </div>
          {dial}
        </div>
      )}
      <div className="cam-hud bot" aria-live="polite" aria-atomic="true">
        {fala && (
          <span className="cam-say" data-tone={view.phase === "error" ? "crit" : undefined}>
            {pending ? <LoaderCircle size={16} className="cam-spin" /> : view.phase === "error" ? <AlertTriangle size={16} /> : view.phase !== "idle" ? <ArrowRight size={16} /> : null}
            {fala}
            {view.phase === "error" && <button type="button" onClick={() => void controller.retryStop()}>Confirmar parada</button>}
          </span>
        )}
      </div>
    </div>
  );

  const janelas = (
    <Dialog.Root open={janela !== null} onOpenChange={(o) => { if (!o) setJanela(null); }}>
      <Dialog.Portal container={full ? stage.current : undefined}>
        <div className={`${tema} cx-layer`}>
          <Dialog.Overlay className="cam-dlg-bg" />
          <Dialog.Content className="cam-dlg" aria-describedby="cam-dlg-d">
            {janela?.k === "delete" ? (
              <>
                <Dialog.Title asChild><h2>Apagar a posição {janela.p.name}?</h2></Dialog.Title>
                <p id="cam-dlg-d">A vista gravada sai da lista. A câmera continua onde está.</p>
                <div className="cx-acts">
                  <Dialog.Close asChild><button type="button" className="cx-btn">Cancelar</button></Dialog.Close>
                  <button type="button" className="cx-btn" data-k="crit" disabled={!!pending}
                    onClick={() => void run("Apagando…", async () => { await adapter.removePreset(id, janela.p.id); setJanela(null); avisar("Posição apagada."); })}>{pending || "Apagar"}</button>
                </div>
              </>
            ) : janela ? (
              <form onSubmit={(e) => {
                e.preventDefault();
                if (!nome.trim()) return;
                void run("Gravando a posição…", async () => { await adapter.savePreset(id, nome, janela.k === "edit" ? janela.p.id : undefined); setJanela(null); avisar("Posição gravada."); });
              }} style={{ display: "grid", gap: 14 }}>
                <Dialog.Title asChild><h2>{janela.k === "edit" ? "Renomear a posição" : "Gravar esta vista"}</h2></Dialog.Title>
                <p id="cam-dlg-d">{janela.k === "edit" ? "A miniatura é refeita com a vista atual." : "A posição e a miniatura atuais ficam salvas."}</p>
                <label htmlFor="cam-nome">Nome</label>
                <input id="cam-nome" autoFocus value={nome} maxLength={40} required placeholder="Ex.: entrada da casa de bombas" onChange={(e) => setNome(e.target.value)} />
                <div className="cx-acts">
                  <Dialog.Close asChild><button type="button" className="cx-btn">Cancelar</button></Dialog.Close>
                  <button type="submit" className="cx-btn" data-k="main" disabled={!nome.trim() || !!pending}>{pending || "Gravar"}</button>
                </div>
              </form>
            ) : null}
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );

  // Celular: console. O vídeo fica preso no alto; os comandos trocam de aba no lugar, sem empurrar a imagem.
  if (celular) {
    return (
      <>
        <div className="cam-console" data-ampliado={ampliado}>
          {palco}
          {picker}
          {semEstado}
          <div className="cam-tabs" role="tablist" aria-label="Comandos da câmera">
            {ABAS.map(([k, t]) => (
              <button key={k} type="button" role="tab" id={`cam-aba-${k}`} aria-selected={aba === k} aria-controls="cam-painel" onClick={() => { stop(); setAba(k); }}>{t}</button>
            ))}
          </div>
          <div className="cam-panel" id="cam-painel" role="tabpanel" aria-labelledby={`cam-aba-${aba}`}>
            {aba === "mover" && (
              <>
                <div className="cam-mover">{dial}<div className="cam-mover-lado">{pares}{inicio}</div></div>
                {velocidade}
              </>
            )}
            {aba === "posicoes" && (
              <>
                {grade}
                <div className="cam-card-acts">{gravar}{organizarBtn}</div>
              </>
            )}
            {aba === "recursos" && recursos}
            {aba === "ajustes" && (
              <>
                <section aria-labelledby="cam-vid"><h2 id="cam-vid">Vídeo</h2>{video}</section>
                <section aria-labelledby="cam-img"><h2 id="cam-img">Imagem</h2><p className="cx-sub">Vale para todos que olham esta câmera.</p>{imagem}</section>
                <section aria-labelledby="cam-sob"><h2 id="cam-sob">Sobre a câmera</h2>{sobre}</section>
              </>
            )}
          </div>
        </div>
        {janelas}
      </>
    );
  }

  return (
    <>
      <div className="cam-top">
        {palco}

        <div className="cam-side">
          <section className="cx-card" aria-labelledby="cam-mov">
            <header><div><h2 id="cam-mov">Movimento</h2><p className="cx-sub">Arraste e segure o círculo. Soltar para a câmera.</p></div></header>
            <div className="cam-move">{dial}{pares}</div>
            <div className="cam-move-foot">
              {velocidade}
              {inicio}
            </div>
          </section>

          <section className="cx-card" aria-labelledby="cam-pos">
            <header>
              <div><h2 id="cam-pos">Posições</h2><p className="cx-sub">Um toque leva a câmera à vista gravada.</p></div>
              {organizarBtn}
            </header>
            {grade}
            <div className="cam-card-acts">
              {gravar}
            </div>
          </section>
        </div>
      </div>

      {semEstado}

      <div className="cam-more">
        <div className="cx-stack">
        <section className="cx-card" aria-labelledby="cam-rec">
          <header><div><h2 id="cam-rec">Recursos</h2><p className="cx-sub">Som, voz, foto e lente.</p></div></header>
          {recursos}
        </section>

        <section className="cx-card" aria-labelledby="cam-sob">
          <header><div><h2 id="cam-sob">Sobre a câmera</h2></div></header>
          {sobre}
        </section>
        </div>

        <section className="cx-card" aria-labelledby="cam-vid">
          <header><div><h2 id="cam-vid">Vídeo</h2><p className="cx-sub">Qualidade e caminho da imagem neste aparelho.</p></div></header>
          {video}
        </section>

        <section className="cx-card" aria-labelledby="cam-img">
          <header><div><h2 id="cam-img">Imagem</h2><p className="cx-sub">Vale para todos que olham esta câmera.</p></div></header>
          {imagem}
        </section>

      </div>

      {janelas}
    </>
  );
}


function HoldBtn({ label, disabled, on, h, children }: { label: string; disabled: boolean; on: boolean; h: object; children: ReactNode }) {
  return (
    <button type="button" className="cam-hold" aria-label={label} title={label} disabled={disabled} aria-pressed={on} onContextMenu={(e) => e.preventDefault()} {...h}>
      {children}
    </button>
  );
}

function Tool({ label, on, disabled, onClick, icon, txt, sub }: { label: string; on?: boolean; disabled?: boolean; onClick?: () => void; icon: ReactNode; txt: string; sub?: string }) {
  return (
    <button type="button" className="cam-tool" aria-label={label} title={label} disabled={disabled} onClick={onClick} {...(on === undefined ? {} : { "aria-pressed": on })}>
      {icon}<span>{txt}</span>{sub && <small>{sub}</small>}
    </button>
  );
}

/** Endereço antigo /cameras/<id>: descobre a planta da câmera e leva à tela nova. */
export function CameraAntiga({ id, go }: { id: string; go: (p: string, o?: { replace?: boolean }) => void }) {
  const list = trpc.camera.list.useQuery(undefined);
  const destino = useMemo(() => {
    if (!list.data) return null;
    const site = list.data.find((s) => s.cameras.some((c) => String(c.id) === id));
    return site ? `/planta/${site.slug}/cameras/${id}` : `/planta/${list.data[0]?.slug ?? "barragem"}/cameras`;
  }, [list.data, id]);
  useEffect(() => {
    if (destino) go(destino, { replace: true });
    else if (list.isError) go("/planta/barragem/cameras", { replace: true });
  }, [destino, list.isError, go]);
  return null;
}
