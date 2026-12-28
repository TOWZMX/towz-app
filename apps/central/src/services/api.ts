/* =====================================================================================
   Cliente de la API de TOWZ para Central (backend Django). Único módulo que habla con el servidor.
   - La dirección sale de VITE_API_URL (se fija al compilar).
   - Los tokens viven en el dispositivo; el de acceso dura 15 min y se renueva solo
     con el de refresco (30 días, rota en cada uso).
   - Todos los errores llegan como ApiError con `codigo` (el que manda el backend).
   ===================================================================================== */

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

/* Descarga de archivos (CSV, PDF, XML) con la sesión del usuario; el nombre lo decide quien llama. */
export async function descargarBlob(ruta: string): Promise<Blob> {
  if (!BASE) throw new ApiError(0, "api_no_configurada");
  const hacer = () => fetch(`${BASE}/api${ruta}`, { headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {} });
  let r: Response;
  try { r = await hacer(); } catch { throw new ApiError(0, "sin_conexion"); }
  if (r.status === 401 && tokens.refresh && await renovar()) {
    try { r = await hacer(); } catch { throw new ApiError(0, "sin_conexion"); }
  }
  if (!r.ok) { const j = await leer(r); throw new ApiError(r.status, (j && (j.codigo || j.code)) || `http_${r.status}`, j); }
  return r.blob();
}
/* Las fotos del servidor pueden venir como dirección completa o relativa */
export const urlApi = (u: string) => (u.startsWith("/") ? `${BASE}${u}` : u);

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

export type UsuarioApi = {
  id: string; correo: string; nombre_pila: string; apellidos: string; telefono: string; rol: string; organizacion: string | null;
};
export type OrdenCentralApi = {
  id: string; folio_global: string | null; estatus: string; tipo_unidad: string; canal_origen: string;
  origen_direccion: string; destino_direccion: string; distancia_estimada_km: string | null; ts_solicitud: string;
  metodo_pago: string; total_final: string; share_token: string; estatus_pago: string;
  cliente_info: { nombre_pila: string } | null; operador_info: { nombre_pila: string } | null;
  unidad_info: { placas: string; numero_economico: string; marca_modelo_anio: string } | null;
  organizacion_socio?: string | null;
  payout_socio_monto: string | null; payout_towz_monto: string | null; payout_api_monto: string | null; payout_operador_monto: string | null;
  payout_estatus: string; cancelacion_cargo: string | null;
};
export type UnidadCentralApi = {
  id: string; numero_economico: string; placas: string; tipo_unidad: string; marca_modelo_anio: string; estatus_operativo: string;
  lat: string | null; lng: string | null; velocidad_kmh: number | null; ultimo_ping_ts: string | null; organizacion: string; operador: string | null;
};
export type CuentaEfectivoApi = {
  organizacion: string; nombre: string; saldo: string; limite: string; usado_pct: string; efectivo_suspendido: boolean; bloqueo_manual: boolean;
  movimientos: { tipo: string; monto: string; folio: string; fecha: string }[];
};

export type PagoSocioApi = {
  id: string; organizacion: string; organizacion_id: string; periodo_inicio: string; periodo_fin: string;
  monto_bruto: string; compensacion_efectivo: string; monto_neto: string; estatus: "pendiente" | "dispersado" | "fallido" | "retenido";
  referencia: string; clabe_destino: string; ordenes: number; creado_en: string; retenido_sin_clabe: boolean;
};
export type ResumenPagosApi = {
  periodo_inicio: string; periodo_fin: string; simulacion: boolean;
  organizaciones: { organizacion: string; organizacion_id: string; bruto: string; compensacion: string; neto: string; ordenes: number; en_revision: number; resultado: string }[];
};

export type DocumentoCentralApi = {
  documento: string; etiqueta: string; vence: string | null; dias: number | null;
  estado: "vencido" | "por_vencer" | "sin_fecha" | "vigente";
  tipo: "operador" | "unidad"; sujeto: string; sujeto_id: string; organizacion: string;
};
export type DocumentosCentralApi = { aviso_dias: number; bloqueo_activo: boolean; documentos: DocumentoCentralApi[] };

export type SugerenciaItemApi = {
  id: string; creado_en: string; texto: string; leida: boolean; leida_en: string | null;
  usuario: { id: string; correo: string; nombre: string; rol: string };
};
export type SugerenciaApi_ = { total: number; no_leidas: number; resultados: SugerenciaItemApi[] };
export type PortalOrdenApi = {
  id: string; folio: string | null; folio_oficio: string; estatus: string; categoria_servicio: string; tipo_unidad: string;
  ts_solicitud: string; ts_fin: string | null; origen_direccion: string; destino_direccion: string; distancia_km: string | null;
  unidad_placas: string | null; placas_vehiculo: string | null; organizacion_cliente: string | null;
};
export type PortalListaApi = {
  total: number; limite: number; desplazamiento: number;
  resumen: { servicios_concluidos: number };
  resultados: PortalOrdenApi[];
};
export type PortalEvidenciaApi = {
  vehiculo_segmento: string; es_gubernamental: boolean; numero_economico_oficial: string; marca: string; modelo: string; categoria: string;
  anio: number | null; placas_vehiculo: string; color: string; razones_maniobra: string[] | string;
  agente_transito_presente: boolean; agente_nombre: string; agente_placa: string;
  fotos: { placa: string; frente: string; izquierdo: string; trasero: string; derecho: string; adicionales: string[] };
  firma_cliente_url: string; reporte_estatus: string; reporte_notas: string; creado_en: string;
};
export type PortalExpedienteApi = PortalOrdenApi & {
  origen: { lat: string | null; lng: string | null }; destino: { lat: string | null; lng: string | null };
  ts_aceptacion: string | null; ts_inicio_maniobra: string | null;
  cliente: { nombre_pila: string }; operador: { nombre_pila: string } | null;
  unidad: { numero_economico: string; placas: string; marca_modelo_anio: string } | null;
  ruta_recorrida: unknown[] | null;
  historial: { estatus: string; ts: string; lat: string | null; lng: string | null }[];
  evidencia: PortalEvidenciaApi | null;
};
export type FacturaApi = {
  id: string; orden: string; estatus: "pendiente" | "timbrada" | "cancelando" | "cancelada" | "error"; uuid_sat: string; rfc: string; razon_social: string;
  metodo_sat: string; forma_pago_sat: string; mes_fiscal: string; es_prueba: boolean; error: string; creado_en: string;
  es_global?: boolean; emisor_rfc?: string; rep_uuid_sat?: string;
};
export type PagoCreditoApi = { id: string; monto: string; fecha_pago: string; referencia: string; creado_en: string };
export type PagosCreditoApi = { total: string; pagado: string; saldo: string; pagada: boolean; pagada_en: string | null; pagos: PagoCreditoApi[] };
export type ComplementoApi = {
  id: string; factura: string; estatus: "pendiente" | "timbrada" | "cancelando" | "cancelada" | "error"; uuid_sat: string; monto: string; fecha_pago: string;
  forma_pago_sat: string; referencia: string; parcialidad: number; saldo_anterior: string; es_prueba: boolean; error: string; creado_en: string;
};
export type PagosFacturaApi = { factura: FacturaApi; aplica: boolean; total?: string; pagado?: string; saldo?: string; complementos: ComplementoApi[] };
export type GrupoGlobalApi = { forma_pago: string; ordenes: number; total: string; resultado: string; factura: string; error: string };
export type ResultadoGlobalApi = { mes: string; simulacion: boolean; en_revision_por_reembolso: number; fuera_de_plazo: boolean; grupos: GrupoGlobalApi[] };
export type FacturaGlobalApi = FacturaApi & { ordenes: number };
export type UnidadFlotillaApi = {
  id: string; numero_economico: string; placas: string; tipo_unidad: string; marca_modelo_anio: string; estatus_operativo: string; activo: boolean;
  operador_id: string | null; poliza_vigencia: string | null; tarjeta_circulacion_vigencia: string | null; bloqueada_por_documentos: boolean;
};
export type OperadorFlotillaApi = {
  id: string; nombre: string; rol: string; activo: boolean; correo: string | null; telefono: string | null; licencia_vigencia: string | null; unidad_id: string | null;
};
export type FlotillaApi = { id: string; nombre_comercial: string; razon_social: string; unidades: UnidadFlotillaApi[]; operadores: OperadorFlotillaApi[] };
export type UnidadCuerpoApi = {
  numero_economico?: string; placas?: string; tipo_unidad?: string; marca_modelo_anio?: string; poliza_vigencia?: string | null;
  tarjeta_circulacion_vigencia?: string | null; operador?: string | null; activo?: boolean;
};
export type OrganizacionPortalApi = { id: string; nombre: string; tipo: string; dominios_correo: string[]; municipio_jurisdiccion: string; requiere_folio_oficio: boolean; activo: boolean };
export type SolicitudFacturaApi = { rfc?: string; razon_social: string; codigo_postal: string; regimen_fiscal: string; uso_cfdi: string };

export type FiscalApi = { clave_prod_serv: string; clave_unidad: string; precio_incluye_iva: boolean };
export type CostosApi = Record<string, Record<"banderazo" | "por_km" | "cargo_minimo" | "cancelacion" | "maniobra_especial" | "hora_espera", string>>;
export type VentanaApi = { id?: string; tipo: "pico" | "nocturno"; desde: string; hasta: string; pct: string; activo: boolean };
export type CondicionesApi = {
  ventanas: VentanaApi[];
  fin_semana: { activo: boolean; pct: string; inicio: string; fin: string };
  festivo: { activo: boolean; pct: string };
  recargo_efectivo_pct: string;
  payout_dia_semana: number;
};
export type FestivoApi = { id: string; fecha: string; conmemoracion: string; activo: boolean };

export type AgendaApi = { id: string; tipo: string; nombre: string; contacto: string; extra: Record<string, string>; contactos: number; creado: string };
export type VehiculoApi = { id: string; segmento: "civil" | "industrial"; marca: string; modelo: string; categoria: string; desde: number | null; hasta: number | null; anios: number[]; rodaje: string; peso_ton: string | null; activo: boolean };
export type VehiculoNuevoApi = { segmento: "civil" | "industrial"; marca: string; modelo: string; categoria?: string; desde?: number | null; hasta?: number | null; rodaje?: string; peso_ton?: string | null };
export type ImportacionVehiculosApi = { agregados: number; omitidos: number; errores: { fila: number; codigo: string }[] };
export type ImportacionAgendaApi = { agregadas: number; omitidas: number; errores: { fila: number; codigo: string }[] };

export type UsuarioStaffApi = {
  id: string; correo: string; nombre_pila: string; apellidos: string; telefono: string; rol: string; activo: boolean;
  acceso_portal_viewer: boolean; creado_en: string; invitacion_enviada?: boolean;
};
export type LogApi = { id: number; ts: string; usuario: string; rol: string; app: string; accion: string; folio: string; placa: string; detalle: Record<string, unknown> };

export const apiCentral = {
  async login(correo: string, password: string): Promise<UsuarioApi> {
    const j = await peticion("/auth/login/", { cuerpo: { correo, password, app: "central" }, auth: false });
    tokens.guardar(j.access, j.refresh);
    return j.usuario;
  },
  async logout() {
    const refresh = tokens.refresh;
    try { if (refresh) await peticion("/auth/logout/", { cuerpo: { refresh } }); } catch { /* ya expirada */ }
    tokens.borrar();
  },
  ordenes: () => peticion<any>("/ordenes/").then(r => (Array.isArray(r) ? r : r?.results ?? []) as OrdenCentralApi[]),
  unidades: () => peticion<UnidadCentralApi[]>("/central/unidades/"),
  costos: () => peticion<CostosApi>("/central/costos/"),
  guardarCostos: (c: Record<string, Record<string, string>>) => peticion<CostosApi>("/central/costos/", { metodo: "PUT", cuerpo: c }),
  fiscal: () => peticion<FiscalApi>("/central/fiscal/"),
  guardarFiscal: (c: Partial<FiscalApi>) => peticion<FiscalApi>("/central/fiscal/", { metodo: "PATCH", cuerpo: c }),
  condiciones: () => peticion<CondicionesApi>("/central/condiciones/"),
  guardarCondiciones: (c: Partial<CondicionesApi>) => peticion<CondicionesApi>("/central/condiciones/", { metodo: "PUT", cuerpo: c }),
  festivos: () => peticion<FestivoApi[]>("/central/festivos/"),
  agregarFestivo: (fecha: string, conmemoracion: string) => peticion<FestivoApi>("/central/festivos/", { cuerpo: { fecha, conmemoracion } }),
  borrarFestivo: (id: string) => peticion(`/central/festivos/${id}/`, { metodo: "DELETE" }),
  vehiculos: (segmento: string) => peticion<VehiculoApi[]>(`/catalogos/vehiculos/?segmento=${segmento}&todos=1`),
  agregarVehiculo: (d: VehiculoNuevoApi) => peticion<VehiculoApi>("/central/vehiculos/", { cuerpo: d }),
  cambiarVehiculo: (id: string, d: { activo?: boolean; marca?: string; modelo?: string; categoria?: string; rodaje?: string; peso_ton?: string | null }) =>
    peticion<VehiculoApi>(`/central/vehiculos/${id}/`, { metodo: "PATCH", cuerpo: d }),
  importarVehiculos: (filas: VehiculoNuevoApi[]) => peticion<ImportacionVehiculosApi>("/central/vehiculos/importar/", { cuerpo: { filas } }),
  agenda: (tipo: string) => peticion<AgendaApi[]>(`/central/agenda/${tipo}/`),
  agregarAgenda: (tipo: string, d: { nombre: string; contacto: string; extra: Record<string, string> }) => peticion<AgendaApi>(`/central/agenda/${tipo}/`, { cuerpo: d }),
  importarAgenda: (tipo: string, filas: { nombre: string; contacto: string; extra: Record<string, string> }[]) =>
    peticion<ImportacionAgendaApi>(`/central/agenda/${tipo}/importar/`, { cuerpo: { filas } }),
  usuariosStaff: () => peticion<UsuarioStaffApi[]>("/usuarios/?rol=superusuario,admin,servicio_cliente,consultor"),
  crearUsuario: (d: Record<string, unknown>) => peticion<UsuarioStaffApi>("/usuarios/", { cuerpo: d }),
  actualizarUsuario: (id: string, d: Record<string, unknown>) => peticion<UsuarioStaffApi>(`/usuarios/${id}/`, { metodo: "PATCH", cuerpo: d }),
  enlacePassword: (correo: string) => peticion("/auth/olvide-password/", { cuerpo: { correo, app: "central" }, auth: false }),
  sugerencias: (leida?: boolean) =>
    peticion<SugerenciaApi_>(`/sugerencias/${leida === undefined ? "" : `?leida=${leida}`}`),
  sugerenciaLeida: (id: string) => peticion<SugerenciaItemApi>(`/sugerencias/${id}/leida/`, { metodo: "POST" }),
  logs: (q: string, limit = 400) => peticion<LogApi[]>(`/central/logs/?limit=${limit}${q ? `&q=${encodeURIComponent(q)}` : ""}`),
  pagosSocios: () => peticion<PagoSocioApi[]>("/pagos-socios/"),
  generarPagos: (simular: boolean) => peticion<ResumenPagosApi>("/pagos-socios/generar/", { cuerpo: { simular } }),
  pagoDispersado: (id: string, referencia: string) => peticion<PagoSocioApi>(`/pagos-socios/${id}/dispersado/`, { cuerpo: { referencia } }),
  pagoFallido: (id: string, motivo: string) => peticion<PagoSocioApi>(`/pagos-socios/${id}/fallido/`, { cuerpo: { motivo } }),
  liquidarEfectivo: (organizacion: string, monto: string, nota: string) =>
    peticion<{ saldo: string; efectivo_suspendido: boolean }>("/central/cuentas-efectivo/liquidar/", { cuerpo: { organizacion, monto, nota } }),
  cuentasEfectivo: () => peticion<CuentaEfectivoApi[]>("/central/cuentas-efectivo/"),
  bloqueoEfectivo: (organizacion: string, bloqueado: boolean) =>
    peticion<{ efectivo_suspendido: boolean; bloqueo_manual: boolean; saldo: string }>("/central/cuentas-efectivo/bloqueo/", { cuerpo: { organizacion, bloqueado } }),
  documentos: (estados: string) => peticion<DocumentosCentralApi>(`/central/documentos/?estado=${encodeURIComponent(estados)}`),
  portalOrdenes: (q: URLSearchParams) => peticion<PortalListaApi>(`/portal/ordenes/?${q.toString()}`),
  portalExpediente: (id: string, folioOficio: string) =>
    peticion<PortalExpedienteApi>(`/portal/ordenes/${id}/${folioOficio ? `?folio_oficio=${encodeURIComponent(folioOficio)}` : ""}`),
  portalCsv: (q: URLSearchParams) => descargarBlob(`/portal/ordenes/exportar/?${q.toString()}`),
  facturas: (orden: string) => peticion<FacturaApi[]>(`/ordenes/${orden}/facturas/`),
  pagosFactura: (factura: string) => peticion<PagosFacturaApi>(`/facturas/${factura}/pagos/`),
  registrarPagoFactura: (factura: string, d: { monto: string; fecha_pago: string; forma_pago: string; referencia: string }) =>
    peticion<ComplementoApi>(`/facturas/${factura}/pagos/`, { cuerpo: d }),
  archivoComplemento: (id: string, tipo: "pdf" | "xml") => descargarBlob(`/complementos/${id}/archivo/${tipo}/`),
  cancelarComplemento: (id: string) => peticion<ComplementoApi>(`/complementos/${id}/cancelar/`, { cuerpo: {} }),
  facturasGlobales: (mes: string) => peticion<FacturaGlobalApi[]>(`/central/facturas-globales/?mes=${encodeURIComponent(mes)}`),
  generarFacturaGlobal: (mes: string, simular: boolean) => peticion<ResultadoGlobalApi>("/central/facturas-globales/", { cuerpo: { mes, simular } }),
  flotillas: () => peticion<FlotillaApi[]>("/central/flotillas/"),
  crearUnidad: (org: string, d: UnidadCuerpoApi) => peticion<UnidadFlotillaApi>(`/central/flotillas/${org}/unidades/`, { cuerpo: d }),
  editarUnidad: (id: string, d: UnidadCuerpoApi) => peticion<UnidadFlotillaApi>(`/central/flotillas/unidades/${id}/`, { metodo: "PATCH", cuerpo: d }),
  organizacionesPortal: () => peticion<OrganizacionPortalApi[]>("/central/organizaciones/"),
  dominiosOrganizacion: (id: string, dominios_correo: string[]) =>
    peticion<OrganizacionPortalApi>(`/central/organizaciones/${id}/`, { metodo: "PATCH", cuerpo: { dominios_correo } }),
  pagosCredito: (orden: string) => peticion<PagosCreditoApi>(`/ordenes/${orden}/pagos-credito/`),
  registrarPagoCredito: (orden: string, d: { monto: string; fecha_pago: string; referencia: string }) =>
    peticion<PagoCreditoApi & Omit<PagosCreditoApi, "pagos">>(`/ordenes/${orden}/pagos-credito/`, { cuerpo: d }),
  pedirFactura: (orden: string, d: SolicitudFacturaApi) => peticion<FacturaApi>(`/ordenes/${orden}/factura/`, { cuerpo: d }),
  cancelarFactura: (id: string, motivo: string, sustitucion?: string) =>
    peticion<FacturaApi>(`/facturas/${id}/cancelar/`, { cuerpo: { motivo, ...(sustitucion?.trim() ? { sustitucion: sustitucion.trim() } : {}) } }),
  actualizarFactura: (id: string) => peticion<FacturaApi>(`/facturas/${id}/actualizar/`, { cuerpo: {} }),
  archivoFactura: (id: string, tipo: "pdf" | "xml") => descargarBlob(`/facturas/${id}/archivo/${tipo}/`),
  cotizarTelefono: (d: { tipo_unidad: string; distancia_km: number; metodo_pago: string }) =>
    peticion<{ total_final: string }>("/ordenes/central/cotizar/", { cuerpo: d }),
  crearTelefono: (d: Record<string, unknown>) => peticion<any>("/ordenes/central/", { cuerpo: d }),
  asignar: (orden: string, unidad: string) => peticion(`/ordenes/${orden}/asignar/`, { cuerpo: { unidad } }),
  cancelar: (orden: string, razon: string) => peticion(`/ordenes/${orden}/cancelar/`, { cuerpo: { razon } }),
};
