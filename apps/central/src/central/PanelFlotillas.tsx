/* ================= FLOTILLAS — TOWZ CENTRAL (Panel) =================
   Cada flotilla con sus unidades y operadores. Aquí se da de alta y se edita una unidad, se le asigna un operador (uno por unidad)
   y se registran las fechas de póliza y tarjeta de circulación. Los operadores se dan de alta con el mismo formulario de usuarios
   del servidor (rol operador + la flotilla). Solo administradores y superusuarios escriben; el resto del personal solo consulta. */
import { useCallback, useEffect, useState } from "react";
import { Loader2, Truck, UserPlus, Plus } from "lucide-react";
import { ApiError, apiCentral, type FlotillaApi, type UnidadFlotillaApi, type UnidadCuerpoApi } from "../services/api";
import { Caja } from "./PanelUi";

const ERRORES: Record<string, string> = {
  sin_conexion: "Sin conexión con el servidor.",
  placas_repetidas: "Esas placas ya están registradas en otra unidad.",
  numero_economico_repetido: "Ya existe una unidad con ese número económico en esta flotilla.",
  operador_no_valido: "Ese operador no pertenece a esta flotilla o está inactivo.",
  operador_ya_asignado: "Ese operador ya está asignado a otra unidad.",
  unidad_en_servicio: "La unidad está en un servicio: espera a que termine para cambiarla.",
  flotilla_no_existe: "La flotilla ya no existe.",
  unidad_no_existe: "La unidad ya no existe.",
};
const msg = (e: unknown) => {
  if (!(e instanceof ApiError)) return "No se pudo completar.";
  if (e.status === 403) return "Solo un administrador puede hacer esto.";
  if (e.status === 400 && e.detalle && typeof e.detalle === "object") {
    const d = e.detalle as Record<string, unknown>;
    const campo = Object.keys(d).find(k => k !== "codigo");
    if (campo) { const t = d[campo]; return `${campo}: ${Array.isArray(t) ? String(t[0]) : String(t)}`; }
  }
  return ERRORES[e.codigo] ?? `No se pudo completar (${e.codigo}).`;
};
const campo = "h-10 px-3 rounded-xl bg-neutral-950 border border-neutral-700 text-white text-sm outline-none focus:border-orange-500 min-w-0";
const VACIA = { numero_economico: "", placas: "", tipo_unidad: "A", marca_modelo_anio: "", poliza_vigencia: "", tarjeta_circulacion_vigencia: "" };
const VACIO_OP = { nombre_pila: "", apellidos: "", correo: "", telefono: "", licencia_numero: "", licencia_vigencia: "" };

export function TabFlotillasApi() {
  const [flotillas, setFlotillas] = useState<FlotillaApi[] | null>(null);
  const [tipos, setTipos] = useState<string[]>(["A", "B", "C", "D"]);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [nueva, setNueva] = useState(VACIA);
  const [op, setOp] = useState(VACIO_OP);
  const [formOp, setFormOp] = useState(false);
  const [ocupado, setOcupado] = useState("");
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  const cargar = useCallback(() => apiCentral.flotillas().then(setFlotillas).catch(e => { setFlotillas([]); setError(msg(e)); }), []);
  useEffect(() => {
    void cargar();
    apiCentral.costos().then(c => { const k = Object.keys(c); if (k.length) setTipos(k); }).catch(() => { /* se quedan los tipos de siempre */ });
  }, [cargar]);

  const actualizar = (id: string, u: UnidadFlotillaApi) =>
    setFlotillas(prev => prev?.map(f => ({ ...f, unidades: f.unidades.map(x => x.id === id ? u : x) })) ?? null);

  const editar = async (f: FlotillaApi, u: UnidadFlotillaApi, cambio: UnidadCuerpoApi, etiqueta: string) => {
    setOcupado(u.id); setError(""); setOk("");
    try {
      actualizar(u.id, await apiCentral.editarUnidad(u.id, cambio));
      await cargar(); // el operador asignado y el de antes cambian de unidad en la lista
      setOk(`${etiqueta}: ${u.numero_economico} (${f.nombre_comercial}).`);
    } catch (e) { setError(msg(e)); } finally { setOcupado(""); }
  };

  const crearUnidad = async (f: FlotillaApi) => {
    setOcupado("nueva"); setError(""); setOk("");
    try {
      const cuerpo: UnidadCuerpoApi = { numero_economico: nueva.numero_economico, placas: nueva.placas, tipo_unidad: nueva.tipo_unidad, marca_modelo_anio: nueva.marca_modelo_anio,
        poliza_vigencia: nueva.poliza_vigencia || null, tarjeta_circulacion_vigencia: nueva.tarjeta_circulacion_vigencia || null };
      const u = await apiCentral.crearUnidad(f.id, cuerpo);
      setNueva(VACIA); await cargar(); setOk(`Unidad ${u.numero_economico} creada en ${f.nombre_comercial}.`);
    } catch (e) { setError(msg(e)); } finally { setOcupado(""); }
  };

  const crearOperador = async (f: FlotillaApi) => {
    setOcupado("operador"); setError(""); setOk("");
    try {
      const r = await apiCentral.crearUsuario({ rol: "operador", organizacion: f.id, correo: op.correo.trim(), nombre_pila: op.nombre_pila.trim(), apellidos: op.apellidos.trim(),
        telefono: op.telefono.trim(), licencia_numero: op.licencia_numero.trim(), ...(op.licencia_vigencia ? { licencia_vigencia: op.licencia_vigencia } : {}) }) as unknown as { invitacion_enviada?: boolean };
      setOp(VACIO_OP); setFormOp(false); await cargar();
      setOk(r.invitacion_enviada === false ? "Operador creado. Aún no hay proveedor de correo: envíale el enlace de contraseña desde Usuarios." : "Operador creado. Le llegó una invitación para elegir su contraseña.");
    } catch (e) { setError(msg(e)); } finally { setOcupado(""); }
  };

  return (
    <Caja titulo="Flotillas, Unidades Y Operadores" desc="Da de alta y edita las unidades de cada flotilla y asígnales su operador. Una unidad en servicio no se puede reasignar ni apagar hasta que termine.">
      {!flotillas && <p className="text-neutral-500 text-xs flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Cargando…</p>}
      {flotillas && flotillas.length === 0 && !error && <p className="text-neutral-500 text-xs">No hay flotillas registradas.</p>}
      {flotillas?.map(f => {
        const libres = f.operadores.filter(o => o.activo && !o.unidad_id);
        const abierto = abierta === f.id;
        return (
          <div key={f.id} className="border-t border-neutral-800/60 py-3">
            <button onClick={() => setAbierta(abierto ? null : f.id)} className="w-full flex items-center gap-2 text-left">
              <Truck className="w-4 h-4 text-neutral-500" />
              <span className="text-white text-sm font-bold flex-1">{f.nombre_comercial}</span>
              <span className="text-neutral-500 text-[11px]">{f.unidades.filter(u => u.activo).length} unidades · {f.operadores.length} operadores</span>
            </button>
            {abierto && (
              <div className="mt-3 space-y-4">
                <div className="space-y-2">
                  {f.unidades.length === 0 && <p className="text-neutral-500 text-xs">Sin unidades todavía.</p>}
                  {f.unidades.map(u => {
                    const disponibles = f.operadores.filter(o => o.activo && (!o.unidad_id || o.id === u.operador_id));
                    return (
                      <div key={u.id} className={`rounded-xl border p-3 space-y-2 ${u.activo ? "border-neutral-800 bg-neutral-950/60" : "border-neutral-800/50 opacity-60"}`}>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="text-white text-sm font-bold">{u.numero_economico}</span>
                          <span className="text-neutral-400 text-xs">{u.placas} · tipo {u.tipo_unidad} · {u.marca_modelo_anio}</span>
                          {u.bloqueada_por_documentos && <span className="text-red-300 text-[11px] font-semibold">Bloqueada por documentos</span>}
                          {!u.activo && <span className="text-neutral-500 text-[11px]">Inactiva</span>}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <select disabled={ocupado === u.id || !u.activo} value={u.operador_id ?? ""}
                            onChange={e => void editar(f, u, { operador: e.target.value || null }, "Operador actualizado")} className={`${campo} w-56`}>
                            <option value="">Sin operador</option>
                            {disponibles.map(o => <option key={o.id} value={o.id}>{o.nombre}</option>)}
                          </select>
                          <label className="text-neutral-500 text-[11px] flex items-center gap-1">Póliza
                            <input type="date" defaultValue={u.poliza_vigencia ?? ""} disabled={ocupado === u.id}
                              onBlur={e => { if (e.target.value !== (u.poliza_vigencia ?? "")) void editar(f, u, { poliza_vigencia: e.target.value || null }, "Póliza actualizada"); }} className={campo} /></label>
                          <label className="text-neutral-500 text-[11px] flex items-center gap-1">Tarjeta de circulación
                            <input type="date" defaultValue={u.tarjeta_circulacion_vigencia ?? ""} disabled={ocupado === u.id}
                              onBlur={e => { if (e.target.value !== (u.tarjeta_circulacion_vigencia ?? "")) void editar(f, u, { tarjeta_circulacion_vigencia: e.target.value || null }, "Tarjeta actualizada"); }} className={campo} /></label>
                          <button disabled={ocupado === u.id} onClick={() => void editar(f, u, { activo: !u.activo }, u.activo ? "Unidad desactivada" : "Unidad reactivada")}
                            className="h-10 px-3 rounded-xl bg-neutral-800 border border-neutral-700 text-neutral-200 text-xs font-bold active:scale-95 disabled:opacity-40">{u.activo ? "Desactivar" : "Reactivar"}</button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="rounded-xl border border-neutral-800 p-3 space-y-2">
                  <p className="text-white text-xs font-bold flex items-center gap-2"><Plus className="w-3.5 h-3.5 text-orange-500" /> Nueva unidad</p>
                  <div className="flex flex-wrap gap-2">
                    <input value={nueva.numero_economico} onChange={e => setNueva({ ...nueva, numero_economico: e.target.value })} placeholder="Núm. económico" className={`${campo} w-36`} />
                    <input value={nueva.placas} onChange={e => setNueva({ ...nueva, placas: e.target.value })} placeholder="Placas" className={`${campo} w-32`} />
                    <select value={nueva.tipo_unidad} onChange={e => setNueva({ ...nueva, tipo_unidad: e.target.value })} className={`${campo} w-24`}>{tipos.map(t => <option key={t} value={t}>Tipo {t}</option>)}</select>
                    <input value={nueva.marca_modelo_anio} onChange={e => setNueva({ ...nueva, marca_modelo_anio: e.target.value })} placeholder="Marca, modelo y año" className={`${campo} flex-1 min-w-[200px]`} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="text-neutral-500 text-[11px] flex items-center gap-1">Póliza <input type="date" value={nueva.poliza_vigencia} onChange={e => setNueva({ ...nueva, poliza_vigencia: e.target.value })} className={campo} /></label>
                    <label className="text-neutral-500 text-[11px] flex items-center gap-1">Tarjeta <input type="date" value={nueva.tarjeta_circulacion_vigencia} onChange={e => setNueva({ ...nueva, tarjeta_circulacion_vigencia: e.target.value })} className={campo} /></label>
                    <button disabled={!!ocupado || !nueva.numero_economico.trim() || !nueva.placas.trim() || !nueva.marca_modelo_anio.trim()} onClick={() => void crearUnidad(f)}
                      className="h-10 px-4 rounded-xl bg-orange-600 text-white text-xs font-bold active:scale-95 disabled:opacity-40">{ocupado === "nueva" ? "…" : "Crear unidad"}</button>
                  </div>
                </div>

                <div className="rounded-xl border border-neutral-800 p-3 space-y-2">
                  <div className="flex items-center gap-2">
                    <p className="text-white text-xs font-bold flex items-center gap-2 flex-1"><UserPlus className="w-3.5 h-3.5 text-orange-500" /> Operadores ({f.operadores.length})</p>
                    <button onClick={() => setFormOp(!formOp)} className="h-8 px-3 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-200 text-[11px] font-bold active:scale-95">{formOp ? "Cancelar" : "Agregar operador"}</button>
                  </div>
                  {f.operadores.map(o => (
                    <p key={o.id} className="text-neutral-300 text-xs">{o.nombre}{o.correo ? ` · ${o.correo}` : ""}{o.licencia_vigencia ? ` · licencia ${o.licencia_vigencia}` : ""}
                      <span className="text-neutral-500"> — {o.unidad_id ? `unidad ${f.unidades.find(u => u.id === o.unidad_id)?.numero_economico ?? ""}` : "sin unidad"}{o.activo ? "" : " · inactivo"}</span></p>
                  ))}
                  {libres.length === 0 && f.operadores.length > 0 && <p className="text-amber-200 text-[11px]">Todos los operadores activos ya tienen unidad.</p>}
                  {formOp && (
                    <div className="flex flex-wrap gap-2 pt-2">
                      <input value={op.nombre_pila} onChange={e => setOp({ ...op, nombre_pila: e.target.value })} placeholder="Nombre" className={`${campo} w-36`} />
                      <input value={op.apellidos} onChange={e => setOp({ ...op, apellidos: e.target.value })} placeholder="Apellidos" className={`${campo} w-40`} />
                      <input value={op.correo} onChange={e => setOp({ ...op, correo: e.target.value })} placeholder="Correo" type="email" className={`${campo} w-56`} />
                      <input value={op.telefono} onChange={e => setOp({ ...op, telefono: e.target.value })} placeholder="Teléfono" className={`${campo} w-36`} />
                      <input value={op.licencia_numero} onChange={e => setOp({ ...op, licencia_numero: e.target.value })} placeholder="Núm. de licencia" className={`${campo} w-40`} />
                      <label className="text-neutral-500 text-[11px] flex items-center gap-1">Licencia vigente hasta <input type="date" value={op.licencia_vigencia} onChange={e => setOp({ ...op, licencia_vigencia: e.target.value })} className={campo} /></label>
                      <button disabled={!!ocupado || !op.nombre_pila.trim() || !op.correo.trim()} onClick={() => void crearOperador(f)}
                        className="h-10 px-4 rounded-xl bg-orange-600 text-white text-xs font-bold active:scale-95 disabled:opacity-40">{ocupado === "operador" ? "…" : "Crear operador"}</button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
      {ok && <p className="text-green-300 text-xs mt-2">{ok}</p>}
      {error && <p className="text-red-300 text-xs mt-2">{error}</p>}
    </Caja>
  );
}
