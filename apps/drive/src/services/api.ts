/* =====================================================================================
   Cliente de la API de TOWZ para Drive (backend Django). Único módulo que habla con el servidor.
   - La dirección sale de VITE_API_URL (se fija al compilar).
   - Los tokens viven en el dispositivo; el de acceso dura 15 min y se renueva solo
     con el de refresco (30 días, rota en cada uso).
   - Todos los errores llegan como ApiError con `codigo` (el que manda el backend).
   ===================================================================================== */

import { Capacitor, CapacitorHttp } from "@capacitor/core";

const BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? "").replace(/\/+$/, "");
const K_ACCESS = "towz_access";
const K_REFRESH = "towz_refresh";
export const EVENTO_SESION_EXPIRADA = "towz:sesion-expirada";

export class ApiError extends Error {
  status: number;
  codigo: string;
  detalle: unknown;
  constructor(status: number, codigo: string, detalle?: unknown) {
    super(codigo);
    this.status = status;
    this.codigo = codigo;
    this.detalle = detalle;
  }
}

const ls = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } },
  del: (k: string) => { try { localStorage.removeItem(k); } catch { /* */ } },
};

export const tokens = {
  get access() { return ls.get(K_ACCESS); },
  get refresh() { return ls.get(K_REFRESH); },
  guardar(access: string, refresh?: string) { ls.set(K_ACCESS, access); if (refresh) ls.set(K_REFRESH, refresh); },
  borrar() { ls.del(K_ACCESS); ls.del(K_REFRESH); },
  get hay() { return !!ls.get(K_REFRESH); },
};

let renovando: Promise<boolean> | null = null;
function renovar(): Promise<boolean> {
  // Una sola renovación a la vez, aunque varias peticiones fallen juntas
  if (!renovando) {
    renovando = (async () => {
      const refresh = tokens.refresh;
      if (!refresh) return false;
      try {
        const r = await fetch(`${BASE}/api/auth/refresh/`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh }),
        });
        if (!r.ok) return false;
        const j = await r.json();
        tokens.guardar(j.access, j.refresh);
        return true;
      } catch { return false; }
    })().finally(() => { renovando = null; });
  }
  return renovando;
}

async function leer(r: Response) {
  const texto = await r.text();
  try { return texto ? JSON.parse(texto) : null; } catch { return null; }
}

type Opciones = { metodo?: string; cuerpo?: unknown; auth?: boolean; formData?: FormData };

export async function peticion<T = any>(ruta: string, o: Opciones = {}): Promise<T> {
  if (!BASE) throw new ApiError(0, "api_no_configurada");
  const auth = o.auth !== false;
  const hacer = () => {
    const h: Record<string, string> = {};
    if (!o.formData) h["Content-Type"] = "application/json";
    if (auth && tokens.access) h.Authorization = `Bearer ${tokens.access}`;
    return fetch(`${BASE}/api${ruta}`, {
      method: o.metodo ?? (o.cuerpo || o.formData ? "POST" : "GET"), headers: h,
      body: o.formData ?? (o.cuerpo !== undefined ? JSON.stringify(o.cuerpo) : undefined),
    });
  };
  let r: Response;
  try { r = await hacer(); } catch { throw new ApiError(0, "sin_conexion"); }
  if (r.status === 401 && auth && tokens.refresh) {
    if (await renovar()) {
      try { r = await hacer(); } catch { throw new ApiError(0, "sin_conexion"); }
    } else {
      tokens.borrar();
      window.dispatchEvent(new Event(EVENTO_SESION_EXPIRADA));
    }
  }
  const j = await leer(r);
  if (!r.ok) throw new ApiError(r.status, (j && (j.codigo || j.code)) || `http_${r.status}`, j);
  return j as T;
}

export const hayApi = BASE.length > 0;

/* ---------- lo que devuelve el backend (vista del operador) ---------- */
export type UsuarioApi = {
  id: string; correo: string; nombre_pila: string; apellidos: string; telefono: string; rol: string; avatar_url: string;
  organizacion: string | null; permiso_facturacion: boolean; es_operador_activo: boolean;
  licencia_numero: string; licencia_vigencia: string | null; requiere_cambio_password: boolean;
};
/** Aviso de documento (licencia, póliza, tarjeta de circulación) que manda el servidor */
export type DocumentoAviso = { documento: string; etiqueta: string; vence: string | null; dias: number | null; estado: "vigente" | "por_vencer" | "vencido" | "sin_fecha" };
export type UnidadApi = {
  documentos?: DocumentoAviso[]; bloqueada_por_documentos?: boolean;
  id: string; numero_economico: string; tipo_unidad: string; marca_modelo_anio: string; placas: string; foto_url: string;
  estatus_operativo: string; lat: string | null; lng: string | null; velocidad_kmh: number | null; ultimo_ping_ts: string | null;
};
export type OrdenOperadorApi = {
  id: string; folio_global: string | null; estatus: string; tipo_unidad: string;
  origen_direccion: string; origen_lat: string; origen_lng: string;
  destino_direccion: string; destino_lat: string; destino_lng: string;
  total_final: string; payout_operador_monto: string | null; payout_operador_estimado?: string; foto_contexto_cliente_url: string;
  cliente_info: { nombre_pila: string }; unidad?: string; distancia_a_origen_km?: number;
};

export const esDocumentosVencidos = (e: unknown): boolean => e instanceof ApiError && e.codigo === "documentos_vencidos";
const fechaCorta = (iso: string | null) => (iso ? new Date(iso + "T12:00:00").toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" }) : "");
/** Texto en español para un aviso de documento */
export function textoDocumento(d: DocumentoAviso): string {
  if (d.estado === "vencido") return `${d.etiqueta}: venció el ${fechaCorta(d.vence)}.`;
  if (d.estado === "sin_fecha") return `${d.etiqueta}: no tiene fecha de vigencia registrada.`;
  const n = d.dias ?? 0;
  return `${d.etiqueta}: vence ${n <= 0 ? "hoy" : n === 1 ? "mañana" : `en ${n} días`} (${fechaCorta(d.vence)}).`;
}
/** Mensaje cuando el servidor niega Disponible o aceptar por documentos vencidos */
export function mensajeDocumentosVencidos(e: unknown): string {
  const docs = ((e instanceof ApiError ? (e.detalle as { documentos?: DocumentoAviso[] } | undefined)?.documentos : undefined) ?? []).filter(d => d.estado === "vencido" || d.estado === "sin_fecha");
  const lista = docs.length ? ` ${docs.map(textoDocumento).join(" ")}` : "";
  return `No puedes ponerte disponible ni aceptar servicios con documentos vencidos.${lista} Renuévalos con tu Socio de Flotilla.`;
}

export const apiDrive = {
  olvidePassword: (correo: string) => peticion("/auth/olvide-password/", { cuerpo: { correo, app: "drive" }, auth: false }),
  async login(correo: string, password: string): Promise<UsuarioApi> {
    const j = await peticion("/auth/login/", { cuerpo: { correo, password, app: "drive" }, auth: false });
    tokens.guardar(j.access, j.refresh);
    window.dispatchEvent(new Event("towz:sesion-iniciada")); // pushNativo.ts registra el teléfono para notificaciones
    return j.usuario;
  },
  /** Datos de la cuenta con la sesión guardada (para volver a entrar sin pedir la contraseña) */
  yo: () => peticion<UsuarioApi>("/auth/me/"),
  async logout() {
    const refresh = tokens.refresh;
    const tp = ls.get("towz_push_token"); // este teléfono deja de recibir avisos de esta cuenta
    if (tp) { try { await peticion("/dispositivos/baja/", { cuerpo: { token: tp } }); } catch { /* sin red o ya no existía */ } ls.del("towz_push_token"); }
    try { if (refresh) await peticion("/auth/logout/", { cuerpo: { refresh } }); } catch { /* ya expirada */ }
    tokens.borrar();
    ls.del("towz_cola_offline"); // lo pendiente es de la sesión que se cierra; no debe salir con otra cuenta
  },  /** Derecho de cancelación (LFPDPPP): anonimiza los datos personales de la cuenta y cierra todas sus sesiones. */
  async eliminarCuenta(confirmacion: string, password: string) {
    await peticion("/auth/me/", { metodo: "DELETE", cuerpo: { confirmacion, password } });
    ls.del("towz_push_token");
    tokens.borrar();
    ls.del("towz_cola_offline");
  },

  misUnidades: () => peticion<UnidadApi[]>("/unidades/mis-unidades/"),
  /* Portal del socio de flotilla (solo lectura): su organización, unidades, operadores y órdenes */
  socioOrganizacion: () => peticion<unknown>("/socio/organizacion/"),
  socioUnidades: () => peticion<unknown[]>("/socio/unidades/"),
  socioOperadores: () => peticion<unknown[]>("/socio/operadores/"),
  socioOrdenes: (unidades: string[] = []) => peticion<unknown[]>(`/socio/ordenes/${unidades.length ? `?unidades=${unidades.join(",")}` : ""}`),
  /** Documentos vencidos, por vencer o sin fecha de los operadores y unidades de la flotilla del socio */
  documentosSocio: () => peticion<{ aviso_dias: number; bloqueo_activo: boolean; documentos: (DocumentoAviso & { tipo: "operador" | "unidad"; sujeto: string; sujeto_id: string })[] }>("/unidades/documentos-socio/"),
  estatusUnidad: (unidad: string, estatus_operativo: string) =>
    peticion("/unidades/estatus/", { cuerpo: { unidad, estatus_operativo } }),
  ubicacion: (unidad: string, lat: number, lng: number) =>
    peticion("/unidades/ubicacion/", { cuerpo: { unidad, pings: [{ lat: lat.toFixed(6), lng: lng.toFixed(6), ts: new Date().toISOString() }] } }),
  /** Uno o varios pings con la hora del teléfono (lote que sale de la cola sin conexión).
      En la app instalada va por HTTP nativo: el WebView de Android frena las peticiones normales tras 5 min en segundo plano */
  async ubicaciones(unidad: string, pings: { lat: number; lng: number; velocidad_kmh?: number; ts: string }[]) {
    const cuerpo = { unidad, pings: pings.map(p => ({ lat: p.lat.toFixed(6), lng: p.lng.toFixed(6), ts: p.ts, ...(p.velocidad_kmh != null ? { velocidad_kmh: p.velocidad_kmh } : {}) })) };
    if (BASE && Capacitor.isNativePlatform() && tokens.access) {
      let r;
      try {
        r = await CapacitorHttp.post({ url: `${BASE}/api/unidades/ubicacion/`, headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokens.access}` }, data: cuerpo });
      } catch { throw new ApiError(0, "sin_conexion"); }
      if (r.status >= 200 && r.status < 300) return r.data;
      if (r.status !== 401) throw new ApiError(r.status, (r.data && (r.data.codigo || r.data.code)) || `http_${r.status}`, r.data);
      // 401: el token de acceso venció; la petición normal sabe renovarlo
    }
    return peticion("/unidades/ubicacion/", { cuerpo });
  },
  ofertas: () => peticion<OrdenOperadorApi[]>("/ordenes/ofertas/"),
  ordenes: () => peticion<any>("/ordenes/").then(r => (Array.isArray(r) ? r : r?.results ?? []) as OrdenOperadorApi[]),
  aceptar: (id: string, unidad: string) => peticion<OrdenOperadorApi>(`/ordenes/${id}/aceptar/`, { cuerpo: { unidad } }),
  avanzar: (id: string, estatus: string, lat?: number, lng?: number) =>
    peticion<OrdenOperadorApi>(`/ordenes/${id}/avanzar/`, {
      cuerpo: { estatus, ...(lat != null && lng != null ? { lat: lat.toFixed(6), lng: lng.toFixed(6) } : {}) },
    }),
  soltar: (id: string) => peticion(`/ordenes/${id}/soltar/`, { cuerpo: {} }),
  cancelar: (id: string, razon: string) => peticion(`/ordenes/${id}/cancelar/`, { cuerpo: { razon } }),
  evidencia: (id: string, cuerpo: Record<string, unknown>) => peticion(`/ordenes/${id}/evidencia/`, { metodo: "PUT", cuerpo }),
  /** Sube una foto (data URL o Blob) y devuelve la dirección con la que se enlaza a la orden */
  async subirFoto(dato: string | Blob, proposito: "evidencia" | "firma", orden: string): Promise<string> {
    const blob = typeof dato === "string" ? await (await fetch(dato)).blob() : dato;
    const fd = new FormData();
    fd.append("archivo", blob, proposito === "firma" ? "firma.png" : "foto.jpg");
    fd.append("proposito", proposito);
    fd.append("orden", orden);
    const j = await peticion<{ url: string }>("/archivos/", { formData: fd });
    return j.url;
  },
};
