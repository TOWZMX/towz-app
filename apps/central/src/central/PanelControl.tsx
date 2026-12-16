/* ================= PANEL DE CONTROL — TOWZ CENTRAL v2.0.0 (ZERO-MOCK) =================
   SOLO visible para el SUPERUSUARIO. Pestañas internas:
   1. Condiciones   2. Costos   3. Usuarios   4. Agenda masiva
   5. Días festivos   6. Buzón   7. Logs   8. Vehículos   9. Industrial
   API Keys / Pagos / Demo ELIMINADOS (ahora se administran fuera o no aplican).
   ============================================================================= */

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Search, Trash2, Upload, Download, X } from "lucide-react";
import {
  condicionesActivas, guardarCfg, guardarInterno, guardarUi, leerBuzon, leerCfg, leerUi,
  leerInternos, proximoFestivo, validarPasswordSegura, NOMBRE_AGENDA,
  type CfgCentral, type DiaFestivo, type RolInterno, type RangoHora, type TipoAgenda, type UsuarioInterno,
} from "./datos";
import { emitirEvento, leerLog } from "../utils/syncLog";
import { db } from "../services/towzStorage";
import { Caja, Toggle, Num } from "./PanelUi";
import { TabCondicionesApi, TabCostosApi, TabFestivosApi } from "./PanelPrecios";
import { TabBuzonApi, TabLogsApi, TabUsuariosApi } from "./PanelServidor";
import { TabCatalogoApi } from "./PanelCatalogos";
import { TabFacturasGlobalesApi, TabPortalApi } from "./PanelFacturacion";
import { TabFlotillasApi } from "./PanelFlotillas";
import { apiCentral, hayApi } from "../services/api";
import { cargarAgenda, agregarEntrada, csvDeAgenda, filasDeCsv, mensajeAgenda, CAMPOS_EXTRA } from "./agendaDatos";

const ISO = (d: Date) => d.toISOString().slice(0, 10);
const DIAS_SEM = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

/* ================= 1. CONDICIONES ================= */
function TabCondiciones({ cfg, setCfg }: { cfg: CfgCentral; setCfg: (c: CfgCentral) => void }) {
  const c = cfg.condiciones;
  const save = (nc: CfgCentral["condiciones"]) => { const n = { ...cfg, condiciones: nc }; setCfg(n); };
  const ordenar = (r: RangoHora[]) => [...r].sort((a, b) => a.desde.localeCompare(b.desde));
  const activas = condicionesActivas(cfg);
  return (
    <div className="space-y-4">
      <Caja titulo="Hora Pico" desc="Rangos de tiempo agregables; siempre se acomodan en orden cronológico.">
        <div className="flex items-center gap-3"><Toggle on={c.horaPico.activo} onClick={() => save({ ...c, horaPico: { ...c.horaPico, activo: !c.horaPico.activo } })} />
          <span className="text-neutral-400 text-xs">{c.horaPico.activo ? "Activada" : "Apagada"}</span></div>
        {ordenar(c.horaPico.rangos).map(r => (
          <div key={r.id} className="flex flex-wrap items-center gap-2 bg-neutral-800/60 border border-neutral-700 rounded-xl px-3 py-2.5">
            <Toggle on={r.activo} onClick={() => save({ ...c, horaPico: { ...c.horaPico, rangos: c.horaPico.rangos.map(x => x.id === r.id ? { ...x, activo: !x.activo } : x) } })} />
            <input type="time" value={r.desde} onChange={e => save({ ...c, horaPico: { ...c.horaPico, rangos: ordenar(c.horaPico.rangos.map(x => x.id === r.id ? { ...x, desde: e.target.value } : x)) } })}
              className="h-9 rounded-lg bg-neutral-800 border border-neutral-700 px-2 text-sm text-white [color-scheme:dark]" />
            <span className="text-neutral-500 text-xs">a</span>
            <input type="time" value={r.hasta} onChange={e => save({ ...c, horaPico: { ...c.horaPico, rangos: ordenar(c.horaPico.rangos.map(x => x.id === r.id ? { ...x, hasta: e.target.value } : x)) } })}
              className="h-9 rounded-lg bg-neutral-800 border border-neutral-700 px-2 text-sm text-white [color-scheme:dark]" />
            <span className="text-amber-400 text-xs font-bold">+%</span>
            <Num v={r.pct} max={200} set={n => save({ ...c, horaPico: { ...c.horaPico, rangos: c.horaPico.rangos.map(x => x.id === r.id ? { ...x, pct: n } : x) } })} />
            <button onClick={() => save({ ...c, horaPico: { ...c.horaPico, rangos: c.horaPico.rangos.filter(x => x.id !== r.id) } })}
              className="text-red-400 hover:text-red-300 active:scale-95 transition"><Trash2 className="w-4 h-4" /></button>
          </div>
        ))}
        <button onClick={() => save({ ...c, horaPico: { ...c.horaPico, rangos: ordenar([...c.horaPico.rangos, { id: `hp${Date.now()}`, desde: "12:00", hasta: "14:00", pct: 10, activo: true }]) } })}
          className="h-9 px-3 rounded-xl bg-neutral-800 border border-neutral-700 text-orange-300 text-xs font-bold flex items-center gap-1.5 active:scale-95 transition"><Plus className="w-4 h-4" /> Agregar rango</button>
      </Caja>
      <Caja titulo="Fin De Semana" desc="Por defecto sábado y domingo; puedes incluir el viernes.">
        <div className="flex items-center gap-3"><Toggle on={c.finSemana.activo} onClick={() => save({ ...c, finSemana: { ...c.finSemana, activo: !c.finSemana.activo } })} />
          <span className="text-neutral-400 text-xs">{c.finSemana.activo ? "Activado" : "Apagado"}</span>
          <span className="text-amber-400 text-xs font-bold ml-auto">+%</span>
          <Num v={c.finSemana.pct} max={200} set={n => save({ ...c, finSemana: { ...c.finSemana, pct: n } })} /></div>
        <div className="flex gap-1.5">
          {DIAS_SEM.map((d, i) => (
            <button key={d} onClick={() => save({ ...c, finSemana: { ...c.finSemana, dias: c.finSemana.dias.includes(i) ? c.finSemana.dias.filter(x => x !== i) : [...c.finSemana.dias, i].sort() } })}
              className={`h-9 px-3 rounded-xl text-xs font-bold border active:scale-95 transition ${c.finSemana.dias.includes(i) ? "bg-orange-600 border-orange-500 text-white" : "bg-neutral-800 border-neutral-700 text-neutral-400"}`}>{d}</button>
          ))}
        </div>
      </Caja>
      <Caja titulo="Día Festivo" desc="Las fechas se gestionan en la pestaña Días festivos; aquí solo el % y el interruptor.">
        <div className="flex items-center gap-3"><Toggle on={c.diaFestivo.activo} onClick={() => save({ ...c, diaFestivo: { ...c.diaFestivo, activo: !c.diaFestivo.activo } })} />
          <span className="text-neutral-400 text-xs">{c.diaFestivo.activo ? "Activado" : "Apagado"}</span>
          <span className="text-amber-400 text-xs font-bold ml-auto">+%</span>
          <Num v={c.diaFestivo.pct} max={200} set={n => save({ ...c, diaFestivo: { ...c.diaFestivo, pct: n } })} /></div>
        <p className="text-neutral-500 text-[11px]">Activas AHORA: {activas.length ? activas.map(a => `${a.nombre} +${a.pct}%`).join(" · ") : "ninguna (tarifa normal)"}</p>
      </Caja>
    </div>
  );
}

/* ================= 2. COSTOS ================= */
function TabCostos({ cfg, setCfg }: { cfg: CfgCentral; setCfg: (c: CfgCentral) => void }) {
  const save = (t: "A" | "B" | "C" | "D", k: string, v: number) => {
    const n = { ...cfg, costos: { ...cfg.costos, [t]: { ...cfg.costos[t], [k]: v } } };
    setCfg(n);
  };
  const CAMPOS: [keyof CfgCentral["costos"]["A"], string][] = [
    ["banderazo", "Banderazo"], ["cargoMinimo", "Cargo mínimo"], ["porKm", "Tarifa por kilómetro"],
    ["maniobraEspecial", "Maniobra especial"], ["horaEspera", "Hora de espera"], ["cancelacion", "Cancelación"]];
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {(["A", "B", "C", "D"] as const).map(t => (
        <Caja key={t} titulo={`Grúa tipo ${t}`} desc={`Tarifas completas del tipo ${t}`}>
          {CAMPOS.map(([k, et]) => (
            <div key={k} className="flex items-center justify-between gap-3">
              <span className="text-neutral-400 text-xs">{et}</span>
              <div className="flex items-center gap-1"><span className="text-neutral-600 text-xs">$</span>
                <Num v={cfg.costos[t][k]} set={v => save(t, k, v)} /></div>
            </div>
          ))}
        </Caja>
      ))}
    </div>
  );
}

/* ================= 3. USUARIOS ================= */
function TabUsuarios({ yo }: { yo: string }) {
  const [version, setVersion] = useState(0);
  const [q, setQ] = useState("");
  const [modal, setModal] = useState<null | { modo: "agregar" | "ver" | "editar" | "password"; u?: UsuarioInterno }>(null);
  const [nombre, setNombre] = useState(""); const [correo, setCorreo] = useState(""); const [telefono, setTelefono] = useState("");
  const [rol, setRol] = useState<RolInterno>("soporte"); const [pass, setPass] = useState("");
  const [monitor, setMonitor] = useState(false);
  const [usuarios, setUsuarios] = useState<UsuarioInterno[]>([]);
  const [cargando, setCargando] = useState(false);

  useEffect(() => {
    setCargando(true);
    leerInternos().then(u => { setUsuarios(u); setCargando(false); }).catch(() => setCargando(false));
  }, [version]);

  const reglas = validarPasswordSegura(pass);
  const filtrados = usuarios.filter(u => !q.trim() || (u.nombre + u.correo).toLowerCase().includes(q.toLowerCase()));

  const abrir = (modo: "agregar" | "ver" | "editar" | "password", u?: UsuarioInterno) => {
    setNombre(u?.nombre ?? ""); setCorreo(u?.correo ?? ""); setTelefono("81 0000 0000"); setRol(u?.rol ?? "soporte"); setPass("");
    setMonitor(!!u?.monitor);
    setModal({ modo, u });
  };
  const accion = async () => {
    if (!modal) return;
    if (modal.modo === "agregar") {
      await guardarInterno({ correo: correo.trim(), nombre: nombre.trim(), rol, creado: ISO(new Date()), monitor });
      emitirEvento("usuario_agregado", "central", { correo, rol, de: yo });
    } else if (modal.modo === "password") {
      if (modal.u) await guardarInterno({ ...modal.u, password: pass });
      emitirEvento("password_cambiada_otro", "central", { correo: modal.u?.correo, de: yo });
    } else if (modal.modo === "editar") {
      if (modal.u) await guardarInterno({ ...modal.u, nombre: nombre.trim(), rol, monitor });
      emitirEvento("usuario_editado", "central", { correo: modal.u?.correo, de: yo });
    }
    setModal(null); setVersion(v => v + 1);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <div className="relative flex-1 min-w-52">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar usuario por nombre o correo…"
            className="w-full h-10 rounded-xl bg-neutral-900 border border-neutral-800 pl-9 pr-3 text-sm text-white focus:outline-none focus:border-orange-600" />
        </div>
        <button onClick={() => abrir("agregar")} className="h-10 px-4 rounded-xl bg-orange-600 text-white text-xs font-bold flex items-center gap-1.5 active:scale-95 transition">
          <Plus className="w-4 h-4" /> Agregar usuario</button>
      </div>
      {cargando && <p className="text-neutral-500 text-sm">Cargando usuarios…</p>}
      {!cargando && usuarios.length === 0 && (
        <div className="bg-neutral-900 border border-neutral-800 rounded-2xl p-8 text-center">
          <p className="text-neutral-400 text-sm font-semibold">Sin usuarios en el sistema</p>
          <p className="text-neutral-600 text-xs mt-1">Solo existe el superusuario semilla. Agrega operadores y administradores desde aquí.</p>
        </div>
      )}
      {usuarios.length > 0 && (
        <div className="bg-neutral-900 border border-neutral-800 rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-neutral-500 text-[11px] border-b border-neutral-800">
              {["Nombre", "Usuario", "Teléfono", "Correo", "Rol", "Estado", "Acciones"].map(h => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}
            </tr></thead>
            <tbody>
              {filtrados.map(u => (
                <tr key={u.correo} className="border-b border-neutral-800/60 hover:bg-neutral-800/40">
                  <td className="px-4 py-2.5 text-neutral-200 text-xs font-semibold">{u.nombre}</td>
                  <td className="px-4 py-2.5 text-neutral-400 text-xs">@{u.correo.split("@")[0]}</td>
                  <td className="px-4 py-2.5 text-neutral-400 text-xs">81 0000 0000</td>
                  <td className="px-4 py-2.5 text-neutral-400 text-xs">{u.correo}</td>
                  <td className="px-4 py-2.5"><span className={`text-[10px] px-2 py-1 rounded-full border font-semibold ${u.rol === "administrador" ? "bg-orange-500/20 text-orange-300 border-orange-500/40" : "bg-neutral-800 text-neutral-300 border-neutral-700"}`}>{u.rol}</span></td>
                  <td className="px-4 py-2.5"><span className="flex items-center gap-1.5 text-[11px] text-green-300"><span className="w-2 h-2 rounded-full bg-green-400" /> En línea</span></td>
                  <td className="px-4 py-2.5">
                    <div className="flex gap-1.5">
                      <button onClick={() => abrir("ver", u)} className="h-8 px-2.5 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-300 text-[11px] active:scale-95 transition">Ver</button>
                      <button onClick={() => abrir("editar", u)} className="h-8 px-2.5 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-300 text-[11px] active:scale-95 transition">Editar</button>
                      <button onClick={() => abrir("password", u)} className="h-8 px-2.5 rounded-lg bg-neutral-800 border border-amber-700/50 text-amber-300 text-[11px] active:scale-95 transition">Contraseña</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtrados.length === 0 && <p className="p-6 text-center text-neutral-500 text-sm">Ningún usuario coincide con la búsqueda.</p>}
        </div>
      )}
      {/* Modal */}
      {modal && (
        <div className="fixed inset-0 z-[900] flex items-center justify-center bg-black/60" onClick={() => setModal(null)}>
          <div className="w-[420px] max-w-[92vw] max-h-[86vh] overflow-y-auto bg-neutral-900 border border-neutral-700 rounded-2xl shadow-2xl p-5 space-y-3" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <p className="text-white font-bold">{{ agregar: "Agregar usuario", ver: "Perfil del usuario", editar: "Editar usuario", password: "Cambiar contraseña" }[modal.modo]}</p>
              <button onClick={() => setModal(null)} className="active:scale-95 transition"><X className="w-4 h-4 text-neutral-500" /></button>
            </div>
            {modal.modo !== "password" && (
              <>
                <label className="block"><span className="text-neutral-400 text-xs">Nombre completo</span>
                  <input value={nombre} onChange={e => setNombre(e.target.value)} disabled={modal.modo === "ver"}
                    className="mt-1 w-full h-11 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-sm text-white disabled:opacity-60 focus:outline-none focus:border-orange-600" /></label>
                <label className="block"><span className="text-neutral-400 text-xs">Correo electrónico</span>
                  <input value={correo} onChange={e => setCorreo(e.target.value)} disabled={modal.modo === "ver"}
                    className="mt-1 w-full h-11 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-sm text-white disabled:opacity-60 focus:outline-none focus:border-orange-600" /></label>
                <label className="block"><span className="text-neutral-400 text-xs">Teléfono</span>
                  <input value={telefono} onChange={e => setTelefono(e.target.value)} disabled={modal.modo === "ver"}
                    className="mt-1 w-full h-11 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-sm text-white disabled:opacity-60 focus:outline-none focus:border-orange-600" /></label>
                <label className="block"><span className="text-neutral-400 text-xs">Rol</span>
                  <select value={rol} onChange={e => setRol(e.target.value as RolInterno)} disabled={modal.modo === "ver"}
                    className="mt-1 w-full h-11 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-sm text-white disabled:opacity-60 focus:outline-none focus:border-orange-600">
                    <option value="superusuario">Superusuario</option>
                    <option value="administrador">Administrador</option>
                    <option value="soporte">Soporte / Servicio al Cliente</option>
                  </select></label>
                <div className="flex items-center gap-3">
                  <Toggle on={monitor} onClick={() => modal.modo !== "ver" && setMonitor(v => !v)} />
                  <div>
                    <p className="text-neutral-200 text-xs font-semibold">Acceso al Monitor TOWZ</p>
                    <p className="text-neutral-500 text-[10px]">El usuario puede ver el mapa de control en vivo.</p>
                  </div>
                </div>
              </>
            )}
            {modal.modo === "password" && (
              <>
                <p className="text-neutral-400 text-xs">Nueva contraseña para <b className="text-white">{modal.u?.nombre}</b></p>
                <input type="text" value={pass} onChange={e => setPass(e.target.value)} placeholder="Mínimo 10 caracteres…"
                  className="w-full h-11 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-sm text-white focus:outline-none focus:border-orange-600" />
                <div className="grid grid-cols-2 gap-1">
                  {reglas.reglas.map(r => <p key={r.texto} className={`text-[10px] ${r.cumple ? "text-green-400" : "text-neutral-500"}`}>{r.cumple ? "✓" : "○"} {r.texto}</p>)}
                </div>
              </>
            )}
            {modal.modo !== "ver" && (
              <button onClick={accion} disabled={modal.modo === "password" ? !reglas.ok : (!nombre.trim() || !correo.trim())}
                className="w-full h-11 rounded-xl bg-orange-600 disabled:bg-neutral-800 disabled:text-neutral-600 text-white text-sm font-bold active:scale-95 transition">
                {modal.modo === "agregar" ? "Guardar usuario" : modal.modo === "password" ? "Cambiar contraseña" : "Guardar cambios"}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ================= 4. AGENDA MASIVA ================= */
function TabAgendaMasiva({ yo }: { yo: string }) {
  const [tipo, setTipo] = useState<TipoAgenda>("proveedores");
  const [version, setVersion] = useState(0);
  const [lista, setLista] = useState<Awaited<ReturnType<typeof cargarAgenda>>>([]);
  const [aviso, setAviso] = useState("");
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let vivo = true;
    cargarAgenda(tipo).then(l => { if (vivo) setLista(l); }).catch(e => { if (vivo) setError(mensajeAgenda(e)); });
    return () => { vivo = false; };
  }, [tipo, version]);
  const exportar = () => {
    const blob = new Blob(["\uFEFF" + csvDeAgenda(tipo, lista)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `agenda_${tipo}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  const importar = (f: File) => f.text().then(async txt => {
    setAviso(""); setError("");
    const filas = filasDeCsv(tipo, txt);
    try {
      if (hayApi) {
        const r = await apiCentral.importarAgenda(tipo, filas);
        const malas = r.errores.slice(0, 5).map(e => `fila ${e.fila}`).join(", ");
        setAviso(`Se agregaron ${r.agregadas}. ${r.omitidas} ya existían${r.errores.length ? `. ${r.errores.length} con error (${malas}${r.errores.length > 5 ? "…" : ""})` : ""}.`);
        emitirEvento("agenda_importacion", "central", { tipo, registros: r.agregadas, de: yo });
      } else {
        for (const fila of filas) await agregarEntrada(tipo, fila);
        setAviso(`Se agregaron ${filas.length}.`);
      }
      setVersion(v => v + 1);
    } catch (e) { setError(mensajeAgenda(e)); }
  });
  return (
    <div className="space-y-4">
      <Caja titulo="Agenda Masiva" desc="Descarga la agenda actual o importa registros desde CSV. Columnas: nombre, contacto y los campos de cada tipo, en ese orden.">
        <div className="flex flex-wrap gap-2">
          {(Object.keys(NOMBRE_AGENDA) as TipoAgenda[]).map(t => (
            <button key={t} onClick={() => { setTipo(t); setAviso(""); setError(""); }}
              className={`h-9 px-3 rounded-xl text-xs font-bold border active:scale-95 transition ${tipo === t ? "bg-orange-600 border-orange-500 text-white" : "bg-neutral-800 border-neutral-700 text-neutral-400"}`}>{NOMBRE_AGENDA[t]}</button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={exportar} className="h-10 px-4 rounded-xl bg-neutral-800 border border-neutral-700 text-neutral-200 text-xs font-bold flex items-center gap-1.5 active:scale-95 transition"><Download className="w-4 h-4" /> Descargar CSV</button>
          <button onClick={() => fileRef.current?.click()} className="h-10 px-4 rounded-xl bg-neutral-800 border border-neutral-700 text-neutral-200 text-xs font-bold flex items-center gap-1.5 active:scale-95 transition"><Upload className="w-4 h-4" /> Importar CSV</button>
          <input ref={fileRef} type="file" accept=".csv" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) void importar(f); e.target.value = ""; }} />
        </div>
        <p className="text-neutral-600 text-[11px]">Columnas para {NOMBRE_AGENDA[tipo]}: nombre, contacto{CAMPOS_EXTRA[tipo].map(c => `, ${c}`).join("")}. Los nombres que ya existen se omiten.</p>
        {aviso && <p className="text-green-400 text-xs">{aviso}</p>}
        {error && <p className="text-red-400 text-xs">{error}</p>}
        <p className="text-neutral-500 text-[11px]">Registros actuales en <b className="text-white">{NOMBRE_AGENDA[tipo]}</b>: {lista.length}</p>
        {lista.length === 0 && <p className="text-neutral-600 text-sm">La agenda está vacía. Importa un CSV o agrega registros desde la pestaña Agenda.</p>}
      </Caja>
    </div>
  );
}

/* ================= 5. DÍAS FESTIVOS ================= */
function TabFestivos({ cfg, setCfg, yo }: { cfg: CfgCentral; setCfg: (c: CfgCentral) => void; yo: string }) {
  const [anio, setAnio] = useState(""); const [mes, setMes] = useState(""); const [dia, setDia] = useState(""); const [nombre, setNombre] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const prox = proximoFestivo(cfg.diasFestivos);
  const save = (nf: DiaFestivo[]) => setCfg({ ...cfg, diasFestivos: nf });
  const agregar = async () => {
    const a = Number(anio), m = Number(mes), d = Number(dia);
    if (!nombre.trim() || !a || !m || !d) return;
    const fecha = `${a}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (cfg.diasFestivos.find(f => f.fecha === fecha)) return;
    const nuevo = [...cfg.diasFestivos, { fecha, nombre: nombre.trim() }];
    save(nuevo);
    /* Sync al adapter */
    try {
      await db.dias_festivos.crear({ id: crypto.randomUUID(), fecha, conmemoracion: nombre.trim(), ambito: "nacional", activo: true });
    } catch { /* sin crypto.randomUUID */ }
    emitirEvento("festivo_agregado", "central", { fecha, nombre: nombre.trim(), de: yo });
    setAnio(""); setMes(""); setDia(""); setNombre("");
  };
  const importar = (f: File) => f.text().then(async txt => {
    const lineas = txt.split("\n").slice(1).filter(l => l.trim());
    const nuevos: DiaFestivo[] = [];
    let n = 0;
    lineas.forEach(l => {
      const m = l.match(/^(\d{4})-(\d{2})-(\d{2})[,;]\s*(.+)$/);
      if (m && !cfg.diasFestivos.find(f => f.fecha === `${m[1]}-${m[2]}-${m[3]}`)) { nuevos.push({ fecha: `${m[1]}-${m[2]}-${m[3]}`, nombre: m[4].trim() }); n++; }
    });
    save([...cfg.diasFestivos, ...nuevos]);
    for (const f of nuevos) {
      try { await db.dias_festivos.crear({ id: crypto.randomUUID(), fecha: f.fecha, conmemoracion: f.nombre, ambito: "nacional", activo: true }); } catch { /* */ }
    }
    emitirEvento("festivos_importados", "central", { registros: n, de: yo });
  });
  const hoy = new Date(); const y = hoy.getFullYear(), mo = hoy.getMonth();
  const primero = new Date(y, mo, 1).getDay(); const nDias = new Date(y, mo + 1, 0).getDate();
  const esFestivo = (d: number) => cfg.diasFestivos.find(f => f.fecha === `${y}-${String(mo + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  return (
    <div className="space-y-4">
      {prox && (
        <div className="bg-gradient-to-r from-orange-600/20 to-transparent border border-orange-600/40 rounded-2xl p-5">
          <p className="text-orange-300 text-xs font-bold">PRÓXIMO DÍA FESTIVO</p>
          <p className="text-white text-xl font-bold mt-1">{prox.f.nombre}</p>
          <p className="text-orange-400 text-sm mt-0.5">{prox.f.fecha} — en <b>{prox.dias} días</b></p>
        </div>
      )}
      <Caja titulo="Vista De Calendario" desc="Calendario clásico del mes actual; los días festivos se marcan en naranja.">
        <div className="rounded-2xl border border-neutral-800 overflow-hidden">
          <div className="grid grid-cols-7 bg-neutral-800/60">
            {["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"].map(d => (
              <p key={d} className="text-neutral-400 text-[11px] font-bold py-2.5 text-center border-r border-neutral-800 last:border-r-0">{d}</p>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {Array.from({ length: primero }).map((_, i) => <div key={`v${i}`} className="min-h-[72px] bg-neutral-950/40 border-r border-b border-neutral-800" />)}
            {Array.from({ length: nDias }).map((_, i) => {
              const f = esFestivo(i + 1);
              return (
                <div key={i} title={f?.nombre} className={`min-h-[72px] p-2 border-r border-b border-neutral-800 align-top ${f ? "bg-orange-600/15" : ""}`}>
                  <p className={`text-[11px] font-semibold ${f ? "text-orange-400" : "text-neutral-500"}`}>{i + 1}</p>
                  {f && <span className="inline-block mt-1 text-[9px] font-bold text-orange-300 bg-orange-600/25 rounded-full px-1.5 py-0.5 leading-tight">{f.nombre}</span>}
                </div>
              );
            })}
          </div>
        </div>
      </Caja>
      <Caja titulo="Agregar Día Festivo" desc="Cajas de texto sencillas: año, mes, día y el nombre del evento.">
        <div className="flex flex-wrap items-center gap-2">
          <input value={anio} onChange={e => setAnio(e.target.value)} placeholder="Año" className="w-20 h-10 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-sm text-white text-center focus:outline-none focus:border-orange-600" />
          <input value={mes} onChange={e => setMes(e.target.value)} placeholder="Mes" className="w-16 h-10 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-sm text-white text-center focus:outline-none focus:border-orange-600" />
          <input value={dia} onChange={e => setDia(e.target.value)} placeholder="Día" className="w-16 h-10 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-sm text-white text-center focus:outline-none focus:border-orange-600" />
          <input value={nombre} onChange={e => setNombre(e.target.value)} placeholder="Nombre del evento" className="flex-1 min-w-40 h-10 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-sm text-white focus:outline-none focus:border-orange-600" />
          <button onClick={agregar} disabled={!nombre.trim()} className="h-10 px-4 rounded-xl bg-orange-600 disabled:bg-neutral-800 disabled:text-neutral-600 text-white text-xs font-bold active:scale-95 transition">Agregar</button>
          <button onClick={() => fileRef.current?.click()} className="h-10 px-4 rounded-xl bg-neutral-800 border border-neutral-700 text-neutral-200 text-xs font-bold flex items-center gap-1.5 active:scale-95 transition"><Upload className="w-4 h-4" /> Importar CSV</button>
          <input ref={fileRef} type="file" accept=".csv" className="hidden" onChange={e => e.target.files?.[0] && importar(e.target.files[0])} />
        </div>
        <p className="text-neutral-600 text-[10px]">El CSV (formato AAAA-MM-DD,nombre) solo AGREGA fechas nuevas; las existentes no se modifican.</p>
      </Caja>
      <Caja titulo="Días Festivos Registrados" desc="Se pueden borrar, pero no editar ni mover de fecha.">
        <div className="space-y-1.5 max-h-72 overflow-y-auto">
          {[...cfg.diasFestivos].sort((a, b) => a.fecha.localeCompare(b.fecha)).map(f => (
            <div key={f.fecha} className="flex items-center justify-between bg-neutral-800/60 border border-neutral-700 rounded-xl px-3 py-2">
              <span className="text-neutral-300 text-xs"><b className="text-orange-400">{f.fecha}</b> · {f.nombre}</span>
              <button onClick={() => { save(cfg.diasFestivos.filter(x => x.fecha !== f.fecha)); emitirEvento("festivo_borrado", "central", { fecha: f.fecha, de: yo }); }}
                className="text-red-400 hover:text-red-300 active:scale-95 transition"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
          {cfg.diasFestivos.length === 0 && <p className="text-neutral-600 text-sm">Sin días festivos registrados.</p>}
        </div>
      </Caja>
    </div>
  );
}

/* ================= 6. BUZÓN ================= */
function TabBuzon() {
  const buzon = leerBuzon();
  return (
    <Caja titulo="Buzón De Sugerencias" desc="Lo que los usuarios dejan desde su menú de perfil. Solo llega al superusuario.">
      {buzon.length === 0 && (
        <div className="text-center py-6">
          <p className="text-neutral-400 text-sm font-semibold">Buzón vacío</p>
          <p className="text-neutral-600 text-xs mt-1">Los usuarios pueden enviar sugerencias desde su perfil.</p>
        </div>
      )}
      <div className="space-y-2 max-h-[60vh] overflow-y-auto">
        {[...buzon].reverse().map((s, i) => (
          <div key={i} className="bg-neutral-800/60 border border-neutral-700 rounded-xl px-3 py-2.5">
            <p className="text-neutral-300 text-xs">{s.texto}</p>
            <p className="text-neutral-600 text-[10px] mt-1">{s.de} · {new Date(s.ts).toLocaleString("es-MX")}</p>
          </div>
        ))}
      </div>
    </Caja>
  );
}

/* ================= 7. LOGS ================= */
function TabLogs() {
  const [q, setQ] = useState("");
  const log = leerLog();
  const lineas = log.split("\n").filter(l => l.trim() && (!q.trim() || l.toLowerCase().includes(q.toLowerCase())));
  const exportar = () => {
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([log], { type: "text/plain;charset=utf-8" })); a.download = "towz_logs.txt"; a.click(); URL.revokeObjectURL(a.href);
  };
  return (
    <Caja titulo="Logs Del Sistema" desc="Todo lo que hace cualquier usuario: cotizaciones, conversaciones vistas, cambios de contraseña, etc.">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Filtrar logs…"
            className="w-full h-10 rounded-xl bg-neutral-800 border border-neutral-700 pl-9 pr-3 text-sm text-white focus:outline-none focus:border-orange-600" />
        </div>
        <button onClick={exportar} className="h-10 px-4 rounded-xl bg-neutral-800 border border-neutral-700 text-neutral-200 text-xs font-bold flex items-center gap-1.5 active:scale-95 transition"><Download className="w-4 h-4" /> Exportar</button>
      </div>
      <pre className="bg-neutral-950 border border-neutral-800 rounded-xl p-3 text-[10px] text-neutral-400 max-h-[50vh] overflow-y-auto whitespace-pre-wrap">{lineas.slice(-400).join("\n") || "Sin eventos registrados."}</pre>
    </Caja>
  );
}

/* ================= 8/9. CATÁLOGOS ================= */
type RegistroCat = { nombre: string; datos: string; creado: string };
const LLAVE_CAT = (t: "civil" | "industrial") => `towz_central_csv_${t}`;
function TabCatalogo({ tipo, yo }: { tipo: "civil" | "industrial"; yo: string }) {
  const titulo = tipo === "civil" ? "Vehículos" : "Equipo industrial";
  const [version, setVersion] = useState(0);
  const [q, setQ] = useState("");
  const [nombre, setNombre] = useState(""); const [datos, setDatos] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const lista: RegistroCat[] = useMemo(() => { try { return JSON.parse(localStorage.getItem(LLAVE_CAT(tipo)) || "[]"); } catch { return []; } }, [tipo, version]);
  const filtrada = lista.filter(r => !q.trim() || (r.nombre + r.datos).toLowerCase().includes(q.toLowerCase()));
  const guardar = (l: RegistroCat[]) => { localStorage.setItem(LLAVE_CAT(tipo), JSON.stringify(l)); setVersion(v => v + 1); };
  const agregar = () => {
    if (!nombre.trim()) return;
    guardar([...lista, { nombre: nombre.trim(), datos: datos.trim(), creado: ISO(new Date()) }]);
    emitirEvento("catalogo_alta", "central", { tipo, nombre, de: yo }); setNombre(""); setDatos("");
  };
  const importar = (f: File) => f.text().then(txt => {
    const nuevos = txt.split("\n").slice(1).filter(l => l.trim()).map(l => {
      const c = l.split(",").map(x => x.replace(/^"|"$/g, ""));
      return { nombre: c[0] ?? "", datos: c.slice(1).join(", "), creado: ISO(new Date()) };
    });
    guardar([...lista, ...nuevos]); emitirEvento("catalogo_importacion", "central", { tipo, registros: nuevos.length, de: yo });
  });
  return (
    <div className="space-y-4">
      <Caja titulo={titulo} desc={`Catálogo de ${titulo.toLowerCase()} con las columnas ya cargadas.`}>
        <div className="flex flex-wrap gap-2">
          <input value={nombre} onChange={e => setNombre(e.target.value)} placeholder="Nombre / modelo *"
            className="flex-1 min-w-40 h-10 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-sm text-white focus:outline-none focus:border-orange-600" />
          <input value={datos} onChange={e => setDatos(e.target.value)} placeholder="Características (marca, año, capacidad…)"
            className="flex-[2] min-w-52 h-10 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-sm text-white focus:outline-none focus:border-orange-600" />
          <button onClick={agregar} disabled={!nombre.trim()} className="h-10 px-4 rounded-xl bg-orange-600 disabled:bg-neutral-800 disabled:text-neutral-600 text-white text-xs font-bold active:scale-95 transition">Agregar</button>
          <button onClick={() => fileRef.current?.click()} className="h-10 px-4 rounded-xl bg-neutral-800 border border-neutral-700 text-neutral-200 text-xs font-bold flex items-center gap-1.5 active:scale-95 transition"><Upload className="w-4 h-4" /> Importar lista</button>
          <input ref={fileRef} type="file" accept=".csv" className="hidden" onChange={e => e.target.files?.[0] && importar(e.target.files[0])} />
        </div>
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder={`Buscar en ${titulo.toLowerCase()}…`}
            className="w-full h-10 rounded-xl bg-neutral-800 border border-neutral-700 pl-9 pr-3 text-sm text-white focus:outline-none focus:border-orange-600" />
        </div>
        <div className="space-y-1.5 max-h-[46vh] overflow-y-auto">
          {filtrada.map((r, i) => (
            <div key={i} className="flex items-center justify-between bg-neutral-800/60 border border-neutral-700 rounded-xl px-3 py-2">
              <span className="text-neutral-300 text-xs"><b className="text-white">{r.nombre}</b>{r.datos && <span className="text-neutral-500"> · {r.datos}</span>}</span>
              <span className="text-neutral-600 text-[10px]">{r.creado}</span>
            </div>
          ))}
          {filtrada.length === 0 && (
            <div className="text-center py-4">
              <p className="text-neutral-500 text-sm">Catálogo vacío.</p>
              <p className="text-neutral-600 text-xs mt-1">Agrega registros manualmente o importa un CSV.</p>
            </div>
          )}
        </div>
      </Caja>
    </div>
  );
}

/* ================= Componente principal ================= */
export default function PanelControl({ yo }: { yo: string }) {
  const [cfgGuardada, setCfgGuardada] = useState<CfgCentral>(() => leerCfg());
  const [cfg, setCfg] = useState<CfgCentral>(() => leerCfg());
  const [tab, setTabState] = useState(() => leerUi().panelTab || "condiciones");
  const setTab = (t: string) => { setTabState(t); guardarUi({ panelTab: t }); };
  const [avisoGuardado, setAvisoGuardado] = useState(false);
  const sucio = JSON.stringify(cfg) !== JSON.stringify(cfgGuardada);
  const guardarTodo = () => {
    guardarCfg(cfg);
    setCfgGuardada(cfg);
    emitirEvento("cfg_guardada", "central", { de: yo });
    setAvisoGuardado(true); setTimeout(() => setAvisoGuardado(false), 2500);
  };
  const descartar = () => setCfg(cfgGuardada);
  const TABS: [string, string][] = [
    ["condiciones", "Condiciones"], ["costos", "Costos"], ["usuarios", "Usuarios"], ["agenda", "Agenda Masiva"],
    ["festivos", "Días Festivos"], ["buzon", "Buzón De Sugerencias"], ["logs", "Logs"],
    ["vehiculos", "Vehículos"], ["industrial", "Industrial"],
    ...(hayApi ? [["flotillas", "Flotillas"], ["globales", "Facturas Globales"], ["portal", "Portal"]] as [string, string][] : [])];
  return (
    <div className="h-full overflow-y-auto p-6 lg:p-10 2xl:px-20 space-y-4">
      {(sucio || avisoGuardado) && (
        <div className={`sticky top-0 z-50 flex items-center justify-between gap-3 rounded-2xl border px-5 py-3 shadow-2xl backdrop-blur-md ${avisoGuardado && !sucio ? "bg-green-950/90 border-green-700" : "bg-neutral-900/95 border-orange-600/60"}`}>
          <p className={`text-xs font-semibold ${avisoGuardado && !sucio ? "text-green-300" : "text-orange-300"}`}>
            {avisoGuardado && !sucio ? "✓ Cambios guardados — las tres apps ya leen esta configuración." : "Tienes cambios sin guardar."}
          </p>
          {sucio && (
            <div className="flex gap-2">
              <button onClick={descartar} className="h-9 px-4 rounded-xl bg-neutral-800 border border-neutral-700 text-neutral-300 text-xs font-bold active:scale-95 transition">Descartar</button>
              <button onClick={guardarTodo} className="h-9 px-5 rounded-xl bg-orange-600 text-white text-xs font-bold active:scale-95 transition">Guardar cambios</button>
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {TABS.map(([k, v]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`h-9 px-3.5 rounded-xl text-xs font-bold border active:scale-95 transition ${tab === k ? "bg-orange-600 border-orange-500 text-white" : "bg-neutral-900 border-neutral-800 text-neutral-400 hover:border-neutral-600"}`}>{v}</button>
        ))}
      </div>
      {tab === "condiciones" && (hayApi ? <TabCondicionesApi /> : <TabCondiciones cfg={cfg} setCfg={setCfg} />)}
      {tab === "costos" && (hayApi ? <TabCostosApi /> : <TabCostos cfg={cfg} setCfg={setCfg} />)}
      {tab === "usuarios" && (hayApi ? <TabUsuariosApi yo={yo} /> : <TabUsuarios yo={yo} />)}
      {tab === "agenda" && <TabAgendaMasiva yo={yo} />}
      {tab === "festivos" && (hayApi ? <TabFestivosApi /> : <TabFestivos cfg={cfg} setCfg={setCfg} yo={yo} />)}
      {tab === "buzon" && (hayApi ? <TabBuzonApi /> : <TabBuzon />)}
      {tab === "flotillas" && hayApi && <TabFlotillasApi />}
      {tab === "globales" && hayApi && <TabFacturasGlobalesApi />}
      {tab === "portal" && hayApi && <TabPortalApi />}
      {tab === "logs" && (hayApi ? <TabLogsApi /> : <TabLogs />)}
      {tab === "vehiculos" && (hayApi ? <TabCatalogoApi tipo="civil" /> : <TabCatalogo tipo="civil" yo={yo} />)}
      {tab === "industrial" && (hayApi ? <TabCatalogoApi tipo="industrial" /> : <TabCatalogo tipo="industrial" yo={yo} />)}
    </div>
  );
}
