import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { MapPin, Navigation, Star, ChevronDown, ChevronLeft, Wrench, Truck, CheckCircle2, Loader2, Fuel, Eye, EyeOff, Camera, PenLine, UserRound, Mail, Lock, LogOut, Fingerprint, Trash2, Clock, ClipboardList, AlertTriangle, ChevronRight, RotateCcw, ShieldCheck, X, Crosshair, Plus, Minus, XCircle } from "lucide-react";
import EliminarCuenta from "../components/EliminarCuenta";
import MapView from "../components/MapView";
import type { LatLng } from "../components/MapView";
import { MARCAS, cargarCatalogoServidor, useCatalogoVehiculos, categoriasDe, modelosDe, aniosDe, tipoDetalladoDe, MARCAS_INDUSTRIAL, categoriasIndustrialDe, modelosIndustrialDe, infoIndustrialDe, esCatalogoIndustrial, type TipoGrua } from "../data/vehiculos";
import ChatFlotante, { BotonChat } from "../components/ChatFlotante";
import { useChat, chipsParaFase } from "../utils/chatComun";
import { beepLlegada, beepNotificacion } from "../utils/vozNavegacion";
import { iniciarNotificaciones, notificar } from "../utils/notificaciones";
import { AGENCIAS_NL, CORRALONES_PRIVADOS, MUNICIPIOS_NL, DEPENDENCIAS_GOBIERNO, ASEGURADORAS_NL, COLORES, RAZONES, RAZONES_CANCELACION } from "../data/listasCentral";
import { apiDrive, hayApi, tokens, esDocumentosVencidos, mensajeDocumentosVencidos, textoDocumento } from "../services/api";
import { db, auth, realtime, validarSchema, leerCentralCfg, guardarSesion, API_URL, bootstrapSuperusuario, haySuperusuarioEnv, cargarBootstrapRuntime } from "../services/towzStorage";
import { esNativo, iniciarGpsNativo } from "../services/gpsNativo";
/* ⚠ SEED DEMO ***TEMPORAL*** — borrar import + llamada al terminar la revisión
   (ver instrucciones en src/services/seedDemoTemporal.ts) */
import { seedDemoTemporal } from "../services/seedDemoTemporal";
import type { Usuario, Orden, UnidadFlotilla, ManiobraEvidencia } from "../types/towzSchema";
import SocioPortal from "./SocioPortal";
import PrimerLoginGate from "../components/PrimerLoginGate";

/* =====================================================================================
   TOWZ Drive — app del CONDUCTOR de grúas (hermana de la app cliente TOWZ).
   UNA sola página con máquina de pasos (splash → login → mapa → solicitud → navOrigen →
   maniobra → fotos → firma → reporte → navDestino → descenso → concluir → mapa).
   TODO en español (México).

   v23 — PRODUCCIÓN (contrato TOWZ_ECOSYSTEM_DB v2.0, ZERO-MOCK):
   · Sin usuarios ficticios, cuentas demo, panel de simulación ni simulador de
     movimiento: TODA posición proviene de navigator.geolocation y las órdenes
     llegan de TOWZ Central vía TowzDataAdapter (db.ordenes + realtime).
   · Los datos viven en IndexedDB("TOWZ_ECOSYSTEM_DB") con espejo al backend
     cuando VITE_TOWZ_API_URL está configurada (despliegue Amazon).
   · Rol socio_flotilla → MODO A (portal desktop, src/pages/SocioPortal.tsx);
     rol operador → MODO B (esta máquina de pasos, móvil vertical).
===================================================================================== */

const BTN = "w-full h-14 rounded-xl font-bold text-lg flex items-center justify-center gap-2 active:scale-[0.98] transition";
/* Degradado de portada (mismo que la app cliente) */
const PORTADA_BG = { background: "linear-gradient(180deg, #1A1A1C 0%, #232324 55%, #FF6B00 175%)" };

/* ================= PARÁMETROS OPERATIVOS DE CENTRAL =================
   Configuración maestra publicada por TOWZ Central (tarifas, intervalo de
   ping GPS, umbral de descenso). Se lee de `towz_central_cfg` (Capa 1 del
   contrato); los valores de fábrica aplican hasta que Central publique los
   suyos. NO son datos de usuarios: son parámetros operativos del negocio. */
type TarifasCentral = { baseManiobra: number; porKm: Record<string, number>; pctConductor: number };
type ConfigCentral = {
  tarifas: TarifasCentral;
  pingGpsSegundos: number; // intervalo de telemetría GPS (5-60 s; default 25)
};
const CENTRAL_DEFAULT: ConfigCentral = {
  tarifas: {
    baseManiobra: 850,
    porKm: { "Plataforma": 28, "Arrastre": 24, "Grúa de Arrastre Pesada": 36, "Rampa/Cama baja": 44 },
    pctConductor: 0.78,
  },
  pingGpsSegundos: 25,
};
function leerConfigCentral(): ConfigCentral {
  const g = leerCentralCfg<Partial<ConfigCentral> & { tarifas?: Partial<TarifasCentral> }>();
  if (g?.tarifas) {
    return {
      tarifas: { ...CENTRAL_DEFAULT.tarifas, ...g.tarifas, porKm: { ...CENTRAL_DEFAULT.tarifas.porKm, ...(g.tarifas.porKm ?? {}) } },
      pingGpsSegundos: Math.min(60, Math.max(5, g.pingGpsSegundos ?? CENTRAL_DEFAULT.pingGpsSegundos)),
    };
  }
  return CENTRAL_DEFAULT;
}

/* ================= VIAJE ACTIVO (construido desde una ORDEN real) =================
   ZERO-MOCK: el viaje solo existe cuando TOWZ Central asigna una Orden al
   operador (db.ordenes, estatus "asignada"). Se traduce con viajeDesdeOrden */
type Viaje = {
  ordenId: string;
  folio: string;            // folio_global sellado por Central (TWZ-/TWC-/TWG-)
  clienteId: string;
  cliente: { nombre: string }; // SOLO nombre_pila — apellidos y teléfono son privados
  vehiculo: { marca: string; modelo: string }; // lo confirma la maniobra en sitio
  origen: { lat: number; lng: number; texto: string };
  destino: { lat: number; lng: number; texto: string };
  tipoGrua: TipoGrua;       // de orden.tipo_unidad_clave (A/B civil · C/D industrial)
  fotoContextoUrl?: string; // foto 1:1 que adjuntó el cliente al solicitar
  pagoOperador?: number;    // lo que el servidor calcula para este conductor (no se recalcula aquí)
};
/* Traduce una Orden del contrato al Viaje interno de la máquina de pasos */
function viajeDesdeOrden(orden: Orden, nombreCliente: string): Viaje {
  return {
    ordenId: orden.id,
    folio: orden.folio_global ?? orden.id.slice(0, 8).toUpperCase(),
    clienteId: orden.cliente_id,
    cliente: { nombre: nombreCliente || "Cliente TOWZ" },
    vehiculo: { marca: "", modelo: "" }, // se confirma en la maniobra
    origen: { lat: orden.origen_lat, lng: orden.origen_lng, texto: orden.origen_direccion },
    destino: { lat: orden.destino_lat, lng: orden.destino_lng, texto: orden.destino_direccion },
    tipoGrua: (["A", "B", "C", "D"].includes(orden.tipo_unidad_clave) ? orden.tipo_unidad_clave : "A") as TipoGrua,
    fotoContextoUrl: orden.foto_contexto_cliente_url,
    pagoOperador: typeof orden.payout_operador_monto === "number" ? orden.payout_operador_monto : undefined,
  };
}
/* Pasos de la ruta para navegación (banner + VOZ + píldoras). Cada paso lleva
   el texto de la maniobra en español ("Gira a la derecha hacia…"), hasta qué %
   de la ruta aplica, la vialidad del tramo (nombre simplificado) y las
   distancias reales del tramo. La UI solo consume esta lista: no conoce al
   proveedor. v7: los pasos son REALES (OSRM `legs[].steps[]`) — ya no hay pasos
   simulados; si la petición de ruta falla NO se inventan pasos (ruta.respaldo). */
export type PasoRuta = {
  hasta: number;        // % acumulado de distancia donde TERMINA el paso (0-100)
  texto: string;        // instrucción en español con distancia real ("Gira a la derecha hacia Av. Juárez · 300 m")
  textoBase: string;    // misma instrucción SIN el sufijo de distancia (píldora de aviso)
  calle: string | null; // vialidad del tramo, nombre SIMPLIFICADO ("Av. Juárez") — píldora de calle
  finMetros: number;    // distancia acumulada (m) donde TERMINA el paso
  distancia: number;    // metros del tramo del paso
};
function obtenerPasosRuta(ruta: Ruta | null): PasoRuta[] {
  // PROVEEDOR de pasos: al decidir la API definitiva (Google Routes / Mapbox)
  // solo se reemplaza el PARSEO de pasos en fetchRuta (parsearPasosOSRM); la
  // UI no cambia (v12: ya no hay voz hablada).
  return ruta?.pasos ?? [];
}

/* ===== Nombre de vialidad SIMPLIFICADO (píldora de calle) =====
   Forma corta del tipo de vialidad; "Calle" se queda como está; sin nombre se
   usa el último conocido (ver calleActualDe) */
const VIALIDADES_CORTAS: [RegExp, string][] = [
  [/\bavenida\b/gi, "Av."],
  [/\bcarretera\b/gi, "Carr."],
  [/\bcamino\b/gi, "Cam."],
  [/\bboulevard\b|\bblvd\.?\b/gi, "Blvd."],
  [/\bprolongación\b/gi, "Prol."],
  [/\bprivada\b/gi, "Priv."],
  [/\bcalzada\b/gi, "Calz."],
];
function simplificarVialidad(nombre: string): string {
  let n = nombre.trim();
  for (const [re, corto] of VIALIDADES_CORTAS) n = n.replace(re, corto);
  return n.replace(/\s+/g, " ").trim();
}
/* Distancia real formateada: <950 m en metros (a decenas); si no, km con 1 decimal */
function formatDist(m: number): string {
  if (m < 950) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  return `${(m / 1000).toFixed(1)} km`;
}
/* ===== Parseo de pasos REALES OSRM → PasoRuta (español) =====
   maneuver.type + modifier → texto. PROVEEDOR-VOZ: este mapeo (y la tabla del
   doc 14 del traspaso) es lo ÚNICO que se reemplaza al migrar a Google/Mapbox */
type PasoOSRM = { distance?: number; name?: string; ref?: string; maneuver?: { type?: string; modifier?: string; exit?: number } };
function calleDePasoOSRM(s: PasoOSRM): string | null {
  const nombre = (s.name || s.ref || "").trim();
  return nombre ? simplificarVialidad(nombre) : null;
}
function textoManiobraOSRM(s: PasoOSRM, calle: string | null): string {
  const m = s.maneuver ?? {};
  const tipo = m.type ?? "";
  const mod = m.modifier ?? "";
  const hacia = calle ? ` hacia ${calle}` : "";
  const por = calle ? ` por ${calle}` : " por la vía";
  const GIROS: Record<string, string> = {
    "left": "Gira a la izquierda", "right": "Gira a la derecha",
    "slight left": "Mantente a la izquierda", "slight right": "Mantente a la derecha",
    "sharp left": "Gira pronunciado a la izquierda", "sharp right": "Gira pronunciado a la derecha",
    "uturn": "Haz un retorno",
  };
  switch (tipo) {
    case "depart": return `Continúa${por}`;
    case "arrive": return "Has llegado";
    case "roundabout": case "rotary": case "roundabout turn": {
      const salida = m.exit ? `toma la ${m.exit}ª salida` : "toma la salida";
      return `En la glorieta, ${salida}${hacia}`;
    }
    case "exit roundabout": case "exit rotary": return `Continúa${por}`;
    case "merge": return `Incorpórate${hacia || por}`;
    case "on ramp": return `Toma la rampa${hacia}`;
    case "off ramp": return `Toma la salida${hacia}`;
    case "fork": return GIROS[mod] ? `${GIROS[mod]}${hacia}` : `Continúa${hacia || por}`;
    case "end of road": return GIROS[mod] ? `${GIROS[mod]}${hacia}` : `Al final de la calle, continúa${hacia || por}`;
    case "turn": case "continue": case "new name": default: {
      if (mod === "uturn") return `Haz un retorno${hacia}`;
      if (mod === "straight" || !mod || tipo === "new name") return `Continúa${por}`;
      return GIROS[mod] ? `${GIROS[mod]}${hacia}` : `Continúa${por}`;
    }
  }
}
function parsearPasosOSRM(rutaJson: { legs?: { steps?: PasoOSRM[] }[] }, metrosTotales: number): PasoRuta[] {
  const steps = (rutaJson.legs ?? []).flatMap(l => l.steps ?? []);
  const pasos: PasoRuta[] = [];
  let acum = 0;
  for (const s of steps) {
    const dist = s.distance ?? 0;
    acum += dist;
    const calle = calleDePasoOSRM(s);
    const base = textoManiobraOSRM(s, calle);
    const conDist = base !== "Has llegado" && dist >= 30 ? `${base} · ${formatDist(dist)}` : base;
    pasos.push({
      hasta: metrosTotales > 0 ? Math.min(100, (acum / metrosTotales) * 100) : 100,
      texto: conDist,
      textoBase: base,
      calle,
      finMetros: acum,
      distancia: dist,
    });
  }
  if (pasos.length) pasos[pasos.length - 1].hasta = 100; // el último paso cierra en 100%
  return pasos;
}

/* ================= Catálogo de vehículos (v5: categorías estilo aseguradora) =================
   El catálogo de marcas/categorías/modelos/años vive en src/data/vehiculos.ts (JSON de
   707 renglones, México 1981-2026). ESTA LISTA SE ACTUALIZA AÑO CON AÑO reemplazando
   src/data/vehiculos.json — ver la nota grande en src/data/vehiculos.ts.
   El formulario de maniobra usa la CASCADA LIMITANTE: marca → categoría → modelo → año.
   Las 8 categorías estilo aseguradora (Sedán, Hatchback / Compacto, SUV / Crossover,
   Pickup, Van / Minivan, Deportivo / Coupé / Convertible, Lujo / Exótico,
   Camión / Chasis / Comercial) vienen en el campo `categoria` del JSON; el `tipo`
   detallado sigue como referencia para Central/aseguradoras. */

/* Zoom de NAVEGACIÓN persistente del dispositivo (v5): la app arranca SIEMPRE en
   el zoom máximo (19), salvo que el conductor haya elegido uno menor con la píldora
   — la elección se guarda y se respeta en el siguiente viaje */
const ZOOM_NAV_KEY = "towz_drive_zoom_nav";
function leerZoomNav(): number {
  try {
    const v = Number(localStorage.getItem(ZOOM_NAV_KEY));
    if (v >= 2 && v <= 19) return v;
  } catch { /* sin almacenamiento */ }
  return 19; // fábrica: zoom MÁXIMO
}
function guardarZoomNav(v: number) {
  try { localStorage.setItem(ZOOM_NAV_KEY, String(v)); } catch { /* almacenamiento lleno */ }
}
/* Umbral de distancia (m) para MOSTRAR el botón "Iniciar Descenso de la Unidad"
   (v9): default 30 m. Lo escribe TOWZ Central vía sync en la llave
   `towz_cfg_descenso_m` (el súper usuario podrá cambiarlo desde Central); el
   panel SIM lleva un mini-control (10/30/50/100 m) que escribe la MISMA llave —
   sirve para probar y como referencia de la conexión con Central */
export const CFG_DESCENSO_KEY = "towz_cfg_descenso_m";
function leerUmbralDescenso(): number {
  try {
    const v = Number(localStorage.getItem(CFG_DESCENSO_KEY));
    if (v >= 5 && v <= 500) return v;
  } catch { /* sin almacenamiento */ }
  return 30;
}
/* Listas administrables (v6): AGENCIAS_NL, CORRALONES_PRIVADOS, MUNICIPIOS_NL,
   DEPENDENCIAS_GOBIERNO, ASEGURADORAS_NL, COLORES y RAZONES viven ahora en
   src/data/listasCentral.ts — punto de conexión con TOWZ Central (ver ese archivo) */
/* Tipo de destino en ORDEN ALFABÉTICO, con sub-campo según el tipo */
const DESTINOS = ["Agencia/distribuidor", "Corralón municipal", "Corralón privado", "Dependencia de gobierno", "Domicilio particular", "Otro", "Patio de aseguradora", "Pensión", "Taller mecánico", "Taller privado de empresa"];

/* ================= SYNC CON CENTRAL (contrato v2.0) =================
   Los eventos del viaje se escriben en la tabla auditoria_log y el estatus de
   la Orden se actualiza en db.ordenes (el adapter publica el cambio por
   BroadcastChannel "towz_realtime" y lo envía al backend cuando hay
   VITE_TOWZ_API_URL configurada). `registrarEvento` queda ligado a la sesión
   en Home vía `crearSync`. */
type SyncViaje = {
  aceptar: () => void;
  iniciarManiobra: () => void;
  reporte: () => void;
  iniciarViaje: () => void;
  descenso: () => void;
  concluir: () => void;
  evento: (accion: string, datos?: Record<string, unknown>) => void;
  cancelar: (razon: string, regla: string, punto?: { lat: number; lng: number }) => void;
};

/* ================= SONIDO: centralizado en src/utils/vozNavegacion.ts =================
   (v12: SOLO beeps WebAudio — la voz hablada y el botón/estado de silencio se eliminaron) */

/* ================= Utilidades ================= */
type Ruta = {
  coords: LatLng[]; km: number; min: number;
  metros: number; segundos: number; // distancia/duración REAL (banner y restantes)
  pasos: PasoRuta[];                // pasos REALES de la vía (vacío solo en respaldo)
  respaldo?: boolean;               // true: SIN red/OSRM caído — línea recta, sin pasos
};
function haversineKm(a: LatLng, b: LatLng) {
  const R = 6371, dLat = ((b.lat - a.lat) * Math.PI) / 180, dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
/* Distancia PERPENDICULAR (m) de un punto a una polilínea (v8 — detección de
   salida de ruta). Proyección equirectangular local alrededor del punto
   (precisa a distancias urbanas), mínimo sobre todos los segmentos */
function distanciaAPolilineaM(p: LatLng, coords: LatLng[]): number {
  const mx = 111320 * Math.cos((p.lat * Math.PI) / 180), my = 110540; // m por grado
  const px = 0, py = 0;
  let min = Infinity;
  for (let i = 0; i < coords.length - 1; i++) {
    const ax = (coords[i].lng - p.lng) * mx, ay = (coords[i].lat - p.lat) * my;
    const bx = (coords[i + 1].lng - p.lng) * mx, by = (coords[i + 1].lat - p.lat) * my;
    const dx = bx - ax, dy = by - ay;
    const t = dx || dy ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
    const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    if (d < min) min = d;
  }
  return min;
}
async function fetchConTimeout(url: string, ms = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { signal: ctrl.signal, headers: { "Accept-Language": "es" } }); }
  finally { clearTimeout(t); }
}
/* Ruta vial real (OSRM demo — prod: Google Routes) con caché offline del dispositivo */
const claveRuta = (a: LatLng, b: LatLng) =>
  `towz_ruta:${a.lat.toFixed(4)},${a.lng.toFixed(4)}→${b.lat.toFixed(4)},${b.lng.toFixed(4)}`;
async function fetchRuta(a: LatLng, b: LatLng): Promise<Ruta> {
  try {
    // v7: steps=true — pasos de maniobra REALES (nunca simulados cuando hay ruta)
    const res = await fetchConTimeout(`https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?geometries=geojson&overview=full&steps=true`);
    const d = await res.json();
    const r = d.routes?.[0];
    if (r) {
      const metros = r.distance ?? 0;
      const segundos = r.duration ?? 0;
      const ruta: Ruta = {
        coords: r.geometry.coordinates.map((c: number[]) => ({ lat: c[1], lng: c[0] })),
        km: Math.max(0.1, Math.round(metros / 100) / 10),
        min: Math.max(1, Math.round(segundos / 60)),
        metros, segundos,
        pasos: parsearPasosOSRM(r, metros),
      };
      // Caché offline del dispositivo (incluye los pasos reales para el respaldo)
      try { localStorage.setItem(claveRuta(a, b), JSON.stringify(ruta)); } catch { /* caché lleno */ }
      return ruta;
    }
  } catch { /* sin señal: respaldo del caché */ }
  try {
    const cache = localStorage.getItem(claveRuta(a, b));
    if (cache) {
      const r = JSON.parse(cache) as Ruta;
      if (r && Array.isArray(r.coords) && Array.isArray(r.pasos)) return r;
    }
  } catch { /* caché inválido */ }
  /* SOLO sin red / OSRM caído y sin caché: línea recta SIN pasos inventados;
     la navegación muestra el aviso discreto de ruta aproximada */
  const km = Math.max(1, Math.round(haversineKm(a, b) * 12.5) / 10);
  const min = Math.round(km * 2.5);
  return { coords: [a, b], km, min, metros: km * 1000, segundos: min * 60, pasos: [], respaldo: true };
}

/* ================= TextoCarrusel (idéntico al de la app cliente) =================
   El texto queda quieto ~3s, se desplaza 50% más lento y reinicia; si cabe, no se mueve */
const TextoCarrusel = ({ texto, clase = "text-white text-xs" }: { texto: string; clase?: string }) => {
  const contRef = useRef<HTMLDivElement>(null);
  const spanRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const c = contRef.current, sp = spanRef.current;
    if (!c || !sp) return;
    sp.style.setProperty("--recorrido", `${Math.min(0, c.clientWidth - sp.scrollWidth)}px`);
  }, [texto]);
  return (
    <div ref={contRef} className={`towz-carrusel ${clase}`}>
      <span ref={spanRef}>{texto}</span>
    </div>
  );
};

/* ===== Área REALMENTE visible (visualViewport): con el teclado el marco se ENCOGE ===== */
function useAreaVisible() {
  const [area, setArea] = useState({ alto: typeof window !== "undefined" ? window.innerHeight : 800, tope: 0 });
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const act = () => setArea({ alto: vv.height, tope: vv.offsetTop });
    act();
    vv.addEventListener("resize", act);
    vv.addEventListener("scroll", act);
    return () => { vv.removeEventListener("resize", act); vv.removeEventListener("scroll", act); };
  }, []);
  return area;
}
/* ===== Rotación SUAVIZADA del bearing (heading-up) =====
   Acumula el giro por el CAMINO CORTO: el cruce 359°→0° se resuelve como +1°
   (no -359°), y la transición CSS (.6s linear) del lienzo y del marcador hace
   la interpolación visual sin saltos bruscos. */
function useRotacionSuave(bearing: number, activa: boolean) {
  const [rot, setRot] = useState(0);
  const acumRef = useRef(0);
  useEffect(() => {
    if (!activa) { acumRef.current = 0; setRot(0); return; }
    const delta = ((bearing - acumRef.current + 540) % 360) - 180; // camino corto (-180,180]
    acumRef.current += delta;
    setRot(acumRef.current);
  }, [bearing, activa]);
  return rot;
}

/* ===== Overscan por DIAGONAL (cobertura total al girar) =====
   El lienzo del mapa es un CUADRADO de diagonal*1.15 centrado en el viewport:
   a cualquier rotación (0-360°) cubre la pantalla completa sin huecos oscuros.
   Se recalcula en resize (MapView invalida su tamaño y carga tiles en toda el área). */
function useOverscanDiagonal() {
  const ref = useRef<HTMLDivElement>(null); // contenedor del viewport (absolute inset-0)
  const [tam, setTam] = useState(0); // px del lado del lienzo cuadrado
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const act = () => {
      const n = Math.ceil(Math.hypot(el.clientWidth, el.clientHeight) * 1.15);
      setTam(prev => (prev === n ? prev : n));
    };
    act();
    /* v7 (cobertura en TODAS las pantallas): el lienzo responde al tamaño REAL de
       su contenedor — ResizeObserver (montaje, crossfade, tarjeta en escritorio),
       resize y orientationchange. El overscan NO depende de estado de navegación */
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(act) : null;
    ro?.observe(el);
    window.addEventListener("resize", act);
    window.addEventListener("orientationchange", act);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", act);
      window.removeEventListener("orientationchange", act);
    };
  }, []);
  return { ref, tam };
}

/* Teclado abierto = hay una caja de texto enfocada (compacta el logo) */
function useTecladoAbierto() {
  const [abierto, setAbierto] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const si = (e: FocusEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) { clearTimeout(t); setAbierto(true); }
    };
    const no = () => { t = setTimeout(() => setAbierto(false), 120); };
    document.addEventListener("focusin", si);
    document.addEventListener("focusout", no);
    return () => { document.removeEventListener("focusin", si); document.removeEventListener("focusout", no); clearTimeout(t); };
  }, []);
  return abierto;
}

/* ================= Slider reutilizable (aceptar / iniciar / concluir) =================
   La perilla y el relleno empiezan en ROJO (#ef4444) y transicionan a VERDE (#22c55e)
   interpolando por el progreso del arrastre.
   v8: TODOS los sliders crecen 50% en sus proporciones (pista 56→84 px, perilla
   44→66 px, margen 5→8 px, texto 14→21 px). Responsivos: ancho 100% del contenedor
   (los contenedores llevan márgenes de 20 px: px-5 / left-5 right-5)
   v12: TEMA opcional — "rojo" (default, rojo→verde) u "naranja" (el NARANJA del
   botón de acción #FF6B00 → verde; lo usa el slider "Descenso Concluido" para
   evitar reportar el descenso por un toque accidental) */
function SliderAccion({ texto, onCompleto, tema = "rojo" }: { texto: string; onCompleto: () => void; tema?: "rojo" | "naranja" }) {
  const pistaRef = useRef<HTMLDivElement>(null);
  const [x, setX] = useState(0); // px de desplazamiento de la perilla
  const [arrastrando, setArrastrando] = useState(false);
  const [completado, setCompletado] = useState(false); // v9: pausa de confirmación visual (1.8 s)
  const PERILLA = 66, MARGEN = 8; // v8: 150% de 44/5
  const max = () => (pistaRef.current?.clientWidth ?? 300) - PERILLA - MARGEN * 2;
  const onDown = (e: React.PointerEvent) => {
    if (completado) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    setArrastrando(true);
  };
  const onMove = (e: React.PointerEvent) => {
    if (!arrastrando || !pistaRef.current || completado) return;
    const r = pistaRef.current.getBoundingClientRect();
    const nx = Math.min(Math.max(e.clientX - r.left - MARGEN - PERILLA / 2, 0), max());
    setX(nx);
    // Imán DURANTE el arrastre: al pasar del 88% se pega solo hasta el final
    if (nx >= max() * 0.88) {
      setArrastrando(false);
      setX(max());
      setCompletado(true);
      setTimeout(onCompleto, 1800);
    }
  };
  /* v9: IMÁN del último 12% — al soltar por encima del 88% la perilla se PEGA
     sola hasta el final y completa; por debajo regresa. Tras completar, pausa de
     1.8 s (confirmación visual en verde) antes de disparar la acción */
  const onUp = () => {
    if (!arrastrando || completado) return;
    setArrastrando(false);
    if (x >= max() * 0.88) { // imán: último 12% completa solo
      setX(max());
      setCompletado(true);
      setTimeout(onCompleto, 1800); // pausa de confirmación visual
    } else {
      setX(0); // regresa con animación (transición activa cuando no arrastra)
    }
  };
  /* Interpolación del color INICIAL del tema → VERDE por progreso
     (rojo 239,68,68 — default; naranja 255,107,0 — #FF6B00 del botón de acción) */
  const p = Math.min(1, x / Math.max(1, max()));
  const ini = tema === "naranja" ? [255, 107, 0] : [239, 68, 68];
  const mezcla = (a: number, b: number) => Math.round(a + (b - a) * p);
  const color = `rgb(${mezcla(ini[0], 34)}, ${mezcla(ini[1], 197)}, ${mezcla(ini[2], 94)})`;
  return (
    <div ref={pistaRef} className="relative h-[84px] rounded-full bg-neutral-800 border border-orange-900/50 flex items-center justify-center overflow-hidden select-none touch-none">
      {/* Relleno de progreso rojo→verde */}
      <div className="absolute inset-y-0 left-0 pointer-events-none" style={{ width: x + PERILLA / 2 + MARGEN, background: color, opacity: 0.22, transition: arrastrando ? "none" : "width .3s ease" }} />
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none px-[84px]">
        <TextoCarrusel texto={texto} clase="text-neutral-300 text-[21px] font-semibold" />
      </div>
      <div
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        className="absolute left-0 top-1/2 -translate-y-1/2 rounded-full flex items-center justify-center shadow-lg cursor-grab active:cursor-grabbing"
        style={{
          width: PERILLA, height: PERILLA, marginLeft: MARGEN,
          transform: `translate(${x}px, -50%)`,
          transition: arrastrando ? "none" : "transform .3s ease, background .3s ease",
          background: color,
        }}>
        <span className="flex text-neutral-950"><ChevronRight className="w-6 h-6 -mr-3" /><ChevronRight className="w-6 h-6 -mr-3" /><ChevronRight className="w-6 h-6" /></span>
      </div>
    </div>
  );
}

/* ================= Tipos de la máquina de pasos ================= */
type Paso = "splash" | "login" | "mapa" | "solicitud" | "navOrigen" | "maniobra" | "fotos" | "firma" | "reporte" | "navDestino" | "descenso" | "concluir"
  | "entregaParcial"; // v8: acuerdo de punto de entrega parcial tras cancelar CON la carga a bordo
type DatosManiobra = {
  // v5: `tipoVehiculo` guarda la CATEGORÍA estilo aseguradora (8 valores del campo
  // `categoria` del catálogo); el tipo detallado queda como referencia en el JSON
  marca: string; tipoVehiculo: string; modelo: string; anio: string; placas: string;
  color: string; colorOtro: string; nombreCliente: string; telefonoCliente: string;
  agente: boolean; agenteNombre: string; agentePlaca: string;
  razones: string[]; destinoTipo: string; destinoDetalle: string; destinoExtra: string;
  fecha: string; folio: string;
};
type Foto = { id: number; url: string; angulo: string };
/* Borrador de la maniobra: se guarda en el dispositivo por orden para que una recarga o un cierre de la app no pierda lo
   capturado. Las fotos van en un segundo intento: si no caben en el almacenamiento, se guarda solo el texto y la firma. */
const llaveBorrador = (ordenId: string) => `towz_borrador_maniobra_${ordenId}`;
type BorradorManiobra = { datos: DatosManiobra | null; fotos: Foto[]; firma: string | null; nombreFirma: string };
function leerBorrador(ordenId: string): BorradorManiobra | null {
  try {
    const j = JSON.parse(localStorage.getItem(llaveBorrador(ordenId)) || "null");
    if (!j || typeof j !== "object") return null;
    return { datos: j.datos ?? null, fotos: Array.isArray(j.fotos) ? j.fotos : [], firma: typeof j.firma === "string" ? j.firma : null, nombreFirma: typeof j.nombreFirma === "string" ? j.nombreFirma : "" };
  } catch { return null; }
}
function guardarBorrador(ordenId: string, b: BorradorManiobra): void {
  try { localStorage.setItem(llaveBorrador(ordenId), JSON.stringify(b)); return; } catch { /* sin espacio: se intenta sin fotos */ }
  try { localStorage.setItem(llaveBorrador(ordenId), JSON.stringify({ ...b, fotos: [] })); } catch { /* almacenamiento lleno */ }
}
const borrarBorrador = (ordenId: string) => { try { localStorage.removeItem(llaveBorrador(ordenId)); } catch { /* sin acceso */ } };
/* Secuencia de tomas OBLIGATORIAS: la PRIMERA es PLACAS del vehículo, luego los
   4 lados; de la 6ª en adelante son "Detalles importantes" (extras opcionales) */
const ANGULOS = ["Placas", "Frontal", "Lateral izquierda", "Trasera", "Lateral derecha"];
const FOTOS_MIN = 5, FOTOS_MAX = 16; // mínimo: placas + 4 lados
/* Telemetría REAL del GPS (watchPosition `speed`): se envía a Central para
   detección de conducción riesgosa */
type PingVelocidad = { ts: number; kmh: number };

/* Cámara INICIAL del mapa mientras llega el primer fix de GPS (centro de
   Monterrey). NO es la posición del conductor: el marcador de la unidad solo
   se pinta con coordenadas REALES de navigator.geolocation */
const CAMARA_INICIAL: LatLng = { lat: 25.6714, lng: -100.3092 };

const datosManiobraVacios = (viaje: Viaje): DatosManiobra => ({
  marca: "", tipoVehiculo: "", modelo: "", anio: "", placas: "",
  color: "", colorOtro: "",
  nombreCliente: viaje.cliente.nombre, telefonoCliente: "", // teléfono privado: se captura en sitio si aplica
  agente: false, agenteNombre: "", agentePlaca: "",
  razones: [], destinoTipo: "", destinoDetalle: "", destinoExtra: "",
  fecha: new Date().toISOString().slice(0, 10), folio: viaje.folio,
});

/* Captura de cámara con COMPRESIÓN (v6): dibuja el frame del video en canvas con
   RECORTE CUADRADO 1:1 CENTRADO, escala a máximo 1500×1500 px y exporta como
   JPEG calidad media (q0.6; si el archivo quedara muy pesado se puede bajar a 0.5) */
function capturarFrameCuadrado(video: HTMLVideoElement, maxPx = 1500): string {
  const vw = video.videoWidth || 1280, vh = video.videoHeight || 960;
  const lado = Math.min(vw, vh); // recorte 1:1 centrado
  const sx = Math.round((vw - lado) / 2), sy = Math.round((vh - lado) / 2);
  const salida = Math.min(lado, maxPx);
  const cv = document.createElement("canvas");
  cv.width = salida; cv.height = salida;
  cv.getContext("2d")!.drawImage(video, sx, sy, lado, lado, 0, 0, salida, salida);
  return cv.toDataURL("image/jpeg", 0.6);
}

/* v9: SIN CÁMARA NO HAY FOTOS — se eliminaron por completo las fotos de muestra.
   Si la cámara no está habilitada/disponible, "Tomar foto" queda DESHABILITADO y
   el diagnóstico ofrece "Permitir de nuevo" (reintenta la cadena de permisos) */

/* Cadena de activación de cámara (compartida por la pantalla de fotos y el
   botón "Probar cámara" del panel SIM): (a) trasera ideal → (b) frontal →
   (c) cualquiera. Devuelve el intento que funcionó o lanza el último error */
async function cadenaCamara(): Promise<{ stream: MediaStream; intento: string }> {
  const intentos: [string, MediaStreamConstraints][] = [
    ["trasera (facingMode ideal environment)", { video: { facingMode: { ideal: "environment" } }, audio: false }],
    ["frontal (facingMode user)", { video: { facingMode: "user" }, audio: false }],
    ["cualquiera (video: true)", { video: true, audio: false }],
  ];
  let ultimo: unknown = null;
  for (const [nombre, conf] of intentos) {
    try {
      const s = await navigator.mediaDevices.getUserMedia(conf);
      return { stream: s, intento: nombre };
    } catch (e) {
      ultimo = e;
      console.warn(`[TOWZ] Cámara: falló el intento ${nombre} —`, (e as { name?: string })?.name, (e as { message?: string })?.message);
    }
  }
  throw ultimo;
}
/* Diagnóstico del error REAL de cámara → { nombre, mensaje, accion } */
function diagnosticarCamara(e: unknown): { nombre: string; mensaje: string; accion: string } {
  const err = e as { name?: string; message?: string } | null;
  const nombre = err?.name ?? "Error";
  const mensaje = err?.message ?? "Error desconocido al activar la cámara";
  const accion =
    nombre === "NotAllowedError" ? "Permiso denegado: habilítalo en Ajustes del navegador (ícono de candado/ajustes del sitio → Permisos → Cámara → Permitir) y vuelve a intentarlo"
    : nombre === "NotFoundError" ? "No se encontró ninguna cámara en este dispositivo"
    : nombre === "NotReadableError" ? "La cámara está en uso por otra aplicación — ciérrala y reintenta"
    : nombre === "SecurityError" ? "Se requiere HTTPS para usar la cámara (la página se abrió por http://…)"
    : "Reintenta o revisa la configuración del navegador";
  return { nombre, mensaje, accion };
}

export default function Home() {
  const cfg = useMemo(leerConfigCentral, []);
  /* ===== SESIÓN REAL (contrato v2.0): el Usuario validado por TowzDataAdapter
     (db.usuarios / backend). Su rol decide la interfaz:
     · socio_flotilla → MODO A (portal desktop SocioPortal)
     · operador (o socio con "Soy Operador Activo" en móvil) → MODO B (aquí) */
  const [usuario, setUsuario] = useState<Usuario | null>(null);
  const [modoSocio, setModoSocio] = useState(false); // true = portal MODO A visible
  /* GATE DE PRIMER INICIO (obligatorio): cambio de contraseña + fotografía.
     null = no pendiente; objeto = bloquea la app hasta completarse */
  const [gatePrimerLogin, setGatePrimerLogin] = useState<{ passwordInicial?: string } | null>(null);
  /* Unidades REALES del operador: las que tiene asignadas en unidades_flotilla
     (operador_actual_id = usuario.id). Vacío = sin unidad asignada aún */
  const [unidades, setUnidades] = useState<UnidadFlotilla[]>([]);
  // Zoom del mapa en navegación (API tiles: 2-19, paso 0.5): arranca en el MÁXIMO (19)
  // o en la preferencia PERSISTENTE del conductor (towz_drive_zoom_nav)
  const [zoomSeguimiento, setZoomSeguimientoEstado] = useState<number>(() => leerZoomNav());
  const setZoomSeguimiento = (v: number) => { const z = Math.min(19, Math.max(2, v)); guardarZoomNav(z); setZoomSeguimientoEstado(z); };

  const [paso, setPaso] = useState<Paso>("splash");
  const [perfilAbierto, setPerfilAbierto] = useState(false);
  // Viaje activo: desde solicitud hasta concluir (bloquea disponibilidad y cerrar sesión)
  const viajeActivo = ["solicitud", "navOrigen", "maniobra", "fotos", "firma", "reporte", "navDestino", "descenso", "concluir"].includes(paso);

  /* ===== Crossfade entre pantallas ===== */
  const [saliente, setSaliente] = useState<Paso | null>(null);
  const irConCrossfade = (siguiente: Paso) => {
    setSaliente(paso);
    setPaso(siguiente);
    setTimeout(() => setSaliente(null), 700);
  };

  /* ===== Estado del viaje ===== */
  const [disponible, setDisponible] = useState(false);
  const [unidadIdx, setUnidadIdx] = useState(0);
  const unidad = unidades[unidadIdx] ?? unidades[0];
  /* Posición REAL del dispositivo (navigator.geolocation). null = sin fix aún —
     el mapa arranca con la cámara en Monterrey (CAMARA_INICIAL) y el marcador
     de la unidad aparece al primer fix real */
  const [posicion, setPosicion] = useState<LatLng | null>(null);
  const [viaje, setViaje] = useState<Viaje | null>(null); // lo asigna TOWZ Central (db.ordenes)
  const viajeRef = useRef<Viaje | null>(null);
  useEffect(() => { viajeRef.current = viaje; }, [viaje]);
  /* ===== CHAT cliente ↔ conductor (v12): ventana flotante. La CONEXIÓN se
     establece recién al ACEPTAR el recorrido (navOrigen → concluir) — en la
     NUEVA SOLICITUD no hay chat. Al cancelar/concluir se archiva. El par es
     `${cliente_id}_${operador_id}` del contrato (chat_mensajes.par_id) ===== */
  const chatActivo = viajeActivo && paso !== "solicitud" && viaje != null;
  const parChat = viaje && usuario ? `${viaje.clienteId}_${usuario.id}` : "sin_viaje";
  const chat = useChat("drive", parChat, viaje?.ordenId ?? "", chatActivo);
  /* v13: notificaciones del dispositivo — registra el SW mínimo y pide el
     permiso UNA vez en el primer gesto del usuario (no intrusivo; si se niega,
     todo sigue funcionando sin notificaciones) */
  useEffect(() => iniciarNotificaciones(), []);
  const [rutaOrigen, setRutaOrigen] = useState<Ruta | null>(null);  // conductor → origen
  const [rutaServicio, setRutaServicio] = useState<Ruta | null>(null); // origen → destino
  const [progreso, setProgreso] = useState(0); // 0-100 de la navegación activa
  const [confirmReporte, setConfirmReporte] = useState<"combustible" | "falla" | null>(null);
  /* ===== PARADAS (v6): recarga de combustible / parada técnica =====
     Tras confirmar, la navegación entra en "modo parada": solo queda el botón
     ROJO del estatus + slider "Desliza para reanudar el viaje". Se reanuda con
     el slider o AUTOMÁTICAMENTE si el vehículo supera 5 km/h. Se registra la
     hora de inicio/fin en la bitácora (estado, para el reporte futuro a Central) */
  const [parada, setParada] = useState<{ tipo: "combustible" | "falla"; inicio: number } | null>(null);
  const [bitacoraParadas, setBitacoraParadas] = useState<{ tipo: string; inicio: number; fin: number }[]>([]);
  const [velocidadKmh, setVelocidadKmh] = useState(0); // GPS real (watchPosition `speed`)
  const folioRef = useRef(""); // folio activo para la bitácora de paradas
  useEffect(() => { folioRef.current = viaje?.folio ?? ""; }, [viaje?.folio]);

  /* ===== SYNC CON CENTRAL (v23): eventos del viaje → auditoria_log + estatus
     de la Orden en db.ordenes (el adapter lo propaga por towz_realtime y al
     backend cuando VITE_TOWZ_API_URL está configurada) ===== */
  const sync: SyncViaje = useMemo(() => {
    const registrar = (accion: string, datos?: Record<string, unknown>) => {
      if (!usuario) return;
      void db.logs.registrar({
        usuario_id: usuario.id, usuario_rol: "operador", app_origen: "drive",
        accion, folio_relacionado: folioRef.current || undefined,
        detalle_json: datos ?? {},
      });
    };
    const estatus = (e: Orden["estatus"], extra?: Partial<Orden>) => {
      const v = viajeRef.current;
      if (v) {
        db.ordenes.actualizarEstatus(v.ordenId, e, extra).catch((err) => {
          console.warn("[TOWZ] el servidor rechazó el cambio de estatus", e, err);
          setAvisoCancelacion(err instanceof Error && err.message ? `No se pudo registrar el paso (${e}). Revisa tu conexión.` : "No se pudo registrar el paso.");
        });
      }
      registrar(`orden_${e}`, extra as Record<string, unknown> | undefined);
    };
    return {
      aceptar: () => estatus("en_origen", { ts_aceptacion: new Date().toISOString() }),
      iniciarManiobra: () => estatus("maniobra", { ts_inicio_maniobra: new Date().toISOString() }),
      reporte: () => registrar("reporte_completo"),
      iniciarViaje: () => estatus("en_traslado"),
      descenso: () => estatus("descenso"),
      concluir: () => estatus("completada", { ts_fin: new Date().toISOString() }),
      evento: registrar,
      cancelar: (razon, regla, punto) => estatus("cancelada", {
        cancelacion_razon: razon,
        cancelacion_regla: regla as Orden["cancelacion_regla"],
        punto_entrega_parcial: punto,
      }),
    };
  }, [usuario]);

  const terminarParada = useCallback((motivo: "slider" | "movimiento") => {
    setParada(p => {
      if (!p) return null;
      const fin = Date.now();
      const registro = { tipo: p.tipo, inicio: p.inicio, fin };
      setBitacoraParadas(b => [...b, registro]);
      sync.evento(`parada_fin_${p.tipo}`, { ...registro, motivo });
      return null;
    });
  }, [sync]);
  const [telemetria, setTelemetria] = useState<PingVelocidad[]>([]); // telemetría REAL del GPS
  const [draftManiobra, setDraftManiobra] = useState<DatosManiobra | null>(null); // borrador persistente del formulario
  const [fotos, setFotos] = useState<Foto[]>([]);
  const [firma, setFirma] = useState<string | null>(null); // solo se guarda al ACEPTAR la firma
  const [nombreFirma, setNombreFirma] = useState("");
  const [descensoInicio, setDescensoInicio] = useState(0);
  const [confirmacion, setConfirmacion] = useState(false); // pantalla "Viaje Concluido" (7.5s exactos)
  const [editando, setEditando] = useState(false); // edición desde el reporte: Siguiente/Regresar vuelven al reporte
  /* ===== CANCELACIÓN del servicio (v8) =====
     Botón discreto disponible de solicitud a descenso; abre una confirmación
     flotante con razón OBLIGATORIA (RAZONES_CANCELACION, lista compartida con la
     app cliente y administrada por Central) + texto opcional. Reglas de cobro
     (lógica de estado lista para backend):
     - Antes de terminar la maniobra (carga NO recogida): cargo por cancelación
       + equivalente del recorrido realizado.
     - Maniobra completada (carga a bordo): cobro COMPLETO + acuerdo de punto de
       entrega parcial (pantalla entregaParcial, guarda lat/lng en el sync) */
  const [cancelando, setCancelando] = useState(false);
  /* Aviso flotante cuando la OTRA app (cliente) cancela el servicio (v9 — bus
     compartido towz_bus_eventos; PROVISORIO: se reemplazará por el backend, doc 04) */
  const [avisoCancelacion, setAvisoCancelacion] = useState<string | null>(null);
  const cargaRecogida = ["reporte", "navDestino", "descenso"].includes(paso); // maniobra (con firma) ya completada
  const confirmarCancelacion = (razon: string, texto: string) => {
    const reglaCobro = cargaRecogida ? "cobro_completo_entrega_parcial" : "cargo_cancelacion_mas_recorrido";
    // Contrato: la orden queda CANCELADA con razón y regla; realtime avisa a Central/Cliente
    sync.evento("cancelacion", { razon, texto, fase: paso, reglaCobro });
    realtime.publicar({ tipo: "cancelacion", payload: { razon, folio: viaje?.folio }, origen: "drive", ts: new Date().toISOString() });
    setCancelando(false);
    if (cargaRecogida) irConCrossfade("entregaParcial"); // acordar el punto de entrega parcial
    else { sync.cancelar(razon, reglaCobro); reiniciarViaje(); irConCrossfade("mapa"); }
  };
  /* Punto de entrega parcial confirmado (cancelación CON carga): guarda lat/lng
     REALES en la orden cancelada (punto_entrega_parcial del contrato) */
  const confirmarEntregaParcial = () => {
    if (viaje) sync.cancelar("Entrega parcial acordada", "cobro_completo_entrega_parcial",
      posicion ? { lat: posicion.lat, lng: posicion.lng } : undefined);
    reiniciarViaje();
    irConCrossfade("mapa");
  };
  /* ===== Re-direccionamiento SILENCIOSO (v8) =====
     Si el GPS se sale de la polilínea sugerida (>35 m SOSTENIDOS = 3
     lecturas consecutivas), se recalcula la ruta con OSRM desde la posición
     actual al destino (mismo fetchRuta con steps; OSRM respeta sentidos y leyes
     de tráfico). NADA alarmista: sin alertas rojas ni sonidos de error — el
     banner solo muestra el texto neutro "Ajustando ruta…" mientras recalcula.
     Cooldown de 10 s entre recálculos para no martillar la API */
  const [ajustandoRuta, setAjustandoRuta] = useState(false);
  const fueraRutaRef = useRef(0);
  const ultimoRecalculoRef = useRef(0);
  useEffect(() => {
    if (!navActiva || !rutaNav || rutaNav.coords.length < 2 || ajustandoRuta || !posicion || !viaje) return;
    const d = distanciaAPolilineaM(posicion, rutaNav.coords);
    if (d > 35) fueraRutaRef.current++; else fueraRutaRef.current = 0;
    if (fueraRutaRef.current < 3) return; // debe ser SOSTENIDO (3 lecturas)
    const ahora = Date.now();
    if (ahora - ultimoRecalculoRef.current < 10000) return; // cooldown 10 s
    ultimoRecalculoRef.current = ahora;
    fueraRutaRef.current = 0;
    setAjustandoRuta(true);
    const destinoNav = paso === "navOrigen" ? viaje.origen : viaje.destino;
    fetchRuta(posicion, destinoNav).then(r => {
      if (paso === "navOrigen") setRutaOrigen(r); else setRutaServicio(r);
      setProgreso(0); // la ruta nueva NACE en la posición actual
      setAjustandoRuta(false);
    });
  }, [posicion]); // eslint-disable-line react-hooks/exhaustive-deps

  const maniobra = draftManiobra; // los datos del formulario viven en el borrador (persisten al navegar)

  /* Pago estimado (tabla de multiplicadores de Central): base + km*tarifa, payout */
  const kmServicio = viaje ? (rutaServicio?.km ?? haversineKm(viaje.origen, viaje.destino)) : 0;
  const pagoEstimado = useMemo(() => {
    if (viaje?.pagoOperador != null) return Math.round(viaje.pagoOperador); // el servidor manda
    if (!viaje || !unidad) return 0;
    const t = cfg.tarifas;
    const porKm = t.porKm[unidad.tipo_unidad_clave] ?? t.porKm["Plataforma"] ?? 28;
    return Math.round((t.baseManiobra + kmServicio * porKm) * t.pctConductor);
  }, [cfg, kmServicio, unidad, viaje]);

  /* ===== GPS REAL (ZERO-MOCK): TODA posición proviene de
     navigator.geolocation (watchPosition). Sin fix no hay marcador de unidad.
     También alimenta la velocidad real (auto-reanudar de paradas >5 km/h) y
     la telemetría de conducción que se reporta a Central ===== */
  const navActiva = paso === "navOrigen" || paso === "navDestino";
  const navActivaRef = useRef(navActiva);
  useEffect(() => { navActivaRef.current = navActiva; }, [navActiva]);
  const pasoRef = useRef(paso);
  useEffect(() => { pasoRef.current = paso; }, [paso]);
  const gpsIniciado = useRef(false);
  useEffect(() => {
    if (paso !== "mapa" || gpsIniciado.current) return;
    gpsIniciado.current = true;
    /* SOLO DEMOSTRACIÓN: con VITE_DEMO_GPS=true la posición la fija
       window.towzDemoGps(lat, lng) en lugar del GPS del navegador. En
       producción esta variable no existe y el GPS real es el único origen. */
    if ((import.meta.env.VITE_DEMO_GPS as string | undefined) === "true") {
      (window as unknown as { towzDemoGps?: (lat: number, lng: number) => void }).towzDemoGps =
        (lat, lng) => { setPosicion({ lat, lng }); setVelocidadKmh(0); };
      return;
    }
    if (esNativo) return; // en la app instalada manda el GPS en segundo plano (efecto de abajo)
    if (!navigator.geolocation?.watchPosition) return;
    try {
      navigator.geolocation.watchPosition(
        p => {
          setPosicion({ lat: p.coords.latitude, lng: p.coords.longitude });
          // Velocidad REAL del GPS (m/s → km/h)
          if (p.coords.speed != null && !Number.isNaN(p.coords.speed)) {
            const kmh = Math.max(0, p.coords.speed * 3.6);
            setVelocidadKmh(kmh);
            // Telemetría real durante el traslado con carga (conducción riesgosa)
            if (pasoRef.current === "navDestino") setTelemetria(v => [...v.slice(-400), { ts: Date.now(), kmh: Math.round(kmh) }]);
          }
        },
        () => { /* sin permiso/señal: no hay posición — el mapa espera el fix */ },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 },
      );
    } catch { /* geolocalización no disponible (sandbox) */ }
  }, [paso]);

  /* App instalada (Android): GPS con servicio en primer plano, sigue con la pantalla apagada mientras
     el conductor está disponible o en un servicio. Los pings salen desde aquí (no desde un temporizador de React,
     que el sistema frena en segundo plano) y, si el teléfono no se mueve, se repite el último cada intervalo. */
  const unidadRef = useRef(unidad);
  useEffect(() => { unidadRef.current = unidad; }, [unidad]);
  const cfgPingRef = useRef(cfg.pingGpsSegundos);
  useEffect(() => { cfgPingRef.current = cfg.pingGpsSegundos; }, [cfg.pingGpsSegundos]);
  const enSegundoPlano = disponible || viaje != null;
  const gpsNativoActivo = esNativo && !!usuario && paso !== "splash" && paso !== "login";
  useEffect(() => {
    if (!gpsNativoActivo) return;
    let ultimo: { lat: number; lng: number; kmh: number } | null = null;
    let ultimoPing = 0;
    const enviar = () => {
      const u = unidadRef.current;
      if (!u || !ultimo) return;
      ultimoPing = Date.now();
      void db.unidades.ping(u.id, ultimo.lat, ultimo.lng, Math.round(ultimo.kmh));
    };
    const detener = iniciarGpsNativo({ segundoPlano: enSegundoPlano }, f => {
      const kmh = f.velocidadKmh ?? 0;
      ultimo = { lat: f.lat, lng: f.lng, kmh };
      setPosicion({ lat: f.lat, lng: f.lng });
      if (f.velocidadKmh != null) {
        setVelocidadKmh(kmh);
        if (pasoRef.current === "navDestino") setTelemetria(v => [...v.slice(-400), { ts: Date.now(), kmh: Math.round(kmh) }]);
      }
      if (Date.now() - ultimoPing >= cfgPingRef.current * 1000) enviar();
    });
    const t = setInterval(() => { if (Date.now() - ultimoPing >= cfgPingRef.current * 1000) enviar(); }, 5000);
    return () => { detener(); clearInterval(t); };
  }, [gpsNativoActivo, enSegundoPlano]);

  /* Telemetría GPS → unidades_flotilla (ping según intervalo de Central, 5-60 s) */
  useEffect(() => {
    if (esNativo) return; // en la app instalada los pings salen del efecto de arriba
    if (!usuario || !unidad || !posicion || paso === "splash" || paso === "login") return;
    const ping = () => void db.unidades.ping(unidad.id, posicion.lat, posicion.lng, Math.round(velocidadKmh));
    ping();
    const t = setInterval(ping, cfg.pingGpsSegundos * 1000);
    return () => clearInterval(t);
  }, [usuario, unidad, posicion, paso, velocidadKmh, cfg.pingGpsSegundos]);

  /* Rutas: al mostrar la solicitud se calculan ambas (conductor→origen y origen→destino) */
  useEffect(() => {
    if (!viaje || (paso !== "solicitud" && paso !== "navOrigen" && paso !== "navDestino")) return;
    let vivo = true;
    if (!rutaOrigen && posicion) fetchRuta(posicion, viaje.origen).then(r => { if (vivo) setRutaOrigen(r); });
    if (!rutaServicio) fetchRuta(viaje.origen, viaje.destino).then(r => { if (vivo) setRutaServicio(r); });
    if (paso === "solicitud") {
      beepNotificacion(); // beep de NUEVA SOLICITUD
      // v13: notificación del sistema si la app está en segundo plano (no intrusiva)
      void notificar("Nueva solicitud de viaje", `${viaje.origen.texto} → ${viaje.destino.texto}`);
    }
    return () => { vivo = false; };
  }, [paso, viaje, posicion]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ===== RECEPCIÓN DE SOLICITUDES (contrato v2.0, ZERO-MOCK) =====
     Con el operador Disponible, se escucha el canal towz_realtime y se consulta
     db.ordenes cada 10 s: cuando TOWZ Central asigna una Orden a este operador
     (estatus "asignada"), se traduce a Viaje y se muestra la solicitud.
     SIN backend ni órdenes reales la pantalla espera — nunca se inventa nada */
  useEffect(() => {
    if (paso !== "mapa" || !disponible || !usuario) return;
    let vivo = true;
    const revisar = async () => {
      try {
        const ordenes = await db.ordenes.listarPorOperador(usuario.id);
        const asignada = ordenes.find(o => o.estatus === "asignada");
        if (!vivo || !asignada) return;
        const enOferta = (asignada as unknown as { cliente_info?: { nombre_pila?: string } }).cliente_info?.nombre_pila;
        const cliente = !enOferta && asignada.cliente_id ? await db.usuarios.obtener(asignada.cliente_id) : undefined;
        const nombre = enOferta ?? cliente?.nombre_pila ?? "";
        if (!vivo) return;
        setViaje(viajeDesdeOrden(asignada, nombre));
        setRutaOrigen(null); setRutaServicio(null);
        irConCrossfade("solicitud");
      } catch { /* reintenta en el siguiente ciclo */ }
    };
    void revisar();
    const t = setInterval(revisar, 10000);
    const off = realtime.suscribir(msg => { if (msg.tipo === "orden_asignada" || msg.tipo === "orden_actualizada") void revisar(); });
    return () => { vivo = false; clearInterval(t); off(); };
  }, [paso, disponible, usuario]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ===== Navegación REAL: el progreso se deriva de la posición GPS proyectada
     sobre la polilínea de la ruta activa (sin simulador de movimiento) ===== */
  const rutaNav = paso === "navOrigen" ? rutaOrigen : paso === "navDestino" ? rutaServicio : null;
  /* Pasos de la ruta activa (banner visual) — el proveedor de pasos es intercambiable;
     la UI solo lee { hasta, texto }. Las instrucciones son SOLO visuales */
  const pasosRuta = useMemo(() => obtenerPasosRuta(rutaNav), [rutaNav]);
  /* Progreso (0-100) = proyección del GPS sobre la ruta: índice del segmento más
     cercano + fracción dentro de ese segmento */
  useEffect(() => {
    if (!navActiva || !rutaNav || rutaNav.coords.length < 2 || !posicion) return;
    const coords = rutaNav.coords;
    const mx = 111320 * Math.cos((posicion.lat * Math.PI) / 180), my = 110540;
    let mejor = Infinity, mejorIdx = 0, mejorT = 0;
    for (let i = 0; i < coords.length - 1; i++) {
      const ax = (coords[i].lng - posicion.lng) * mx, ay = (coords[i].lat - posicion.lat) * my;
      const bx = (coords[i + 1].lng - posicion.lng) * mx, by = (coords[i + 1].lat - posicion.lat) * my;
      const dx = bx - ax, dy = by - ay;
      const t = dx || dy ? Math.min(1, Math.max(0, (-(ax) * dx + -(ay) * dy) / (dx * dx + dy * dy))) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < mejor) { mejor = d; mejorIdx = i; mejorT = t; }
    }
    setProgreso(Math.min(100, ((mejorIdx + mejorT) / (coords.length - 1)) * 100));
  }, [posicion, navActiva, rutaNav]);

  /* AUTO-REANUDAR por movimiento (v6): si el vehículo supera 5 km/h la parada se
     reanuda sola, sin tocar el slider */
  useEffect(() => {
    if (parada && velocidadKmh > 5) terminarParada("movimiento");
  }, [parada, velocidadKmh, terminarParada]);

  /* BEARING del segmento actual de la ruta (heading-up: el mapa rota hacia donde vas) */
  const bearing = useMemo(() => {
    if (!navActiva || !rutaNav || rutaNav.coords.length < 2) return 0;
    const idx = (Math.min(progreso, 99.9) / 100) * (rutaNav.coords.length - 1);
    const i = Math.min(Math.floor(idx), rutaNav.coords.length - 2);
    const a = rutaNav.coords[i], b = rutaNav.coords[i + 1];
    const dLng = ((b.lng - a.lng) * Math.PI) / 180;
    const lat1 = (a.lat * Math.PI) / 180, lat2 = (b.lat * Math.PI) / 180;
    const y = Math.sin(dLng) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    return (Math.atan2(y, x) * 180) / Math.PI;
  }, [navActiva, rutaNav, progreso]);
  /* Giro SUAVIZADO: acumulado por el camino corto (359°→0° no da la vuelta completa) */
  const bearingSuave = useRotacionSuave(bearing, navActiva);

  /* v14: detección de CARRETERA / CASETA (chips contextuales del chat) —
     heurística: el paso OSRM EN CURSO (o el siguiente, ya anunciado) cuyo
     nombre de vialidad o instrucción contiene "cuota", "autopista" o
     "libramiento" */
  const enCaseta = useMemo(() => {
    if (!navActiva || pasosRuta.length < 2) return false;
    const idx = pasosRuta.findIndex(p => progreso < p.hasta);
    const i = idx === -1 ? pasosRuta.length - 1 : idx;
    const re = /cuota|autopista|libramiento/i;
    return [pasosRuta[i], pasosRuta[i + 1]].filter(Boolean)
      .some(p => re.test(p!.calle ?? "") || re.test(p!.textoBase));
  }, [navActiva, pasosRuta, progreso]);
  /* v14: chips CONTEXTUALES del chat según la fase (paso + parada + caseta) */
  const chipsChat = chipsParaFase(paso, parada?.tipo ?? null, enCaseta);
  /* v14: línea del banner con el CLIENTE (solo nombre_pila — privacidad del
     contrato) y el vehículo transportado si ya se capturó en la maniobra */
  const clienteEtiqueta = useMemo(() => {
    if (!viaje) return "";
    const nombre = maniobra?.nombreCliente || viaje.cliente.nombre;
    const mm = maniobra?.marca && maniobra?.modelo ? ` · ${maniobra.marca} ${maniobra.modelo}` : "";
    return `${nombre}${mm}`;
  }, [maniobra, viaje]);
  /* v7: el banner usa la distancia/duración REAL restante de la ruta activa
     según el progreso del vehículo (prohibidos los "0 min / 0.0 km" fijos) */
  const kmRestantes = rutaNav ? Math.max(0, (rutaNav.metros * (1 - progreso / 100)) / 1000) : 0;
  const minRestantes = rutaNav ? Math.max(1, Math.ceil((rutaNav.segundos * (1 - progreso / 100)) / 60)) : 0;

  /* Guardado del borrador: solo cuando hay algo capturado (así una recarga no lo pisa antes de restaurarlo) */
  const ordenIdBorrador = viaje?.ordenId ?? null;
  const ordenIdRef = useRef<string | null>(null);
  useEffect(() => { ordenIdRef.current = ordenIdBorrador; }, [ordenIdBorrador]);
  useEffect(() => {
    if (!ordenIdBorrador) return;
    if (!draftManiobra && fotos.length === 0 && !firma) return;
    guardarBorrador(ordenIdBorrador, { datos: draftManiobra, fotos, firma, nombreFirma });
  }, [ordenIdBorrador, draftManiobra, fotos, firma, nombreFirma]);

  const reiniciarViaje = useCallback(() => {
    if (ordenIdRef.current) borrarBorrador(ordenIdRef.current); // el servicio terminó, se canceló o se soltó
    setViaje(null); // el siguiente viaje lo asigna TOWZ Central
    setRutaOrigen(null); setRutaServicio(null); setProgreso(0);
    setDraftManiobra(null); setFotos([]); setFirma(null); setNombreFirma(""); setTelemetria([]);
    setEditando(false); setDescensoInicio(0); setParada(null); setBitacoraParadas([]);
  }, []);

  /* ===== CANCELACIÓN DESDE EL CLIENTE/CENTRAL (contrato v2.0): llega por el
     canal towz_realtime (BroadcastChannel; el backend la reenvía como push) —
     aviso flotante y regreso al mapa ===== */
  useEffect(() => realtime.suscribir(msg => {
    if (msg.tipo !== "cancelacion" || msg.origen === "drive") return;
    const datos = (msg.payload ?? {}) as { razon?: string };
    const aviso = `El cliente canceló el servicio${datos.razon ? ` · ${datos.razon}` : ""}`;
    setAvisoCancelacion(aviso);
    void notificar("Servicio cancelado", aviso); // notificación del sistema en segundo plano
    setCancelando(false); setConfirmReporte(null); setParada(null);
    reiniciarViaje();
    irConCrossfade("mapa");
    setTimeout(() => setAvisoCancelacion(null), 6000); // el aviso se auto-oculta
  }), [reiniciarViaje]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Editar una sección desde el REPORTE: salta directo a esa pantalla y regresa al reporte */
  const editarDesdeReporte = (destino: Paso) => { setEditando(true); irConCrossfade(destino); };

  const areaVisible = useAreaVisible();
  const esMovil = typeof window !== "undefined" && window.innerWidth < 640;

  /* Guardia ZERO-MOCK: las pantallas de viaje solo existen con una Orden real;
     si la orden desaparece (cancelación externa) se regresa al mapa */
  /* Catálogo de vehículos que edita Central: se baja al iniciar sesión (sin servidor o si falla, se usa el empotrado) */
  useEffect(() => { if (usuario) void cargarCatalogoServidor(); }, [usuario]);
  useEffect(() => {
    if (viajeActivo && !viaje && paso !== "mapa" && paso !== "splash" && paso !== "login") irConCrossfade("mapa");
  }, [viajeActivo, viaje, paso]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Entrada ya validada (login o sesión guardada): fija la cuenta y lleva al portal o al mapa según el rol */
  const alEntrar = (u: Usuario, unidadesOperador: UnidadFlotilla[], passwordUsada?: string) => {
        setUsuario(u);
        setUnidades(unidadesOperador);
        guardarSesion({
          usuario_id: u.id, correo: u.correo, rol: u.rol,
          organizacion_id: u.organizacion_id, nombre_pila: u.nombre_pila,
          ts: new Date().toISOString(),
        });
        /* GATE DE PRIMER INICIO: cuenta recién dada de alta por Central
           (requiere_cambio_password) o sin fotografía → bloqueo obligatorio.
           El superusuario de verificación queda exento */
        if (u.rol !== "superusuario" && (u.requiere_cambio_password || !u.avatar_url)) {
          setGatePrimerLogin({ passwordInicial: passwordUsada });
          return;
        }
        /* MODO A (portal desktop): socio_flotilla, y superusuario como vista de
           verificación completa del portal (su rol operativo vive en Central) */
        if (u.rol === "socio_flotilla" || u.rol === "superusuario") { setModoSocio(true); return; }
        irConCrossfade("mapa"); // MODO B (operador en campo)
  };
  /* Al abrir la app con una sesión guardada no se pide la contraseña: se recupera la cuenta y, si el operador dejó un servicio
     a medias, se retoma donde iba (lo que capturó en pantalla y no se había enviado se vuelve a capturar) */
  const restaurarSesion = async () => {
    if (!hayApi || !tokens.hay) { irConCrossfade("login"); return; }
    try {
      const u = await auth.restaurar();
      const unidadesOperador = (u.rol === "operador" || u.rol === "socio_flotilla") ? await db.unidades.listarPorOperador(u.id).catch(() => []) : [];
      alEntrar(u, unidadesOperador);
      if (u.rol !== "operador") return;
      const orden = await db.ordenes.activaDeOperador().catch(() => undefined);
      if (!orden) return;
      const nombre = (orden as unknown as { cliente_info?: { nombre_pila?: string } }).cliente_info?.nombre_pila ?? "";
      setViaje(viajeDesdeOrden(orden, nombre));
      setRutaOrigen(null); setRutaServicio(null);
      const borrador = leerBorrador(orden.id);
      if (borrador) {
        if (borrador.datos) setDraftManiobra(borrador.datos);
        if (borrador.fotos.length) setFotos(borrador.fotos);
        if (borrador.firma) setFirma(borrador.firma);
        if (borrador.nombreFirma) setNombreFirma(borrador.nombreFirma);
      }
      irConCrossfade(orden.estatus === "maniobra" ? "maniobra" : orden.estatus === "en_traslado" ? "navDestino" : orden.estatus === "descenso" ? "descenso" : "navOrigen");
    } catch { tokens.borrar(); irConCrossfade("login"); }
  };

  /* Contenido por paso (el crossfade monta la saliente debajo de la entrante) */
  const pantalla = (p: Paso) => {
    switch (p) {
      case "splash": return <Splash onListo={() => { void restaurarSesion(); }} />;
      case "login": return <Login onEntrar={alEntrar} />;
      case "mapa": return <MapaPrincipal posicion={posicion} disponible={disponible} setDisponible={async (v) => {
        /* Documentos vencidos: el servidor niega Disponible; aquí se avisa y se vuelve a No Disponible */
        if (v && unidad?.bloqueada_por_documentos) { setAvisoCancelacion(mensajeDocumentosVencidos(null)); return; }
        setDisponible(v);
        // Contrato: el toggle actualiza unidades_flotilla.estatus_operativo y notifica por realtime
        if (unidad) {
          try { await db.unidades.actualizarEstatus(unidad.id, v ? "disponible" : "desconectado"); }
          catch (e) {
            if (esDocumentosVencidos(e)) {
              setDisponible(false);
              setAvisoCancelacion(mensajeDocumentosVencidos(e));
              if (usuario) void db.unidades.listarPorOperador(usuario.id).then(setUnidades).catch(() => { /* conserva lo que ya hay */ });
              return;
            }
          }
        }
        sync.evento(v ? "operador_disponible" : "operador_no_disponible");
      }} viajeActivo={viajeActivo} unidad={unidad} />;
      case "solicitud": if (!viaje) return null; return <Solicitud viaje={viaje} rutaOrigen={rutaOrigen} rutaServicio={rutaServicio}
        pago={pagoEstimado} posicion={posicion}
        onAceptar={async () => {
          // El servidor decide quién se queda con la solicitud: solo se navega si la aceptó
          try {
            await db.ordenes.actualizarEstatus(viaje.ordenId, "en_origen", { ts_aceptacion: new Date().toISOString() });
            sync.evento("orden_en_origen");
            irConCrossfade("navOrigen");
          } catch (e) {
            if (esDocumentosVencidos(e)) {
              setDisponible(false);
              setAvisoCancelacion(mensajeDocumentosVencidos(e));
              if (usuario) void db.unidades.listarPorOperador(usuario.id).then(setUnidades).catch(() => { /* conserva lo que ya hay */ });
            } else {
              setAvisoCancelacion("Otra unidad ya tomó esta solicitud.");
            }
            reiniciarViaje();
            irConCrossfade("mapa");
          }
        }}
        onRechazar={() => {
          // Rechazo real: la orden vuelve a "buscando" para que Central reasigne
          if (viaje) void db.ordenes.actualizarEstatus(viaje.ordenId, "buscando", { operador_id: undefined });
          reiniciarViaje();
          irConCrossfade("mapa"); // el conductor SIGUE disponible
        }} />;
      case "navOrigen": if (!viaje) return null; return <Navegacion titulo="Hacia la maniobra" destinoTxt={viaje.origen.texto}
        ruta={rutaNav} posicion={posicion} progreso={progreso} bearing={bearingSuave}
        kmRestantes={kmRestantes} minRestantes={minRestantes} clienteEtiqueta={clienteEtiqueta}
        ajustandoRuta={ajustandoRuta} onCancelar={() => setCancelando(true)}
        confirmReporte={confirmReporte} setConfirmReporte={setConfirmReporte}
        parada={parada} onIniciarParada={(tipo) => { const p = { tipo, inicio: Date.now() }; setParada(p); sync.evento(`parada_inicio_${tipo}`, { inicio: p.inicio }); if (unidad) void db.unidades.actualizarEstatus(unidad.id, tipo === "combustible" ? "pausa_combustible" : "pausa_tecnica"); }}
        onReanudarParada={() => { terminarParada("slider"); if (unidad) void db.unidades.actualizarEstatus(unidad.id, paso === "navOrigen" ? "en_ruta_origen" : "en_ruta_destino"); }}
        velocidadKmh={velocidadKmh} pasosRuta={pasosRuta}
        destino={viaje.origen} folio={viaje.folio} zoomInicial={zoomSeguimiento} onZoomNav={setZoomSeguimiento}
        botonLlegada="Iniciar Maniobra"
        onLlegada={() => { sync.iniciarManiobra(); if (unidad) void db.unidades.actualizarEstatus(unidad.id, "en_maniobra"); irConCrossfade("maniobra"); }} />;
      case "maniobra": if (!viaje) return null; return <FormManiobra operadorNombre={usuario ? `${usuario.nombre_pila} ${usuario.apellidos}` : ""} viaje={viaje} tipoGrua={viaje.tipoGrua}
        datos={draftManiobra ?? datosManiobraVacios(viaje)}
        onCambiar={d => { setDraftManiobra(d); if (d.nombreCliente) setNombreFirma(d.nombreCliente); }}
        onSiguiente={() => { if (editando) { setEditando(false); irConCrossfade("reporte"); } else irConCrossfade("fotos"); }}
        onVolver={() => { if (editando) { setEditando(false); irConCrossfade("reporte"); } else irConCrossfade("navOrigen"); }} />;
      case "fotos": if (!viaje) return null; return <CapturaFotos fotos={fotos} setFotos={setFotos} fotoContextoUrl={viaje.fotoContextoUrl}
        onSiguiente={() => { if (editando) { setEditando(false); irConCrossfade("reporte"); } else irConCrossfade("firma"); }}
        onVolver={() => { if (editando) { setEditando(false); irConCrossfade("reporte"); } else irConCrossfade("maniobra"); }} />;
      case "firma": if (!viaje) return null; return <Firma nombre={nombreFirma || viaje.cliente.nombre} firma={firma} setFirma={setFirma}
        onSiguiente={() => { if (editando) { setEditando(false); irConCrossfade("reporte"); } else irConCrossfade("reporte"); }}
        onVolver={() => { if (editando) { setEditando(false); irConCrossfade("reporte"); } else irConCrossfade("fotos"); }} />;
      case "reporte": if (!viaje) return null; return <Reporte operadorNombre={usuario ? `${usuario.nombre_pila} ${usuario.apellidos}` : ""} viaje={viaje} maniobra={maniobra} fotos={fotos} firma={firma} nombreFirma={nombreFirma}
        onEditar={editarDesdeReporte}
        onVolver={() => irConCrossfade("firma")}
        onIniciar={() => {
          // Evidencia de la maniobra → tabla maniobras_evidencia (expediente de la orden)
          if (viaje && maniobra) {
            const porAngulo = (a: string) => fotos.find(f => f.angulo === a)?.url ?? "";
            const evidencia: ManiobraEvidencia = {
              orden_id: viaje.ordenId,
              vehiculo_segmento: esCatalogoIndustrial(viaje.tipoGrua) ? "industrial" : "civil",
              es_gubernamental: false,
              marca: maniobra.marca, modelo: maniobra.modelo, categoria: maniobra.tipoVehiculo,
              anio: maniobra.anio ? Number(maniobra.anio) : undefined,
              placas_vehiculo: maniobra.placas, color: maniobra.color === "Otro" ? maniobra.colorOtro : maniobra.color,
              razones_maniobra: maniobra.razones,
              agente_transito_presente: maniobra.agente,
              agente_nombre: maniobra.agenteNombre || undefined,
              agente_placa: maniobra.agentePlaca || undefined,
              foto_placa_url: porAngulo("Placas"), foto_frente_url: porAngulo("Frontal"),
              foto_izquierdo_url: porAngulo("Lateral izquierda"), foto_trasero_url: porAngulo("Trasera"),
              foto_derecho_url: porAngulo("Lateral derecha"),
              fotos_adicionales_urls: fotos.slice(5).map(f => f.url),
              firma_cliente_url: firma ?? "",
              reporte_estatus: "concluso", reporte_notas: "",
            };
            void db.maniobras.guardar(evidencia);
          }
          sync.reporte(); sync.iniciarViaje();
          if (unidad) void db.unidades.actualizarEstatus(unidad.id, "en_ruta_destino");
          irConCrossfade("navDestino");
        }} />;
      case "navDestino": if (!viaje) return null; return <Navegacion titulo="Hacia el destino" destinoTxt={viaje.destino.texto}
        ruta={rutaNav} posicion={posicion} progreso={progreso} bearing={bearingSuave}
        kmRestantes={kmRestantes} minRestantes={minRestantes} clienteEtiqueta={clienteEtiqueta}
        ajustandoRuta={ajustandoRuta} onCancelar={() => setCancelando(true)}
        confirmReporte={confirmReporte} setConfirmReporte={setConfirmReporte}
        parada={parada} onIniciarParada={(tipo) => { const p = { tipo, inicio: Date.now() }; setParada(p); sync.evento(`parada_inicio_${tipo}`, { inicio: p.inicio }); if (unidad) void db.unidades.actualizarEstatus(unidad.id, tipo === "combustible" ? "pausa_combustible" : "pausa_tecnica"); }}
        onReanudarParada={() => { terminarParada("slider"); if (unidad) void db.unidades.actualizarEstatus(unidad.id, "en_ruta_destino"); }}
        velocidadKmh={velocidadKmh} pasosRuta={pasosRuta}
        destino={viaje.destino} folio={viaje.folio} conCarga zoomInicial={zoomSeguimiento} onZoomNav={setZoomSeguimiento}
        botonLlegada="Iniciar Descenso de la Unidad"
        onLlegada={() => { setDescensoInicio(Date.now()); irConCrossfade("descenso"); }} />;
      case "descenso": if (!viaje) return null; return <Descenso inicio={descensoInicio || Date.now()} tipoDestino={maniobra?.destinoTipo ?? "Domicilio particular"}
        onConcluido={() => { sync.descenso(); irConCrossfade("concluir"); }}
        onAbrirChat={() => chat.setAbierto(true)} chatNoLeidos={chat.noLeidos} />;
      /* v8: tras cancelar CON la carga a bordo (cobro completo), se acuerda el
         punto de entrega parcial del vehículo y se regresa al mapa */
      case "entregaParcial": return <EntregaParcial posicion={posicion} onConfirmar={confirmarEntregaParcial} />;
      case "concluir": if (!viaje) return null; return <Concluir viaje={viaje} pago={pagoEstimado} maniobra={maniobra} fotos={fotos} firma={firma} nombreFirma={nombreFirma}
        onConcluir={() => {
          sync.concluir();
          // Telemetría REAL del viaje y bitácora de paradas → auditoría de Central
          sync.evento("telemetria", { muestras: telemetria.slice(-50) });
          if (bitacoraParadas.length) sync.evento("paradas", { bitacora: bitacoraParadas });
          /* A diferencia de Uber: la disponibilidad regresa SOLO al concluir TODO
             — la grúa puede quedar en papelería de corralón */
          setConfirmacion(true);
          /* "Viaje Concluido": EXACTAMENTE 7.5s en pantalla y de regreso al mapa */
          setTimeout(() => { setConfirmacion(false); setDisponible(true); reiniciarViaje(); irConCrossfade("mapa"); }, 7500);
        }} />;
    }
  };

  /* ===== GATE DE PRIMER INICIO (pantalla completa, bloquea todo): cambio de
     contraseña obligatorio + fotografía obligatoria antes de operar ===== */
  if (gatePrimerLogin && usuario) {
    return (
      <PrimerLoginGate
        usuario={usuario}
        passwordInicial={gatePrimerLogin.passwordInicial}
        onListo={(uActualizado) => {
          setGatePrimerLogin(null);
          setUsuario(uActualizado);
          guardarSesion({
            usuario_id: uActualizado.id, correo: uActualizado.correo, rol: uActualizado.rol,
            organizacion_id: uActualizado.organizacion_id, nombre_pila: uActualizado.nombre_pila,
            ts: new Date().toISOString(),
          });
          if (uActualizado.rol === "socio_flotilla") { setModoSocio(true); return; }
          irConCrossfade("mapa");
        }} />
    );
  }

  /* ===== MODO A: Portal del Socio de Flotilla (desktop-first, pantalla completa)
     — se renderiza FUERA del frame móvil; es la interfaz web de escritorio ===== */
  if (modoSocio && usuario) {
    return (
      <SocioPortal
        usuario={usuario}
        onUsuarioActualizado={(u) => setUsuario(u)}
        onCerrarSesion={() => {
          setModoSocio(false); setUsuario(null); setUnidades([]); setDisponible(false);
          guardarSesion(null); void apiDrive.logout();
          irConCrossfade("login");
        }}
        onModoOperador={() => {
          /* "Cambiar a Conductor": el socio pasa a MODO B y opera SOLO la
             unidad que tiene asignada (regla 1:1 — nunca las de sus operadores) */
          setModoSocio(false);
          void db.unidades.listarPorOperador(usuario.id).then((mias) => setUnidades(mias)).catch(() => setUnidades([]));
          irConCrossfade("mapa");
        }} />
    );
  }

  return (
    <div className="min-h-[100dvh] bg-neutral-950 flex items-start sm:items-center justify-center p-0 sm:p-6 font-sans">
      {/* Frame móvil (MODO B — operador en campo): pantalla completa en celular;
          tarjeta centrada en escritorio. En celular sigue al visualViewport
          (el teclado encoge la interfaz) */}
      <div
        style={esMovil ? { height: areaVisible.alto, transform: areaVisible.tope ? `translateY(${areaVisible.tope}px)` : undefined } : undefined}
        className="w-full max-w-md md:max-w-lg bg-neutral-900 sm:rounded-[2rem] sm:shadow-2xl sm:shadow-orange-500/10 overflow-hidden h-[100dvh] sm:h-[min(860px,calc(100dvh-3rem))] flex flex-col relative">
        {(saliente != null) && (
          <div className="absolute inset-0 z-[590] towz-xfade-out pointer-events-none flex flex-col">{pantalla(saliente)}</div>
        )}
        <div className={`absolute inset-0 flex flex-col ${saliente ? "z-[610] towz-xfade-in" : "z-[600]"}`}>{pantalla(paso)}</div>

        {/* v12: botón flotante del CHAT — MISMO diámetro (66 px) que el botón
            redondo de "ver el viaje completo", alineado con la columna derecha
            (right-5) e inmediatamente SOBRE el botón RECARGA COMBUSTIBLE (la
            pila inferior mide 168 px + bottom-5 → su tope queda a 188 px).
            SOLO aparece con el chat YA conectado (recorrido aceptado):
            navOrigen/navDestino. En descenso y concluir el botón va dentro de
            esas pantallas; en solicitud/maniobra/fotos/firma/reporte NO hay chat */}
        {(paso === "navOrigen" || paso === "navDestino") && (
          <BotonChat onClick={() => chat.setAbierto(true)} noLeidos={chat.noLeidos}
            clase="absolute right-5 bottom-[196px] z-[850] w-[66px] h-[66px]" claseIcono="w-7 h-7" />
        )}
        {/* v11: ventana flotante del chat (anclada abajo, máx ~65% del frame) */}
        {chat.abierto && (
          <ChatFlotante titulo="Chat con el cliente" mensajes={chat.mensajes} activo={chatActivo}
            chips={chipsChat} onEnviar={chat.enviarTexto} onCerrar={() => chat.setAbierto(false)} />
        )}

        {/* Botón flotante de PERFIL: solo en el mapa, sin viaje activo */}
        {paso === "mapa" && !viajeActivo && (
          <button onClick={() => setPerfilAbierto(true)} title="Perfil del conductor"
            className="absolute top-[72px] right-5 z-[800] w-11 h-11 rounded-full bg-neutral-900/95 border border-orange-900/60 flex items-center justify-center shadow-xl active:scale-95 transition">
            <UserRound className="w-5 h-5 text-orange-500" />
          </button>
        )}
        {perfilAbierto && paso === "mapa" && !viajeActivo && usuario && (
          <PerfilConductor usuario={usuario} unidades={unidades} unidadIdx={unidadIdx} setUnidadIdx={setUnidadIdx}
            onCerrar={() => setPerfilAbierto(false)}
            onVolverAPortal={usuario.rol === "socio_flotilla" ? () => {
              /* El socio regresa a su portal (MODO A) — queda fuera de línea */
              setPerfilAbierto(false); setDisponible(false); setModoSocio(true);
            } : undefined}
            onCerrarSesion={() => {
              setPerfilAbierto(false); setDisponible(false); setUsuario(null); setUnidades([]);
              guardarSesion(null); void apiDrive.logout();
              irConCrossfade("login");
            }} />
        )}

        {/* Confirmación flotante de CANCELACIÓN (v8): razón obligatoria +
            texto opcional + leyenda de la regla de cobro vigente */}
        {cancelando && (
          <ConfirmarCancelacion cobroCompleto={cargaRecogida}
            onCerrar={() => setCancelando(false)} onConfirmar={confirmarCancelacion} />
        )}
        {/* "Viaje Concluido": logo + confirmación, EXACTAMENTE 7.5s y regresa al mapa */}
        {confirmacion && (
          <div className="absolute inset-0 z-[900] flex flex-col items-center justify-center px-8 text-center" style={PORTADA_BG}>
            <img src="/towz-logo-lg.png" alt="TOWZ Drive" className="w-[150px] h-[150px] object-contain mb-2" />
            <div className="w-20 h-20 rounded-full bg-orange-500/15 flex items-center justify-center mb-6">
              <CheckCircle2 className="w-10 h-10 text-orange-500" />
            </div>
            <div className="text-white font-bold text-2xl mb-3">Viaje concluido</div>
            {/* v9: dos renglones con balanceo de texto (sin viudas/huérfanas) */}
            <p className="text-neutral-300 text-sm leading-relaxed max-w-xs" style={{ textWrap: "balance" }}>
              El cliente ya está notificado.
            </p>
            <p className="text-neutral-300 text-sm leading-relaxed max-w-xs" style={{ textWrap: "balance" }}>
              Tu calificación llegará en 12 a 24 horas.
            </p>
          </div>
        )}
        {/* v9: aviso flotante cuando la OTRA app (cliente) canceló el servicio
            (bus compartido towz_bus_eventos — provisorio, doc 04) */}
        {avisoCancelacion && (
          <div className="absolute top-5 left-5 right-5 z-[970] bg-red-950/95 border border-red-600/60 rounded-2xl px-4 py-3 shadow-xl flex items-center gap-3 towz-aviso-pop">
            <XCircle className="w-5 h-5 text-red-400 shrink-0" />
            <div className="flex-1 min-w-0 text-red-100 text-xs font-semibold leading-snug">{avisoCancelacion}</div>
            <button onClick={() => setAvisoCancelacion(null)} title="Cerrar aviso" className="shrink-0 active:scale-95 transition">
              <X className="w-4 h-4 text-red-300" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ================= CANCELACIÓN DEL SERVICIO (v8) =================
   Botón discreto (texto rojo) + confirmación flotante con dropdown de razón
   OBLIGATORIA (RAZONES_CANCELACION — la MISMA lista en Drive, cliente y Central;
   la administra Central) y texto opcional. Las leyendas de cobro son el contrato
   de negocio (ver traspaso 15):
   - carga NO recogida: cargo por cancelación + equivalente del recorrido realizado
   - carga A BORDO: cobro COMPLETO + punto de entrega parcial */
/* v10: el botón discreto de cancelar ya NO aparece durante la captura de datos
   (maniobra / fotos / firma / reporte); la cancelación se hace desde la navegación
   con el botón grande rojo (se puede regresar con "←" sin reiniciar la posición) */
function ConfirmarCancelacion({ cobroCompleto, onCerrar, onConfirmar }: {
  cobroCompleto: boolean; // true = la carga YA se recogió (maniobra completada)
  onCerrar: () => void; onConfirmar: (razon: string, texto: string) => void;
}) {
  const [razon, setRazon] = useState("");
  const [texto, setTexto] = useState("");
  return (
    <div className="absolute inset-0 z-[950] bg-neutral-950/70 backdrop-blur-sm flex items-center justify-center p-6" onClick={onCerrar}>
      <div className="bg-neutral-900 border border-orange-900/60 rounded-3xl p-6 w-full max-w-xs" onClick={e => e.stopPropagation()}>
        <div className="w-12 h-12 rounded-full bg-red-500/15 flex items-center justify-center mx-auto mb-4">
          <AlertTriangle className="w-6 h-6 text-red-400" />
        </div>
        <div className="text-white font-bold mb-3 text-center">Cancelar el servicio</div>
        {/* Razón OBLIGATORIA (lista compartida; la administra TOWZ Central) */}
        <select value={razon} onChange={e => setRazon(e.target.value)}
          className="w-full h-12 rounded-xl bg-neutral-800 border border-orange-900/50 px-3 text-sm text-white outline-none focus:border-orange-500 mb-3">
          <option value="" disabled>Razón de cancelación *</option>
          {RAZONES_CANCELACION.map(r => <option key={r} value={r}>{r}</option>)}
        </select>
        <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={2}
          placeholder="Comentario (opcional)"
          className="w-full rounded-xl bg-neutral-800 border border-orange-900/50 px-3 py-2.5 text-sm text-white placeholder-neutral-500 outline-none focus:border-orange-500 resize-none mb-3" />
        {/* Leyenda de la regla de cobro vigente (lógica de estado lista para backend) */}
        <p className="text-amber-300/90 text-[11px] leading-relaxed mb-5 text-center">
          {cobroCompleto
            ? "El servicio se cobra COMPLETO; se acordará un punto de entrega parcial del vehículo."
            : "Se aplicará un cargo por cancelación más el equivalente del recorrido realizado."}
        </p>
        <div className="space-y-3">
          <button disabled={!razon} onClick={() => onConfirmar(razon, texto.trim())}
            className={`${BTN} !h-11 text-sm bg-red-600 text-white disabled:opacity-40`}>Confirmar cancelación</button>
          <button onClick={onCerrar}
            className="w-full h-11 rounded-xl bg-neutral-800 border border-orange-900/50 text-neutral-300 text-sm font-semibold">Regresar</button>
        </div>
      </div>
    </div>
  );
}

/* Acuerdo de punto de entrega PARCIAL (v8): solo tras cancelar con la carga a
   bordo. El conductor confirma la posición ACTUAL como punto de entrega del
   vehículo (lat/lng se guardan en el estado del viaje y se sincronizan con la
   cancelación) */
function EntregaParcial({ posicion, onConfirmar }: { posicion: LatLng | null; onConfirmar: () => void }) {
  const camara: [number, number] = posicion ? [posicion.lat, posicion.lng] : [CAMARA_INICIAL.lat, CAMARA_INICIAL.lng];
  return (
    <div className="flex-1 relative">
      <div className="absolute inset-0">
        <MapView center={camara} zoom={16} follow={posicion} zoomFollow={16}
          truck={posicion} autoFit={false} />
      </div>
      <div className="absolute top-5 left-5 right-5 z-[700] bg-neutral-900/95 border border-orange-900/60 rounded-2xl p-4 shadow-xl">
        <div className="text-white font-bold text-sm mb-1">Entrega parcial del vehículo</div>
        <p className="text-neutral-400 text-xs leading-relaxed">
          El servicio se cobra completo. Acuerda con el cliente este punto como
          entrega parcial del vehículo y confírmalo aquí.
        </p>
      </div>
      <div className="absolute bottom-5 left-5 right-5 z-[700]">
        <button onClick={onConfirmar} className={`${BTN} bg-[#FF6B00] text-neutral-950 shadow-lg shadow-orange-500/25`}>
          <MapPin className="w-5 h-5" /> Confirmar punto de entrega aquí
        </button>
      </div>
    </div>
  );
}

/* ================= 1. SPLASH + HANDSHAKE DE INTEGRACIONES (spec 2.1) =================
   Al abrir: valida SCHEMA_VERSION y consulta towz_central_cfg (motor de mapas,
   login social, VoIP y parámetros operativos publicados por Central) */
function Splash({ onListo }: { onListo: () => void }) {
  useEffect(() => {
    validarSchema(); // SCHEMA_VERSION = "2.0.0"
    leerCentralCfg(); // lectura anticipada de la config maestra de Central
    /* Bootstrap ÚNICO del superusuario de verificación: primero carga el
       fallback runtime (public/towz-bootstrap.json) por si el preview no
       horneó el .env; después persiste (idempotente) */
    if (!hayApi) void cargarBootstrapRuntime().then(() => bootstrapSuperusuario()); // con servidor no hay cuentas ni datos locales
    /* ⚠ SEED DEMO ***TEMPORAL*** — idempotente, no-op con backend o si la
       sección "demo" no está activa en towz-bootstrap.json */
    if (!hayApi) void seedDemoTemporal();
    const t = setTimeout(onListo, 1800);
    return () => clearTimeout(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex-1 flex flex-col items-center justify-center px-5 pb-5 pt-5" style={PORTADA_BG}>
      {/* LOGO FINAL TOWZ DRIVE: pendiente del cliente */}
      {/* Logo GRANDE: fluido 85vw (máx 380px) para que domine la portada */}
      <img src="/towz-logo-lg.png" alt="TOWZ Drive" className="w-[min(85vw,380px)] h-auto object-contain" />
      <div className="mt-6 flex items-center gap-2 text-neutral-300 text-sm font-semibold tracking-widest uppercase">
        <Truck className="w-4 h-4 text-orange-500" /> TOWZ Drive · Conductor
      </div>
    </div>
  );
}

/* ================= 1. LOGIN (correo + contraseña, biometría REAL con WebAuthn) =================
   v23: autenticación REAL contra TowzDataAdapter (auth.login → backend Amazon
   con VITE_TOWZ_API_URL, o credencial local registrada explícitamente). Ya no
   hay cuentas demo ni validación contra datos precargados.
   Detección de dispositivo (spec 2.2): ≥768px → pantalla dividida en dos
   mitades (izquierda: retícula cartográfica + logo + DRIVE · SOCIOS DE
   FLOTILLA; derecha: formulario limpio). <768px → diseño móvil vertical */
const CORREO_OK = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const LS_RECORDAR = "towz_drive_recordar";
type SocialCfg = { google?: boolean; apple?: boolean; facebook?: boolean; orden?: ("google" | "apple" | "facebook")[] };

function Login({ onEntrar }: { onEntrar: (usuario: Usuario, unidades: UnidadFlotilla[], passwordUsada?: string) => void }) {
  const teclado = useTecladoAbierto();
  const [correo, setCorreo] = useState(() => {
    try { return localStorage.getItem(LS_RECORDAR) ?? ""; } catch { return ""; }
  });
  const [password, setPassword] = useState("");
  const [recordar, setRecordar] = useState(true); // [✓] Recordar Usuario preseleccionado (spec 2.2)
  const [verPass, setVerPass] = useState(false);
  const [error, setError] = useState("");
  const [entrando, setEntrando] = useState(false);
  const [biometria, setBiometria] = useState(false);
  /* El botón de biometría SOLO aparece si ya hay una credencial WebAuthn
     registrada en este dispositivo Y el navegador la soporta */
  const [bioRegistrada] = useState(() => {
    try { return !!localStorage.getItem("towz_drive_bio") && !!window.PublicKeyCredential; } catch { return false; }
  });
  /* Login social CONDICIONAL (spec 2.1): solo los botones activos en Central,
     en el orden configurado; requieren backend (OAuth lo sirve la API) */
  const social = useMemo<SocialCfg>(() => leerCentralCfg<SocialCfg>() ?? {}, []);
  const botonesSociales = (social.orden ?? ["google", "apple", "facebook"]).filter(p => social[p] && API_URL);

  /* WebAuthn: registra el autenticador de PLATAFORMA (huella/rostro del dispositivo)
     tras el primer inicio de sesión exitoso con contraseña */
  const registrarBiometria = async (correoCuenta: string) => {
    try {
      if (!window.PublicKeyCredential || !navigator.credentials?.create) return;
      const cred = await navigator.credentials.create({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          rp: { name: "TOWZ Drive" },
          user: {
            id: crypto.getRandomValues(new Uint8Array(16)),
            name: correoCuenta,
            displayName: "Conductor TOWZ",
          },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
          authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required" },
          timeout: 60000,
        },
      }) as PublicKeyCredential | null;
      if (cred) localStorage.setItem("towz_drive_bio", JSON.stringify({ id: cred.id, correo: correoCuenta }));
    } catch { /* WebAuthn no disponible o cancelado: se intentará en el próximo acceso */ }
  };

  const completarAcceso = async (u: Usuario, passwordUsada?: string) => {
    try {
      if (recordar) localStorage.setItem(LS_RECORDAR, u.correo);
      else localStorage.removeItem(LS_RECORDAR);
    } catch { /* sin almacenamiento */ }
    /* Unidades propias del operador — y del socio cuando entra como conductor
       (regla 1:1: solo las que tiene asignadas, nunca las de su flotilla) */
    const unidades = (u.rol === "operador" || u.rol === "socio_flotilla")
      ? await db.unidades.listarPorOperador(u.id).catch(() => [])
      : [];
    onEntrar(u, unidades, passwordUsada);
  };

  const [avisoOlvido, setAvisoOlvido] = useState(false);
  const olvide = async () => {
    if (!CORREO_OK.test(correo.trim())) { setError("Escribe tu correo arriba y vuelve a tocar «¿Olvidaste tu contraseña?»"); return; }
    setEntrando(true); setError(""); setAvisoOlvido(false);
    try { await apiDrive.olvidePassword(correo.trim().toLowerCase()); setAvisoOlvido(true); }
    catch { setError("No se pudo enviar el enlace. Revisa tu conexión e intenta de nuevo."); }
    finally { setEntrando(false); }
  };
  const entrar = async () => {
    if (!CORREO_OK.test(correo.trim())) { setError("Ingresa un correo válido"); return; }
    setEntrando(true); setError("");
    try {
      const u = await auth.login(correo, password);
      void registrarBiometria(u.correo); // sin bloquear el acceso
      await completarAcceso(u, password);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No fue posible iniciar sesión");
    } finally {
      setEntrando(false);
    }
  };
  /* Biometría REAL: navigator.credentials.get. Sin simulación — si el
     dispositivo no soporta WebAuthn, el botón ni siquiera aparece */
  const usarBiometria = async () => {
    setBiometria(true); setError("");
    try {
      const guardada = (() => { try { return JSON.parse(localStorage.getItem("towz_drive_bio") || "null"); } catch { return null; } })();
      if (!guardada?.correo || !window.PublicKeyCredential || !navigator.credentials?.get) throw new Error("sin WebAuthn");
      await navigator.credentials.get({
        publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), userVerification: "required", timeout: 60000 },
      });
      // Identidad verificada por el dispositivo: se recupera el usuario y entra
      const u = await db.usuarios.porCorreo(guardada.correo);
      if (!u) throw new Error("usuario no encontrado");
      await completarAcceso(u);
    } catch {
      setError("No se pudo verificar la biometría — inicia sesión con tu contraseña.");
    } finally {
      setBiometria(false);
    }
  };
  const formulario = (
    <div className="space-y-3 shrink-0 w-full">
      <div className="relative">
        <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-neutral-500 pointer-events-none" />
        <input type="email" value={correo} onChange={e => { setCorreo(e.target.value); setError(""); }}
          placeholder="Correo electrónico" autoComplete="email"
          className="w-full h-14 rounded-xl bg-neutral-800 border border-orange-900/50 pl-12 pr-4 text-white placeholder-neutral-500 outline-none focus:border-orange-500" />
      </div>
      <div className="relative">
        <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-neutral-500 pointer-events-none" />
        <input type={verPass ? "text" : "password"} value={password} onChange={e => { setPassword(e.target.value); setError(""); }}
          placeholder="Contraseña" autoComplete="current-password"
          onKeyDown={e => { if (e.key === "Enter") void entrar(); }}
          className="w-full h-14 rounded-xl bg-neutral-800 border border-orange-900/50 pl-12 pr-12 text-white placeholder-neutral-500 outline-none focus:border-orange-500" />
        {/* Ojo que NUNCA cierra el teclado */}
        <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => setVerPass(v => !v)}
          className="absolute right-4 top-1/2 -translate-y-1/2 text-neutral-500">
          {verPass ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
        </button>
      </div>
      {/* [✓] Recordar Usuario (preseleccionado, spec 2.2) */}
      <label className="flex items-center gap-2 px-1 cursor-pointer select-none">
        <input type="checkbox" checked={recordar} onChange={e => setRecordar(e.target.checked)} className="w-4 h-4 accent-[#FF6B00]" />
        <span className="text-neutral-400 text-xs">Recordar usuario</span>
      </label>
      {error && <div className="text-red-400 text-xs px-1">{error}</div>}
      {avisoOlvido && !error && <div className="text-green-400 text-xs px-1">Si la cuenta existe, te enviamos un enlace para crear una contraseña nueva. Revisa tu correo.</div>}
      {hayApi && (
        <button type="button" onClick={() => void olvide()} disabled={entrando}
          className="px-1 text-xs text-neutral-400 underline underline-offset-2 active:text-orange-400">¿Olvidaste tu contraseña?</button>
      )}
      {/* Indicador de build de verificación: confirma que este bundle trae
          horneado el bootstrap ENV del superusuario (no expone la contraseña) */}
      {haySuperusuarioEnv() && (
        <div className="flex items-center gap-1.5 px-1 text-amber-500/80 text-[10px]">
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" /> Verificación local activa — superusuario por ENV habilitado
        </div>
      )}
      <button onClick={() => void entrar()} disabled={entrando} className={`${BTN} bg-[#FF6B00] text-neutral-950 shadow-lg shadow-orange-500/25 disabled:opacity-60`}>
        {entrando ? <Loader2 className="w-5 h-5 animate-spin" /> : "Iniciar Sesión"}
      </button>
      {/* Login social CONDICIONAL: solo los activos en Central y con backend */}
      {botonesSociales.length > 0 && (
        <div className="space-y-3 pt-1">
          <div className="flex items-center gap-3"><div className="flex-1 h-px bg-neutral-800" /><span className="text-neutral-500 text-[10px]">o continúa con</span><div className="flex-1 h-px bg-neutral-800" /></div>
          {botonesSociales.map(p => (
            <a key={p} href={`${API_URL}/auth/${p}`}
              className="w-full h-12 rounded-xl bg-neutral-800 border border-orange-900/50 text-white text-sm font-semibold flex items-center justify-center gap-2 capitalize">
              Continuar con {p}
            </a>
          ))}
        </div>
      )}
      {/* Biometría REAL (WebAuthn) — visible SOLO con credencial registrada */}
      {bioRegistrada && (
        <button onClick={() => void usarBiometria()} disabled={biometria}
          className="w-full h-11 rounded-xl text-neutral-300 text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition disabled:opacity-70">
          {biometria ? <Loader2 className="w-4 h-4 animate-spin text-orange-500" /> : <Fingerprint className="w-5 h-5 text-orange-500" />}
          {biometria ? "Verificando identidad…" : "Usar biometría"}
        </button>
      )}
      <p className="text-neutral-500 text-[11px] leading-relaxed text-center px-2 pt-1">
        El alta de conductores y socios es en TOWZ Central. El servicio es personal e intransferible.
      </p>
    </div>
  );

  /* ===== DESKTOP (≥768px): pantalla dividida en dos mitades (spec 2.2) ===== */
  const esDesktop = typeof window !== "undefined" && window.innerWidth >= 768;
  if (esDesktop) {
    return (
      <div className="flex-1 flex flex-row overflow-hidden bg-[#0a0a0a]">
        {/* Mitad IZQUIERDA: retícula cartográfica + logo + DRIVE · SOCIOS DE FLOTILLA */}
        <div className="flex-1 relative flex flex-col items-center justify-center overflow-hidden" style={PORTADA_BG}>
          <div className="absolute inset-0 opacity-[0.07]" style={{
            backgroundImage: "linear-gradient(#FF6B00 1px, transparent 1px), linear-gradient(90deg, #FF6B00 1px, transparent 1px)",
            backgroundSize: "48px 48px",
          }} />
          <div className="absolute inset-0 opacity-[0.05]" style={{ backgroundImage: "radial-gradient(circle at 30% 40%, #FF6B00 0%, transparent 45%)" }} />
          <img src="/towz-logo-lg.png" alt="TOWZ Drive" className="relative w-[min(34vw,380px)] h-auto object-contain" />
          <div className="relative mt-6 text-center">
            <div className="text-white font-bold text-2xl tracking-wide">DRIVE</div>
            <div className="text-[#FF6B00] text-sm font-semibold tracking-[0.3em] uppercase mt-1">Socios de Flotilla</div>
          </div>
        </div>
        {/* Mitad DERECHA: formulario limpio */}
        <div className="w-[min(480px,45%)] shrink-0 flex flex-col justify-center px-10 bg-neutral-950 border-l border-neutral-800">
          <div className="mb-8">
            <div className="text-white font-bold text-2xl">Acceso</div>
            <div className="text-neutral-400 text-sm mt-1">TOWZ Drive · servicio personal e intransferible</div>
          </div>
          {formulario}
        </div>
      </div>
    );
  }

  /* ===== MÓVIL: diseño vertical de una columna ===== */
  return (
    <div className="flex-1 flex flex-col px-5 overflow-hidden" style={PORTADA_BG}>
      {/* Logo GRANDE en la mitad SUPERIOR: la zona es flexible (flex-1) y el
          logo se centra en ella; con el teclado abierto se compacta (conserva mt-5) */}
      <div className={`mt-5 flex items-center justify-center transition-all duration-300 ${teclado ? "shrink-0 h-16" : "flex-1 min-h-0"}`}>
        <img src="/towz-logo-lg.png" alt="TOWZ Drive" className={`object-contain transition-all duration-300 ${teclado ? "w-16 h-16" : "w-[min(72vw,320px)] h-auto max-h-full"}`} />
      </div>
      <div className="shrink-0 text-center mb-5">
        <div className="text-white font-bold text-xl">Acceso del Conductor</div>
        <div className="text-neutral-400 text-xs mt-1">TOWZ Drive · servicio personal e intransferible</div>
      </div>
      {formulario}
      <div className={`shrink-0 ${teclado ? "pb-10" : "pb-5"}`} />
    </div>
  );
}

/* ================= 2. MAPA PRINCIPAL (disponibilidad) ================= */
function MapaPrincipal({ posicion, disponible, setDisponible, viajeActivo, unidad }: {
  posicion: LatLng | null; disponible: boolean; setDisponible: (v: boolean) => void | Promise<void>;
  viajeActivo: boolean; unidad?: UnidadFlotilla;
}) {
  const [confirmando, setConfirmando] = useState(false); // confirmación Disponible → No Disponible
  /* Lienzo CUADRADO de diagonal*1.15 (misma regla que la navegación): la
     inclinación nunca descubre huecos sin tiles, incluso al rotar el dispositivo */
  const { ref: contRef, tam } = useOverscanDiagonal();
  const lado = tam > 0 ? `${tam}px` : "170%";
  /* Cámara: posición REAL si hay fix; si no, centro de Monterrey (solo encuadre
     inicial — el marcador de la unidad NO se pinta hasta tener GPS real) */
  const camara: [number, number] = posicion ? [posicion.lat, posicion.lng] : [CAMARA_INICIAL.lat, CAMARA_INICIAL.lng];
  return (
    <div className="flex-1 relative">
      {/* Mapa con leve INCLINACIÓN tipo navegador GPS (perspectiva estable) */}
      <div ref={contRef} className="absolute inset-0 overflow-hidden" style={{ perspective: "900px", transformStyle: "preserve-3d" }}>
        {/* Overscan por DIAGONAL: lienzo cuadrado centrado (diagonal del viewport + 15%) */}
        <div className="absolute" style={{ width: lado, height: lado, left: "50%", top: "50%", transform: "translate(-50%, -50%) translateZ(0.1px) rotateX(12deg)", transformOrigin: "center 55%" }}>
          <MapView center={camara} zoom={posicion ? 15 : 12} follow={posicion} zoomFollow={15}
            truck={posicion} truckRadar={disponible && !!posicion} autoFit={false} />
        </div>
      </div>
      {/* Tarjeta superior: LEYENDA DE ESTATUS (la unidad activa se elige en el PERFIL) */}
      <div className="absolute top-5 left-5 right-5 z-[700] bg-neutral-900/95 border border-orange-900/60 rounded-xl px-4 py-3 shadow-xl flex items-center gap-2">
        <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${disponible ? "bg-green-500 animate-pulse" : "bg-neutral-500"}`} />
        <div className="flex-1 min-w-0">
          {!posicion
            ? <TextoCarrusel texto="Buscando señal GPS…" clase="text-neutral-300 text-xs font-semibold" />
            : !unidad
              ? <TextoCarrusel texto="Sin unidad asignada — tu Socio de Flotilla te asigna una grúa" clase="text-amber-300 text-xs font-semibold" />
              : disponible
                ? <TextoCarrusel texto="Disponible — esperando solicitud de TOWZ Central" clase="text-white text-xs font-semibold" />
                : <TextoCarrusel texto="Cambia a Disponible para iniciar" clase="text-neutral-300 text-xs font-semibold" />}
        </div>
      </div>
      {/* Avisos de documentos (licencia, póliza, tarjeta de circulación) que manda el servidor */}
      {!viajeActivo && unidad && (unidad.documentos?.length ?? 0) > 0 && (
        <div className="absolute top-[88px] left-5 right-5 z-[690] rounded-xl px-4 py-2.5 shadow-xl border bg-amber-950/95 border-amber-700/60">
          <div className="text-amber-200 text-[11px] font-bold mb-0.5">
            {unidad.bloqueada_por_documentos ? "Documentos vencidos: no puedes ponerte disponible" : "Documentos por vencer"}
          </div>
          {(unidad.documentos ?? []).slice(0, 3).map(d => (
            <div key={d.documento} className="text-amber-100/90 text-[11px] leading-snug">{textoDocumento(d)}</div>
          ))}
        </div>
      )}
      {/* Botón flotante de DISPONIBILIDAD tipo taxi — NO visible durante viaje
          activo; exige GPS real y unidad asignada (contrato) */}
      {!viajeActivo && (
        <div className="absolute bottom-5 left-5 right-5 z-[700]">
          <button onClick={() => disponible ? setConfirmando(true) : setDisponible(true)}
            disabled={!disponible && (!posicion || !unidad || !!unidad.bloqueada_por_documentos)}
            className={`${BTN} ${disponible ? "bg-green-600 text-white" : "bg-neutral-700 text-neutral-300"} shadow-xl disabled:opacity-40`}>
            <span className={`w-3 h-3 rounded-full ${disponible ? "bg-white animate-pulse" : "bg-neutral-500"}`} />
            {disponible ? "Estoy Disponible" : unidad?.bloqueada_por_documentos ? "Documentos vencidos" : "No Disponible"}
          </button>
        </div>
      )}
      {/* Confirmación flotante: Disponible → No Disponible (al revés NO pide confirmación) */}
      {confirmando && (
        <div className="absolute inset-0 z-[900] bg-neutral-950/70 backdrop-blur-sm flex items-center justify-center p-8" onClick={() => setConfirmando(false)}>
          <div className="bg-neutral-900 border border-orange-900/60 rounded-3xl p-6 w-full max-w-xs text-center" onClick={e => e.stopPropagation()}>
            <div className="w-12 h-12 rounded-full bg-orange-500/15 flex items-center justify-center mx-auto mb-4">
              <AlertTriangle className="w-6 h-6 text-orange-500" />
            </div>
            <div className="text-white font-bold mb-2">¿Pasar a No Disponible?</div>
            <p className="text-neutral-400 text-xs leading-relaxed mb-5">
              Dejarás de recibir solicitudes de viaje.
            </p>
            <div className="space-y-3">
              <button onClick={() => { setDisponible(false); setConfirmando(false); }}
                className={`${BTN} !h-11 text-sm bg-[#FF6B00] text-neutral-950`}>Confirmar</button>
              <button onClick={() => setConfirmando(false)}
                className="w-full h-11 rounded-xl bg-neutral-800 border border-orange-900/50 text-neutral-300 text-sm font-semibold">Cancelar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ================= 3. SOLICITUD DE VIAJE ================= */
function Solicitud({ viaje, rutaOrigen, rutaServicio, pago, posicion, onAceptar, onRechazar }: {
  viaje: Viaje; rutaOrigen: Ruta | null; rutaServicio: Ruta | null;
  pago: number; posicion: LatLng | null; onAceptar: () => void; onRechazar: () => void;
}) {
  const kmAlOrigen = rutaOrigen?.km ?? (posicion ? haversineKm(posicion, viaje.origen) : 0);
  const kmServicio = rutaServicio?.km ?? haversineKm(viaje.origen, viaje.destino);
  return (
    <div className="flex-1 relative">
      {/* Mini-mapa con la ruta inicio→fin (pines rojo/verde) */}
      <div className="absolute inset-0">
        <MapView center={[viaje.origen.lat, viaje.origen.lng]} zoom={13}
          origen={viaje.origen} destino={viaje.destino} route={rutaServicio?.coords ?? null}
          truck={posicion} padBottomFrac={0.55} fitMaxZoom={14} interactivo={false} />
      </div>
      {/* Tarjeta inferior con los datos del viaje */}
      <div className="absolute bottom-5 left-5 right-5 z-[700] bg-neutral-900/95 border border-orange-900/60 rounded-2xl p-4 shadow-2xl space-y-3 max-h-[62%] overflow-y-auto">
        <div className="flex items-center justify-between">
          <div className="text-orange-500 font-bold text-sm uppercase tracking-wide">Nueva solicitud</div>
          <TextoCarrusel texto={viaje.folio} clase="text-neutral-500 text-[10px]" />
        </div>
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-neutral-300 text-sm">
            <Navigation className="w-4 h-4 text-orange-500 shrink-0" />
            <span>Distancia a la maniobra: <b className="text-white">{kmAlOrigen.toFixed(1)} km</b></span>
          </div>
          <div className="flex items-center gap-2 text-neutral-300 text-sm">
            <MapPin className="w-4 h-4 text-green-500 shrink-0" />
            <span>Recorrido del servicio: <b className="text-white">{kmServicio.toFixed(1)} km</b></span>
          </div>
        </div>
        {/* NOTA: la línea "Vehículo del cliente" se eliminó — se reactivará desde
            Central cuando llegue la integración con flotillas futuras */}
        <div className="border-t border-neutral-800 pt-3 space-y-1">
          <div className="flex items-center gap-2">
            <UserRound className="w-4 h-4 text-orange-500 shrink-0" />
            <div className="flex-1 min-w-0"><TextoCarrusel texto={viaje.cliente.nombre} clase="text-white text-sm font-semibold" /></div>
            {/* v12: en la NUEVA SOLICITUD NO hay botón de contacto — la conexión
                del chat se establece recién al ACEPTAR el recorrido (navOrigen) */}
          </div>
        </div>
        <div className="flex items-baseline justify-between">
          <span className="text-neutral-400 text-sm">Pago estimado</span>
          <span className="text-white font-bold text-2xl">${pago.toLocaleString("es-MX")} <span className="text-neutral-500 text-xs font-normal">estimado</span></span>
        </div>
        {/* Fotografía de CONTEXTO que adjuntó el cliente al solicitar (si hay) */}
        {viaje.fotoContextoUrl && (
          <img src={viaje.fotoContextoUrl} alt="Contexto del vehículo" className="w-full aspect-square object-cover rounded-xl border border-orange-900/40" />
        )}
        {/* SLIDER de aceptar: rojo → verde por progreso del arrastre */}
        <SliderAccion texto="Aceptar" onCompleto={onAceptar} />
        <p className="text-neutral-500 text-[10px] text-center leading-relaxed">
          Si varios conductores aceptan, el viaje se asigna al más cercano.
        </p>
        {/* Rechazar SOLO descarta la solicitud: el conductor SIGUE disponible */}
        <button onClick={onRechazar} className="w-full h-11 rounded-xl bg-neutral-800 border border-orange-900/50 text-neutral-300 text-sm font-semibold active:scale-[0.98] transition">
          Rechazar
        </button>
        {/* v9: en la ventana de NUEVA SOLICITUD NO hay botón de cancelar el
            servicio (aún no se acepta nada) — Rechazar cubre esa salida */}
      </div>
    </div>
  );
}

/* ================= 4/9. NAVEGACIÓN GPS (origen y destino) — HEADING-UP ================= */
/* CALLE ACTUAL (v7): la vialidad sobre la que CIRCULA el vehículo, con nombre
   SIMPLIFICADO (Av., Carr., Blvd.…). Toma el `calle` del paso OSRM en curso;
   si ese tramo no trae nombre, el ÚLTIMO conocido; al inicio de la ruta, el
   nombre del primer paso con nombre. null solo si ningún paso trae nombre */
function calleActualDe(pasos: PasoRuta[], progreso: number): string | null {
  if (!pasos.length) return null;
  const primera = pasos.find(p => p.calle)?.calle ?? null;
  let ultima: string | null = null;
  for (const p of pasos) {
    if (progreso < p.hasta) return p.calle ?? ultima ?? primera;
    if (p.calle) ultima = p.calle;
  }
  return ultima ?? primera;
}

function Navegacion({ titulo, destinoTxt, ruta, posicion, progreso, bearing, kmRestantes, minRestantes, clienteEtiqueta,
  confirmReporte, setConfirmReporte, parada, onIniciarParada, onReanudarParada, velocidadKmh,
  destino, botonLlegada, onLlegada, conCarga = false,
  ajustandoRuta = false, onCancelar,
  zoomInicial = 19, onZoomNav, pasosRuta = [], tickCfgDescenso = 0 }: {
  titulo: string; destinoTxt: string; ruta: Ruta | null; posicion: LatLng | null; progreso: number;
  bearing: number; kmRestantes: number; minRestantes: number;
  clienteEtiqueta: string; // v14: "Cliente · Marca Modelo" (tercera línea del banner)
  ajustandoRuta?: boolean; // v8: re-direccionamiento silencioso en curso ("Ajustando ruta…")
  onCancelar?: () => void; // v8: cancelación del servicio (razón obligatoria)
  confirmReporte: "combustible" | "falla" | null; setConfirmReporte: (v: "combustible" | "falla" | null) => void;
  parada: { tipo: "combustible" | "falla"; inicio: number } | null; // modo parada (v6)
  onIniciarParada: (tipo: "combustible" | "falla") => void; // tras confirmar el reporte
  onReanudarParada: () => void; // slider "Desliza para reanudar el viaje"
  velocidadKmh: number; // velocidad actual (GPS real) — duración del aviso de maniobra
  destino: LatLng & { texto: string }; folio: string; botonLlegada: string; onLlegada: () => void; conCarga?: boolean;
  zoomInicial?: number; // zoom de seguimiento: máximo (19) o la preferencia persistente (towz_drive_zoom_nav)
  onZoomNav: (v: number) => void; // persiste la elección del conductor (píldora −/+)
  pasosRuta?: PasoRuta[]; // pasos de la ruta activa (píldora de calle actual)
  tickCfgDescenso?: number; // v9: cambia cuando el SIM/Central escribe towz_cfg_descenso_m (re-lectura del umbral)
}) {
  // Solo el camino PENDIENTE (nace bajo el icono del camión)
  const rutaRestante = useMemo(() => {
    if (!ruta || ruta.coords.length < 2) return null;
    const idx = (progreso / 100) * (ruta.coords.length - 1);
    const i = Math.min(Math.floor(idx), ruta.coords.length - 1);
    const f = Math.min(idx - i, 1);
    const a = ruta.coords[i], b = ruta.coords[Math.min(i + 1, ruta.coords.length - 1)];
    const ini = { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
    return [...[ini], ...ruta.coords.slice(Math.min(Math.ceil(idx), ruta.coords.length - 1))];
  }, [ruta, progreso]);
  /* Distancia REAL restante sobre la ruta hasta el punto final (m) — v8: con
     carga (navDestino) es la que habilita el botón "Iniciar Descenso" (≤30 m).
     Se usa la distancia SOBRE LA RUTA (metros totales × progreso restante), la
     medida que ya alimenta el banner; es más conservadora que el haversine en
     línea recta al acercarse al destino */
  const metrosRestantes = ruta ? Math.max(0, ruta.metros * (1 - progreso / 100)) : Infinity;
  /* v9: UMBRAL DE DESCENSO CONFIGURABLE (metros). Default 30 m; lo escribe TOWZ
     Central vía sync en localStorage `towz_cfg_descenso_m` (el súper usuario lo
     podrá cambiar; panel SIM: mini-control 10/30/50/100 m para probar) */
  const umbralDescensoM = useMemo(() => leerUmbralDescenso(), [tickCfgDescenso]);
  // navOrigen usa el umbral por defecto (≈92% de la ruta); navDestino (conCarga):
  // el botón de descenso NO EXISTE en pantalla hasta faltar el umbral
  const llegada = conCarga ? metrosRestantes <= umbralDescensoM : progreso >= 92;
  /* Beep al activarse el botón de proximidad ("Iniciar Maniobra") */
  const llegoRef = useRef(false);
  useEffect(() => {
    if (llegada && !llegoRef.current) { llegoRef.current = true; beepLlegada(); }
    if (!llegada) llegoRef.current = false;
  }, [llegada]);
  /* Lienzo CUADRADO de diagonal*1.15: cubre el viewport a CUALQUIER rotación */
  const { ref: contRef, tam } = useOverscanDiagonal();
  const lado = tam > 0 ? `${tam}px` : "170%"; // respaldo mientras se mide

  /* ===== Zoom de seguimiento (v5) =====
     - zoomNav: nivel del follow (2-19, pasos de 0.5 — rango del proveedor de tiles).
       Arranca en el MÁXIMO (19) o en la preferencia persistente del conductor
       (towz_drive_zoom_nav); la píldora −/+ la cambia
       y la PERSISTEN (sobrevive al cierre de la app y al siguiente viaje).
     - v5: el mapa está BLOQUEADO al tacto durante la navegación (seguridad): no hay
       arrastre ni zoom por gesto, así que ya NO EXISTE el modo "explorando" ni el
       botón de recentrar — el vehículo SIEMPRE va en el centro exacto. El zoom de
       la píldora se aplica anclado al vehículo (MapView: setView con su posición)
       y NO pausa el seguimiento. */
  const [zoomNav, setZoomNavEstado] = useState(() => Math.min(19, Math.max(2, zoomInicial)));
  useEffect(() => { setZoomNavEstado(Math.min(19, Math.max(2, zoomInicial))); }, [zoomInicial]);
  const cambiarZoom = (delta: number) => {
    const z = Math.min(19, Math.max(2, Math.round((zoomNav + delta) * 2) / 2));
    setZoomNavEstado(z);
    onZoomNav(z); // persiste la preferencia (towz_drive_zoom_nav)
  };
  /* Píldora de la CALLE ACTUAL (v6): la vialidad sobre la que CIRCULA el
     vehículo (último paso "Continúa por X" alcanzado — no la del paso siguiente);
     null = oculta */
  const calleActual = calleActualDe(pasosRuta, progreso);

  /* ===== PÍLDORA DE AVISO DE MANIOBRA (v6) =====
     Flotante, justo ENCIMA de la píldora de calle. Aparece al aproximarse una
     maniobra (cambio de paso de ruta) y desaparece sola a los 5-10 s según la
     velocidad: ≥40 km/h → 5 s; ≤10 km/h o detenido → 10 s; interpolado entre
     ambos. NUNCA hay dos avisos a la vez: uno nuevo reemplaza al anterior y
     reinicia su temporizador */
  const [aviso, setAviso] = useState<string | null>(null);
  const tAviso = useRef<ReturnType<typeof setTimeout> | null>(null);
  /* v7: el aviso muestra la PRÓXIMA MANIOBRA REAL con su distancia REAL restante.
     Se dispara al faltar ≤150 m para el fin del paso en curso (o al entrar al
     paso si el paso es más corto que 150 m) y se auto-oculta a los 5-10 s según
     velocidad (≥40 km/h → 5 s; ≤10 km/h → 10 s; interpolado). Un aviso nuevo
     reemplaza al anterior. avisoPasoRef evita re-disparar el mismo aviso */
  const avisoPasoRef = useRef(-1);
  useEffect(() => { avisoPasoRef.current = -1; setAviso(null); }, [ruta]); // ruta nueva: reinicia avisos
  useEffect(() => {
    if (!pasosRuta.length || pasosRuta.length < 2) return;
    const idx = pasosRuta.findIndex(p => progreso < p.hasta);
    const i = idx === -1 ? pasosRuta.length - 1 : idx;
    if (i >= pasosRuta.length - 1) return; // último paso: no hay maniobra siguiente
    if (avisoPasoRef.current === i) return; // ya se mostró el aviso de este paso
    const actual = pasosRuta[i], siguiente = pasosRuta[i + 1];
    const metrosRuta = ruta?.metros ?? (ruta ? ruta.km * 1000 : 0);
    const restante = Math.max(0, actual.finMetros - (progreso / 100) * metrosRuta);
    // Disparo: ≤150 m al fin del paso; si el paso es CORTO (<150 m), al cambiar de paso
    if (restante > 150 && actual.distancia >= 150) return;
    avisoPasoRef.current = i;
    const dist = formatDist(restante);
    const txt = /^has llegado/i.test(siguiente.textoBase)
      ? `En ${dist} llegarás a tu destino`
      : `Próximo ${siguiente.textoBase.charAt(0).toLowerCase()}${siguiente.textoBase.slice(1)} · ${dist}`;
    if (tAviso.current) clearTimeout(tAviso.current);
    setAviso(txt);
    const v = Math.max(0, velocidadKmh);
    const seg = v >= 40 ? 5 : v <= 10 ? 10 : 10 - ((v - 10) / 30) * 5; // interpolación lineal 10→5 s
    tAviso.current = setTimeout(() => setAviso(null), seg * 1000);
  }, [progreso, pasosRuta, ruta]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (tAviso.current) clearTimeout(tAviso.current); }, []);

  /* ===== TOMA GLOBAL del camino faltante (v4 — idéntica a la app cliente) =====
     Segundo MapView superpuesto encuadrado a la ruta RESTANTE (fitBounds, fade
     in/out 500ms, interactivo={false}); se muestra 5 segundos y regresa solo al
     seguimiento — el mapa de abajo sigue al vehículo SIN moverse (nada "baila") */
  const [viendoCamino, setViendoCamino] = useState<"no" | "visible" | "saliendo">("no");
  const tCamino1 = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tCamino2 = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (tCamino1.current) clearTimeout(tCamino1.current); if (tCamino2.current) clearTimeout(tCamino2.current); }, []);
  const mostrarCaminoTemporal = () => {
    if (tCamino1.current) clearTimeout(tCamino1.current);
    if (tCamino2.current) clearTimeout(tCamino2.current);
    if (viendoCamino !== "no") { // tocar de nuevo cierra la toma global antes de tiempo
      setViendoCamino("saliendo");
      tCamino2.current = setTimeout(() => setViendoCamino("no"), 500);
      return;
    }
    setViendoCamino("visible");
    tCamino1.current = setTimeout(() => {
      setViendoCamino("saliendo");
      tCamino2.current = setTimeout(() => setViendoCamino("no"), 500);
    }, 5000);
  };

  /* ZERO-MOCK: sin fix GPS real no hay navegación — pantalla de espera honesta */
  if (!posicion) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 bg-neutral-950 px-8 text-center">
        <Loader2 className="w-8 h-8 animate-spin text-orange-500" />
        <div className="text-white font-bold">Esperando señal GPS…</div>
        <p className="text-neutral-400 text-xs leading-relaxed">La navegación inicia con la posición real de tu dispositivo.</p>
      </div>
    );
  }

  return (
    <div className="flex-1 relative">
      {/* Mapa inclinado HEADING-UP: la parte superior apunta a DONDE VA el vehículo
          (rotación in-plane -bearing junto con la inclinación rotateX).
          SOLO el lienzo del mapa rota — la UI (tarjetas/botones) vive FUERA de
          este contenedor y se mantiene nivelada y legible */}
      <div ref={contRef} className="absolute inset-0 overflow-hidden" style={{ perspective: "900px", transformStyle: "preserve-3d" }}>
        {/* Overscan por DIAGONAL: el giro y la inclinación nunca descubren zonas sin tiles */}
        <div className="absolute" style={{
          width: lado, height: lado, left: "50%", top: "50%",
          transform: `translate(-50%, -50%) translateZ(0.1px) rotate(${-bearing}deg) rotateX(12deg)`,
          /* v4: origen en el CENTRO EXACTO del lienzo (= centro exacto de la pantalla):
             en modo follow el icono del conductor queda centrado horizontal Y vertical */
          transformOrigin: "center center", transition: "transform .6s linear", // giro suavizado
        }}>
          {/* Marcador de NAVEGACIÓN: flecha GPS al 200% (flechaDoble) contra-rotada
              (truckRotation=bearing) para apuntar hacia arriba. El mapa sigue al
              vehículo SIEMPRE centrado (follow panTo en cada tick) y está BLOQUEADO
              al tacto (v5, seguridad): solo se manipula con los botones (píldora −/+
              y viaje completo). Tiles SIN nombres de calle (sinEtiquetas) */}
          <MapView center={[posicion.lat, posicion.lng]} zoom={zoomNav}
            follow={posicion} zoomFollow={zoomNav}
            bloqueado sinEtiquetas
            truck={posicion} flechaNav flechaDoble truckRotation={bearing} route={rutaRestante} destino={destino} autoFit={false} />
        </div>
      </div>
      {/* TOMA GLOBAL del camino faltante: mapa alterno encuadrado a lo que falta,
          con fade in/out 500ms (idéntico al de la app cliente). El padding respeta
          el banner superior (instrucción) y la barra inferior de reportes */}
      {viendoCamino !== "no" && rutaRestante && (
        <div className={`absolute inset-0 z-[590] transition-opacity duration-500 ${viendoCamino === "visible" ? "opacity-100" : "opacity-0"}`}>
          {/* La toma global es NORTE-ARRIBA (no rota): se usa el camión, no la flecha */}
          <MapView truck={posicion} route={rutaRestante} destino={destino}
            fitInstantaneo interactivo={false} padTop={120} padBottom={200} fitMaxZoom={17} />
        </div>
      )}
      {/* CONTROLES DE NAVEGACIÓN (v8): ARRIBA-DERECHA, debajo del banner de
          instrucción. La PÍLDORA DE ZOOM creció 50% (botones 44→66 px) y su
          ANCHO (66 px) es el DIÁMETRO del botón redondo de "ver recorrido
          completo", apilado debajo de ella. Vive FUERA del contenedor que rota
          con el heading-up (hermana, no hija): siempre nivelada y fija. El zoom
          se aplica ANCLADO al vehículo (no se sale del centro) y NO pausa el
          seguimiento */}
      <div className="absolute right-5 top-[150px] z-[700] flex flex-col items-center gap-3">
        <div className="flex flex-col items-center rounded-full bg-neutral-900/95 border border-orange-900/60 shadow-xl overflow-hidden">
          <button onClick={() => cambiarZoom(0.5)} title="Acercar"
            className="w-[66px] h-[66px] flex items-center justify-center active:scale-95 transition">
            <Plus className="w-7 h-7 text-orange-500" />
          </button>
          <button onClick={() => cambiarZoom(-0.5)} title="Alejar"
            className="w-[66px] h-[66px] flex items-center justify-center active:scale-95 transition">
            <Minus className="w-7 h-7 text-orange-500" />
          </button>
        </div>
        {/* Botón "VER EL VIAJE COMPLETO / REMANENTE": diámetro = ANCHO de la
            píldora de zoom (66 px). 5s de toma global del camino faltante y
            regresa solo a seguir al vehículo */}
        <button onClick={mostrarCaminoTemporal}
          title={viendoCamino !== "no" ? "Vista global del camino faltante" : "Ver el viaje completo (5s)"}
          className={`w-[66px] h-[66px] rounded-full border flex items-center justify-center shadow-xl active:scale-95 transition ${viendoCamino === "no" ? "bg-neutral-900/95 border-orange-900/60" : "bg-orange-500 border-orange-500"}`}>
          {viendoCamino === "no" ? <Navigation className="w-7 h-7 text-orange-500" /> : <Crosshair className="w-7 h-7 text-neutral-950" />}
        </button>
      </div>
      {/* PÍLDORAS bajo el ícono del vehículo (centro exacto + mitad del ícono al
          200% (88/2=44px) + 8px), FUERA del contenedor rotado. Pila vertical (v9):
          ARRIBA la píldora NEGRA de la CALLE ACTUAL (vialidad sobre la que
          circula) y DEBAJO la píldora ÁMBAR del AVISO DE MANIOBRA (auto-oculta
          5-10 s según velocidad). Si el aviso es largo, la píldora crece a DOS
          RENGLONES (caja más alta, rounded-2xl) con animación suave de
          altura/escala al aparecer, crecer y desaparecer (towz-aviso-maniobra).
          v8: se OCULTAN durante la toma global (ver recorrido limpio) */}
      {(calleActual || aviso) && viendoCamino === "no" && (
        <div className="absolute left-1/2 -translate-x-1/2 z-[700] pointer-events-none flex flex-col items-center gap-2"
          style={{ top: "calc(50% + 52px)" }}>
          {calleActual && (
            <div className="bg-neutral-900/95 border border-orange-900/60 rounded-full px-3 py-1 text-xs text-white shadow-xl whitespace-nowrap">
              {calleActual}
            </div>
          )}
          {aviso && (
            <div className={`towz-aviso-maniobra bg-amber-500/95 text-neutral-950 px-3 py-1 text-xs font-semibold shadow-xl max-w-[85vw] text-center leading-snug ${aviso.length > 38 ? "rounded-2xl whitespace-normal" : "rounded-full whitespace-nowrap overflow-hidden text-ellipsis"}`}>
              {aviso}
            </div>
          )}
        </div>
      )}
      {/* Tarjeta superior (v14): 1) fila con TIEMPO y DISTANCIA restantes
          (mismo tamaño/color verde, equidistantes) — la distancia <1 km se
          muestra en METROS enteros ("850 m", regla v13); 2) DIRECCIÓN del
          destino actual; 3) CLIENTE + marca y modelo del vehículo. La línea de
          maniobra ("Gira a…") SALIÓ del banner — ya la muestra la píldora ámbar */}
      <div className="absolute top-5 left-5 right-5 z-[700] bg-neutral-900/95 border border-orange-900/60 rounded-2xl px-4 py-3 shadow-xl">
        <div className="flex items-center justify-between">
          <div className="text-green-400 font-bold text-2xl tabular-nums leading-none">{minRestantes} min</div>
          <div className="text-green-400 font-bold text-2xl tabular-nums leading-none">
            {kmRestantes < 1 ? `${Math.round(kmRestantes * 1000)} m` : `${kmRestantes.toFixed(1)} km`}
          </div>
        </div>
        <div className="mt-1.5">
          <TextoCarrusel texto={`${titulo}: ${destinoTxt}`} clase="text-neutral-400 text-xs" />
        </div>
        <div className="mt-0.5">
          <TextoCarrusel texto={clienteEtiqueta} clase="text-white text-xs font-semibold" />
        </div>
        {/* v7: SOLO en respaldo (sin red / OSRM caído) — ruta recta aproximada,
            aviso discreto; con ruta real no aparece nada */}
        {ruta?.respaldo && (
          <div className="mt-1.5 text-amber-400/90 text-[10px] font-semibold">
            Ruta aproximada — sin conexión con el servidor de rutas
          </div>
        )}
        {/* v8: re-direccionamiento SILENCIOSO — texto neutro solo mientras
            recalcula (sin alertas rojas ni sonidos); al llegar la ruta nueva,
            el banner muestra la nueva instrucción */}
        {ajustandoRuta && (
          <div className="mt-1.5 text-neutral-400 text-[10px] font-semibold flex items-center gap-1.5">
            <Loader2 className="w-3 h-3 animate-spin" /> Ajustando ruta…
          </div>
        )}
      </div>
      {/* Botón de llegada. Va ENCIMA de la pila de reportes (3 botones a todo
          lo ancho). navOrigen: aparece al acercarse (≈92% de la ruta) con el
          borde brillante. navDestino (v9): "Iniciar Descenso de la Unidad" NO
          EXISTE en pantalla hasta faltar el umbral configurable
          (towz_cfg_descenso_m, default 30 m REALES sobre la ruta); antes de eso
          solo se muestra la leyenda de la distancia que falta */}
      {conCarga ? llegada && (
        /* v14: la leyenda "A … km del punto de entrega" se ELIMINÓ (redundante
           con el banner); el botón sigue apareciendo SOLO al cruzar el umbral
           configurable (towz_cfg_descenso_m) */
        <div className="absolute bottom-[276px] left-5 right-5 z-[710]">
          <button onClick={onLlegada}
            className={`${BTN} bg-[#FF6B00] text-neutral-950 towz-borde-brillante`}>
            <CheckCircle2 className="w-5 h-5" /> {botonLlegada}
          </button>
        </div>
      ) : llegada && (
        <div className="absolute bottom-[276px] left-5 right-5 z-[710]">
          <button onClick={onLlegada} className={`${BTN} bg-[#FF6B00] text-neutral-950 towz-borde-brillante`}>
            <CheckCircle2 className="w-5 h-5" /> {botonLlegada}
          </button>
        </div>
      )}
      {/* Barra inferior: en MODO PARADA (v6) solo queda el botón del estatus en
          ROJO SÓLIDO + el slider para reanudar; fuera de parada, los reportes
          APILADOS verticalmente a todo el ancho (márgenes de 20px) */}
      {parada ? (
        <div className="absolute bottom-5 left-5 right-5 z-[700] space-y-3">
          <div className="w-full h-12 rounded-xl bg-red-600 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-xl">
            {parada.tipo === "combustible" ? <Fuel className="w-4 h-4" /> : <Wrench className="w-4 h-4" />}
            {parada.tipo === "combustible" ? "En recarga de combustible…" : "En parada técnica…"}
          </div>
          {/* Mismo slider rojo→verde de iniciar viaje; también se reanuda SOLO
              si el vehículo supera 5 km/h (auto-reanudar por movimiento) */}
          <SliderAccion texto="Desliza para reanudar el viaje ›" onCompleto={onReanudarParada} />
        </div>
      ) : (
        <div className="absolute bottom-5 left-5 right-5 z-[700] space-y-3">
          <button onClick={() => setConfirmReporte("combustible")}
            className="w-full h-12 rounded-xl bg-neutral-900/95 border border-orange-900/60 text-neutral-200 text-sm font-semibold flex items-center justify-center gap-2 shadow-xl active:scale-[0.98] transition">
            <Fuel className="w-4 h-4 text-orange-500" /> RECARGA COMBUSTIBLE
          </button>
          <button onClick={() => setConfirmReporte("falla")}
            className="w-full h-12 rounded-xl bg-neutral-900/95 border border-orange-900/60 text-neutral-200 text-sm font-semibold flex items-center justify-center gap-2 shadow-xl active:scale-[0.98] transition">
            <Wrench className="w-4 h-4 text-orange-500" /> REPORTAR PARADA TÉCNICA
          </button>
          {/* v9: CANCELAR SERVICIO GRANDE, ROJO y DEBAJO de los de reporte, a
              todo lo ancho y del mismo tamaño (ícono XCircle + texto rojos) */}
          {onCancelar && (
            <button onClick={onCancelar}
              className="w-full h-12 rounded-xl bg-neutral-900/95 border border-red-600/60 text-red-500 text-sm font-semibold flex items-center justify-center gap-2 shadow-xl active:scale-[0.98] transition">
              <XCircle className="w-4 h-4 text-red-500" /> CANCELAR SERVICIO
            </button>
          )}
        </div>
      )}
      {/* Confirmación flotante del reporte */}
      {confirmReporte && (
        <div className="absolute inset-0 z-[900] bg-neutral-950/70 backdrop-blur-sm flex items-center justify-center p-8" onClick={() => setConfirmReporte(null)}>
          <div className="bg-neutral-900 border border-orange-900/60 rounded-3xl p-6 w-full max-w-xs text-center" onClick={e => e.stopPropagation()}>
            <div className="w-12 h-12 rounded-full bg-orange-500/15 flex items-center justify-center mx-auto mb-4">
              {confirmReporte === "combustible" ? <Fuel className="w-6 h-6 text-orange-500" /> : <AlertTriangle className="w-6 h-6 text-orange-500" />}
            </div>
            <div className="text-white font-bold mb-2">
              {confirmReporte === "combustible" ? "Recarga de Combustible" : "Reportar Parada Técnica"}
            </div>
            <p className="text-neutral-400 text-xs leading-relaxed mb-5">
              {confirmReporte === "combustible"
                ? "Se notificará al cliente y a TOWZ Central."
                : "Falla técnica o percance de tránsito que retrasa el traslado. Se notificará al cliente y a TOWZ Central."}
            </p>
            <div className="space-y-3">
              {/* Al confirmar entra el MODO PARADA (v6): botón rojo + slider para
                  reanudar; el reporte se envía a Central */}
              <button onClick={() => { onIniciarParada(confirmReporte); setConfirmReporte(null); }}
                className={`${BTN} !h-11 text-sm bg-[#FF6B00] text-neutral-950`}>Confirmar</button>
              <button onClick={() => setConfirmReporte(null)}
                className="w-full h-11 rounded-xl bg-neutral-800 border border-orange-900/50 text-neutral-300 text-sm font-semibold">Cancelar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ================= Botón de REGRESAR (chevron izquierda, top-left) =================
   Presente en todas las pantallas del flujo (maniobra, fotos, firma, reporte).
   Regresar NUNCA borra los datos capturados (fotos/campos viven en estado global). */
function BotonRegresar({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} title="Regresar"
      className="w-11 h-11 rounded-full bg-neutral-900/95 border border-orange-900/60 flex items-center justify-center shadow-xl active:scale-95 transition shrink-0">
      <ChevronLeft className="w-5 h-5 text-orange-500" />
    </button>
  );
}

/* ================= 5. FORMULARIO DE MANIOBRA ================= */
/* Dropdown con apertura EXCLUSIVA: el formulario lleva un único dropdown abierto
   (ddAbierto) — al abrir uno se cierra cualquier otro */
function Dropdown({ id, ddAbierto, setDdAbierto, valor, opciones, onChange, placeholder, conColor = false }: {
  id: string; ddAbierto: string | null; setDdAbierto: (v: string | null) => void;
  valor: string; opciones: string[] | { nombre: string; hex: string }[]; onChange: (v: string) => void; placeholder: string; conColor?: boolean;
}) {
  const abierto = ddAbierto === id;
  const [filtro, setFiltro] = useState("");
  /* DROP-UP (v4): si el botón está en el 40% INFERIOR del viewport, el menú abre
     hacia ARRIBA (bottom-full mb-2) para que nunca quede cortado contra el fondo.
     Solución general de TODOS los dropdowns del formulario. */
  const btnRef = useRef<HTMLButtonElement>(null);
  const [arriba, setArriba] = useState(false);
  const alternar = () => {
    if (!abierto && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      setArriba(r.top > window.innerHeight * 0.6);
    }
    setDdAbierto(abierto ? null : id);
    setFiltro("");
  };
  /* Dedupe defensivo (v6): aunque la lista venga con nombres repetidos, el menú
     nunca muestra opciones duplicadas */
  const lista = [...new Map((opciones as any[]).map(o => {
    const n = typeof o === "string" ? { nombre: o, hex: "" } : o;
    return [n.nombre, n];
  })).values()]
    .filter(o => o.nombre.toLowerCase().includes(filtro.toLowerCase()));
  return (
    <div className="relative">
      <button ref={btnRef} type="button" onClick={alternar}
        className="w-full h-14 rounded-xl bg-neutral-800 border border-orange-900/50 px-4 flex items-center gap-2 text-left">
        {conColor && valor && (COLORES.find(c => c.nombre === valor)?.hex) && (
          <span className="w-5 h-5 rounded-full border border-neutral-600 shrink-0" style={{ background: COLORES.find(c => c.nombre === valor)!.hex }} />
        )}
        <span className={`flex-1 truncate ${valor ? "text-white" : "text-neutral-500"}`}>{valor || placeholder}</span>
        <ChevronDown className={`w-4 h-4 text-neutral-400 shrink-0 transition-transform ${abierto ? "rotate-180" : ""}`} />
      </button>
      {abierto && (
        <>
        {/* Tocar FUERA del menú lo cierra (también libera los campos que quedan debajo) */}
        <div className="fixed inset-0 z-[740]" onClick={() => setDdAbierto(null)} />
        <div className={`absolute z-[750] w-full bg-neutral-900 border border-orange-900/60 rounded-xl shadow-2xl max-h-64 overflow-y-auto ${arriba ? "bottom-full mb-2" : "mt-2"}`}>
          <div className="sticky top-0 bg-neutral-900 p-2 border-b border-neutral-800">
            <input value={filtro} onChange={e => setFiltro(e.target.value)} placeholder="Buscar…"
              className="w-full h-9 rounded-lg bg-neutral-800 border border-orange-900/40 px-3 text-white text-sm placeholder-neutral-500 outline-none" />
          </div>
          {lista.map(o => (
            <button key={o.nombre} type="button" onClick={() => { onChange(o.nombre); setDdAbierto(null); }}
              className={`w-full px-4 py-2.5 flex items-center gap-2 text-left text-sm ${o.nombre === valor ? "bg-orange-500/10 text-white" : "text-neutral-300"}`}>
              {conColor && o.hex && <span className="w-4 h-4 rounded-full border border-neutral-600 shrink-0" style={{ background: o.hex }} />}
              {o.nombre}
            </button>
          ))}
          {lista.length === 0 && <div className="px-4 py-3 text-neutral-500 text-sm">Sin resultados</div>}
        </div>
        </>
      )}
    </div>
  );
}

/* ===== "Otro" SIEMPRE disponible (v9) =====
   En marca, categoría, modelo, año y color la opción "Otro" aparece SIEMPRE al
   INICIO de la lista; al elegirla se muestra un campo de texto libre (para el
   año, un texto de 4 dígitos) y el valor se guarda como "Otro: {texto}" en el
   borrador/reporte */
const conOtro = (lista: string[]): string[] => ["Otro", ...lista.filter(x => x !== "Otro")];
const esOtro = (v: string) => v === "Otro" || v.startsWith("Otro: ");
const otroIncompleto = (v: string) => v === "Otro" || /^Otro:\s*$/.test(v);
/* Texto libre del "Otro": al elegir "Otro" el campo queda en "Otro" y aquí se
   edita el sufijo; se guarda "Otro: {texto}" */
const CampoOtro = ({ valor, onChange, placeholder, numerico4 = false }: {
  valor: string; onChange: (v: string) => void; placeholder: string; numerico4?: boolean;
}) => (
  <input
    value={valor.startsWith("Otro: ") ? valor.slice(6) : ""}
    onChange={e => {
      let t = e.target.value;
      if (numerico4) t = t.replace(/\D/g, "").slice(0, 4); // año: texto de 4 dígitos
      onChange(`Otro: ${t}`);
    }}
    placeholder={placeholder} inputMode={numerico4 ? "numeric" : undefined} maxLength={numerico4 ? 4 : undefined}
    className="w-full h-14 rounded-xl bg-neutral-800 border border-orange-900/50 px-4 text-white placeholder-neutral-500 outline-none focus:border-orange-500" />
);

/* v15: etiqueta CORTA visible en los ladrillos de razones — el VALOR completo
   de RAZONES (listasCentral.ts) es el que se guarda y aparece en reporte/bitácora */
const RAZON_CORTA: Record<string, string> = {
  "Accidente vial": "Accidente",
  "Cambio de pensión/taller (traslado)": "Traslado a taller",
  "Descompostura mecánica": "Falla mecánica",
  "Desperfecto eléctrico": "Falla eléctrica",
  "Falla de frenos": "Frenos",
  "Infracción vial": "Infracción",
  "Inundación o arrastre de agua": "Inundación",
  "Neumático ponchado o dañado": "Llanta ponchada",
  "Operación antialcohólica": "Antialcohólica",
  "Vehículo involucrado en delito / recuperación": "Delito / recuperación",
  "Vehículo mal estacionado (por autoridad)": "Mal estacionado",
  "Otra": "Otra",
};

function FormManiobra({ operadorNombre, viaje, tipoGrua = "A", datos, onCambiar, onSiguiente, onVolver }: {
  operadorNombre: string; viaje: Viaje; tipoGrua?: TipoGrua; datos: DatosManiobra;
  onCambiar: (d: DatosManiobra) => void; onSiguiente: () => void; onVolver: () => void;
}) {
  const [ddAbierto, setDdAbierto] = useState<string | null>(null); // dropdown abierto único
  useCatalogoVehiculos(); // se repinta si llega el catálogo del servidor con el formulario abierto
  const { marca, tipoVehiculo, modelo, anio, placas, color, colorOtro, nombreCliente, telefonoCliente,
    agente, agenteNombre, agentePlaca, razones, destinoTipo, destinoDetalle, destinoExtra } = datos;
  const set = (cambios: Partial<DatosManiobra>) => onCambiar({ ...datos, ...cambios });

  const necesitaColorOtro = color === "Otro personalizado" || color === "Estampado o rotulado";
  /* CASCADA LIMITANTE según el TIPO DE GRÚA del viaje (v9, src/data/vehiculos.ts):
     - grúas A/B → catálogo CIVIL: marca → categoría → modelo → AÑO
     - grúas C/D → catálogo INDUSTRIAL: marca → categoría/familia → modelo
       (SIN año: el campo año se vuelve texto OPCIONAL; al elegir el modelo se
       muestran rodaje y peso como texto informativo)
     `tipoVehiculo` almacena la CATEGORÍA/familia elegida */
  const industrial = esCatalogoIndustrial(tipoGrua);
  const listaMarcas = industrial ? MARCAS_INDUSTRIAL : MARCAS;
  const listaCategorias = marca && !esOtro(marca) ? (industrial ? categoriasIndustrialDe(marca) : categoriasDe(marca)) : [];
  const listaModelos = marca && tipoVehiculo && !esOtro(marca) && !esOtro(tipoVehiculo)
    ? (industrial ? modelosIndustrialDe(marca, tipoVehiculo) : modelosDe(marca, tipoVehiculo)) : [];
  const listaAnios = !industrial && marca && tipoVehiculo && modelo && !esOtro(marca) && !esOtro(tipoVehiculo) && !esOtro(modelo)
    ? aniosDe(marca, tipoVehiculo, modelo).map(String) : [];
  /* Ficha informativa del modelo industrial (rodaje y peso) */
  const infoInd = industrial && marca && tipoVehiculo && modelo && !esOtro(modelo)
    ? infoIndustrialDe(marca, tipoVehiculo, modelo) : null;
  /* Sub-campo según TIPO DE DESTINO (v6):
     - texto: Pensión, Taller mecánico, Taller privado de empresa, Otro
     - dropdown: Agencia/distribuidor (lista AGENCIAS_NL + nombre de sucursal
       OPCIONAL) · Corralón privado (CORRALONES_PRIVADOS) · Corralón municipal
       (municipio) · Dependencia de gobierno (municipio + dependencia) ·
       Patio de aseguradora (aseguradora)
     - Domicilio particular: SIN sub-campo */
  const destinoConTexto = ["Otro", "Pensión", "Taller mecánico", "Taller privado de empresa"].includes(destinoTipo);
  const destinoSinSubcampo = destinoTipo === "" || destinoTipo === "Domicilio particular";
  const subcampoValido =
    destinoSinSubcampo ? destinoTipo === "Domicilio particular"
    : destinoTipo === "Dependencia de gobierno" ? !!(destinoDetalle && destinoExtra)
    : ["Corralón municipal", "Patio de aseguradora", "Corralón privado", "Agencia/distribuidor"].includes(destinoTipo) ? !!destinoDetalle
    : destinoConTexto ? !!destinoExtra.trim()
    : false;
  /* v9: con "Otro" el campo solo es válido cuando ya tiene el texto libre
     ("Otro: {texto}"); el año es OBLIGATORIO en civil y OPCIONAL en industrial */
  const anioValido = industrial ? true : !!(anio && !otroIncompleto(anio));
  const valido = !!(marca && !otroIncompleto(marca) && tipoVehiculo && !otroIncompleto(tipoVehiculo) &&
    modelo && !otroIncompleto(modelo) && anioValido && color && !otroIncompleto(color) &&
    (!necesitaColorOtro || colorOtro.trim()) && nombreCliente.trim() && telefonoCliente.trim() &&
    (!agente || (agenteNombre.trim() && agentePlaca.trim())) && razones.length > 0 && destinoTipo && subcampoValido);

  /* v15: selección ÚNICA (radio-like) — tocar otro ladrillo REEMPLAZA la razón;
     tocar el mismo la deselecciona. El array se conserva para el reporte/bitácora */
  const toggleRazon = (r: string) => set({ razones: razones.includes(r) ? [] : [r] });

  const inputCls = "w-full h-14 rounded-xl bg-neutral-800 border border-orange-900/50 px-4 text-white placeholder-neutral-500 outline-none focus:border-orange-500";
  const textoDestino: Record<string, string> = {
    "Pensión": "Nombre de la pensión",
    "Taller mecánico": "Nombre del taller",
    "Taller privado de empresa": "Nombre de la empresa",
    "Otro": "Describe el destino",
  };
  return (
    <div className="flex-1 flex flex-col bg-neutral-900 overflow-hidden">
      {/* Header FIJO: regresar, operador, fecha auto, folio de Central */}
      <div className="shrink-0 px-5 pt-5 pb-3 border-b border-neutral-800 bg-neutral-900 z-10">
        <div className="flex items-center gap-3">
          <BotonRegresar onClick={onVolver} />
          <ClipboardList className="w-5 h-5 text-orange-500 shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="text-white font-bold text-sm">Formulario de Maniobra</div>
            <TextoCarrusel texto={`Operador: ${operadorNombre} · ${datos.fecha} · Folio ${viaje.folio}`} clase="text-neutral-400 text-xs" />
          </div>
        </div>
      </div>
      {/* Cuerpo scrollable — pb amplio: los dropdowns siempre tienen espacio para
          abrir (junto con el drop-up cuando el botón está en el 40% inferior) */}
      <div className="flex-1 overflow-y-auto px-5 pt-4 pb-40 space-y-3">
        {/* Vehículo — CASCADA LIMITANTE según el tipo de grúa (v9):
            A/B civil: marca → categoría → modelo → año · C/D industrial:
            marca → familia → modelo (sin año; rodaje/peso informativos).
            TODOS los selectores llevan "Otro" SIEMPRE al inicio (texto libre) */}
        <div className="space-y-2">
          <div className="text-orange-500 text-xs font-bold uppercase tracking-wide">
            {industrial ? "Vehículo / maquinaria del cliente (catálogo industrial)" : "Vehículo del cliente"}
          </div>
          <Dropdown id="marca" ddAbierto={ddAbierto} setDdAbierto={setDdAbierto} valor={marca} opciones={conOtro(listaMarcas)}
            onChange={v => set({ marca: v, tipoVehiculo: "", modelo: "", anio: "" })} placeholder="Marca" />
          {esOtro(marca) && <CampoOtro valor={marca} onChange={v => set({ marca: v })} placeholder="Escribe la marca" />}
          <Dropdown id="categoria" ddAbierto={ddAbierto} setDdAbierto={setDdAbierto} valor={tipoVehiculo} opciones={conOtro(listaCategorias)}
            onChange={v => set({ tipoVehiculo: v, modelo: "", anio: "" })}
            placeholder={marca ? (industrial ? "Categoría / familia" : "Categoría") : "Categoría (elige primero la marca)"} />
          {esOtro(tipoVehiculo) && <CampoOtro valor={tipoVehiculo} onChange={v => set({ tipoVehiculo: v })} placeholder={industrial ? "Escribe la categoría / familia" : "Escribe la categoría"} />}
          <Dropdown id="modelo" ddAbierto={ddAbierto} setDdAbierto={setDdAbierto} valor={modelo} opciones={conOtro(listaModelos)}
            onChange={v => set({ modelo: v, anio: "" })}
            placeholder={marca && tipoVehiculo ? "Modelo" : "Modelo (elige primero marca y categoría)"} />
          {esOtro(modelo) && <CampoOtro valor={modelo} onChange={v => set({ modelo: v })} placeholder="Escribe el modelo" />}
          {/* Industrial: al elegir el modelo se muestran RODAJE y PESO (informativo) */}
          {infoInd && (
            <div className="rounded-xl bg-neutral-800/60 border border-orange-900/40 px-4 py-2.5 text-[11px] text-neutral-300 leading-relaxed">
              Rodaje: <b className="text-white">{infoInd.rodaje}</b> · Peso: <b className="text-white">{infoInd.peso}</b>
            </div>
          )}
          {/* Año: civil = dropdown SOLO con los años del modelo (más nuevo primero);
              industrial = texto OPCIONAL (el catálogo industrial no maneja años) */}
          {industrial ? (
            <input value={anio} onChange={e => set({ anio: e.target.value.replace(/\D/g, "").slice(0, 4) })}
              placeholder="Año (opcional)" inputMode="numeric" maxLength={4} className={inputCls} />
          ) : (
            <>
              <Dropdown id="anio" ddAbierto={ddAbierto} setDdAbierto={setDdAbierto} valor={anio} opciones={conOtro(listaAnios)}
                onChange={v => set({ anio: v })}
                placeholder={modelo ? "Año" : "Año (elige primero el modelo)"} />
              {esOtro(anio) && <CampoOtro valor={anio} onChange={v => set({ anio: v })} placeholder="Escribe el año (4 dígitos)" numerico4 />}
            </>
          )}
          <Dropdown id="color" ddAbierto={ddAbierto} setDdAbierto={setDdAbierto} valor={color}
            opciones={[{ nombre: "Otro", hex: "" }, ...COLORES.filter(c => c.nombre !== "Otro")]} onChange={v => set({ color: v })} placeholder="Color" conColor />
          {esOtro(color) && <CampoOtro valor={color} onChange={v => set({ color: v })} placeholder="Escribe el color" />}
          {necesitaColorOtro && <input value={colorOtro} onChange={e => set({ colorOtro: e.target.value })} placeholder="Describe el color o rotulado" className={inputCls} />}
          {/* Placas del vehículo: formato libre, mayúsculas automáticas, máx. 10 */}
          <input value={placas} onChange={e => set({ placas: e.target.value.toUpperCase().slice(0, 10) })}
            placeholder="Placas del vehículo" autoCapitalize="characters" maxLength={10} className={`${inputCls} uppercase`} />
        </div>
        {/* Cliente (precargado del viaje y editable) */}
        <div className="space-y-2">
          <div className="text-orange-500 text-xs font-bold uppercase tracking-wide">Datos del cliente</div>
          <input value={nombreCliente} onChange={e => set({ nombreCliente: e.target.value })} placeholder="Nombre del cliente" className={inputCls} />
          <input value={telefonoCliente} onChange={e => set({ telefonoCliente: e.target.value })} placeholder="Teléfono" inputMode="tel" className={inputCls} />
        </div>
        {/* Agente de tránsito */}
        <div className="space-y-2">
          <button type="button" onClick={() => set({ agente: !agente })} className="w-full flex items-center justify-between">
            <span className="text-white text-sm font-semibold flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-orange-500" /> ¿Agente de tránsito presente?
            </span>
            <span className={`w-12 h-7 rounded-full transition relative ${agente ? "bg-[#FF6B00]" : "bg-neutral-700"}`}>
              <span className={`absolute top-1 w-5 h-5 rounded-full bg-white transition-all ${agente ? "left-6" : "left-1"}`} />
            </span>
          </button>
          {agente && (
            <>
              <input value={agenteNombre} onChange={e => set({ agenteNombre: e.target.value })} placeholder="Nombre del agente" className={inputCls} />
              <input value={agentePlaca} onChange={e => set({ agentePlaca: e.target.value })} placeholder="Número de placa / identificación" className={inputCls} />
            </>
          )}
        </div>
        {/* Destino: tipo (alfabético) + sub-campo según el tipo */}
        <div className="space-y-2">
          <div className="text-orange-500 text-xs font-bold uppercase tracking-wide">Destino</div>
          <Dropdown id="destino" ddAbierto={ddAbierto} setDdAbierto={setDdAbierto} valor={destinoTipo} opciones={DESTINOS}
            onChange={v => set({ destinoTipo: v, destinoDetalle: "", destinoExtra: "" })} placeholder="Tipo de destino" />
          {/* Agencia/distribuidor (v6): dropdown de AGENCIAS_NL (deduplicada en
              listasCentral.ts) + nombre de la agencia/sucursal OPCIONAL */}
          {destinoTipo === "Agencia/distribuidor" && (
            <>
              <Dropdown id="agencia" ddAbierto={ddAbierto} setDdAbierto={setDdAbierto} valor={destinoDetalle} opciones={AGENCIAS_NL}
                onChange={v => set({ destinoDetalle: v })} placeholder="Agencia / distribuidor (lista de Central)" />
              <input value={destinoExtra} onChange={e => set({ destinoExtra: e.target.value })} placeholder="Nombre de la agencia / sucursal (opcional)" className={inputCls} />
            </>
          )}
          {/* Corralón privado (v6): dropdown de CORRALONES_PRIVADOS (antes texto libre) */}
          {destinoTipo === "Corralón privado" && (
            <Dropdown id="corralon" ddAbierto={ddAbierto} setDdAbierto={setDdAbierto} valor={destinoDetalle} opciones={CORRALONES_PRIVADOS}
              onChange={v => set({ destinoDetalle: v })} placeholder="Corralón privado (lista de Central)" />
          )}
          {/* Corralón municipal: dropdown de municipios del área metropolitana */}
          {destinoTipo === "Corralón municipal" && (
            <Dropdown id="municipio" ddAbierto={ddAbierto} setDdAbierto={setDdAbierto} valor={destinoDetalle} opciones={MUNICIPIOS_NL}
              onChange={v => set({ destinoDetalle: v })} placeholder="Municipio (área metropolitana — lista de Central)" />
          )}
          {/* Dependencia de gobierno: municipio + dependencias de ese municipio */}
          {destinoTipo === "Dependencia de gobierno" && (
            <>
              <Dropdown id="municipio" ddAbierto={ddAbierto} setDdAbierto={setDdAbierto} valor={destinoDetalle} opciones={MUNICIPIOS_NL}
                onChange={v => set({ destinoDetalle: v, destinoExtra: "" })} placeholder="Municipio" />
              {destinoDetalle && (
                <Dropdown id="dependencia" ddAbierto={ddAbierto} setDdAbierto={setDdAbierto} valor={destinoExtra}
                  opciones={DEPENDENCIAS_GOBIERNO[destinoDetalle] ?? []}
                  onChange={v => set({ destinoExtra: v })} placeholder="Dependencia (lista de Central)" />
              )}
            </>
          )}
          {/* Patio de aseguradora: dropdown de aseguradoras populares en NL */}
          {destinoTipo === "Patio de aseguradora" && (
            <Dropdown id="aseguradora" ddAbierto={ddAbierto} setDdAbierto={setDdAbierto} valor={destinoDetalle} opciones={ASEGURADORAS_NL}
              onChange={v => set({ destinoDetalle: v })} placeholder="Aseguradora (ampliable desde Central)" />
          )}
          {/* Sub-campos de texto libre */}
          {destinoConTexto && (
            <input value={destinoExtra} onChange={e => set({ destinoExtra: e.target.value })}
              placeholder={textoDestino[destinoTipo] ?? "Detalle del destino"} className={inputCls} />
          )}
        </div>
        {/* Razones (v15): BOTONES TIPO LADRILLO de selección ÚNICA (radio-like),
            todos del MISMO tamaño ocupando el ancho completo en una cuadrícula
            de 2 columnas (1 en muy angosto). Etiqueta CORTA visible (RAZON_CORTA)
            + valor COMPLETO de RAZONES preservado para el reporte/bitácora.
            Seleccionado destacado en naranja/ámbar */}
        <div className="space-y-2">
          <div className="text-orange-500 text-xs font-bold uppercase tracking-wide">Razones de la maniobra</div>
          <div className="grid grid-cols-1 min-[340px]:grid-cols-2 gap-2">
            {RAZONES.map(r => {
              const activo = razones.includes(r);
              return (
                <button key={r} type="button" onClick={() => toggleRazon(r)}
                  className={`w-full h-14 px-3 rounded-xl border text-sm font-semibold leading-tight text-center transition active:scale-95 flex items-center justify-center ${activo ? "bg-[#FF6B00] text-neutral-950 border-[#FF6B00] shadow-lg shadow-orange-500/25" : "bg-neutral-800 text-neutral-200 border-orange-900/50"}`}>
                  {RAZON_CORTA[r] ?? r}
                </button>
              );
            })}
          </div>
        </div>
      </div>
      {/* Botón grande inferior */}
      <div className="shrink-0 px-5 pb-5 pt-3 bg-neutral-900 space-y-2">
        <button disabled={!valido} onClick={onSiguiente}
          className={`${BTN} bg-[#FF6B00] text-neutral-950 disabled:opacity-40 shadow-lg shadow-orange-500/25`}>
          Siguiente: Fotografías
        </button>
      </div>
    </div>
  );
}

/* ================= 6. CAPTURA DE FOTOGRAFÍAS ================= */
function CapturaFotos({ fotos, setFotos, onSiguiente, onVolver, fotoContextoUrl }: {
  fotos: Foto[]; setFotos: (f: Foto[]) => void; onSiguiente: () => void; onVolver: () => void;
  fotoContextoUrl?: string; // foto 1:1 de contexto que adjuntó el cliente al solicitar
}) {
  /* v7: la cámara NO se pide al montar — se activa con un GESTO del usuario
     ("Activar cámara"). "error" = fallo TOTAL de todos los intentos: solo ahí
     aparecen las fotos de muestra */
  const [camara, setCamara] = useState<"inactiva" | "activando" | "activa" | "error">("inactiva");
  const [camError, setCamError] = useState<{ nombre: string; mensaje: string; accion: string } | null>(null);
  const [intentoCam, setIntentoCam] = useState<string | null>(null); // intento que funcionó
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [viendo, setViendo] = useState<Foto | null>(null); // foto abierta GRANDE desde una píldora
  /* Guía del visor: la PRIMERA toma obligatoria es PLACAS, luego los 4 lados;
     de la 6ª en adelante son "Detalles importantes" (extras opcionales) */
  const anguloActual = fotos.length < ANGULOS.length ? ANGULOS[fotos.length] : "Detalles importantes";
  const listo = fotos.length >= FOTOS_MIN;

  /* Diagnóstico persistente para el panel de SIMULACIÓN (sección "Cámara") */
  const guardarDiagCam = (intento: string | null, error: string | null) => {
    try { localStorage.setItem("towz_drive_cam_diag", JSON.stringify({ intento, error, ts: new Date().toISOString() })); } catch { /* almacenamiento lleno */ }
  };

  /* ACTIVACIÓN POR GESTO (v7): cadena de intentos (a) trasera ideal → (b)
     frontal → (c) cualquiera. Log + estado con el intento que funcionó; si TODO
     falla, diagnóstico visible con el error REAL (name + message) y acción.
     v9: el botón "Permitir de nuevo" REINTENTA esta misma cadena; si el
     navegador ya bloqueó el permiso, la `accion` instruye cómo habilitarlo en
     Ajustes */
  const activarCamara = async () => {
    setCamara("activando"); setCamError(null);
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      // Sospechoso principal del fallo en móvil: la cámara EXIGE HTTPS o localhost
      const mensaje = !window.isSecureContext
        ? "La cámara solo funciona en HTTPS o localhost (la página se abrió en un contexto no seguro, p.ej. http://…)"
        : "Este navegador no expone navigator.mediaDevices — la cámara solo funciona en HTTPS o localhost";
      console.warn("[TOWZ] Cámara:", mensaje);
      setCamError({ nombre: "SecurityError", mensaje, accion: "Abre la app por HTTPS o localhost y vuelve a intentarlo" });
      guardarDiagCam(null, `SecurityError: ${mensaje}`);
      setCamara("error");
      return;
    }
    try {
      const { stream, intento } = await cadenaCamara();
      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      try { localStorage.setItem("towz_drive_cam", "1"); } catch { /* almacenamiento lleno */ }
      console.log(`[TOWZ] Cámara activa — intento: ${intento}`);
      guardarDiagCam(intento, null);
      setIntentoCam(intento);
      setCamara("activa");
      return;
    } catch (e) {
      const diag = diagnosticarCamara(e);
      guardarDiagCam(null, `${diag.nombre}: ${diag.mensaje}`);
      setCamError(diag);
      setCamara("error");
    }
  };
  /* Limpieza del stream al salir de la pantalla de fotos */
  useEffect(() => () => { streamRef.current?.getTracks().forEach(t => t.stop()); streamRef.current = null; }, []);

  /* v21 — FIX visor negro: el <video> SOLO existe cuando camara==="activa", o
     sea que se monta DESPUÉS de setCamara("activa"); si el srcObject se asigna
     dentro de activarCamara el elemento aún no existe y el visor queda negro
     con la cámara encendida. Aquí se conecta el stream YA montado el video */
  useEffect(() => {
    if (camara !== "activa" || !videoRef.current || !streamRef.current) return;
    videoRef.current.srcObject = streamRef.current;
    void videoRef.current.play().catch(() => { /* autoplay+muted ya lo cubre */ });
  }, [camara]);

  /* v9: SIN CÁMARA NO HAY FOTOS — el botón queda deshabilitado hasta que la
     cámara esté activa (ya no existen las fotos de muestra) */
  const tomarFoto = async () => {
    if (fotos.length >= FOTOS_MAX) return;
    if (camara !== "activa" || !videoRef.current) return; // sin cámara: no se pueden tomar fotografías
    // Frame real → canvas con RECORTE CUADRADO 1:1 centrado, máx. 1500×1500, JPEG q0.6
    const dataUrl = capturarFrameCuadrado(videoRef.current);
    setFotos([...fotos, { id: Date.now(), url: dataUrl, angulo: anguloActual }]);
  };
  /* Solo se pueden borrar fotos EXTRA (las 5 obligatorias: placas + 4 lados, no) */
  const borrar = (id: number) => {
    const idx = fotos.findIndex(f => f.id === id);
    if (idx < FOTOS_MIN) return;
    setViendo(null);
    setFotos(fotos.filter(f => f.id !== id));
  };

  return (
    <div className="flex-1 flex flex-col bg-neutral-900 overflow-hidden">
      <div className="shrink-0 px-5 pt-5 pb-3 flex items-center gap-3">
        {/* Regresar NO borra las fotos (persisten en el estado global del viaje) */}
        <BotonRegresar onClick={onVolver} />
        <Camera className="w-5 h-5 text-orange-500 shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="text-white font-bold text-sm">Fotografías de la Maniobra</div>
          <div className="text-neutral-400 text-xs">
            {listo ? `Mínimo listo (placas + 4 lados) — puedes agregar detalles (${fotos.length}/${FOTOS_MAX})` : `Toma ${fotos.length + 1} de ${FOTOS_MIN}: ${anguloActual}`}
            {camara === "activa" && intentoCam && <span className="text-green-500"> · cámara activa ({intentoCam})</span>}
          </div>
        </div>
        {/* Referencia 1:1 que adjuntó el CLIENTE al solicitar — ayuda a ubicar
            el vehículo al llegar (contrato: orden.foto_contexto_cliente_url) */}
        {fotoContextoUrl && (
          <button onClick={() => setViendo({ id: -1, url: fotoContextoUrl, angulo: "Foto del cliente" })}
            className="shrink-0 active:scale-95 transition" title="Foto de contexto del cliente">
            <img src={fotoContextoUrl} alt="Foto del cliente" className="w-11 h-11 rounded-lg object-cover border border-orange-900/60" />
          </button>
        )}
      </div>
      {/* Visor con GUÍA DE TEXTO grande semitransparente (sin silueta). v6: la
          vista previa va ENCUADRADA 1:1 (cuadrada, object-cover) — igual que el
          recorte con el que se guarda la foto */}
      <div className="flex-1 relative mx-5 rounded-2xl overflow-hidden bg-neutral-950 border border-orange-900/50 flex items-center justify-center">
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="relative h-full aspect-square max-w-full overflow-hidden">
            {camara === "activa" ? (
              <video ref={videoRef} autoPlay playsInline muted className="absolute inset-0 w-full h-full object-cover" />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center px-6">
                {camara === "activando" ? (
                  <div className="flex flex-col items-center gap-3">
                    <Loader2 className="w-8 h-8 text-orange-500 animate-spin" />
                    <span className="text-neutral-400 text-xs">Activando la cámara…</span>
                  </div>
                ) : camara === "error" ? (
                  /* DIAGNÓSTICO VISIBLE del fallo TOTAL — motivo exacto (error REAL
                     name + message) + acción. v9: SIN cámara NO se pueden tomar
                     fotografías; "Permitir de nuevo" reintenta la cadena de
                     permisos (si el navegador ya bloqueó el permiso, la acción
                     indica cómo habilitarlo en Ajustes) */
                  <div className="text-center space-y-3 max-w-xs">
                    <Camera className="w-8 h-8 text-red-400 mx-auto" />
                    <div className="text-red-300 text-xs font-bold">{camError?.nombre ?? "Error de cámara"}</div>
                    <p className="text-neutral-400 text-[11px] leading-relaxed">{camError?.mensaje}</p>
                    <p className="text-amber-300 text-[11px] font-semibold leading-relaxed">{camError?.accion}</p>
                    <button onClick={() => void activarCamara()}
                      className="h-10 px-5 rounded-xl bg-[#FF6B00] text-neutral-950 text-xs font-bold active:scale-95 transition">
                      Permitir de nuevo
                    </button>
                    <p className="text-neutral-500 text-[10px] leading-relaxed">
                      Sin cámara habilitada <b className="text-neutral-300">no se pueden tomar fotografías</b>
                    </p>
                  </div>
                ) : (
                  /* v7: el permiso se pide con un GESTO del usuario, no en silencio */
                  <button onClick={() => void activarCamara()}
                    className="flex flex-col items-center gap-3 active:scale-95 transition">
                    <span className="w-20 h-20 rounded-full bg-[#FF6B00] flex items-center justify-center shadow-lg shadow-orange-500/25">
                      <Camera className="w-9 h-9 text-neutral-950" />
                    </span>
                    <span className="text-white font-bold text-sm">Activar cámara</span>
                    <span className="text-neutral-500 text-[10px] max-w-[220px] leading-relaxed">
                      El navegador pedirá tu permiso para usar la cámara
                    </span>
                  </button>
                )}
              </div>
            )}
            {/* GUÍA: UNA sola palabra por toma, opacidad 50% (v21) — overlay
                ligero que NO estorba la imagen de la cámara ni los gestos */}
            <div className="absolute inset-0 flex items-center justify-center px-6 pointer-events-none">
              <span className="text-white/50 text-3xl font-black uppercase tracking-widest text-center leading-snug drop-shadow-md">{anguloActual}</span>
            </div>
          </div>
        </div>
      </div>
      {/* Selector de tomas SOLO TACTIL (píldoras, SIN scroll horizontal — v4):
          cada píldora es una toma de la secuencia; la actual va resaltada, las
          capturadas llevan palomita y se abren GRANDES al tocarlas (las extras se
          pueden borrar desde esa vista), las futuras esperan apagadas */}
      <div className="shrink-0 px-5 pt-3 flex flex-wrap gap-2 justify-center">
        {ANGULOS.map((a, i) => {
          const f = fotos[i]; // la toma i-ésima corresponde al ángulo i-ésimo
          const actual = i === fotos.length;
          return f ? (
            <button key={a} onClick={() => setViendo(f)}
              className="px-3 h-9 rounded-full bg-neutral-800 border border-orange-900/50 text-neutral-200 text-xs font-semibold flex items-center gap-1.5 active:scale-95 transition">
              <CheckCircle2 className="w-3.5 h-3.5 text-green-500" /> {a}
            </button>
          ) : (
            <span key={a}
              className={`px-3 h-9 rounded-full text-xs font-semibold flex items-center border ${actual ? "bg-[#FF6B00] text-neutral-950 border-[#FF6B00]" : "bg-neutral-800/50 text-neutral-500 border-neutral-800"}`}>
              {a}
            </span>
          );
        })}
        {fotos.slice(FOTOS_MIN).map((f, i) => (
          <button key={f.id} onClick={() => setViendo(f)}
            className="px-3 h-9 rounded-full bg-neutral-800 border border-orange-900/50 text-neutral-200 text-xs font-semibold flex items-center gap-1.5 active:scale-95 transition">
            <CheckCircle2 className="w-3.5 h-3.5 text-green-500" /> Detalle {i + 1}
          </button>
        ))}
      </div>
      <div className="shrink-0 px-5 pb-5 pt-3 space-y-3">
        {/* En producción: subida a servidor de TOWZ Central.
            v9: DESHABILITADO sin cámara activa (ya no hay fotos de muestra) */}
        <button onClick={tomarFoto} disabled={fotos.length >= FOTOS_MAX || camara !== "activa"}
          className={`${BTN} bg-neutral-800 border border-orange-900/50 text-white disabled:opacity-40`}>
          <Camera className="w-5 h-5 text-orange-500" /> Tomar foto
        </button>
        <button disabled={!listo} onClick={onSiguiente} className={`${BTN} bg-[#FF6B00] text-neutral-950 disabled:opacity-40 shadow-lg shadow-orange-500/25`}>
          Siguiente: Firma del Cliente
        </button>
      </div>
      {/* Foto GRANDE al tocar su píldora; las EXTRAS (detalles) se pueden borrar aquí */}
      {viendo && (
        <div className="absolute inset-0 z-[950] bg-neutral-950/80 backdrop-blur-sm flex items-center justify-center p-5" onClick={() => setViendo(null)}>
          <div className="relative w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <button onClick={() => setViendo(null)} title="Cerrar"
              className="absolute -top-3 -right-3 z-10 w-9 h-9 rounded-full bg-neutral-900 border border-orange-900/60 flex items-center justify-center shadow-xl active:scale-95 transition">
              <X className="w-4 h-4 text-orange-500" />
            </button>
            <img src={viendo.url} alt={viendo.angulo} className="w-full rounded-2xl border border-orange-900/60 bg-neutral-950" />
            <div className="mt-3 text-center text-neutral-300 text-xs font-semibold">{viendo.angulo}</div>
            {fotos.findIndex(f => f.id === viendo.id) >= FOTOS_MIN && (
              <button onClick={() => borrar(viendo.id)}
                className="mt-3 w-full h-11 rounded-xl bg-neutral-800 border border-red-900/60 text-red-400 text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition">
                <Trash2 className="w-4 h-4" /> Eliminar esta foto
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ================= 7. FIRMA ================= */
function Firma({ nombre, firma, setFirma, onSiguiente, onVolver }: {
  nombre: string; firma: string | null; setFirma: (v: string | null) => void;
  onSiguiente: () => void; onVolver: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dibujando = useRef(false);
  const [trazada, setTrazada] = useState(false); // hay trazo SIN aceptar en el lienzo
  const aceptada = !!firma; // la firma solo existe una vez ACEPTADA

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    cv.width = cv.clientWidth * 2; cv.height = cv.clientHeight * 2; // retina
    const ctx = cv.getContext("2d")!;
    ctx.scale(2, 2);
    ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2.5; ctx.lineCap = "round"; ctx.lineJoin = "round";
    // Regresar conserva la firma YA ACEPTADA (se redibuja en el lienzo)
    if (firma) { const img = new Image(); img.onload = () => ctx.drawImage(img, 0, 0, cv.clientWidth, cv.clientHeight); img.src = firma; }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const punto = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const down = (e: React.PointerEvent) => {
    dibujando.current = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const ctx = canvasRef.current!.getContext("2d")!;
    const p = punto(e);
    ctx.beginPath(); ctx.moveTo(p.x, p.y);
  };
  const move = (e: React.PointerEvent) => {
    if (!dibujando.current) return;
    const ctx = canvasRef.current!.getContext("2d")!;
    const p = punto(e);
    ctx.lineTo(p.x, p.y); ctx.stroke();
    setTrazada(true);
  };
  const up = () => { dibujando.current = false; };
  /* Aceptar Firma: guarda el trazo y HABILITA "Siguiente: Reporte" */
  const aceptar = () => {
    if (!trazada && !firma) return;
    setFirma(canvasRef.current!.toDataURL("image/png"));
    setTrazada(false);
  };
  /* Volver a Insertar Firma: limpia el lienzo y DESHABILITA Siguiente hasta aceptar de nuevo */
  const limpiar = () => {
    const cv = canvasRef.current!;
    cv.getContext("2d")!.clearRect(0, 0, cv.clientWidth, cv.clientHeight);
    setFirma(null); setTrazada(false);
  };
  return (
    <div className="flex-1 flex flex-col bg-neutral-900 overflow-hidden px-5 pt-5 pb-5">
      <div className="shrink-0 flex items-center gap-3 pb-3">
        <BotonRegresar onClick={onVolver} />
        <PenLine className="w-5 h-5 text-orange-500 shrink-0" />
        <div className="text-white font-bold text-sm">Firma de Conformidad</div>
      </div>
      {/* Nombre completo: SOLO LECTURA (ya se capturó/editó en el formulario) */}
      <div className="shrink-0 space-y-1.5 pb-3">
        <div className="text-neutral-400 text-[10px] font-semibold uppercase tracking-wider px-1">Nombre completo</div>
        <div className="w-full h-14 rounded-xl bg-neutral-800/60 border border-neutral-800 px-4 flex items-center text-neutral-300 select-none">
          {nombre}
        </div>
      </div>
      {/* Encabezado de la zona de firma */}
      <div className="shrink-0 text-neutral-400 text-[10px] font-semibold uppercase tracking-wider px-1 pb-1.5">Firma</div>
      {/* Lienzo de firma con el dedo: trazo blanco sobre panel oscuro */}
      <div className="flex-1 rounded-2xl bg-neutral-950 border border-orange-900/50 overflow-hidden relative">
        <canvas ref={canvasRef} className="w-full h-full touch-none cursor-crosshair"
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
        {!trazada && !aceptada && <div className="absolute inset-0 flex items-center justify-center pointer-events-none text-neutral-600 text-sm">Firma aquí con el dedo</div>}
      </div>
      <div className="shrink-0 flex gap-3 pt-3">
        <button onClick={limpiar} className="flex-1 h-12 rounded-xl bg-neutral-800 border border-orange-900/50 text-neutral-200 text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition">
          <RotateCcw className="w-4 h-4 text-orange-500" /> Volver a Insertar Firma
        </button>
        <button disabled={!trazada} onClick={aceptar}
          className="flex-1 h-12 rounded-xl bg-neutral-800 border border-orange-900/50 text-neutral-200 text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition disabled:opacity-40">
          <CheckCircle2 className="w-4 h-4 text-green-500" /> Aceptar Firma
        </button>
      </div>
      <div className="shrink-0 pt-3 space-y-2">
        {/* Siguiente DESHABILITADO hasta ACEPTAR la firma */}
        <button disabled={!aceptada} onClick={onSiguiente}
          className={`${BTN} bg-[#FF6B00] text-neutral-950 disabled:opacity-40 shadow-lg shadow-orange-500/25`}>
          Siguiente: Reporte
        </button>
      </div>
    </div>
  );
}

/* ================= Visor GRANDE en ventana flotante (fotos y firma del reporte) ================= */
function VisorGrande({ titulo, url, onCerrar }: { titulo: string; url: string; onCerrar: () => void }) {
  return (
    <div className="absolute inset-0 z-[950] bg-neutral-950/80 backdrop-blur-sm flex items-center justify-center p-5" onClick={onCerrar}>
      <div className="relative w-full max-w-sm" onClick={e => e.stopPropagation()}>
        <button onClick={onCerrar} title="Cerrar"
          className="absolute -top-3 -right-3 z-10 w-9 h-9 rounded-full bg-neutral-900 border border-orange-900/60 flex items-center justify-center shadow-xl active:scale-95 transition">
          <X className="w-4 h-4 text-orange-500" />
        </button>
        <img src={url} alt={titulo} className="w-full rounded-2xl border border-orange-900/60 bg-neutral-950" />
        <div className="mt-3 text-center text-neutral-300 text-xs font-semibold">{titulo}</div>
      </div>
    </div>
  );
}

/* ================= 8. REPORTE COMPLETO (vista previa) ================= */
function Reporte({ operadorNombre, viaje, maniobra, fotos, firma, nombreFirma, onEditar, onVolver, onIniciar }: {
  operadorNombre: string; viaje: Viaje; maniobra: DatosManiobra | null;
  fotos: Foto[]; firma: string | null; nombreFirma: string;
  onEditar: (destino: Paso) => void; onVolver: () => void; onIniciar: () => void;
}) {
  const [viendo, setViendo] = useState<{ titulo: string; url: string } | null>(null);
  const Fila = ({ etiqueta, valor }: { etiqueta: string; valor: string }) => (
    <div className="flex gap-2 text-sm">
      <span className="text-neutral-500 shrink-0 w-32">{etiqueta}</span>
      <span className="text-white flex-1">{valor}</span>
    </div>
  );
  /* Encabezado de sección con botón EDITAR (salta directo a esa pantalla y regresa sin perder nada) */
  const Seccion = ({ titulo, editar, children }: { titulo: string; editar?: Paso; children: React.ReactNode }) => (
    <div className="bg-neutral-800/60 border border-orange-900/40 rounded-xl p-4 space-y-2">
      <div className="flex items-center justify-between">
        <div className="text-orange-500 text-xs font-bold uppercase">{titulo}</div>
        {editar && (
          <button onClick={() => onEditar(editar)} className="text-orange-400 text-xs font-semibold flex items-center gap-1 active:scale-95 transition">
            <PenLine className="w-3.5 h-3.5" /> Editar
          </button>
        )}
      </div>
      {children}
    </div>
  );
  const colorHex = COLORES.find(c => c.nombre === maniobra?.color)?.hex;
  const destinoTxt = maniobra ? [maniobra.destinoTipo, maniobra.destinoDetalle, maniobra.destinoExtra].filter(Boolean).join(" · ") : "";
  return (
    <div className="flex-1 flex flex-col bg-neutral-900 overflow-hidden">
      <div className="shrink-0 px-5 pt-5 pb-3 flex items-center gap-3">
        <BotonRegresar onClick={onVolver} />
        <ClipboardList className="w-5 h-5 text-orange-500 shrink-0" />
        <div className="text-white font-bold text-sm">Reporte Completo</div>
      </div>
      <div className="flex-1 overflow-y-auto px-5 pb-3 space-y-4">
        <Seccion titulo="General">
          <Fila etiqueta="Operador" valor={operadorNombre} />
          <Fila etiqueta="Fecha" valor={maniobra?.fecha ?? ""} />
          <Fila etiqueta="Folio" valor={viaje.folio} />
          <Fila etiqueta="Cliente" valor={maniobra?.nombreCliente ?? viaje.cliente.nombre} />
          {/* Teléfono: solo si se capturó en sitio (privacidad del contrato) */}
          {maniobra?.telefonoCliente && <Fila etiqueta="Teléfono" valor={maniobra.telefonoCliente} />}
        </Seccion>
        <Seccion titulo="Vehículo" editar="maniobra">
          <Fila etiqueta="Marca" valor={maniobra?.marca ?? ""} />
          {/* v5: la categoría estilo aseguradora + (entre paréntesis) el tipo
              detallado del catálogo SI es único para ese modelo (referencia
              para Central/aseguradoras) */}
          <Fila etiqueta="Categoría" valor={(() => {
            const cat = maniobra?.tipoVehiculo ?? "";
            if (!cat || !maniobra) return cat;
            const det = tipoDetalladoDe(maniobra.marca, cat, maniobra.modelo);
            return det ? `${cat} (${det})` : cat;
          })()} />
          <Fila etiqueta="Modelo" valor={maniobra?.modelo ?? ""} />
          <Fila etiqueta="Año" valor={maniobra?.anio ?? ""} />
          <Fila etiqueta="Placas" valor={maniobra?.placas ?? ""} />
          <div className="flex gap-2 text-sm items-center">
            <span className="text-neutral-500 shrink-0 w-32">Color</span>
            {colorHex && <span className="w-4 h-4 rounded-full border border-neutral-600" style={{ background: colorHex }} />}
            <span className="text-white flex-1">{maniobra?.color}{maniobra?.colorOtro ? ` — ${maniobra.colorOtro}` : ""}</span>
          </div>
          {maniobra?.agente && (
            <>
              <div className="flex gap-2 text-sm items-center pt-1">
                <ShieldCheck className="w-4 h-4 text-orange-500 shrink-0" />
                <span className="text-white flex-1">Agente de tránsito presente</span>
              </div>
              <Fila etiqueta="Nombre agente" valor={maniobra.agenteNombre} />
              <Fila etiqueta="Placa / ID" valor={maniobra.agentePlaca} />
            </>
          )}
        </Seccion>
        <Seccion titulo="Razones" editar="maniobra">
          <div className="flex flex-wrap gap-2">
            {maniobra?.razones.map(r => <span key={r} className="px-2 py-1 rounded-full bg-neutral-700 text-neutral-200 text-[10px]">{r}</span>)}
          </div>
        </Seccion>
        <Seccion titulo="Destino" editar="maniobra">
          <Fila etiqueta="Tipo" valor={destinoTxt} />
        </Seccion>
        <Seccion titulo={`Fotografías (${fotos.length})`} editar="fotos">
          <div className="grid grid-cols-4 gap-2">
            {/* Al tocar una miniatura se abre GRANDE en ventana flotante */}
            {fotos.map(f => (
              <button key={f.id} onClick={() => setViendo({ titulo: f.angulo, url: f.url })} className="active:scale-95 transition">
                <img src={f.url} alt={f.angulo} className="w-full aspect-square object-cover rounded-lg border border-orange-900/40" />
              </button>
            ))}
          </div>
        </Seccion>
        <Seccion titulo="Firma" editar="firma">
          <Fila etiqueta="Firmó" valor={nombreFirma} />
          {firma && (
            <button onClick={() => setViendo({ titulo: `Firmó ${nombreFirma}`, url: firma })} className="active:scale-95 transition">
              <img src={firma} alt="Firma del cliente" className="h-16 bg-neutral-950 rounded-lg border border-orange-900/40 px-4" />
            </button>
          )}
        </Seccion>
      </div>
      <div className="shrink-0 px-5 pb-5 pt-3 space-y-2">
        {/* SLIDER para iniciar el viaje (rojo → verde, mismo componente que aceptar) */}
        <SliderAccion texto="Desliza para Iniciar el Viaje ›" onCompleto={onIniciar} />
      </div>
      {viendo && <VisorGrande titulo={viendo.titulo} url={viendo.url} onCerrar={() => setViendo(null)} />}
    </div>
  );
}

/* ================= 10. DESCENSO =================
   v12: "Descenso Concluido" ya NO es un botón de un toque — es el MISMO slider
   de acción (imán 88%, pausa 1.8 s) pero con el tema NARANJA (#FF6B00 → verde),
   para evitar reportar el descenso antes de tiempo por un toque accidental.
   El botón de CHAT (66 px, mismo diámetro que el de "ver recorrido") va
   inmediatamente SOBRE el slider, a la derecha */
function Descenso({ inicio, tipoDestino, onConcluido, onAbrirChat, chatNoLeidos = 0 }: {
  inicio: number; tipoDestino: string; onConcluido: () => void;
  onAbrirChat: () => void; chatNoLeidos?: number;
}) {
  const [seg, setSeg] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSeg(Math.floor((Date.now() - inicio) / 1000)), 500);
    return () => clearInterval(t);
  }, [inicio]);
  const mm = String(Math.floor(seg / 60)).padStart(2, "0"), ss = String(seg % 60).padStart(2, "0");
  return (
    <div className="flex-1 flex flex-col bg-neutral-900 px-5 pt-5 pb-5 overflow-hidden">
      <div className="flex-1 flex flex-col items-center justify-center text-center">
        <div className="w-20 h-20 rounded-full bg-orange-500/15 flex items-center justify-center mb-6 relative">
          <Clock className="w-9 h-9 text-orange-500" />
          <div className="absolute inset-0 rounded-full bg-orange-500/10 animate-ping" />
        </div>
        <div className="text-white font-bold text-2xl mb-2">Descenso de la Unidad</div>
        {/* Cronómetro del descenso */}
        <div className="text-orange-500 font-bold text-5xl tabular-nums my-4">{mm}:{ss}</div>
        <p className="text-neutral-400 text-sm leading-relaxed max-w-xs">
          El cliente fue notificado. Tipo de destino: <b className="text-white">{tipoDestino}</b>.
        </p>
      </div>
      {/* Slider NARANJA → verde: exige arrastre (imán 88%), NO un solo toque */}
      <div className="shrink-0">
        <SliderAccion texto="Descenso Concluido" tema="naranja" onCompleto={onConcluido} />
      </div>
      {/* v12: botón de CHAT inmediatamente SOBRE el slider (pb-5 = 20 px + pista
          84 px → tope del slider a 104 px; +8 px de separación), a la derecha */}
      <BotonChat onClick={onAbrirChat} noLeidos={chatNoLeidos}
        clase="absolute right-5 bottom-[112px] z-[850] w-[66px] h-[66px]" claseIcono="w-7 h-7" />
      {/* v9: en la ventana de DESCENSO no hay botón de cancelar */}
    </div>
  );
}

/* ================= 11. CONCLUIR VIAJE (reporte completo + slider) ================= */
function Concluir({ viaje, pago, maniobra, fotos, firma, nombreFirma, onConcluir }: {
  viaje: Viaje; pago: number; maniobra: DatosManiobra | null;
  fotos: Foto[]; firma: string | null; nombreFirma: string; onConcluir: () => void;
  /* v15: SIN chat en concluir — la última aparición del botón es descenso */
}) {
  const [viendo, setViendo] = useState<{ titulo: string; url: string } | null>(null);
  const destinoTxt = maniobra ? [maniobra.destinoTipo, maniobra.destinoDetalle, maniobra.destinoExtra].filter(Boolean).join(" · ") : "";
  return (
    <div className="flex-1 flex flex-col bg-neutral-900 px-5 pt-5 pb-5 overflow-hidden">
      <div className="flex-1 overflow-y-auto space-y-3">
        <div className="flex items-center gap-3 pb-2">
          <CheckCircle2 className="w-5 h-5 text-orange-500 shrink-0" />
          <div className="text-white font-bold text-sm">Concluir Viaje</div>
        </div>
        {/* REPORTE COMPLETO — lo que se manda a Central y después al cliente */}
        <div className="bg-neutral-800/60 border border-orange-900/40 rounded-xl p-4 space-y-2 text-sm">
          <div className="flex justify-between"><span className="text-neutral-500">Folio</span><span className="text-white">{viaje.folio}</span></div>
          <div className="space-y-1">
            <div className="flex gap-2">
              <MapPin className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <div className="text-neutral-500 text-[10px] uppercase">Origen</div>
                <TextoCarrusel texto={viaje.origen.texto} clase="text-white text-xs" />
              </div>
            </div>
            <div className="flex gap-2">
              <MapPin className="w-4 h-4 text-green-500 shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <div className="text-neutral-500 text-[10px] uppercase">Destino</div>
                <TextoCarrusel texto={viaje.destino.texto} clase="text-white text-xs" />
                {destinoTxt && <TextoCarrusel texto={destinoTxt} clase="text-neutral-400 text-[10px]" />}
              </div>
            </div>
          </div>
          <div className="flex justify-between border-t border-neutral-800 pt-2">
            <span className="text-neutral-500">Pago estimado</span>
            <span className="text-white font-bold">${pago.toLocaleString("es-MX")}</span>
          </div>
        </div>
        {/* v9: RESUMEN COMPLETO igual que la ventana de reporte (datos del
            vehículo, razones, fotos, firma) pero SOLO LECTURA — sin botones de
            editar */}
        {maniobra && (
          <div className="bg-neutral-800/60 border border-orange-900/40 rounded-xl p-4 space-y-1.5 text-sm">
            <div className="text-orange-500 text-xs font-bold uppercase">Vehículo</div>
            <div className="flex justify-between"><span className="text-neutral-500">Marca</span><span className="text-white">{maniobra.marca}</span></div>
            <div className="flex justify-between"><span className="text-neutral-500">Categoría</span><span className="text-white">{maniobra.tipoVehiculo}</span></div>
            <div className="flex justify-between"><span className="text-neutral-500">Modelo</span><span className="text-white">{maniobra.modelo}</span></div>
            {maniobra.anio && <div className="flex justify-between"><span className="text-neutral-500">Año</span><span className="text-white">{maniobra.anio}</span></div>}
            <div className="flex justify-between"><span className="text-neutral-500">Placas</span><span className="text-white">{maniobra.placas}</span></div>
            <div className="flex justify-between"><span className="text-neutral-500">Color</span><span className="text-white">{maniobra.color}{maniobra.colorOtro ? ` — ${maniobra.colorOtro}` : ""}</span></div>
            <div className="flex justify-between gap-2"><span className="text-neutral-500 shrink-0">Razones</span><span className="text-white text-right">{maniobra.razones.join(", ")}</span></div>
          </div>
        )}
        {/* Fotografías en cuadrícula */}
        <div className="bg-neutral-800/60 border border-orange-900/40 rounded-xl p-4 space-y-2">
          <div className="text-orange-500 text-xs font-bold uppercase">Fotografías ({fotos.length})</div>
          <div className="grid grid-cols-4 gap-2">
            {fotos.map(f => (
              <button key={f.id} onClick={() => setViendo({ titulo: f.angulo, url: f.url })} className="active:scale-95 transition">
                <img src={f.url} alt={f.angulo} className="w-full aspect-square object-cover rounded-lg border border-orange-900/40" />
              </button>
            ))}
          </div>
        </div>
        {/* Firma */}
        <div className="bg-neutral-800/60 border border-orange-900/40 rounded-xl p-4 space-y-2">
          <div className="text-orange-500 text-xs font-bold uppercase">Firma</div>
          <div className="text-neutral-400 text-xs">Firmó <b className="text-white">{nombreFirma}</b></div>
          {firma && (
            <button onClick={() => setViendo({ titulo: `Firmó ${nombreFirma}`, url: firma })} className="active:scale-95 transition">
              <img src={firma} alt="Firma del cliente" className="h-16 bg-neutral-950 rounded-lg border border-orange-900/40 px-4" />
            </button>
          )}
        </div>
        <p className="text-neutral-500 text-xs leading-relaxed px-1">
          Al concluir, el cliente recibe el reporte con el costo final y podrá calificarte.
        </p>
      </div>
      {/* SLIDER para concluir (rojo → verde) */}
      <div className="shrink-0 pt-3">
        <SliderAccion texto="Concluir Viaje" onCompleto={onConcluir} />
      </div>
      {/* v15: el botón de CHAT se ELIMINA de CONCLUIR — su última aparición en
          el ciclo es DESCENSO (la conexión se archiva al concluir de todos modos) */}
      {viendo && <VisorGrande titulo={viendo.titulo} url={viendo.url} onCerrar={() => setViendo(null)} />}
    </div>
  );
}

/* ================= 12. PERFIL DEL OPERADOR (panel desde el mapa) =================
   ZERO-MOCK: datos del Usuario autenticado (contrato v2.0) y unidades reales
   asignadas (db.unidades.listarPorOperador). El historial son las órdenes
   completadas/liquidadas del operador — sin estrellas inventadas (el contrato
   no tiene campo de calificación para el operador) */
function PerfilConductor({ usuario, unidades, unidadIdx, setUnidadIdx, onCerrar, onCerrarSesion, onVolverAPortal }: {
  usuario: Usuario; unidades: UnidadFlotilla[]; unidadIdx: number; setUnidadIdx: (i: number) => void;
  onCerrar: () => void; onCerrarSesion: () => void;
  /* Socio de flotilla trabajando como conductor: misma ruta de regreso al
     portal (MODO A) desde este menú — siempre disponible aquí */
  onVolverAPortal?: () => void;
}) {
  const nombreCompleto = [usuario.nombre_pila, usuario.apellidos].filter(Boolean).join(" ");
  const iniciales = nombreCompleto.split(" ").map(p => p[0]).slice(0, 2).join("").toUpperCase();
  const [historial, setHistorial] = useState<Orden[]>([]);
  useEffect(() => {
    let vivo = true;
    void db.ordenes.listarPorOperador(usuario.id).then(ords => {
      if (!vivo) return;
      setHistorial(ords.filter(o => o.estatus === "completada" || o.estatus === "liquidada")
        .sort((a, b) => (b.ts_fin ?? b.ts_solicitud).localeCompare(a.ts_fin ?? a.ts_solicitud)).slice(0, 20));
    });
    return () => { vivo = false; };
  }, [usuario.id]);
  return (
    <div className="absolute inset-0 z-[950] bg-neutral-950/70 backdrop-blur-sm flex items-center justify-center p-5" onClick={onCerrar}>
      <div className="bg-neutral-900 border border-orange-900/60 rounded-3xl w-full max-w-sm max-h-full overflow-y-auto p-5 space-y-4" onClick={e => e.stopPropagation()}>
        {/* Foto OBLIGATORIA del operador (avatar_url); iniciales solo si aún no se captura */}
        <div className="flex flex-col items-center text-center">
          <div className="w-20 h-20 rounded-full bg-[#FF6B00] flex items-center justify-center text-neutral-950 font-bold text-2xl mb-3 overflow-hidden">
            {usuario.avatar_url
              ? <img src={usuario.avatar_url} alt={nombreCompleto} className="w-full h-full object-cover" />
              : iniciales}
          </div>
          <div className="text-white font-bold text-lg">{nombreCompleto}</div>
          <div className="flex items-center gap-1 text-neutral-300 text-sm mt-1">
            <Star className="w-4 h-4 text-orange-500 fill-orange-500" /> {historial.length.toLocaleString("es-MX")} servicios concluidos
          </div>
          <div className="text-neutral-500 text-[11px] mt-0.5">{usuario.correo}</div>
        </div>
        {/* UNIDAD ACTIVA: el operador elige aquí entre sus unidades reales asignadas
            (solo sin viaje activo — este panel no abre durante viaje) */}
        <div className="space-y-3">
          <div className="text-orange-500 text-xs font-bold uppercase tracking-wide">Unidad activa</div>
          {unidades.length === 0 && (
            <p className="text-neutral-500 text-xs leading-relaxed">
              Sin unidades asignadas. Tu Socio de Flotilla te asigna unidades desde TOWZ Central.
            </p>
          )}
          {unidades.map((u, i) => (
            <button key={u.id} onClick={() => setUnidadIdx(i)}
              className={`w-full bg-neutral-800/60 border rounded-xl p-3 flex items-center gap-3 text-left active:scale-[0.98] transition ${i === unidadIdx ? "border-[#FF6B00] bg-orange-500/10" : "border-orange-900/40"}`}>
              <Truck className={`w-5 h-5 shrink-0 ${i === unidadIdx ? "text-orange-500" : "text-neutral-500"}`} />
              <div className="flex-1 min-w-0">
                <TextoCarrusel texto={`${u.tipo_unidad_clave} · ${u.placas} · ${u.marca_modelo_anio}`}
                  clase={i === unidadIdx ? "text-white text-xs font-semibold" : "text-neutral-400 text-xs"} />
              </div>
              {i === unidadIdx && <CheckCircle2 className="w-4 h-4 text-orange-500 shrink-0" />}
            </button>
          ))}
        </div>
        {/* Historial de servicios REALES: órdenes completadas/liquidadas del operador */}
        <div className="space-y-3">
          <div className="text-orange-500 text-xs font-bold uppercase tracking-wide">Historial de viajes</div>
          {historial.length === 0 && (
            <p className="text-neutral-500 text-xs leading-relaxed">
              Aún no tienes servicios concluidos. Aparecerán aquí al completar tu primer viaje.
            </p>
          )}
          {historial.map(h => (
            <div key={h.id} className="bg-neutral-800/60 border border-orange-900/40 rounded-xl p-3 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-white text-xs font-semibold">{h.folio_global ?? h.id.slice(0, 8).toUpperCase()}</span>
                <span className="text-neutral-500 text-[10px]">
                  {(h.ts_fin ?? h.ts_solicitud).slice(0, 10).split("-").reverse().join("/")}
                </span>
              </div>
              <div className="flex items-center justify-between text-neutral-400 text-[10px]">
                <TextoCarrusel texto={`${h.origen_direccion} → ${h.destino_direccion}`} clase="text-neutral-400 text-[10px]" />
              </div>
            </div>
          ))}
        </div>
        <p className="text-neutral-500 text-[10px] text-center leading-relaxed">
          Tus datos solo los modifica TOWZ Central.
        </p>
        {/* Socio de flotilla en modo conductor: regreso al portal (MODO A) desde
            el mismo menú de perfil — al volver queda fuera de línea */}
        {onVolverAPortal && usuario.rol === "socio_flotilla" && (
          <button onClick={onVolverAPortal} className="w-full h-12 rounded-xl bg-neutral-800 border border-orange-900/60 text-orange-400 text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition">
            <Truck className="w-4 h-4" /> Volver al Portal de Socio
          </button>
        )}
        {/* Cerrar Sesión: SOLO visible sin viaje activo (este panel no abre durante viaje) */}
        <button onClick={onCerrarSesion} className="w-full h-12 rounded-xl bg-neutral-800 border border-red-900/60 text-red-400 text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition">
          <LogOut className="w-4 h-4" /> Cerrar Sesión
        </button>
        {hayApi && <EliminarCuenta onEliminada={onCerrarSesion} />}
        <button onClick={onCerrar} className={`${BTN} !h-11 text-sm bg-[#FF6B00] text-neutral-950`}>Cerrar</button>
      </div>
    </div>
  );
}
