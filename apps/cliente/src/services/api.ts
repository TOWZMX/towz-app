/* =====================================================================================
   Cliente de la API de TOWZ (backend Django). Único módulo que habla con el servidor.
   - La dirección sale de VITE_API_URL (se fija al compilar).
   - Los tokens viven en el dispositivo; el de acceso dura 15 min y se renueva solo
     con el de refresco (30 días, rota en cada uso).
   - Todos los errores llegan como ApiError con `codigo` (el que manda el backend).
   ===================================================================================== */

const BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? "").replace(/\/+$/, "");
export const hayApi = BASE.length > 0;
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

/* ---------- tipos de lo que devuelve el backend (vista del cliente) ---------- */
export type UsuarioApi = {
  id: string; correo: string; nombre_pila: string; apellidos: string; telefono: string; rol: string;
  rfc_facturacion: string; correo_verificado: boolean; organizacion: string | null;
};
/* Tarjeta guardada: solo marca, últimos 4 dígitos y vencimiento. El número nunca llega a nuestro servidor. */
export type TarjetaGuardada = { id: number; marca: string; ultimos4: string; exp_mes: number | null; exp_anio: number | null };

/** Factura (CFDI) de un viaje */
export type FacturaViajeApi = { id: string; estatus: string; uuid_sat: string; rfc: string; razon_social: string; es_prueba: boolean; error: string };
export type DatosFacturaApi = { rfc: string; razon_social: string; codigo_postal: string; regimen_fiscal: string; uso_cfdi: string };

/** Un viaje del historial del cliente (las órdenes propias, ya terminadas o canceladas) */
export type ViajeHistorialApi = {
  id: string; folio_global: string | null; estatus: string; total_final: string; metodo_pago: string; cancelacion_cargo: string | null;
  origen_direccion: string; destino_direccion: string; distancia_estimada_km: string | number | null;
  ts_solicitud: string; ts_fin: string | null; calificacion_estrellas: number | null; operador_info: { nombre_pila: string } | null;
};
export type OrdenApi = {
  id: string; folio_global: string | null; estatus: string; tipo_unidad: string; total_final: string; metodo_pago: string;
  estatus_pago: string; share_token: string; origen_lat: string; origen_lng: string;
  cancelacion_cargo: string | null; calificacion_estrellas: number | null; busqueda_agotada: boolean;
  origen_direccion?: string; destino_direccion?: string; destino_lat?: string; destino_lng?: string; distancia_estimada_km?: string | null;
  operador_info: { nombre_pila: string; avatar_url: string } | null;
  unidad_info: { placas: string; marca_modelo_anio: string; numero_economico: string; lat: number | null; lng: number | null } | null;
};

export const api = {
  /* sesión */
  async login(correo: string, password: string): Promise<UsuarioApi> {
    const j = await peticion("/auth/login/", { cuerpo: { correo, password, app: "cliente" }, auth: false });
    tokens.guardar(j.access, j.refresh);
    window.dispatchEvent(new Event("towz:sesion-iniciada")); // pushNativo.ts registra el teléfono para notificaciones
    return j.usuario;
  },
  registro: (d: { correo: string; password: string; nombre_pila: string; apellidos?: string; telefono?: string }) =>
    peticion("/auth/registro/", { cuerpo: d, auth: false }),
  reenviarConfirmacion: (correo: string) => peticion("/auth/reenviar-confirmacion/", { cuerpo: { correo }, auth: false }),
  olvidePassword: (correo: string) => peticion("/auth/olvide-password/", { cuerpo: { correo, app: "cliente" }, auth: false }),
  confirmarCorreo: (token: string) => peticion("/auth/confirmar-correo/", { cuerpo: { token }, auth: false }),
  yo: () => peticion<UsuarioApi>("/auth/me/"),
  async logout() {
    const refresh = tokens.refresh;
    const tp = ls.get("towz_push_token"); // este teléfono deja de recibir avisos de esta cuenta
    if (tp) { try { await peticion("/dispositivos/baja/", { cuerpo: { token: tp } }); } catch { /* sin red o ya no existía */ } ls.del("towz_push_token"); }
    try { if (refresh) await peticion("/auth/logout/", { cuerpo: { refresh } }); } catch { /* ya expirada */ }
    tokens.borrar();
  },  /** Derecho de cancelación (LFPDPPP): anonimiza los datos personales de la cuenta y cierra todas sus sesiones. */
  async eliminarCuenta(confirmacion: string, password: string) {
    await peticion("/auth/me/", { metodo: "DELETE", cuerpo: { confirmacion, password } });
    ls.del("towz_push_token");
    tokens.borrar();
  },

  /* órdenes */
  cotizar: (d: { tipo_unidad: string; distancia_km: number; metodo_pago: string }) =>
    peticion<{ total_final: string }>("/ordenes/cotizar/", { cuerpo: d }),
  crearOrden: (d: Record<string, unknown>) => peticion<OrdenApi>("/ordenes/", { cuerpo: d }),
  /* pagos: el servidor dice si puede cobrar con tarjeta y da la llave PÚBLICA para tokenizar (el número de tarjeta nunca llega a nuestro servidor) */
  pagosConfig: () => peticion<{ configurado: boolean; public_key: string }>("/pagos/config/"),
  /* tarjetas guardadas: se guarda con un token de un solo uso; al pedir se paga con tarjeta_id */
  tarjetas: () => peticion<TarjetaGuardada[]>("/pagos/tarjetas/"),
  guardarTarjeta: (token: string) => peticion<TarjetaGuardada>("/pagos/tarjetas/", { cuerpo: { token } }),
  borrarTarjeta: (id: number) => peticion<null>(`/pagos/tarjetas/${id}/`, { metodo: "DELETE" }),
  orden: (id: string) => peticion<OrdenApi>(`/ordenes/${id}/`),
  /** Mis órdenes (el servidor ya filtra por cliente): sirve para recuperar el viaje en curso al abrir la app */
  ordenesMias: () => peticion<OrdenApi[]>("/ordenes/"),
  historial: () => peticion<ViajeHistorialApi[]>("/ordenes/"),
  facturasDeViaje: (id: string) => peticion<FacturaViajeApi[]>(`/ordenes/${id}/facturas/`),
  pedirFactura: (id: string, d: DatosFacturaApi) => peticion<FacturaViajeApi>(`/ordenes/${id}/factura/`, { cuerpo: d }),
  /** Descarga el PDF o el XML de una factura timbrada con la sesión del cliente */
  async descargarFactura(id: string, tipo: "pdf" | "xml", nombre: string) {
    const r = await fetch(`${BASE}/api/facturas/${id}/archivo/${tipo}/`, { headers: { Authorization: `Bearer ${tokens.access}` } });
    if (!r.ok) throw new ApiError(r.status, "descarga_fallida");
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a");
    a.href = url; a.download = `${nombre}.${tipo}`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },
  cancelar: (id: string, razon: string) => peticion<OrdenApi>(`/ordenes/${id}/cancelar/`, { cuerpo: { razon } }),
  calificar: (id: string, estrellas: number, comentario = "") =>
    peticion(`/ordenes/${id}/calificar/`, { cuerpo: { estrellas, comentario } }),
  /* buzón de sugerencias: solo lo lee el superusuario en Central */
  enviarSugerencia: (texto: string) => peticion<{ id: string }>("/sugerencias/", { cuerpo: { texto } }),
};
