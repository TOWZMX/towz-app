import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { api, ApiError, tokens, EVENTO_SESION_EXPIRADA, hayApi } from "../services/api";
import type { OrdenApi, TarjetaGuardada, ViajeHistorialApi } from "../services/api";
import { MapPin, Navigation, Clock, Share2, Star, ChevronLeft, ChevronRight, Truck, CheckCircle2, Crosshair, Search, FileText, Radar, Loader2, Car, Tractor, TrainFront, BadgeCheck, CreditCard, Banknote, Pencil, History, AlertTriangle, X, ClipboardList, Camera, PenLine, UserRound, Mail, Lock, Eye, EyeOff, Building2, Landmark, ShieldCheck, LogOut, Route as IconoRuta } from "lucide-react";
import EliminarCuenta from "../components/EliminarCuenta";
import MapView from "../components/MapView";
import type { LatLng } from "../components/MapView";
import { validarRFC } from "../lib/rfc";
import FacturaViaje from "../components/FacturaViaje";
import { RAZONES_CANCELACION } from "../data/listasCentral";
import ChatFlotante, { BotonChat } from "../components/ChatFlotante";
import { leerConfigCentral, proveedorSocialActivo, metodoPagoActivo } from "../utils/central";
import { useChat } from "../utils/chatComun";
import { escucharEventos } from "../utils/syncLog";
import { iniciarNotificaciones, notificar } from "../utils/notificaciones";
import { sincronizarPagos, tokenizarTarjeta } from "../services/pagos";

/* ================= MARCA ================= */
const BRAND = { name: "TOWZ" };
const MTY: [number, number] = [25.67, -100.31];

/* ===== Llaves de API — lado del BACKEND (placeholders para producción, nunca en el cliente) =====
   OAuth:    GOOGLE_CLIENT_ID · APPLE_SERVICE_ID · FACEBOOK_APP_ID
   Pagos:    CONEKTA_PRIVATE_KEY (tokenización, pre-autorización, cargos)
             PAYPAL_CLIENT_ID / PAYPAL_SECRET (vinculación OAuth, órdenes y captura)
   Mapas:    GOOGLE_MAPS_PLATFORM_KEY (reemplaza OSM/Leaflet en producción)           */

/* ================= TARIFAS (Fase 0) ================= */
const RATES: Record<string, { nombre: string; flag: number; km: number; Icono: any }> = {
  A: { nombre: "Ligeros con Rampa", flag: 450, km: 38, Icono: Car },
  B: { nombre: "Ligeros con Grapa", flag: 650, km: 45, Icono: Car },
  C: { nombre: "3.5 a 10T", flag: 1500, km: 50, Icono: Tractor },
  D: { nombre: "10 a 70T", flag: 1500, km: 50, Icono: TrainFront },
};
/* Dinero: el backend manda el total con centavos; se muestra sin ceros de más */
const peso = (n: number) => n.toLocaleString("es-MX", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
/* Método de pago que se manda al backend. PayPal no existe en el backend: cae a efectivo. */
function metodoPagoApi(): "efectivo" | "conekta_tarjeta" {
  const guardado = (localStorage.getItem("towz_metodo_pago") || "efectivo") as "tarjeta" | "paypal" | "efectivo";
  return guardado === "tarjeta" && metodoPagoActivo("tarjeta") ? "conekta_tarjeta" : "efectivo";
}
/* Tarjetas guardadas: nunca se muestra el número, solo marca y últimos 4 */
type PagoElegido = { tarjetaId: number } | { token: string; guardar: boolean };
const MARCAS_TARJETA: Record<string, string> = { visa: "Visa", mastercard: "Mastercard", amex: "American Express", american_express: "American Express" };
const nombreTarjeta = (t: TarjetaGuardada) => `${MARCAS_TARJETA[t.marca] ?? "Tarjeta"} •••• ${t.ultimos4}`;
const venceTarjeta = (t: TarjetaGuardada) => (t.exp_mes && t.exp_anio ? `${String(t.exp_mes).padStart(2, "0")}/${String(t.exp_anio).slice(-2)}` : "");
const tarjetaVencida = (t: TarjetaGuardada) => {
  if (!t.exp_mes || !t.exp_anio) return false;
  const hoy = new Date();
  return t.exp_anio < hoy.getFullYear() || (t.exp_anio === hoy.getFullYear() && t.exp_mes < hoy.getMonth() + 1);
};
const mensajeError = (e: unknown) => {
  const c = e instanceof ApiError ? e.codigo : "";
  return ({
    sin_conexion: "Sin conexión con el servidor. Revisa tu internet.",
    api_no_configurada: "La app no está conectada al servidor.",
    credenciales_invalidas: "Correo o contraseña incorrectos.",
    cuenta_inactiva: "Esta cuenta no puede entrar a la app.",
    correo_no_verificado: "Confirma tu correo para entrar.",
    metodo_de_pago_no_permitido: "Ese método de pago no está disponible para tu cuenta.",
    pago_rechazado: "Tu tarjeta fue rechazada. Prueba con otra tarjeta o paga en efectivo.",
    pagos_no_disponibles: "El pago con tarjeta no está disponible por ahora. Paga en efectivo o inténtalo en unos minutos.",
    pagos_no_configurados: "El pago con tarjeta no está disponible por ahora. Paga en efectivo.",
    token_tarjeta_requerido: "Escribe los datos de tu tarjeta para continuar.",
    tarjeta_no_existe: "Esa tarjeta ya no está guardada. Elige otra o agrega una nueva.",
    limite_de_tarjetas: "Ya tienes 5 tarjetas guardadas. Quita una para agregar otra.",
    tarjeta_no_permitida: "Esta cuenta no puede guardar tarjetas.",
  } as Record<string, string>)[c] || "No pudimos completar la operación. Inténtalo de nuevo.";
};
const BTN = "w-full h-14 rounded-xl font-bold text-lg flex items-center justify-center gap-2 active:scale-[0.98] transition";

/* Degradado unificado: del primer cuarto inferior a la mitad de la pantalla, muy suave */
const FADE_STYLE: React.CSSProperties = {
  background: "linear-gradient(to top, #171717 0%, rgba(23,23,23,.85) 30%, rgba(23,23,23,.5) 55%, rgba(23,23,23,.18) 80%, transparent 100%)",
};
// Degradado idéntico para selección y precio: del fondo de la página a ~la mitad, gris de la interfaz
const FadeSuave = () => <div className="absolute inset-x-0 bottom-0 z-[500] h-[50%] pointer-events-none" style={FADE_STYLE} />;

/* ===== Colores del mapa =====
   El esquema del mapa es FIJO: tiles OSM con filtro DUOCROMÁTICO OSCURO (v16,
   clase .towz-mapa-duocromo en index.css — idéntico en Drive y Cliente;
   producción: Google Maps Platform con estilo propio). Ya no hay tintes
   configurables — la paleta se define en el tema del sistema. */

function haversineKm(a: LatLng, b: LatLng) {
  const R = 6371, dLat = ((b.lat - a.lat) * Math.PI) / 180, dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/* ===== Geocodificación (Nominatim) ===== */
const sinAcentos = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
// (rango Unicode 0300-036F: marcas diacríticas — acentos, diéresis, tildes)
/* Buscador LAXO: la gente escribe con faltas de ortografía, sin acentos o con
   direcciones de OTROS estados — nunca debe decir "no existe". Cascada de intentos
   hasta que algo responda (Nominatim perdona faltas menores y devuelve lo más parecido):
   (1) el texto tal cual, en TODO México — sin limitar a Nuevo León;
   (2) el texto SIN acentos/diacríticos (una "u" sin "ú" ya no esconde la dirección);
   (3) respaldo con sesgo a Nuevo León (zona de cobertura de la app) */
async function buscarDireccion(q: string): Promise<(LatLng & { texto: string })[]> {
  const consultar = async (texto: string) => {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=mx&q=${encodeURIComponent(texto)}`;
    const res = await fetchConTimeout(url);
    const data = await res.json();
    return (data ?? []).map((r: any) => ({ texto: r.display_name.split(",").slice(0, 3).join(","), lat: +r.lat, lng: +r.lon }));
  };
  const intentos = [q.trim()];
  const plano = sinAcentos(q);
  if (plano && plano.toLowerCase() !== q.trim().toLowerCase()) intentos.push(plano);
  if (!/nuevo leon/i.test(plano)) intentos.push(`${plano}, Nuevo León`);
  for (const t of intentos) {
    try { const r = await consultar(t); if (r.length) return r; } catch { /* sigue el siguiente intento */ }
  }
  return [];
}
async function reverseGeocode(p: LatLng): Promise<string> {
  try {
    const res = await fetchConTimeout(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${p.lat}&lon=${p.lng}`, 5000);
    const d = await res.json();
    return d.display_name ? d.display_name.split(",").slice(0, 3).join(",") : "Punto en el mapa";
  } catch { return "Punto en el mapa"; }
}

/* ===== CASETAS en la ruta (Fase 0: OSM vía Overpass — producción: Google Routes API tollInfo) =====
   Se consultan las casetas (barrier=toll_booth) del corredor de la ruta vía Overpass
   y se cuentan las que están a ≤250 m de la trayectoria. Monto ESTIMADO por caseta
   (lógica de negocio Fase 0) — en producción el monto es EXACTO (Google tollInfo +
   validación CAPUFE, decisión 75). REGLA DE ORO: si el camino NO pasa por casetas,
   el peaje NO se le menciona al cliente en ninguna pantalla — no le vendemos cobros
   que no existen */
const TARIFA_CASETA_ESTIMADA = 200; // $ estimado por caseta (Fase 0; producción: monto exacto del API)
async function casetasEnRuta(coords: LatLng[]): Promise<{ cantidad: number; total: number }> {
  try {
    if (!coords || coords.length < 2) return { cantidad: 0, total: 0 };
    const lats = coords.map(c => c.lat), lngs = coords.map(c => c.lng);
    const bbox = `${Math.min(...lats)},${Math.min(...lngs)},${Math.max(...lats)},${Math.max(...lngs)}`;
    const q = `[out:json][timeout:5];node["barrier"="toll_booth"](${bbox});out;`;
    const res = await fetchConTimeout(`https://overpass-api.de/api/interpreter?data=${encodeURIComponent(q)}`, 6000);
    const j = await res.json();
    // TODOS los puntos de la trayectoria (OSRM devuelve uno cada ~50 m): muestrear
    // dejaba huecos donde una caseta podía "escaparse" entre punto y punto
    const distMin = (p: LatLng) => Math.min(...coords.map(c => Math.hypot(c.lat - p.lat, c.lng - p.lng) * 111));
    const cantidad = (j.elements ?? []).filter((e: any) => distMin({ lat: e.lat, lng: e.lon }) <= 0.25).length;
    return { cantidad, total: cantidad * TARIFA_CASETA_ESTIMADA };
  } catch { return { cantidad: 0, total: 0 }; } // sin red o sin datos: no se mencionan casetas
}

/* ===== Snap a calle + ruta vial real (OSRM demo — prod: Google Routes) ===== */
async function snapACalle(p: LatLng): Promise<LatLng> {
  try {
    const res = await fetch(`https://router.project-osrm.org/nearest/v1/driving/${p.lng},${p.lat}`);
    const d = await res.json();
    const loc = d.waypoints?.[0]?.location;
    if (loc) return { lat: loc[1], lng: loc[0] };
  } catch { /* fallback */ }
  return p;
}
type Ruta = { coords: LatLng[]; km: number; min: number };


async function fetchConTimeout(url: string, ms = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { signal: ctrl.signal, headers: { "Accept-Language": "es" } }); }
  finally { clearTimeout(t); }
}
/* ===== CACHÉ DEL DISPOSITIVO (modo offline) =====
   Cada ruta calculada se guarda en el dispositivo. Si se pierde la señal, la app
   NO muestra errores: usa la última ruta conocida para ese par origen→destino.
   (Producción: Service Worker + cola de sincronización para TODAS las peticiones;
   el viaje activo y su tracking viven en caché y se reanudan solos) */
const claveRuta = (a: LatLng, b: LatLng) =>
  `towz_ruta:${a.lat.toFixed(4)},${a.lng.toFixed(4)}→${b.lat.toFixed(4)},${b.lng.toFixed(4)}`;
async function fetchRuta(a: LatLng, b: LatLng): Promise<Ruta> {
  try {
    const res = await fetchConTimeout(`https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?geometries=geojson&overview=full`);
    const d = await res.json();
    const r = d.routes?.[0];
    if (r) {
      const ruta = {
        coords: r.geometry.coordinates.map((c: number[]) => ({ lat: c[1], lng: c[0] })),
        km: Math.max(1, Math.round(r.distance / 1000)),
        min: Math.max(1, Math.round(r.duration / 60)),
      };
      try { localStorage.setItem(claveRuta(a, b), JSON.stringify(ruta)); } catch { /* caché lleno */ }
      return ruta;
    }
  } catch { /* sin señal: se busca en el caché del dispositivo */ }
  try {
    const cache = localStorage.getItem(claveRuta(a, b));
    if (cache) return JSON.parse(cache) as Ruta; // respaldo offline: sin errores en pantalla
  } catch { /* caché inválido */ }
  const km = Math.max(1, Math.round(haversineKm(a, b) * 1.25));
  return { coords: [a, b], km, min: Math.round(km * 2.5) };
}

type Punto = (LatLng & { texto: string }) | null;
type Cuenta = {
  correo: string; telefono: string;
  metodo?: "correo" | "social"; // cómo inició sesión (el correo de redes sociales ya viene verificado por el proveedor)
  nombre?: string;              // contacto responsable (cuentas de empresa/dependencia)
  puesto?: string;              // puesto del contacto responsable (opcional)
  empresa?: string;             // razón social de la empresa o dependencia gubernamental
  tipoCuenta?: "empresa" | "gobierno";
  rfc?: string | null;
};

/* ===== CONFIRMACIÓN DE CORREO ELECTRÓNICO (toda la app) =====
   Las cuentas creadas con correo + contraseña (empresas y dependencias
   gubernamentales) CONFIRMAN su correo con un ENLACE de un solo clic (sin código).
   Las cuentas sociales (Google/Apple/Facebook) ya traen el correo verificado
   por el proveedor, así que no pasan por este paso.
   En producción el código se envía por correo (servidor → servicio de email)
   y NUNCA se muestra en la app */
const CORREO_OK = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
/* ================= CALIBRACIÓN DEL CENTRO DE LA INTERFAZ =================
   3 valores definen el centro exacto de la zona libre del mapa:
   - top:        margen superior en px (buscador / cuadro de estatus)
   - bottomFrac: fracción del alto del mapa ocupada por el panel inferior
   - fine:       ajuste fino en px sobre el punto medio (positivo = más abajo)
   Se editan en vivo abriendo la app con ?ajuste=1 y quedan guardados. */
type Calib = { top: number; bottomFrac: number; fine: number };
const CALIB_DEFAULT: Calib = { top: 68, bottomFrac: 0.39, fine: 4 }; // valores de fábrica DEFINIDOS
const CALIB_VERSION = "2"; // al cambiar los valores de fábrica, se descarta la calibración guardada
/* ===== Detección de dispositivo (PRIMER arranque) =====
   La app reconoce en qué dispositivo corre: plataforma, resolución NATIVA de
   pantalla, densidad de píxeles y viewport real. Con eso ajusta la escala de
   TODOS los elementos de la interfaz (fuente raíz → rem) para que todo quepa
   sin scroll. El perfil queda guardado y se reutiliza en cada arranque. */
function detectarDispositivo() {
  let primerArranque = new Date().toISOString();
  try {
    const prev = localStorage.getItem("towz_dispositivo");
    if (prev) primerArranque = JSON.parse(prev).primerArranque ?? primerArranque;
  } catch { /* valor previo corrupto: se reinicia la fecha, nada más */ }
  const d = {
    plataforma: navigator.platform || "desconocida",
    agente: navigator.userAgent,
    resolucionNativa: { ancho: window.screen.width, alto: window.screen.height },
    densidadPixeles: window.devicePixelRatio || 1,
    viewport: { ancho: window.innerWidth, alto: window.innerHeight },
    primerArranque,
  };
  try { localStorage.setItem("towz_dispositivo", JSON.stringify(d)); } catch { /* sin almacenamiento */ }
  // Nunca agranda: solo reduce en pantallas chicas para que TODO quepa a la vista
  const escala = Math.min(1, d.viewport.ancho / 400, d.viewport.alto / 840);
  document.documentElement.style.fontSize = `${Math.max(13.5, 16 * escala)}px`;
}

function cargarCalib(): Calib {
  // Si la versión de fábrica cambió, se descarta lo guardado y se usan los nuevos valores
  if (localStorage.getItem("towz_calib_v") !== CALIB_VERSION) {
    localStorage.removeItem("towz_calib");
    localStorage.setItem("towz_calib_v", CALIB_VERSION);
    return CALIB_DEFAULT;
  }
  try {
    const c = JSON.parse(localStorage.getItem("towz_calib") || "");
    if (c && typeof c.top === "number") return { ...CALIB_DEFAULT, ...c };
  } catch { /* sin calibración previa */ }
  return CALIB_DEFAULT;
}
type Step = "splash" | "login" | "loginEmail" | "registroEmail" | "confirmarEmail" | "permiso" | "registro" | "mapa" | "quote" | "busqueda" | "tracking" | "done";
type FaseViaje = "pickup" | "captura" | "viaje" | "finalizando";

/* Área REALMENTE visible (visualViewport): cuando el TECLADO del celular abre en
   pantallas con cajas de texto (login con correo, crear cuenta, etc.), el marco de
   la app se ENCOGE al área visible y se PEGA al tope del viewport visual, en vez de
   que el navegador desplace la página. Así NO EXISTE scroll manual más allá del borde
   superior ni inferior — la interfaz se reacomoda sola con la caja de texto a la vista */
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

/* Teclado abierto = hay una caja de texto enfocada (focusin/focusout, con pequeño
   margen para el salto entre campos). Con el teclado abierto las pantallas de acceso
   COMPACTAN su logo para que campos y botones quepan en el área visible */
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

export default function Home() {
  // Vista compartida no interactiva: misma interfaz del viaje en curso,
  // sin botón de compartir ni costo — solo llamada al conductor
  const compartido = useMemo(() => new URLSearchParams(window.location.search).has("compartido"), []);
  // Sesión persistente (REGLA DE LA APP CLIENTE, v16): la sesión queda iniciada
  // SIEMPRE — la app abre en el splash y pasa directo al mapa (o al viaje activo
  // guardado). Solo se cierra con un cierre de sesión EXPLÍCITO del usuario
  // (perfil o confirmación de cierre). Esta regla es exclusiva de la app Cliente;
  // Drive y Central sí piden acceso en cada arranque.
  const [, setSesion] = useState(false);
  const [step, setStep] = useState<Step>(() => (tokens.hay ? "splash" : "login"));
  const [perfilAbierto, setPerfilAbierto] = useState(false);
  const [avisoLogin, setAvisoLogin] = useState("");
  // RFC: se restaura de la cuenta guardada en el dispositivo (si ya lo tiene) —
  // opcional, requerido para facturar; no editable una vez registrado
  const [rfc, setRfc] = useState<string | null>(() => {
    try { const d = JSON.parse(localStorage.getItem("towz_cuenta_datos") || "null"); return d?.rfc || null; } catch { return null; }
  });
  // Correo que está esperando su código de confirmación (flujo de correo + contraseña)
  const [correoPendiente, setCorreoPendiente] = useState("");
  // Datos de la cuenta: vacíos hasta que el usuario se registra (correo y teléfono
  // se capturan en el registro de primera vez; persisten para identificar la sesión
  // del usuario). SIN datos de ejemplo — toda la info de prueba fue retirada
  const [cuenta, setCuenta] = useState<Cuenta>(() => {
    try {
      const d = JSON.parse(localStorage.getItem("towz_cuenta_datos") || "null");
      if (d && d.correo) return d;
    } catch { /* sin datos guardados */ }
    return { correo: "", telefono: "" };
  });

  // Foto de perfil: proviene de la red social, pero el usuario puede reemplazarla
  // cargando una imagen desde su dispositivo (solo en modo edición del perfil)
  const [fotoPerfil, setFotoPerfil] = useState<string>("");
  // Si la imagen de perfil no carga (sin internet, URL caída), el botón de perfil
  // muestra el icono base en lugar de quedar como un círculo vacío
  const [fotoError, setFotoError] = useState(false);
  const [tipo, setTipo] = useState<string>("A");
  const [origen, setOrigen] = useState<Punto>(null);
  const [destino, setDestino] = useState<Punto>(null);
  const [ruta, setRuta] = useState<Ruta | null>(null);
  const [rutaChofer, setRutaChofer] = useState<Ruta | null>(null);
  const [fase, setFase] = useState<FaseViaje>("pickup");
  /* ===== CHAT cliente ↔ conductor (v11): ventana flotante, vive SOLO mientras
     el viaje está en curso (step "tracking"); al cancelar o terminar se archiva.
     El historial persiste por PAR (towz_chat_{parId}) y se reactiva si el mismo
     par inicia otro servicio. MOCK: viaja por el bus local (syncLog.ts) ===== */
  const parIdChat = cuenta?.correo ? `${cuenta.correo}__conductor` : "anonimo__conductor";
  const [ordenActivaId, setOrdenActivaId] = useState<string | null>(null);
  const chat = useChat("cliente", parIdChat, "TWZ-2026-00417" /* El folio real lo asigna Central */, step === "tracking", ordenActivaId);
  /* v13: notificaciones del dispositivo — registra el SW mínimo y pide el
     permiso UNA vez en el primer gesto del usuario (no intrusivo; si se niega,
     todo sigue funcionando sin notificaciones) */
  useEffect(() => iniciarNotificaciones(), []);
  /* v13: si el CONDUCTOR cancela el servicio (bus compartido; PROVISORIO de
     Fase 0 — en producción lo transporta el backend de Central), notificación del
     sistema cuando la app está en segundo plano */
  useEffect(() => escucharEventos("cancelacion", "cliente", ev => {
    const razon = typeof ev.datos?.razon === "string" ? ev.datos.razon : "";
    void notificar("Viaje cancelado", `El conductor canceló el servicio${razon ? ` · ${razon}` : ""}`);
  }), []);
  const [rating, setRating] = useState(0);
  // Cancelación de viaje
  const [cancelando, setCancelando] = useState(false);
  const cancelacionCobroCompleto = step === "tracking" && fase !== "pickup";
  const confirmarCancelacion = async (razon: string, texto: string) => {
    // El servidor aplica la regla de cobro según la fase del viaje
    if (ordenActivaId) {
      try { await api.cancelar(ordenActivaId, `${razon}${texto ? " · " + texto : ""}`); }
      catch { /* si ya estaba cancelada o terminada, se limpia la pantalla igual */ }
    }
    setCancelando(false);
    localStorage.removeItem("towz_viaje_activo");
    setDestino(null); setRuta(null); setRutaChofer(null);
    setFase("pickup"); setOrdenActivaId(null);
    irConCrossfade("mapa");
  };
  const cerrarViaje = useCallback(() => {
    localStorage.removeItem("towz_viaje_activo");
    setStep("mapa"); setRating(0); setDestino(null); setRuta(null); setOrdenActivaId(null); setOrdenServidor(null);
  }, []);
  // Posición del camión: se deriva en Tracking desde la orden activa + unidad
  // reportada por TOWZ Drive vía adapter (BroadcastChannel + IndexedDB)
  // Encuadre actual del mapa de selección: la cotización lo HEREDA para que el
  // mapa no brinque ni se anime en la transición (solo cambia ruta continua → punteada)
  const vistaMapaRef = useRef<{ center: [number, number]; zoom: number } | null>(null);




  /* ===== Casetas de la ruta elegida: se calculan al tener la trayectoria.
     Si no hay casetas en el camino, el peaje NO se menciona al cliente ===== */
  const [casetas, setCasetas] = useState(0);
  useEffect(() => {
    if (!ruta?.coords) { setCasetas(0); return; }
    let vivo = true;
    casetasEnRuta(ruta.coords).then(c => { if (vivo) setCasetas(c.total); });
    return () => { vivo = false; };
  }, [ruta]);

  // La ruta (km y minutos) se calcula en cuanto hay origen y destino. En la entrega del diseñador
  // este paso no existía: el km quedaba en 0 y no había precio.
  useEffect(() => {
    if (!origen || !destino) { setRuta(null); return; }
    let vivo = true;
    fetchRuta(origen, destino).then(r => { if (vivo) setRuta(r); });
    return () => { vivo = false; };
  }, [origen?.lat, origen?.lng, destino?.lat, destino?.lng]);

  const km = ruta?.km ?? 0;
  // El precio lo calcula SIEMPRE el servidor (tarifa, recargos y reglas editables en Central)
  const [quote, setQuote] = useState<{ total: number }>({ total: 0 });
  const [errorCotizar, setErrorCotizar] = useState("");
  useEffect(() => {
    if (!km) { setQuote({ total: 0 }); return; }
    let vivo = true;
    setErrorCotizar("");
    api.cotizar({ tipo_unidad: tipo, distancia_km: km, metodo_pago: metodoPagoApi() })
      .then(r => { if (vivo) setQuote({ total: Number(r.total_final) }); })
      .catch(e => { if (vivo) { setQuote({ total: 0 }); setErrorCotizar(mensajeError(e)); } });
    return () => { vivo = false; };
  }, [tipo, km, step]);

  /* ===== Fases del viaje =====
     La fase se DERIVA del estatus de la orden activa (reportada por TOWZ Drive
     vía adapter). No hay máquina de estados local: el cliente es pasivo y solo
     refleja lo que Central/Drive escriben en la base de datos compartida. */







  /* ================= CALIBRACIÓN DE LA INTERFAZ ================= */
  // Modo de calibración visual: se activa abriendo la app con ?ajuste=1 en la URL
  const ajuste = useMemo(() => new URLSearchParams(window.location.search).has("ajuste"), []);
  // CROSSFADE entre pantallas del despacho (cotización → búsqueda → tracking):
  // la pantalla que SALE se queda montada 700 ms debajo de la que ENTRA (que hace
  // fade-in encima) — sin velo negro: una pantalla se disuelve en la otra
  const [saliente, setSaliente] = useState<Step | null>(null);
  const irConCrossfade = (siguiente: Step) => {
    setSaliente(step);
    setStep(siguiente);
    setTimeout(() => setSaliente(null), 700);
  };

  // Tutorial de primer uso: se muestra SOLO la primera vez que el usuario llega al
  // mapa tras crear su cuenta (una sola vez por dispositivo)
  const [tutorial, setTutorial] = useState(false);
  // Tutorial de PRIMER USO: se muestra AUTOMÁTICAMENTE la primera vez que el usuario
  // llega al mapa después de crear su cuenta (una sola vez por dispositivo)
  useEffect(() => {
    if (step === "mapa" && localStorage.getItem("towz_cuenta") && !localStorage.getItem("towz_tutorial_visto")) {
      setTutorial(true);
      localStorage.setItem("towz_tutorial_visto", "1");
    }
  }, [step]);
  // Primer arranque en este dispositivo: reconocerlo y ajustar la escala de la
  // interfaz. NUNCA debe tumbar el arranque (un valor previo corrupto en
  // localStorage no puede impedir la siembra de cuentas ni el acceso)
  useEffect(() => { try { detectarDispositivo(); } catch { /* la escala queda por defecto */ } }, []);
  // Si el servidor ya no acepta la sesión (refresco vencido o revocado), volver al login
  useEffect(() => {
    const salir = () => { localStorage.removeItem("towz_sesion"); setStep("login"); };
    window.addEventListener(EVENTO_SESION_EXPIRADA, salir);
    return () => window.removeEventListener(EVENTO_SESION_EXPIRADA, salir);
  }, []);
  // Sesión guardada: al abrir la app con tokens del servidor se recupera la cuenta y se sigue;
  // si el servidor ya no los acepta, se borran y se vuelve al login (nunca se queda en el splash)
  useEffect(() => {
    if (step !== "splash") return;
    let vivo = true;
    api.yo().then(u => {
      if (!vivo) return;
      const datos = { correo: u.correo, telefono: u.telefono, metodo: "correo" as const,
        nombre: `${u.nombre_pila} ${u.apellidos}`.trim(), rfc: u.rfc_facturacion || null };
      setCuenta(datos); localStorage.setItem("towz_cuenta_datos", JSON.stringify(datos));
      if (datos.rfc) setRfc(datos.rfc);
      setSesion(true);
      /* Viaje en curso: si el cliente cerró o recargó la app a medias, el servidor sigue con la orden; se reconstruye la
         pantalla (origen, destino, ruta, precio) desde ella y se vuelve a la búsqueda o al seguimiento */
      void (async () => {
        try {
          const act = (await api.ordenesMias()).find(o => ["buscando", "asignada", "en_origen", "maniobra", "en_traslado", "descenso"].includes(o.estatus));
          if (act && act.destino_lat && act.destino_lng) {
            const a = { lat: Number(act.origen_lat), lng: Number(act.origen_lng), texto: act.origen_direccion ?? "" };
            const b = { lat: Number(act.destino_lat), lng: Number(act.destino_lng), texto: act.destino_direccion ?? "" };
            const rt = await fetchRuta(a, b);
            if (!vivo) return;
            setTipo(act.tipo_unidad); setOrigen(a); setDestino(b); setRuta(rt);
            setOrdenActivaId(act.id); setOrdenServidor(act);
            if (act.estatus !== "buscando" && act.unidad_info?.lat != null && act.unidad_info?.lng != null) {
              void fetchRuta({ lat: act.unidad_info.lat, lng: act.unidad_info.lng }, a).then(r => { if (vivo) setRutaChofer(r); });
            }
            setStep(act.estatus === "buscando" ? "busqueda" : "tracking");
            return;
          }
        } catch { /* sin red o sin viaje: se sigue al flujo normal */ }
        if (vivo) setStep("permiso");
      })();
    }).catch(() => { if (!vivo) return; tokens.borrar(); setStep("login"); });
    return () => { vivo = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Enlace de confirmación de correo (?token= en /confirmar)
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const t = window.location.pathname.endsWith("/confirmar") ? q.get("token") : null;
    if (!t) return;
    api.confirmarCorreo(t).then(() => { setAvisoLogin("Correo confirmado. Ya puedes iniciar sesión."); setStep("loginEmail"); })
      .catch(() => { setAvisoLogin("El enlace de confirmación no es válido o venció. Pide uno nuevo."); setStep("loginEmail"); })
      .finally(() => window.history.replaceState({}, "", "/"));
  }, []);

  // Estado de la orden activa: se consulta al servidor cada 3 s mientras hay viaje
  // (las notificaciones push llegan después; el sondeo es el respaldo)
  const [ordenServidor, setOrdenServidor] = useState<OrdenApi | null>(null);
  // Pago con tarjeta: al solicitar el servicio se pide la tarjeta y se obtiene un token de un solo uso
  // (una tarjeta guardada elegida, o una nueva: token de un solo uso, que opcionalmente se guarda)
  const [pidiendoTarjeta, setPidiendoTarjeta] = useState<{ ok: (p: PagoElegido) => void; cancelar: () => void } | null>(null);
  const pedirPagoTarjeta = () => new Promise<PagoElegido | null>(res =>
    setPidiendoTarjeta({ ok: p => { setPidiendoTarjeta(null); res(p); }, cancelar: () => { setPidiendoTarjeta(null); res(null); } }));
  // Con la sesión iniciada, el servidor dice si hoy se puede pagar con tarjeta (enciende "Crédito o Débito")
  useEffect(() => { if (step === "permiso" || step === "mapa") void sincronizarPagos(); }, [step]);
  useEffect(() => {
    if (!ordenActivaId || (step !== "busqueda" && step !== "tracking")) return;
    let vivo = true;
    const consultar = async () => {
      try {
        const o = await api.orden(ordenActivaId);
        if (!vivo) return;
        setOrdenServidor(o);
        if (o.estatus === "completada" || o.estatus === "liquidada") setStep("done");
        if (o.estatus === "cancelada" && step === "tracking") { localStorage.removeItem("towz_viaje_activo"); setOrdenActivaId(null); setStep("mapa"); }
      } catch { /* sin señal: se reintenta en el siguiente ciclo */ }
    };
    consultar();
    const t = setInterval(consultar, 3000);
    return () => { vivo = false; clearInterval(t); };
  }, [ordenActivaId, step]);

  // Marco anclado al área visible REAL: el teclado encoge la interfaz (no la desplaza)
  const areaVisible = useAreaVisible();
  const esMovil = typeof window !== "undefined" && window.innerWidth < 640;

  return (
    <div className="min-h-[100dvh] bg-neutral-950 flex items-start sm:items-center justify-center p-0 sm:p-6 font-sans">
      {/* Marco principal: pantalla completa en celular, tarjeta centrada en tableta/escritorio.
          Sin borde en el marco: nada naranja toca el borde del dispositivo;
          solo las ventanas FLOTANTES (modales centradas) conservan borde.
          En celular la altura sigue al visualViewport: con el teclado abierto el marco
          se encoge y queda pegado al área visible — sin scroll manual fuera de los bordes */}
      <div
        style={esMovil ? { height: areaVisible.alto, transform: areaVisible.tope ? `translateY(${areaVisible.tope}px)` : undefined } : undefined}
        className="w-full max-w-md md:max-w-lg bg-neutral-900 sm:rounded-[2rem] sm:shadow-2xl sm:shadow-orange-500/10 overflow-hidden h-[100dvh] sm:h-[min(860px,calc(100dvh-3rem))] flex flex-col relative">
        {compartido ? <ViajeCompartido /> : (
          <>
            {step === "splash" && <Splash />}
            {step === "login" && <Login onEmail={() => setStep("loginEmail")} />}
            {/* Acceso con correo + contraseña (empresas y dependencias gubernamentales) */}
            {step === "loginEmail" && <LoginCorreo aviso={avisoLogin}
              onVolver={() => { setAvisoLogin(""); setStep("login"); }}
              onCrearCuenta={() => setStep("registroEmail")}
              onNoVerificado={(c) => { setCorreoPendiente(c); setStep("confirmarEmail"); }}
              onEntrar={(datos) => {
                setCuenta(datos); localStorage.setItem("towz_cuenta_datos", JSON.stringify(datos));
                localStorage.setItem("towz_cuenta", "1");
                if (datos.rfc) setRfc(datos.rfc);
                setAvisoLogin("");
                localStorage.setItem("towz_sesion", "1"); localStorage.setItem("towz_login_metodo", "correo"); setSesion(true); setStep("permiso");
              }} />}
            {step === "registroEmail" && <RegistroCorreo
              onVolver={() => setStep("loginEmail")}
              onRegistrado={(correo) => { setCorreoPendiente(correo); setStep("confirmarEmail"); }} />}
            {step === "confirmarEmail" && <ConfirmarCorreo correo={correoPendiente || cuenta.correo}
              onVolver={() => setStep("loginEmail")}
              onConfirmado={() => { setAvisoLogin("Cuando confirmes tu correo desde el enlace, inicia sesión."); setStep("loginEmail"); }} />}
            {step === "permiso" && <PermisoUbicacion onAllow={(p) => {
              setOrigen(p);
              // Primera vez sin cuenta asociada → registro obligatorio antes de seleccionar el viaje
              setStep(localStorage.getItem("towz_cuenta") ? "mapa" : "registro");
            }} />}
            {step === "registro" && <Registro cuenta={cuenta} rfc={rfc}
              onRegistrar={(c, r) => { setCuenta(c); if (r) setRfc(r); localStorage.setItem("towz_cuenta", "1"); localStorage.setItem("towz_cuenta_datos", JSON.stringify(c)); setStep("mapa"); }} />}
            {step === "mapa" && (
              <MapaSeleccion origen={origen} setOrigen={setOrigen} destino={destino} setDestino={setDestino}
                tipo={tipo} setTipo={setTipo} km={km} ruta={ruta} ajuste={ajuste} tutorial={tutorial} vistaRef={vistaMapaRef}
                onCerrarTutorial={() => setTutorial(false)} onQuote={() => setStep("quote")} />
            )}
            {/* Cotización, búsqueda y tracking van ENVUELTAS para el CROSSFADE:
                la pantalla saliente sigue montada (intocable) debajo de la entrante,
                que hace fade-in encima durante 600 ms */}
            {(step === "quote" || saliente === "quote") && (
              <div className={`absolute inset-0 flex flex-col ${saliente === "quote" ? "z-[590] towz-xfade-out pointer-events-none" : ""} ${step === "quote" && saliente ? "z-[610] towz-xfade-in" : step === "quote" ? "z-[600]" : ""}`}>
                <Quote km={km} min={ruta?.min ?? 0} quote={quote} origen={origen} destino={destino} ruta={ruta} vista={vistaMapaRef.current} casetas={casetas}
                  onBack={() => setStep("mapa")} errorCotizar={errorCotizar} onConfirm={async () => {
                    if (!origen || !destino || !ruta || quote.total <= 0) return;
                    try {
                      setErrorCotizar("");
                      let pagoTarjeta: PagoElegido | undefined;
                      if (metodoPagoApi() === "conekta_tarjeta") {
                        const p = await pedirPagoTarjeta();
                        if (!p) return; // el cliente cerró la ventana de la tarjeta
                        pagoTarjeta = p;
                      }
                      // El servidor calcula el precio, valida el método de pago y crea la orden
                      const orden = await api.crearOrden({
                        tipo_unidad: tipo, distancia_km: ruta.km, metodo_pago: metodoPagoApi(), categoria_servicio: "traslado",
                        origen_direccion: origen.texto.slice(0, 300), origen_lat: origen.lat.toFixed(6), origen_lng: origen.lng.toFixed(6),
                        destino_direccion: destino.texto.slice(0, 300), destino_lat: destino.lat.toFixed(6), destino_lng: destino.lng.toFixed(6),
                        destino_tipo: "particular",
                        ...(pagoTarjeta && "tarjetaId" in pagoTarjeta ? { tarjeta_id: pagoTarjeta.tarjetaId } : {}),
                        ...(pagoTarjeta && "token" in pagoTarjeta ? { token_tarjeta: pagoTarjeta.token, ...(pagoTarjeta.guardar ? { guardar_tarjeta: true } : {}) } : {}),
                      });
                      setOrdenActivaId(orden.id); setOrdenServidor(orden);
                      try { localStorage.setItem("towz_viaje_activo", JSON.stringify({ ordenId: orden.id, step: "busqueda", ts: Date.now() })); } catch { /* */ }
                      irConCrossfade("busqueda");
                    } catch (e) { setErrorCotizar(mensajeError(e)); }
                  }} />
              </div>
            )}
            {(step === "busqueda" || saliente === "busqueda") && (
              <div className={`absolute inset-0 flex flex-col ${saliente === "busqueda" ? "z-[590] towz-xfade-out pointer-events-none" : ""} ${step === "busqueda" && saliente ? "z-[610] towz-xfade-in" : step === "busqueda" ? "z-[600]" : ""}`}>
                <Busqueda origen={origen} vista={vistaMapaRef.current} orden={ordenServidor}
                  onCancelar={() => setCancelando(true)} onFound={(rt: Ruta) => {
                  // Crossfade búsqueda → tracking: el seguimiento entra con fade-in
                  // YA ENFOCADO en la unidad (el encuadre se hizo en segundo plano
                  // durante la tarjeta del conductor)
                  setRutaChofer(rt); irConCrossfade("tracking");
                }} />
              </div>
            )}
            {(step === "tracking" || saliente === "tracking") && (
              <div className={`absolute inset-0 flex flex-col ${saliente === "tracking" ? "z-[590] towz-xfade-out pointer-events-none" : ""} ${step === "tracking" && saliente ? "z-[610] towz-xfade-in" : step === "tracking" ? "z-[600]" : ""}`}>
                <Tracking km={km} min={ruta?.min ?? 0} quote={{ total: Number(ordenServidor?.total_final ?? quote.total) }} tipo={tipo}
                  origen={origen} destino={destino} fase={fase} casetas={casetas}
                  onCancelar={() => setCancelando(true)}
                  onAbrirChat={() => chat.setAbierto(true)} chatNoLeidos={chat.noLeidos}
                  rutaActiva={rutaChofer} rutaViaje={ruta} orden={ordenServidor} />
              </div>
            )}
            {pidiendoTarjeta && <ElegirTarjeta onCerrar={pidiendoTarjeta.cancelar} onElegir={pidiendoTarjeta.ok} />}
            {/* v11: ventana flotante del CHAT con el conductor (anclada abajo,
                máx ~65% del marco); el cliente puede adjuntar FOTOS */}
            {chat.abierto && (
              <ChatFlotante titulo="Chat con el conductor" mensajes={chat.mensajes} activo={step === "tracking"}
                onEnviar={chat.enviarTexto} onEnviarFoto={chat.enviarFoto} onCerrar={() => chat.setAbierto(false)} />
            )}
            {step === "done" && <Done quote={{ total: Number(ordenServidor?.total_final ?? quote.total) }} folio={ordenServidor?.folio_global} onCalificar={(n: number) => ordenActivaId ? api.calificar(ordenActivaId, n) : Promise.resolve()} rating={rating} setRating={setRating} onRestart={cerrarViaje}
              mostrarFactura={!!rfc && (localStorage.getItem("towz_metodo_pago") || "tarjeta") !== "tarjeta"} />}
            {/* Perfil de usuario: mismo lugar en TODAS las ventanas (nunca en las pantallas de acceso) */}
            {step !== "login" && step !== "permiso" && step !== "splash" && step !== "loginEmail" && step !== "registroEmail" && step !== "confirmarEmail" && (
              <button onClick={() => setPerfilAbierto(true)} title="Perfil y opciones"
                className="absolute top-5 right-5 z-[800] w-11 h-11 rounded-full bg-neutral-900/95 border border-orange-900/60 flex items-center justify-center shadow-xl active:scale-95 transition overflow-hidden">
                {/* Foto de perfil (misma regla que en PerfilUsuario): las cuentas de
                    CORREO solo muestran foto si el usuario cargó una desde su
                    dispositivo; las sociales toman la del perfil (simulación). Si la
                    imagen falla al cargar, se muestra el icono base — nunca un
                    círculo vacío */}
                {(!!fotoPerfil && !fotoError) ? (
                  <img src={fotoPerfil} alt="Tu perfil" className="w-8 h-8 rounded-full object-cover"
                    onError={() => setFotoError(true)} />
                ) : (
                  <UserRound className="w-5 h-5 text-orange-500" />
                )}
              </button>
            )}
            {/* Durante un viaje activo (búsqueda o tracking) no se puede cerrar sesión
                ni desconectar redes sociales de la cuenta */}
            {perfilAbierto && <PerfilUsuario rfc={rfc} onGuardarRfc={setRfc} cuenta={cuenta}
              onActualizarCuenta={(c: Cuenta) => { setCuenta(c); localStorage.setItem("towz_cuenta_datos", JSON.stringify(c)); }}
              foto={fotoPerfil} onCambiarFoto={f => { setFotoPerfil(f); setFotoError(false); }}
              fotoError={fotoError} onFotoError={() => setFotoError(true)}
              viajeActivo={step === "busqueda" || step === "tracking"}
              onCerrarSesionTotal={() => { void api.logout(); localStorage.removeItem("towz_sesion"); localStorage.removeItem("towz_login_metodo"); setSesion(false); setPerfilAbierto(false); setStep("login"); }}
              onClose={() => setPerfilAbierto(false)} />}
            
            {/* Confirmación flotante de CANCELACIÓN (v8): razón obligatoria +
                texto opcional + leyenda de la regla de cobro vigente */}
            {cancelando && (
              <ConfirmarCancelacionViaje cobroCompleto={cancelacionCobroCompleto}
                onCerrar={() => setCancelando(false)} onConfirmar={confirmarCancelacion} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* ================= PORTADA COMPARTIDA (login y splash son IDÉNTICAS; el splash no tiene botones) ================= */
const PORTADA_BG = { background: "linear-gradient(180deg, #1A1A1C 0%, #232324 55%, #FF6B00 175%)" };
const BULLETS = ["Conductores Profesionales", "Precios sin Sorpresas", "Transparencia de Inicio a Fin"];
const PortadaBullets = ({ animado = false, retardo = 400, clase = "" }: { animado?: boolean; retardo?: number; clase?: string }) => (
  <div className={`flex-1 flex flex-col justify-center ${clase}`}>
    <div className="space-y-3 w-fit mx-auto">
      {BULLETS.map((t, i) => (
        <div key={t} className={`flex items-center gap-3 text-neutral-300 ${animado ? "towz-fadein" : ""}`}
          style={animado ? { animationDelay: `${retardo + i * 400}ms` } : undefined}>
          <CheckCircle2 className="w-5 h-5 text-orange-500 shrink-0" /><span className="text-sm">{t}</span>
        </div>
      ))}
    </div>
  </div>
);

/* ================= LOGIN ================= */
/* Logos oficiales de proveedores sociales (SVG inline, actuales) */
const GoogleLogo = () => (
  <svg viewBox="0 0 24 24" className="w-6 h-6 shrink-0"><path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75z"/></svg>
);
const AppleLogo = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6 shrink-0"><path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.53 4.08zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"/></svg>
);
const FacebookLogo = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6 shrink-0"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>
);

/* Ventana flotante de conexión con el proveedor social (OAuth simulado) */
function ConexionSocial({ red, Logo, blanco, onCerrar }: { red: string; Logo: any; blanco?: boolean; onCerrar: () => void }) {
  // Las APIs de Google / Apple / Facebook AÚN NO están conectadas: la ventana segura
  // intenta conectar y responde con el estado real — el acceso disponible es el correo
  const [fallo, setFallo] = useState(false);
  useEffect(() => { const t = setTimeout(() => setFallo(true), 1800); return () => clearTimeout(t); }, []);
  return (
    <div className="absolute inset-0 z-[950] bg-neutral-950/70 backdrop-blur-sm flex items-center justify-center p-8">
      <div className="bg-neutral-900 border border-orange-900/60 rounded-3xl p-8 flex flex-col items-center w-full max-w-xs">
        <div className={`w-14 h-14 flex items-center justify-center mb-4 [&_svg]:w-10 [&_svg]:h-10 ${blanco ? "text-white" : ""}`}>
          <Logo />
        </div>
        {!fallo ? (
          <>
            <div className="text-white font-bold">Conectando con {red}…</div>
            <div className="text-neutral-400 text-xs mt-1">Ventana segura del proveedor</div>
            <Loader2 className="w-5 h-5 text-orange-500 animate-spin mt-4" />
          </>
        ) : (
          <>
            <div className="text-white font-bold text-center">No pudimos conectar con {red}</div>
            <div className="text-neutral-400 text-xs mt-2 text-center leading-relaxed">
              La conexión oficial con {red} aún no está activa. Por ahora el acceso es
              con tu <span className="text-orange-400 font-semibold">correo electrónico</span>.
            </div>
            <button onClick={onCerrar}
              className={`${BTN} mt-5 bg-[#FF6B00] text-neutral-950 font-semibold`}>
              Entendido
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function Login({ onEmail }: { onEmail: () => void }) {
  const [conectando, setConectando] = useState<"google" | "apple" | "facebook" | null>(null);
  // Transición login → login con correo: el LOGO se queda en el MISMO tamaño y lugar;
  // las leyendas y los botones de acceso salen con la ANIMACIÓN DESCENDENTE + FADE OUT
  // (la misma de los demás paneles, p. ej. selección → cotización)
  const [saliendo, setSaliendo] = useState(false);
  const irAEmail = () => { setSaliendo(true); setTimeout(onEmail, 460); };
  /* v16: los botones sociales SOLO aparecen si TOWZ Central tiene la llave de
     API de ese proveedor dada de alta y activa (leerConfigCentral). Sin llaves,
     "Continuar con Email" queda ARRIBA como primer y único botón de acceso */
  const apisLogin = leerConfigCentral().apisLogin;
  const RED = {
    google: { nombre: "Google", Logo: GoogleLogo },
    apple: { nombre: "Apple", Logo: AppleLogo },
    facebook: { nombre: "Facebook", Logo: FacebookLogo },
  } as const;
  return (
    <div className="flex-1 flex flex-col px-5 pb-5" style={PORTADA_BG}>
      {/* Logo oficial TOWZ (1:1, retina @2x): SOLO en el login va GRANDE (302px =
          150% del tamaño base, lo más grande posible sin apachurrar los demás
          elementos) y un poco más al centro. Sin tagline ni copyright */}
      <div className="mt-12 shrink-0 text-center">
        <img src="/towz-logo-lg.png" alt="TOWZ" className="w-[302px] h-[302px] mx-auto object-contain" />
      </div>
      {/* Bullets: exactamente a la mitad entre el logo y los botones de acceso (idénticos al splash) */}
      <PortadaBullets clase={saliendo ? "towz-fadeout-down" : ""} />
      {/* Todos los botones de acceso con EXACTAMENTE el mismo espacio entre ellos.
          v16: cada botón social existe SOLO si Central activó su llave de API;
          sin llaves, el acceso con Email es el primero (arriba) */}
      <div className={`space-y-3 shrink-0 ${saliendo ? "towz-fadeout-down" : ""}`}>
        {apisLogin.google.trim() !== "" && (
          <SocialBtn label="Continuar con Google" icon={<GoogleLogo />} onClick={() => setConectando("google")} />
        )}
        {apisLogin.apple.trim() !== "" && (
          <SocialBtn label="Continuar con Apple" icon={<AppleLogo />} onClick={() => setConectando("apple")} dark />
        )}
        {apisLogin.facebook.trim() !== "" && (
          <SocialBtn label="Continuar con Facebook" icon={<FacebookLogo />} onClick={() => setConectando("facebook")} fb />
        )}
        {/* Correo + contraseña: acceso para EMPRESAS y DEPENDENCIAS GUBERNAMENTALES
            (también disponible para cualquier usuario que prefiera correo).
            Siempre presente — no depende de ninguna llave de API */}
        <SocialBtn label="Continuar con Email" icon={<Mail className="w-6 h-6" />} onClick={irAEmail} />
      </div>
      {/* Al elegir una red se abre su ventana flotante de conexión */}
      {conectando && (() => { const R = RED[conectando]; return <ConexionSocial red={R.nombre} Logo={R.Logo} blanco={conectando === "apple"} onCerrar={() => setConectando(null)} />; })()}
    </div>
  );
}

function SocialBtn({ label, icon, onClick, dark, fb, compact }: { label: string; icon: React.ReactNode; onClick: () => void; dark?: boolean; fb?: boolean; compact?: boolean }) {
  return (
    <button onClick={onClick}
      className={`${BTN} relative ${dark ? "bg-white text-neutral-900" : fb ? "bg-[#1877F2] text-white" : "bg-neutral-800 text-white border border-orange-900/50 hover:bg-neutral-700"} ${compact ? "text-[15px]" : "text-base"} font-semibold`}>
      {/* Iconos alineados en columna, todos del mismo tamaño; texto centrado e igual,
          con margen lateral para no pasar nunca por debajo del icono */}
      <span className="absolute left-5 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center">{icon}</span>
      <span className="w-full text-center px-12">{label}</span>
    </button>
  );
}

/* ================= PERMISO DE UBICACIÓN ================= */
function PermisoUbicacion({ onAllow }: { onAllow: (p: Punto) => void }) {
  const [cargando, setCargando] = useState(false);
  const [aviso, setAviso] = useState(false); // ventana flotante si el usuario niega el permiso
  const permitir = () => {
    setCargando(true);
    // Con ubicación en tiempo real el origen muestra "Tu ubicación: {dirección}" (una sola línea en el carrusel)
    const resolver = async (lat: number, lng: number) => ({ texto: `Tu ubicación: ${await reverseGeocode({ lat, lng })}`, lat, lng });
    if (!navigator.geolocation) { resolver(MTY[0], MTY[1]).then(onAllow); return; }
    navigator.geolocation.getCurrentPosition(
      pos => resolver(pos.coords.latitude, pos.coords.longitude).then(onAllow),
      () => resolver(MTY[0], MTY[1]).then(onAllow),
      { timeout: 6000 }
    );
  };
  return (
    <div className="flex-1 flex flex-col items-center justify-center p-8 text-center relative">
      <div className="w-20 h-20 rounded-full bg-orange-500/15 flex items-center justify-center mb-6 relative">
        <Crosshair className="w-9 h-9 text-orange-500" />
        <div className="absolute inset-0 rounded-full bg-orange-500/10 animate-ping" />
      </div>
      <h2 className="text-white font-bold text-2xl mb-3">Activa tu Ubicación</h2>
      <p className="text-white text-sm leading-relaxed mb-10 max-w-xs">
        {BRAND.name} usa tu ubicación para darte un mejor servicio al calcular la distancia exacta del viaje y mostrarte la grúa acercándose en tiempo real.
      </p>
      <button onClick={permitir} disabled={cargando} className={`${BTN} bg-orange-500 text-neutral-950 shadow-lg shadow-orange-500/25 mb-3 disabled:opacity-60`}>
        {cargando && <Loader2 className="w-5 h-5 animate-spin" />}
        {cargando ? "Obteniendo ubicación…" : "Permitir Ubicación en Tiempo Real"}
      </button>
      <button onClick={() => setAviso(true)} className="text-neutral-500 text-sm">Ahora no</button>

      {/* Aviso: sin ubicación el proceso es manual y puede ser más lento */}
      {aviso && (
        <div className="absolute inset-0 z-[950] bg-neutral-950/70 backdrop-blur-sm flex items-center justify-center p-8" onClick={() => setAviso(false)}>
          <div className="bg-neutral-900 border border-orange-900/60 rounded-3xl p-6 w-full max-w-xs text-center" onClick={e => e.stopPropagation()}>
            <div className="w-12 h-12 rounded-full bg-amber-500/15 flex items-center justify-center mx-auto mb-4">
              <MapPin className="w-6 h-6 text-amber-400" />
            </div>
            <div className="text-white font-bold mb-2">¿Continuar sin Ubicación?</div>
            <p className="text-neutral-400 text-xs leading-relaxed mb-5">
              {BRAND.name} utiliza tu ubicación en tiempo real únicamente para brindarte un servicio rápido y eficiente. Sin tu ubicación el servicio puede ser más lento y podría ser difícil para tu TOWZ encontrarte.
            </p>
            <button onClick={() => { setAviso(false); permitir(); }}
              className={`${BTN} !h-11 text-sm bg-orange-500 text-neutral-950 mb-2`}>
              Permitir Ubicación
            </button>
            <button onClick={() => onAllow(null)}
              className="w-full h-11 rounded-xl bg-neutral-800 border border-orange-900/50 text-neutral-300 text-sm font-semibold">
              Continuar sin Ubicación
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ================= SELECCIÓN EN MAPA ================= */
/* Dirección en carrusel: SIEMPRE visible en un solo renglón. Quieta ~3s, luego se
   desplaza 50% más lento hasta que el ÚLTIMO caracter quede visible en el borde
   interior DERECHO de su botón (nunca sale de cuadro) y reinicia. Si el texto
   cabe completo, no se mueve. */
const TextoCarrusel = ({ texto, clase = "text-white text-xs" }: { texto: string; clase?: string }) => {
  const contRef = useRef<HTMLDivElement>(null);
  const spanRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const c = contRef.current, sp = spanRef.current;
    if (!c || !sp) return;
    // recorrido = ancho visible − ancho del texto (negativo); si cabe, queda en 0
    sp.style.setProperty("--recorrido", `${Math.min(0, c.clientWidth - sp.scrollWidth)}px`);
  }, [texto]);
  return (
    <div ref={contRef} className={`towz-carrusel ${clase}`}>
      <span ref={spanRef}>{texto}</span>
    </div>
  );
};


/* ================= CANCELACIÓN DEL VIAJE (v8 · actualizada v16) =================
   En BÚSQUEDA: botón discreto (texto rojo subrayado). En TRACKING (v16): botón
   de tamaño completo en su propia fila, mismo tamaño que "Compartir Viaje" /
   desglose. Disponible hasta que el viaje termine. Confirmación flotante con
   dropdown de razón OBLIGATORIA (RAZONES_CANCELACION — la MISMA lista en
   cliente, Drive y Central; placeholder "Razón de cancelación") y texto
   opcional. Reglas de cobro espejo de Drive (contrato de negocio, traspaso 15):
   - la grúa AÚN NO llega por la unidad: cargo por cancelación + equivalente al
     recorrido de la grúa
   - ya cargaron tu vehículo: cobro COMPLETO + punto de entrega parcial */
function BotonCancelarViaje({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick}
      className="text-red-400 text-xs font-semibold underline underline-offset-2 decoration-red-400/60 active:scale-95 transition">
      Cancelar viaje
    </button>
  );
}

function ConfirmarCancelacionViaje({ cobroCompleto, onCerrar, onConfirmar }: {
  cobroCompleto: boolean; // true = ya cargaron el vehículo del cliente
  onCerrar: () => void; onConfirmar: (razon: string, texto: string) => void;
}) {
  const [razon, setRazon] = useState("");
  const [texto, setTexto] = useState("");
  return (
    <div className="absolute inset-0 z-[970] bg-neutral-950/70 backdrop-blur-sm flex items-center justify-center p-6" onClick={onCerrar}>
      <div className="bg-neutral-900 border border-orange-900/60 rounded-3xl p-6 w-full max-w-xs" onClick={e => e.stopPropagation()}>
        <div className="w-12 h-12 rounded-full bg-red-500/15 flex items-center justify-center mx-auto mb-4">
          <AlertTriangle className="w-6 h-6 text-red-400" />
        </div>
        <div className="text-white font-bold mb-3 text-center">Cancelar el viaje</div>
        {/* Razón OBLIGATORIA (lista compartida; la administra TOWZ Central) */}
        <select value={razon} onChange={e => setRazon(e.target.value)}
          className="w-full h-12 rounded-xl bg-neutral-800 border border-orange-900/50 px-3 text-sm text-white outline-none focus:border-orange-500 mb-3">
          {/* v16: el placeholder dice solo "Razón de cancelación" (pedido del cliente);
              el campo sigue siendo OBLIGATORIO (el botón no se habilita sin razón) */}
          <option value="" disabled>Razón de cancelación *</option>
          {RAZONES_CANCELACION.map(r => <option key={r} value={r}>{r}</option>)}
        </select>
        <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={2}
          placeholder="Comentario (opcional)"
          className="w-full rounded-xl bg-neutral-800 border border-orange-900/50 px-3 py-2.5 text-sm text-white placeholder-neutral-500 outline-none focus:border-orange-500 resize-none mb-3" />
        {/* Leyenda de la regla de cobro vigente (lógica de estado lista para backend) */}
        <p className="text-amber-300/90 text-[11px] leading-relaxed mb-5 text-center">
          {cobroCompleto
            ? "El servicio se cobra completo y se acordará un punto de entrega parcial."
            : "Se aplicará un cargo por cancelación más el equivalente al recorrido de la grúa."}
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

function MapaSeleccion(props: any) {
  const { origen, setOrigen, destino, setDestino, tipo, setTipo, km, ruta, onQuote, ajuste = false, tutorial = false, onCerrarTutorial, vistaRef } = props;
  const [modo, setModo] = useState<"origen" | "destino">("origen"); // primero se coloca el ORIGEN
  const [busqueda, setBusqueda] = useState("");
  const [resultados, setResultados] = useState<(LatLng & { texto: string })[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [autoFit, setAutoFit] = useState(false);       // solo tras búsqueda textual o al confirmar
  const [confirmado, setConfirmado] = useState(false); // Confirmar Selección → Cotizar mi TOWZ
  const [flyOrigen, setFlyOrigen] = useState<{ center: [number, number]; zoom: number } | null>(null);
  const syncRef = useRef(""); // dirección mostrada en el buscador (no dispara búsqueda)
  // Calibración del centro de la interfaz (se activa con ?ajuste=1)
  const [calib, setCalib] = useState<Calib>(cargarCalib);
  const cambiarCalib = (c: Calib) => { setCalib(c); localStorage.setItem("towz_calib", JSON.stringify(c)); };
  // Transición a cotización: los elementos del mapa bajan suavemente con fade out
  // (el mapa NO se anima); al terminar, la cotización entra pieza por pieza
  const [saliendo, setSaliendo] = useState(false);
  const salida = (i: number) => ({
    transition: "opacity .5s ease, transform .5s ease",
    transitionDelay: `${i * 70}ms`,
    opacity: saliendo ? 0 : 1,
    transform: saliendo ? "translateY(26px)" : "none",
  });

  // El buscador superior SIEMPRE contiene la dirección del botón activo (origen/destino),
  // por si el usuario quiere refinarla o editarla
  useEffect(() => {
    const t = modo === "origen" ? (origen?.texto ?? "") : (destino?.texto ?? "");
    syncRef.current = t;
    setBusqueda(t);
  }, [modo, origen, destino]);

  useEffect(() => {
    if (busqueda.length < 4 || busqueda === syncRef.current) { setResultados([]); return; }
    setBuscando(true);
    const t = setTimeout(async () => {
      try { setResultados(await buscarDireccion(busqueda)); } catch { setResultados([]); }
      setBuscando(false);
    }, 450);
    return () => clearTimeout(t);
  }, [busqueda]);

  // desdeMapa=true: el mapa se queda EXACTAMENTE donde el usuario lo dejó
  // desdeMapa=false (caja de texto): origen → volar al punto; destino → zoom out a ambos puntos
  const asignar = async (p: LatLng & { texto: string }, desdeMapa: boolean) => {
    const snapped = await snapACalle(p); // los pines solo caen sobre calles
    const punto = { ...p, lat: snapped.lat, lng: snapped.lng };
    setConfirmado(false);
    if (modo === "origen") {
      setOrigen(punto);
      setAutoFit(false);
      if (!desdeMapa) setFlyOrigen({ center: [punto.lat, punto.lng], zoom: 18 });
      if (!destino) setModo("destino"); // flujo directo: tras el origen, sigue el destino
    } else {
      setDestino(punto);
      setAutoFit(!desdeMapa); // texto: encuadrar ambos pines · mapa: respetar encuadre del usuario
    }
    setResultados([]);
  };

  return (
    <div className="flex-1 relative flex flex-col">
      <div className="absolute inset-0 z-0">
        <MapView center={origen ? [origen.lat, origen.lng] : MTY} zoom={15}
          origen={origen} destino={destino} route={ruta?.coords ?? null} radarOrigen={!destino}
          autoFit={autoFit} fly={flyOrigen} padBottomFrac={calib.bottomFrac} padTop={calib.top} fineTune={calib.fine} pinOffset
          onVista={(c, z) => { if (vistaRef) vistaRef.current = { center: c, zoom: z }; }}
          onTap={async p => asignar({ texto: await reverseGeocode(p), ...p }, true)} />
      </div>
      {ajuste && <CalibracionUI calib={calib} onChange={cambiarCalib} />}
      {tutorial && <TutorialMapa onCerrar={onCerrarTutorial} />}

      <div className="absolute top-5 left-5 right-[72px] z-[600]" style={salida(0)}>
        <div className="bg-neutral-900/95 border border-orange-900/60 rounded-xl flex items-center gap-2 px-3 shadow-xl">
          {buscando ? <Loader2 className="w-4 h-4 text-orange-500 animate-spin" /> : <Search className="w-4 h-4 text-neutral-500" />}
          <input value={busqueda} onChange={e => setBusqueda(e.target.value)}
            placeholder={modo === "origen" ? "Buscar Punto de Origen…" : "¿A Dónde Va tu Vehículo?"}
            className="bg-transparent text-white text-sm w-full py-3 outline-none" />
          {/* X: borra TODO el contenido de la caja si el usuario se equivocó al escribir */}
          {busqueda !== "" && (
            <button onClick={() => { setBusqueda(""); setResultados([]); }} title="Borrar la búsqueda"
              className="w-6 h-6 rounded-full bg-neutral-800 border border-orange-900/40 flex items-center justify-center shrink-0 active:scale-90 transition">
              <X className="w-3.5 h-3.5 text-neutral-400" />
            </button>
          )}
        </div>
        {resultados.length > 0 && (
          <div className="mt-1 bg-neutral-900/95 border border-orange-900/60 rounded-xl overflow-hidden shadow-xl">
            {resultados.map(d => (
              <button key={d.texto + d.lat} onClick={() => asignar(d, false)}
                className="w-full text-left px-4 py-2.5 text-sm text-neutral-200 hover:bg-neutral-800 flex items-center gap-2">
                <MapPin className="w-3.5 h-3.5 text-orange-500 shrink-0" /> <span className="truncate">{d.texto}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex-1 pointer-events-none" />
      <FadeSuave />

      {/* El panel mide lo que mide su contenido: todos los elementos quedan JUNTOS
          y pegados al botón inferior (que no se mueve), con sus espacios y márgenes
          establecidos — mejor distribución en dispositivos móviles */}
      <div className="relative z-[600] px-5 pt-3 pb-5 flex flex-col">
        <div className="w-10 h-1 bg-neutral-600 rounded-full mx-auto mb-3 shrink-0" />

        {/* Retícula única: TODOS los botones seleccionables con la misma altura y separación.
            Origen = ROJO · Destino = VERDE · la dirección se lee en carrusel (sin mover la interfaz) */}
        <div className="grid grid-cols-2 gap-3 mb-3 shrink-0" style={salida(1)}>
          {/* Doble clic: el mapa vuela AL PIN al ZOOM MÁXIMO, centrado en el centro
              establecido de la interfaz, para ajustes precisos y exactos */}
          <button onClick={() => setModo("origen")}
            onDoubleClick={() => origen && setFlyOrigen({ center: [origen.lat, origen.lng], zoom: 19 })}
            className={`h-14 flex items-center gap-2.5 rounded-xl px-3 border text-left transition active:scale-[0.98] ${modo === "origen" ? "bg-red-500/15 border-red-500" : "bg-neutral-800 border-orange-900/50"}`}>
            <MapPin className="w-3.5 h-3.5 text-red-500 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-[10px] text-neutral-500 uppercase font-semibold">Origen</div>
              {origen ? <TextoCarrusel key={origen.texto} texto={origen.texto} /> : <div className="text-white text-xs truncate">Selecciona en el Mapa</div>}
            </div>
          </button>
          <button onClick={() => origen && setModo("destino")} disabled={!origen}
            onDoubleClick={() => destino && setFlyOrigen({ center: [destino.lat, destino.lng], zoom: 19 })}
            className={`h-14 flex items-center gap-2.5 rounded-xl px-3 border text-left transition active:scale-[0.98] disabled:opacity-40 disabled:active:scale-100 ${modo === "destino" && origen ? "bg-green-500/15 border-green-500" : "bg-neutral-800 border-orange-900/50"}`}>
            <MapPin className="w-3.5 h-3.5 text-green-500 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-[10px] text-neutral-500 uppercase font-semibold">Destino</div>
              {destino ? <TextoCarrusel key={destino.texto} texto={destino.texto} /> : <div className="text-white text-xs truncate">Selecciona en el Mapa</div>}
            </div>
          </button>
        </div>

        <div style={salida(2)}>
        <label className="text-neutral-400 text-xs font-semibold uppercase tracking-wider mb-2 block">¿Qué Vehículo Movemos?</label>
        <div className="grid grid-cols-2 gap-3 mb-3">
          {Object.entries(RATES).map(([k, r]) => (
            <button key={k} onClick={() => setTipo(k)}
              className={`h-14 px-3 rounded-xl border transition active:scale-[0.98] flex flex-col items-center justify-center gap-1 relative ${tipo === k ? "bg-orange-500/15 border-orange-500" : "bg-neutral-800 border-orange-900/50"}`}>
              <r.Icono className={`w-6 h-6 ${tipo === k ? "text-orange-500" : "text-neutral-500"}`} />
              <div className="text-white text-[13px] font-semibold text-center leading-tight">{r.nombre}</div>
              {tipo === k && <CheckCircle2 className="w-4 h-4 text-orange-500 absolute top-2 right-2" />}
            </button>
          ))}
        </div>
        </div>

        {/* Flujo directo: coloca ORIGEN y DESTINO → Confirmar Selección → Cotizar.
            Verde = indicación (inactivo) · Naranja = acción del paso actual */}
        {(() => { const indicativo = !origen || !destino; return (
        <button disabled={indicativo}
          onClick={() => {
            if (indicativo) return;
            if (!confirmado) { setConfirmado(true); setAutoFit(true); } // zoom out: ambos pines visibles, lo más grandes posible
            else { setSaliendo(true); setTimeout(onQuote, 650); } // fade out suave de los elementos → cotización
          }}
          style={salida(3)}
          className={`${BTN} mt-auto shrink-0 shadow-lg disabled:opacity-60 ${indicativo
            ? "bg-green-600 text-white shadow-green-600/25"
            : "bg-orange-500 text-neutral-950 shadow-orange-500/25"}`}>
          {!origen ? "Selecciona tu Origen en el Mapa"
            : !destino ? "Selecciona tu Destino"
            : !confirmado ? "Confirmar Selección"
            : `Cotizar mi TOWZ · ${km} km`}
        </button> ); })()}
      </div>
    </div>
  );
}

/* ================= TUTORIAL DE PRIMER USO =================
   Se muestra AUTOMÁTICAMENTE la primera vez que el usuario llega al mapa después
   de crear su cuenta (una sola vez por dispositivo). */
function TutorialMapa({ onCerrar }: { onCerrar: () => void }) {
  const [paso, setPaso] = useState(0);
  const PASOS = [
    { titulo: "Primero tu Origen", texto: "Escribe tu dirección en el buscador superior o colócala manualmente tocando el mapa. Si le diste permiso a TOWZ de usar tu ubicación, detectaremos automáticamente dónde te encuentras.", pos: { top: 64 } },
    { titulo: "Ajustes Precisos y Exactos", texto: "Da doble clic sobre el botón de Origen o Destino y el mapa hará zoom hasta el pin, para que afines con precisión el punto de origen de tu viaje o el destino de tu vehículo. ¿Te equivocaste al escribir? La X del buscador borra todo el texto.", pos: { bottom: "52%" } },
    { titulo: "Elige el Tipo de Grúa", texto: "Selecciona la grúa según tus necesidades: un vehículo ligero —desde un sedán hasta una pickup— puede moverse con rampa; si no hay suficiente espacio, se utiliza la grapa. Y si tu vehículo es más grande o necesitas mover algo poco convencional, también movemos unidades de 3.5 hasta 70 toneladas.", pos: { bottom: "34%" } },
    { titulo: "Confirma y Cotiza con Precio Final", texto: "Una vez elegidos tu origen, tu destino y el vehículo que vamos a transportar, presiona Confirmar Selección y cotiza tu TOWZ. Lo que ves es lo que pagas — sin sorpresas.", pos: { bottom: "12%" } },
  ];
  const P = PASOS[paso];
  const ultimo = paso === PASOS.length - 1;
  return (
    <div className="absolute inset-0 z-[750] bg-neutral-950/60">
      <div className="absolute inset-x-5 bg-neutral-900 border border-orange-500/60 rounded-2xl p-4 shadow-2xl" style={P.pos as any}>
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-orange-400 text-[10px] font-bold uppercase tracking-widest">Tutorial · {paso + 1} de {PASOS.length}</span>
          <button onClick={onCerrar} className="text-neutral-500 text-[10px] font-semibold">Omitir</button>
        </div>
        <div className="text-white font-bold text-sm mb-1">{P.titulo}</div>
        <p className="text-neutral-400 text-xs leading-relaxed mb-3">{P.texto}</p>
        <div className="flex items-center justify-between">
          <div className="flex gap-1.5">
            {PASOS.map((_, i) => <div key={i} className={`h-1.5 rounded-full transition-all ${i === paso ? "w-5 bg-orange-500" : "w-1.5 bg-neutral-700"}`} />)}
          </div>
          <button onClick={() => (ultimo ? onCerrar() : setPaso(p => p + 1))}
            className="h-9 px-5 rounded-xl bg-orange-500 text-neutral-950 text-xs font-bold active:scale-95 transition">
            {ultimo ? "Entendido" : "Siguiente"}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ================= MODO CALIBRACIÓN VISUAL (?ajuste=1) =================
   Dibuja la zona útil, las zonas excluidas y una mira en el centro actual,
   con sliders para ajustar los 3 valores EN VIVO. Se guarda automáticamente. */
function CalibracionUI({ calib, onChange }: { calib: Calib; onChange: (c: Calib) => void }) {
  const set = (k: keyof Calib, v: number) => onChange({ ...calib, [k]: v });
  // Posición vertical de la mira: punto medio de la zona libre + ajuste fino
  const miraTop = `calc(50% - ${calib.bottomFrac * 50}% + ${calib.top / 2 + calib.fine}px)`;
  const Slider = ({ label, min, max, step = 1, val, fmt, onC }: any) => (
    <div>
      <div className="flex justify-between text-[10px] text-neutral-400 mb-0.5">
        <span className="uppercase font-semibold">{label}</span>
        <span className="text-orange-400 font-mono font-bold">{fmt(val)}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={val} onChange={e => onC(Number(e.target.value))}
        className="w-full accent-orange-500 h-1.5" />
    </div>
  );
  return (
    <>
      {/* Guías visuales: zonas excluidas sombreadas + mira en el centro */}
      <div className="absolute inset-0 z-[550] pointer-events-none">
        <div className="absolute top-0 inset-x-0 bg-red-500/10 border-b border-dashed border-red-400/70" style={{ height: calib.top }}>
          <span className="absolute bottom-1 right-2 text-[9px] font-mono text-red-300/90">margen superior · {calib.top}px</span>
        </div>
        <div className="absolute bottom-0 inset-x-0 bg-sky-500/10 border-t border-dashed border-sky-400/70" style={{ height: `${calib.bottomFrac * 100}%` }}>
          <span className="absolute top-1 right-2 text-[9px] font-mono text-sky-300/90">panel inferior · {Math.round(calib.bottomFrac * 100)}%</span>
        </div>
        <div className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2" style={{ top: miraTop }}>
          <div className="relative w-10 h-10">
            <div className="absolute inset-0 rounded-full border-2 border-orange-500" />
            <div className="absolute left-1/2 top-[-7px] bottom-[-7px] w-px bg-orange-500/70 -translate-x-1/2" />
            <div className="absolute top-1/2 left-[-7px] right-[-7px] h-px bg-orange-500/70 -translate-y-1/2" />
          </div>
          <span className="absolute top-11 left-1/2 -translate-x-1/2 whitespace-nowrap text-[9px] font-mono font-bold text-orange-400 bg-neutral-950/80 px-1.5 py-0.5 rounded">CENTRO DEL PIN</span>
        </div>
      </div>

      {/* Panel de calibración — 25% de opacidad para ver el mapa a través de él */}
      <div className="absolute left-5 right-5 z-[650] bg-neutral-900/25 border border-orange-500/60 rounded-2xl p-4 shadow-2xl space-y-2.5 backdrop-blur-sm"
        style={{ bottom: `calc(${calib.bottomFrac * 100}% + 12px)` }}>
        <div className="text-white text-xs font-bold text-center">Calibración del centro <span className="text-orange-400 font-mono">?ajuste=1</span></div>
        <Slider label="Margen superior" min={40} max={200} val={calib.top} fmt={(v: number) => `${v}px`} onC={(v: number) => set("top", v)} />
        <Slider label="Panel inferior" min={30} max={70} val={Math.round(calib.bottomFrac * 100)} fmt={(v: number) => `${v}%`} onC={(v: number) => set("bottomFrac", v / 100)} />
        <Slider label="Ajuste fino (↓ + / ↑ −)" min={-150} max={150} val={calib.fine} fmt={(v: number) => `${v > 0 ? "+" : ""}${v}px`} onC={(v: number) => set("fine", v)} />
        <div className="flex gap-3 pt-1">
          <button onClick={() => onChange(CALIB_DEFAULT)}
            className="flex-1 h-9 rounded-xl bg-neutral-800 border border-orange-900/50 text-neutral-300 text-xs font-semibold">Restablecer</button>
          <div className="flex-1 text-[9px] text-neutral-500 leading-tight self-center">Se guarda automáticamente y aplica en toda la app</div>
        </div>
      </div>
    </>
  );
}

/* ================= PRECIO CERRADO (mapa arriba + ruta animada) ================= */
function Quote({ km, min, quote, origen, destino, ruta, vista = null, onBack, onConfirm, casetas = 0, errorCotizar = "" }: any) {
  const tiempoTotal = min + 15; // viaje + maniobra estimada
  const calib = cargarCalib(); // mismo centro calibrado que la pantalla de selección
  return (
    <div className="flex-1 relative flex flex-col">
      {/* Mapa de fondo a pantalla completa con la ruta dibujada */}
      <div className="absolute inset-0 z-0">
        {/* Hereda el encuadre exacto de la selección y encuadra la ruta SIN animación:
            cero brinco en la transición — solo cambia la ruta de continua a punteada */}
        <MapView center={vista?.center ?? MTY} zoom={vista?.zoom ?? 15}
          origen={origen} destino={destino} route={ruta?.coords ?? null} animarRuta autoFit fitInstantaneo
          padBottomFrac={calib.bottomFrac} padTop={calib.top} />
      </div>
      <button onClick={onBack} className="absolute top-5 left-5 z-[600] flex items-center gap-1 bg-neutral-900/95 border border-orange-900/60 rounded-full px-3 py-2 text-neutral-300 text-sm shadow-xl towz-fadein" style={{ animationDelay: "0ms" }}>
        <ChevronLeft className="w-4 h-4" /> Ajustar Ruta
      </button>

      <div className="flex-1 pointer-events-none" />
      <FadeSuave />
      {/* Mismo espacio y misma altura de CTA que la sección de selección; el panel
          mide su contenido: precio, pills y leyenda quedan juntos, pegados al botón */}
      <div className="relative z-[600] px-5 pt-3 pb-5 flex flex-col">
        <div className="w-10 h-1 bg-neutral-600 rounded-full mx-auto mb-4 shrink-0" />
        <div className="text-center mb-4 shrink-0 towz-fadein" style={{ animationDelay: "140ms" }}>
          <div className="text-neutral-400 text-xs uppercase tracking-widest mb-1">Precio Final</div>
          <div className="text-white text-5xl font-bold tracking-tight">{quote.total > 0 ? `$${peso(quote.total)}` : "—"}</div>
          <div className="text-neutral-500 text-sm mt-1">MXN + IVA</div>
        </div>

        {/* Solo distancia y tiempo: la tarifa dinámica NUNCA se menciona al cliente */}
        <div className="flex flex-wrap justify-center gap-3 mb-4 shrink-0 towz-fadein" style={{ animationDelay: "260ms" }}>
          <div className="flex items-center gap-2 text-neutral-300 text-sm bg-neutral-800 border border-orange-900/50 rounded-full px-4 py-2">
            <Navigation className="w-4 h-4 text-orange-500" /> {km} km de Origen a Destino
          </div>
          <div className="flex items-center gap-2 text-neutral-300 text-sm bg-neutral-800 border border-orange-900/50 rounded-full px-4 py-2">
            <Clock className="w-4 h-4 text-orange-500" /> ≈ {tiempoTotal} min de Viaje y Maniobra
          </div>
          {/* CASETAS: SOLO si la ruta elegida pasa por casetas se muestra su estimado
              (Fase 0: casetas OSM en el corredor × tarifa estimada; producción: monto
              exacto de Google Routes API tollInfo). Si el camino NO tiene casetas,
              el peaje NO se menciona — no le vendemos cobros que no existen */}
          {casetas > 0 && (
            <div className="flex items-center gap-2 text-neutral-300 text-sm bg-neutral-800 border border-orange-900/50 rounded-full px-4 py-2">
              <IconoRuta className="w-4 h-4 text-orange-500" /> + ${casetas.toLocaleString()} de Casetas de Autopista (estimado)
            </div>
          )}
        </div>

        <div className="w-full text-center shrink-0 mb-5 towz-fadein" style={{ animationDelay: "380ms" }}>
          <p className="text-[11px] text-neutral-500 leading-tight">El cobro se realiza hasta que la grúa inicia el viaje con tu vehículo documentado con fotos y tu firma.</p>
        </div>

        {errorCotizar && <p className="text-amber-400 text-xs text-center mb-3">{errorCotizar}</p>}
        <button onClick={onConfirm} disabled={quote.total <= 0} className={`${BTN} mt-auto shrink-0 bg-orange-500 text-neutral-950 shadow-lg shadow-orange-500/25 towz-fadein disabled:opacity-40`} style={{ animationDelay: "500ms" }}>
          <Truck className="w-5 h-5" /> Iniciar mi TOWZ
        </button>
      </div>
    </div>
  );
}

/* ================= BÚSQUEDA SOBRE MAPA (anillos 2→12 km, mapa NO interactivo) ================= */
function Busqueda({ origen, vista = null, onFound, onCancelar, orden }: { origen: Punto; vista?: { center: [number, number]; zoom: number } | null; onFound: (ruta: Ruta) => void; onCancelar?: () => void; orden: OrdenApi | null }) {
  const [radio, setRadio] = useState(2);
  const [found, setFound] = useState(false);
  const [cardSaliendo, setCardSaliendo] = useState(false);
  const [mapaFundido, setMapaFundido] = useState(false);
  const [ruta, setRuta] = useState<Ruta | null>(null);

  // Anillos expansivos: 2→4→6→8→10→12 km cada 30s
  useEffect(() => {
    if (found || !origen) return;
    if (radio >= 12) return;
    const t = setTimeout(() => setRadio(r => r + 2), 30000);
    return () => clearTimeout(t);
  }, [radio, found, origen]);

  // Asignación real: el padre consulta la orden al servidor; aquí se reacciona cuando una unidad la acepta
  const lanzado = useRef(false);
  useEffect(() => {
    if (found || lanzado.current || !orden || !origen) return;
    const asignada = ["asignada", "en_origen", "maniobra", "en_traslado", "descenso", "completada"].includes(orden.estatus);
    const u = orden.unidad_info;
    if (!asignada || !u || u.lat == null || u.lng == null) return;
    lanzado.current = true;
    fetchRuta({ lat: u.lat, lng: u.lng }, origen).then(rt => {
      setRuta(rt);
      setMapaFundido(true);
      setCardSaliendo(true);
      setTimeout(() => { setFound(true); onFound(rt); }, 600);
    });
  }, [found, orden, origen, onFound]);

  return (
    <div className="flex-1 relative flex flex-col">
      <div className="absolute inset-0 z-0 transition-opacity duration-300" style={{ opacity: mapaFundido ? 0 : 1 }}>
        <MapView center={found || !origen ? (vista?.center ?? MTY) : [origen.lat, origen.lng]}
          zoom={found || !origen ? (vista?.zoom ?? 15) : 12.5}
          origen={origen} radarOrigen={!found}
          route={found ? ruta?.coords ?? null : null}
          truck={found && ruta ? ruta.coords[0] : null}
          truckRadar={found}
          sinEtiquetas
          interactivo={false}
          fitInstantaneo
          padBottom={140} />
      </div>
      <div className="flex-1 pointer-events-none" />
      <FadeSuave />
      <div className="relative z-[600] bg-neutral-900 px-5 pt-6 pb-5 text-center">
        <div className="w-10 h-1 bg-neutral-700 rounded-full mx-auto mb-4" />
        {found ? (
          <div className={`flex flex-col items-center -translate-y-1.5 ${cardSaliendo ? "towz-fadeout-down" : "towz-fadein"}`}>
            <div className="w-16 h-16 rounded-full bg-neutral-800 border-2 border-orange-500/60 flex items-center justify-center mb-2">
              <Truck className="w-8 h-8 text-orange-500" />
            </div>
            <div className="text-white font-bold text-lg flex items-center gap-1.5">
              Conductor Asignado
              <BadgeCheck className="w-5 h-5 text-green-500 shrink-0" />
            </div>
            <p className="text-green-400 text-sm font-semibold mt-3">Ha Aceptado tu Viaje</p>
          </div>
        ) : (
          <>
            <h2 className="text-white font-bold text-xl flex items-center justify-center gap-2">
              <Radar className="w-5 h-5 text-orange-500 animate-spin" style={{ animationDuration: "3s" }} />
              Buscando Unidad Disponible…
            </h2>
            <p className="text-neutral-400 text-sm mt-1.5">Radio de Búsqueda: {radio} km</p>
            {radio >= 12 && (
              <p className="text-neutral-500 text-xs mt-2 leading-snug">
                Tu petición sigue activa para todas las unidades de la zona —
                estamos localizando la grúa adecuada para ti.
              </p>
            )}
            <div className="flex justify-center gap-2 mt-4">
              {[2, 4, 6, 8, 10, 12].map(r => (
                <div key={r} className={`h-1.5 rounded-full transition-all duration-500 ${radio >= r ? "bg-orange-500 w-8" : "bg-neutral-700 w-5"}`} />
              ))}
            </div>
          </>
        )}
        {onCancelar && <div className="mt-4"><BotonCancelarViaje onClick={onCancelar} /></div>}
      </div>
    </div>
  );
}
function Tracking({ km, min, quote, tipo, origen, destino, fase: faseProp, rutaActiva, rutaViaje = null, casetas = 0, onCancelar = null, onAbrirChat = null, chatNoLeidos = 0, orden: ordenProp = null }: any) {
  const [verDesglose, setVerDesglose] = useState<"no" | "visible" | "saliendo">("no");
  const desgloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alternarDesglose = () => {
    if (desgloseTimer.current) clearTimeout(desgloseTimer.current);
    if (verDesglose !== "no") {
      setVerDesglose("saliendo");
      desgloseTimer.current = setTimeout(() => setVerDesglose("no"), 400);
      return;
    }
    setVerDesglose("visible");
    desgloseTimer.current = setTimeout(() => {
      setVerDesglose("saliendo");
      desgloseTimer.current = setTimeout(() => setVerDesglose("no"), 400);
    }, 10000);
  };
  useEffect(() => () => { if (desgloseTimer.current) clearTimeout(desgloseTimer.current); }, []);
  const [pasoCaptura, setPasoCaptura] = useState(0);
  const [viendoCamino, setViendoCamino] = useState<"no" | "entrando" | "visible" | "saliendo">("no");
  const caminoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mostrarCaminoTemporal = () => {
    if (caminoTimer.current) clearTimeout(caminoTimer.current);
    if (viendoCamino !== "no") {
      setViendoCamino("saliendo");
      caminoTimer.current = setTimeout(() => setViendoCamino("no"), 450);
      return;
    }
    setViendoCamino("entrando");
    requestAnimationFrame(() => requestAnimationFrame(() => setViendoCamino(v => (v === "entrando" ? "visible" : v))));
    caminoTimer.current = setTimeout(() => {
      setViendoCamino("saliendo");
      caminoTimer.current = setTimeout(() => setViendoCamino("no"), 450);
    }, 5000);
  };
  useEffect(() => () => { if (caminoTimer.current) clearTimeout(caminoTimer.current); }, []);

  // Datos reales: la orden llega del padre (consulta al servidor cada 3 s)
  const orden: OrdenApi | null = ordenProp;
  const unidad = orden?.unidad_info ?? null;
  const operador = orden?.operador_info ?? null;

  // Derivar fase del estatus real de la orden
  const fase: FaseViaje = useMemo(() => {
    const estatus = orden?.estatus;
    if (estatus === "en_origen" || estatus === "maniobra") return "captura";
    if (estatus === "en_traslado") return "viaje";
    if (estatus === "descenso" || estatus === "completada") return "finalizando";
    return faseProp || "pickup";
  }, [orden?.estatus, faseProp]);

  // Posición real de la grúa (desde la unidad reportada por Drive)
  const truckPos = useMemo(() => {
    if (unidad?.lat != null && unidad?.lng != null) {
      return { lat: unidad.lat, lng: unidad.lng };
    }
    return null;
  }, [unidad]);

  const PASOS_CAPTURA = [
    { id: "captura.datos", nombre: "Datos del vehículo" },
    { id: "captura.fotos", nombre: "Fotos del vehículo" },
    { id: "captura.firma", nombre: "Firma de confirmación" },
  ];
  const PASOS = PASOS_CAPTURA.map(p => p.nombre);

  useEffect(() => {
    if (fase !== "captura") { setPasoCaptura(0); return; }
    const t1 = setTimeout(() => setPasoCaptura(1), 3500);
    const t2 = setTimeout(() => setPasoCaptura(2), 7000);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [fase]);

  // ETAs honestas: sin conteo regresivo local. Se muestra "—" o el estimado de la
  // ruta cotizada, etiquetado como estimado. Nada de setInterval de avance simulado.
  const etaPickup = truckPos && origen
    ? `${Math.round(haversineKm(truckPos, origen) / 0.5)} min (estimado)`
    : "—";
  const etaViaje = min > 0 ? `≈ ${min} min (estimado)` : "—";
  const kmChoferRestante = truckPos && origen
    ? haversineKm(truckPos, origen).toFixed(1)
    : null;
  const kmRestante = (fase === "viaje" || fase === "finalizando")
    ? Math.max(0, km).toFixed(1)
    : null;

  const compartir = async () => {
    const url = `${window.location.origin}${window.location.pathname}?compartido=1`;
    const data = { title: BRAND.name, text: `Sigue mi grúa en vivo`, url };
    try {
      if (navigator.share) await navigator.share(data);
      else { await navigator.clipboard.writeText(`${data.text} ${url}`); alert("Enlace copiado para compartir"); }
    } catch { /* cancelado */ }
  };

  const titulo = fase === "pickup"
    ? (truckPos ? `Tu Grúa Llega en ${etaPickup}` : "Conectando con el Conductor…")
    : fase === "captura" ? "Documentando tu Vehículo"
    : fase === "finalizando" ? "El viaje ha terminado"
    : `Llegada en ${etaViaje}${kmRestante ? ` · restan ${kmRestante} km` : ""}`;
  const subtitulo = fase === "captura" ? `${PASOS[pasoCaptura]}…`
    : fase === "finalizando" ? "Descarga del vehículo y cierre del servicio"
    : fase === "pickup" && kmChoferRestante ? `Grúa a ${kmChoferRestante} km de tu ubicación`
    : operador ? `${operador.nombre_pila || ""}`.trim() || `${RATES[tipo].nombre}`
    : `${RATES[tipo].nombre}`;

  // Barra de progreso honesta: no se mueve por contador local
  const barraProgreso = fase === "captura" ? 100
    : fase === "finalizando" ? 100
    : fase === "viaje" ? 60
    : truckPos ? 30
    : 10;

  return (
    <div className="flex-1 flex flex-col">
      <div className="flex-1 relative z-0">
        <MapView origen={fase === "pickup" ? origen : null}
          destino={fase === "captura" || fase === "viaje" ? destino : null} truck={truckPos}
          route={rutaActiva?.coords ?? null} radarOrigen={fase === "pickup"}
          routeColor="#fbbf24"
          autoFit={false} follow={truckPos} zoomFollow={18} padBottomFrac={0.28}
          truckColor={fase === "viaje" || fase === "finalizando" ? "#22c55e" : "#FF6B00"}
          truckRadar={fase === "captura" || fase === "finalizando"} />
        {viendoCamino !== "no" && (
          <div className={`absolute inset-0 z-[590] transition-opacity duration-500 ${viendoCamino === "visible" ? "opacity-100" : "opacity-0"}`}>
            <MapView origen={fase === "pickup" || fase === "captura" ? origen : null} destino={destino} truck={truckPos}
              route={rutaActiva?.coords ?? null} routeColor="#fbbf24"
              route2={fase === "pickup" || fase === "captura" ? (rutaViaje?.coords ?? null) : null}
              fitInstantaneo interactivo={false} padTop={105} padBottom={20} fitMaxZoom={16}
              truckColor={fase === "viaje" || fase === "finalizando" ? "#22c55e" : "#FF6B00"} />
          </div>
        )}
        <button onClick={mostrarCaminoTemporal}
          title={viendoCamino !== "no" ? "Vista global del camino faltante" : "Ver el Camino Faltante (5s)"}
          className={`absolute right-5 bottom-5 z-[600] w-11 h-11 rounded-full border flex items-center justify-center shadow-xl active:scale-95 transition ${viendoCamino === "no" ? "bg-neutral-900/95 border-orange-900/60" : "bg-orange-500 border-orange-500"}`}>
          {viendoCamino === "no" ? <Navigation className="w-5 h-5 text-orange-500" /> : <Crosshair className="w-5 h-5 text-neutral-950" />}
        </button>
        {!truckPos && fase === "pickup" && (
          <div className="absolute inset-0 z-[500] flex items-center justify-center">
            <div className="bg-neutral-900/95 border border-orange-900/60 rounded-full px-4 py-2 text-neutral-300 text-sm flex items-center gap-2">
              <Loader2 className="w-4 h-4 text-orange-500 animate-spin" /> Conectando con el Conductor…
            </div>
          </div>
        )}
        <div className="absolute top-5 left-5 right-[72px] z-[600] bg-neutral-900/95 border border-orange-900/60 rounded-2xl p-4 flex items-center gap-4 shadow-xl">
          <div className="w-11 h-11 rounded-full bg-orange-500/15 flex items-center justify-center shrink-0">
            {fase === "captura" ? (
              <span key={pasoCaptura} className="towz-fadein flex">
                {pasoCaptura === 0 ? <ClipboardList className="w-5 h-5 text-orange-500" />
                  : pasoCaptura === 1 ? <Camera className="w-5 h-5 text-orange-500" />
                  : <PenLine className="w-5 h-5 text-orange-500" />}
              </span>
            ) : fase === "finalizando" ? <CheckCircle2 className="w-5 h-5 text-green-500" /> : <Clock className="w-5 h-5 text-orange-500" />}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1">
              <div className="min-w-0 flex-1"><TextoCarrusel texto={titulo} clase="text-white font-bold text-sm" /></div>
              {(fase === "captura" || fase === "finalizando") && (
                <span className="inline-flex shrink-0">
                  <span className="towz-dot" /><span className="towz-dot" style={{ animationDelay: ".2s" }} /><span className="towz-dot" style={{ animationDelay: ".4s" }} />
                </span>
              )}
            </div>
            <TextoCarrusel texto={subtitulo} clase={fase === "captura" ? "text-amber-400 font-medium text-xs" : "text-neutral-400 text-xs"} />
          </div>
        </div>
        {verDesglose !== "no" && (
          <div className={`absolute inset-0 z-[700] flex items-center justify-center px-5 transition-opacity duration-300 ${verDesglose === "visible" ? "opacity-100" : "opacity-0"}`}
            onClick={alternarDesglose}>
            <div className="absolute inset-0 bg-black/60" />
            <div className="relative w-full bg-neutral-900 border border-orange-900/60 rounded-2xl p-5 shadow-2xl space-y-4" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <p className="text-white font-bold text-sm">Desglose de tu Viaje</p>
                <button onClick={alternarDesglose} title="Cerrar" className="w-7 h-7 rounded-full bg-neutral-800 border border-orange-900/50 flex items-center justify-center text-neutral-400 active:scale-95 transition">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="rounded-xl border border-dashed border-neutral-700 px-4 py-3">
                <div className="text-neutral-400 text-xs font-semibold">Datos del conductor</div>
                {operador ? (
                  <div className="text-white text-xs mt-0.5">
                    {operador.nombre_pila} · {unidad?.numero_economico || ""} · {unidad?.placas || ""}
                  </div>
                ) : (
                  <div className="text-neutral-600 text-[10px] mt-0.5">Esperando asignación de TOWZ Drive</div>
                )}
              </div>
              <div className="space-y-2.5 border-t border-neutral-800 pt-3">
                <div className="flex items-center gap-2.5">
                  <MapPin className="w-4 h-4 text-red-500 shrink-0" />
                  <div className="min-w-0 flex-1"><TextoCarrusel texto={origen?.texto ?? ""} clase="text-white text-xs" /></div>
                </div>
                <div className="flex items-center gap-2.5">
                  <MapPin className="w-4 h-4 text-green-500 shrink-0" />
                  <div className="min-w-0 flex-1"><TextoCarrusel texto={destino?.texto ?? ""} clase="text-white text-xs" /></div>
                </div>
              </div>
              <div className="space-y-2 border-t border-neutral-800 pt-3">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-neutral-400">Maniobra · {RATES[tipo].nombre}</span>
                  <span className="text-white font-semibold">${quote.total.toLocaleString()}</span>
                </div>
                {casetas > 0 && (
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-neutral-400 flex items-center gap-1.5"><IconoRuta className="w-3.5 h-3.5 text-orange-500" /> Casetas de Autopista (estimado)</span>
                    <span className="text-white font-semibold">${casetas.toLocaleString()}</span>
                  </div>
                )}
                <div className="flex items-center justify-between border-t border-neutral-800 pt-2">
                  <span className="text-white font-bold text-sm">Total</span>
                  <span className="text-orange-500 font-bold">${(quote.total + casetas).toLocaleString()} <span className="text-neutral-500 text-xs font-normal">MXN + IVA</span></span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="relative bg-neutral-900 z-[600] p-5">
        <div className="w-full bg-neutral-800 rounded-full h-2 mb-4 overflow-hidden">
          <div className={`h-full rounded-full transition-all duration-150 ${fase === "captura" ? "bg-amber-400 towz-glow w-full" : "bg-orange-500"}`}
            style={fase === "captura" ? {} : { width: `${barraProgreso}%` }} />
        </div>

        <div className="flex items-center gap-3 mb-4 rounded-xl border border-dashed border-neutral-700 px-4 py-3">
          <div className="flex-1 min-w-0">
            <div className="text-neutral-400 text-xs font-semibold">Datos del conductor</div>
            {operador ? (
              <div className="text-white text-xs mt-0.5 truncate">
                {operador.nombre_pila} · {unidad?.numero_economico || ""} · {unidad?.placas || ""}
              </div>
            ) : (
              <div className="text-neutral-600 text-[10px] mt-0.5">Esperando asignación de TOWZ Drive</div>
            )}
          </div>
          <BotonChat onClick={() => onAbrirChat?.()} noLeidos={chatNoLeidos} />
        </div>

        <div className="flex gap-3">
          <button onClick={compartir} className="flex-1 h-12 rounded-xl bg-neutral-800 border border-orange-900/50 text-neutral-200 text-sm font-semibold flex items-center justify-center gap-2">
            <Share2 className="w-4 h-4" /> Compartir Viaje
          </button>
          <button onClick={alternarDesglose} title="Ver el desglose de tu viaje" className="flex-1 h-12 rounded-xl bg-neutral-800 border border-orange-900/50 text-neutral-200 text-sm font-semibold flex items-center justify-center gap-2">
            <FileText className="w-4 h-4" /> {km} km · ${quote.total.toLocaleString()}
          </button>
        </div>
        {onCancelar && fase !== "finalizando" && (
          <button onClick={onCancelar}
            className="w-full h-12 mt-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-400 text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition">
            <AlertTriangle className="w-4 h-4" /> Cancelar Viaje
          </button>
        )}
      </div>
    </div>
  );
}
function Done({ quote, folio, rating, setRating, onRestart, onCalificar, mostrarFactura = true }: any) {
  const [facturaSolicitada, setFacturaSolicitada] = useState(false);
  const [resenaEnviada, setResenaEnviada] = useState(false);
  return (
    <div className="flex-1 flex flex-col items-center px-5 pt-14 pb-5 text-center relative">
      <img src="/towz-logo.png" alt="TOWZ" className="w-40 h-40 object-contain mt-14 shrink-0" />
      <div className="flex-1 flex flex-col items-center justify-center w-full">
        <div className="w-20 h-20 rounded-full bg-green-500/15 flex items-center justify-center mb-6 towz-check-fly">
          <CheckCircle2 className="w-10 h-10 text-green-500" />
        </div>
        <h2 className="text-white font-bold text-2xl mb-2">Servicio Completado</h2>
        <p className="text-neutral-400 text-sm mb-2">Folio <span className="text-orange-500 font-mono font-semibold">{folio || "—"}</span></p>
        <p className="text-white font-bold text-lg">Total cobrado: ${peso(quote.total)} MXN</p>
        {/* Oculto por ahora: el envío del recibo en PDF por correo no está construido y falta confirmarlo con la gerencia.
            Texto original: "Recibo y documentación del servicio (PDF con orden de servicio y fotografías) enviados a tu correo electrónico" */}
        <div className="mb-8" />

        <div className="flex gap-3 mb-3">
          {[1, 2, 3, 4, 5].map(n => (
            <button key={n} onClick={() => setRating(n)}>
              <Star className={`w-9 h-9 ${n <= rating ? "text-amber-400 fill-amber-400" : "text-neutral-700"}`} />
            </button>
          ))}
        </div>
        <button onClick={async () => { try { await onCalificar(rating); } catch { /* ya calificada */ } setResenaEnviada(true); }} disabled={rating === 0 || resenaEnviada}
          className={`h-11 px-6 rounded-xl text-sm font-semibold border transition disabled:opacity-40 ${
            resenaEnviada ? "bg-green-500/10 border-green-500/40 text-green-400" : "bg-neutral-800 border-orange-900/50 text-white"}`}>
          {resenaEnviada ? "¡Reseña Enviada, Gracias!" : "Enviar Reseña"}
        </button>
      </div>

      <div className="w-full space-y-3 mt-auto pt-8 shrink-0">
        <button onClick={onRestart} className={`${BTN} bg-orange-500 text-neutral-950 shadow-lg shadow-orange-500/25 uppercase tracking-wide`}>
          <Truck className="w-5 h-5" /> Nuevo Servicio
        </button>
        {mostrarFactura && (
          <button onClick={() => setFacturaSolicitada(true)} disabled={facturaSolicitada}
            className={`${BTN} uppercase tracking-wide border-2 ${
              facturaSolicitada ? "bg-green-500/10 border-green-500/40 text-green-400" : "bg-transparent border-neutral-600 text-white hover:border-orange-500/60"}`}>
            <FileText className="w-5 h-5" />
            {facturaSolicitada ? "Factura Solicitada" : "Solicitar Factura"}
          </button>
        )}
        {mostrarFactura && facturaSolicitada && (
          <p className="text-neutral-500 text-[10px] leading-snug max-w-[280px] mx-auto">
            Tu solicitud pasa al panel de TOWZ Central: al no expedirse por el API, la factura se elabora a mano y llega a tu correo.
          </p>
        )}
      </div>
    </div>
  );
}
function VentanaPaypal({ onCerrar }: { onCerrar: () => void }) {
  const [correo, setCorreo] = useState("");
  const [password, setPassword] = useState("");
  const [fase, setFase] = useState<"form" | "conectando" | "pendiente">("form");
  const listo = CORREO_OK.test(correo) && !/\s/.test(correo) && password.length >= 1;
  const inputWeb = "w-full h-12 rounded-lg bg-white border border-neutral-300 px-4 text-neutral-900 text-sm placeholder:text-neutral-400 outline-none focus:border-[#009CDE] transition-colors";
  return (
    <div className="absolute inset-0 z-[960] bg-neutral-950/70 backdrop-blur-sm flex items-center justify-center p-8" onClick={onCerrar}>
      <div className="bg-white rounded-2xl p-7 w-full max-w-xs" onClick={e => e.stopPropagation()}>
        {/* Marca PayPal (azules oficiales) */}
        <div className="text-center mb-5 select-none">
          <span className="text-[26px] font-extrabold italic tracking-tight"><span className="text-[#003087]">Pay</span><span className="text-[#009CDE]">Pal</span></span>
        </div>
        {fase === "form" && (
          <>
            <div className="space-y-3">
              <input type="email" value={correo} onChange={e => setCorreo(e.target.value)}
                placeholder="Correo electrónico" autoComplete="email" className={inputWeb} />
              <input type="password" value={password} onChange={e => setPassword(e.target.value)}
                placeholder="Contraseña" autoComplete="current-password" className={inputWeb} />
            </div>
            <button disabled={!listo}
              onClick={() => { if (!listo) return; setFase("conectando"); setTimeout(() => setFase("pendiente"), 1800); }}
              className={`w-full h-12 rounded-full mt-5 bg-[#009CDE] text-white font-bold text-sm transition active:scale-95${!listo ? " opacity-40" : ""}`}>
              Iniciar Sesión
            </button>
            <p className="text-neutral-400 text-[11px] text-center mt-4">Ventana segura del proveedor · paypal.com</p>
          </>
        )}
        {fase === "conectando" && (
          <div className="flex flex-col items-center py-4">
            <div className="text-neutral-700 font-semibold text-sm">Conectando con PayPal…</div>
            <Loader2 className="w-5 h-5 text-[#009CDE] animate-spin mt-3" />
          </div>
        )}
        {fase === "pendiente" && (
          <div className="text-center">
            <div className="text-neutral-800 font-bold">Conexión casi lista</div>
            <p className="text-neutral-500 text-xs mt-2 leading-relaxed">
              La conexión oficial con el API de PayPal aún no está activa — tu cuenta
              se vinculará en cuanto esté lista.
            </p>
            <button onClick={onCerrar}
              className="w-full h-12 rounded-full mt-5 bg-[#009CDE] text-white font-bold text-sm transition active:scale-95">
              Entendido
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* Ventana flotante para AGREGAR TARJETA de crédito o débito — la tokenización queda
   PENDIENTE de la conexión del API del procesador (Conekta u otro por definir);
   la captura y validación local ya están listas */
function VentanaTarjeta({ onCerrar, onToken, guardando }: {
  onCerrar: () => void;
  onToken?: (token: string, guardar: boolean) => void;     // pagar el viaje con esta tarjeta
  guardando?: (token: string) => Promise<void>;            // solo guardarla en el perfil
}) {
  const [guardar, setGuardar] = useState(false);
  const [numero, setNumero] = useState("");
  const [vence, setVence] = useState("");
  const [cvv, setCvv] = useState("");
  const [nombre, setNombre] = useState("");
  const [pendiente, setPendiente] = useState(false);
  const [procesando, setProcesando] = useState(false);
  const [errorTarjeta, setErrorTarjeta] = useState("");
  const pagar = async () => {
    if (!onToken && !guardando) return;
    const [mes, aa] = vence.split("/");
    setProcesando(true); setErrorTarjeta("");
    try {
      const token = await tokenizarTarjeta({ numero, nombre, mes, anio: "20" + aa, cvc: cvv });
      if (guardando) { await guardando(token); onCerrar(); }
      else onToken?.(token, guardar);
    }
    catch (e) { setErrorTarjeta(e instanceof ApiError ? mensajeError(e) : e instanceof Error ? e.message : "No pudimos validar la tarjeta."); setProcesando(false); }
  };
  const dig = numero.replace(/\D/g, "");
  const listo = dig.length >= 15 && /^\d{2}\/\d{2}$/.test(vence) && cvv.length >= 3 && nombre.trim().length >= 3;
  const inputCls = "w-full h-12 rounded-xl bg-white/[.07] border border-white/10 px-4 text-white text-sm placeholder:text-white/25 outline-none focus:border-[#FF6B00]/60 transition-colors";
  const fmtNum = (v: string) => v.replace(/\D/g, "").slice(0, 16).replace(/(\d{4})(?=\d)/g, "$1 ");
  const fmtVence = (v: string) => { const d = v.replace(/\D/g, "").slice(0, 4); return d.length > 2 ? d.slice(0, 2) + "/" + d.slice(2) : d; };
  return (
    <div className="absolute inset-0 z-[960] bg-neutral-950/70 backdrop-blur-sm flex items-center justify-center p-8" onClick={onCerrar}>
      <div className="bg-neutral-900 border border-orange-900/60 rounded-3xl p-6 w-full max-w-xs" onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-2.5 mb-1.5">
          <CreditCard className="w-5 h-5 text-orange-500 shrink-0" />
          <div className="text-white font-bold">{onToken ? "Pagar con tarjeta" : "Agregar Tarjeta"}</div>
          <div className="ml-auto"><BanderasTarjeta /></div>
        </div>
        <p className="text-neutral-500 text-[11px] mb-4 leading-snug">
          {onToken ? "Se aparta el monto en tu tarjeta y el cobro se hace al terminar el viaje" : guardando ? "Se guarda de forma segura: solo verás los últimos 4 dígitos" : "Crédito o Débito · procesada de forma segura"}
        </p>
        {!pendiente ? (
          <>
            <div className="space-y-3">
              <input inputMode="numeric" value={numero} onChange={e => setNumero(fmtNum(e.target.value))}
                placeholder="Número de tarjeta" className={inputCls} />
              <div className="flex gap-3">
                <input inputMode="numeric" value={vence} onChange={e => setVence(fmtVence(e.target.value))}
                  placeholder="MM/AA" className={inputCls} />
                <input inputMode="numeric" value={cvv} onChange={e => setCvv(e.target.value.replace(/\D/g, "").slice(0, 4))}
                  placeholder="CVV" type="password" className={inputCls} />
              </div>
              <input value={nombre} onChange={e => setNombre(e.target.value)}
                placeholder="Nombre como aparece en la tarjeta" autoComplete="cc-name" className={inputCls} />
            </div>
            {onToken && hayApi && (
              <label className="flex items-center gap-2.5 mt-4 text-neutral-300 text-xs cursor-pointer select-none">
                <input type="checkbox" checked={guardar} onChange={e => setGuardar(e.target.checked)} className="w-4 h-4 accent-[#FF6B00]" />
                Guardar esta tarjeta para mis próximos viajes
              </label>
            )}
            {errorTarjeta && <p className="text-red-400 text-xs mt-3 leading-snug">{errorTarjeta}</p>}
            <button disabled={!listo || procesando} onClick={() => { if (!listo) return; if (onToken || guardando) void pagar(); else setPendiente(true); }}
              className={`${BTN} mt-5 bg-[#FF6B00] text-neutral-950 font-semibold` + (!listo || procesando ? " opacity-40" : "")}>
              {procesando ? "Validando…" : onToken ? "Pagar con esta tarjeta" : guardando ? "Guardar tarjeta" : "Agregar Tarjeta"}
            </button>
          </>
        ) : (
          <div className="text-center">
            <div className="text-white font-bold">Conexión casi lista</div>
            <p className="text-neutral-400 text-xs mt-2 leading-relaxed">
              El guardado seguro de tarjetas se activará al conectar el API del
              procesador (Conekta u otro por definir) — tu tarjeta quedará
              tokenizada y lista para pagar.
            </p>
            <button onClick={onCerrar}
              className={`${BTN} mt-5 bg-[#FF6B00] text-neutral-950 font-semibold`}>
              Entendido
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* Al pedir con tarjeta: elegir una guardada (un toque) o usar otra. Sin tarjetas guardadas (o sin poder leerlas) se
   abre directo la ventana para escribir una nueva, como antes. */
function ElegirTarjeta({ onCerrar, onElegir }: { onCerrar: () => void; onElegir: (p: PagoElegido) => void }) {
  const [lista, setLista] = useState<TarjetaGuardada[] | null>(null);
  const [nueva, setNueva] = useState(false);
  useEffect(() => {
    let vivo = true;
    api.tarjetas()
      .then(l => { if (vivo) { setLista(l); if (!l.length) setNueva(true); } })
      .catch(() => { if (vivo) setNueva(true); });
    return () => { vivo = false; };
  }, []);
  if (nueva) return <VentanaTarjeta onCerrar={onCerrar} onToken={(token, guardar) => onElegir({ token, guardar })} />;
  return (
    <div className="absolute inset-0 z-[960] bg-neutral-950/70 backdrop-blur-sm flex items-center justify-center p-8" onClick={onCerrar}>
      <div className="bg-neutral-900 border border-orange-900/60 rounded-3xl p-6 w-full max-w-xs" onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-2.5 mb-1.5">
          <CreditCard className="w-5 h-5 text-orange-500 shrink-0" />
          <div className="text-white font-bold">Pagar con tarjeta</div>
        </div>
        <p className="text-neutral-500 text-[11px] mb-4 leading-snug">Se aparta el monto en tu tarjeta y el cobro se hace al terminar el viaje</p>
        {!lista ? (
          <div className="flex items-center justify-center gap-2 text-neutral-400 text-sm py-6"><Loader2 className="w-4 h-4 animate-spin" /> Cargando tus tarjetas…</div>
        ) : (
          <div className="space-y-2.5">
            {lista.map(t => {
              const vencida = tarjetaVencida(t);
              return (
                <button key={t.id} disabled={vencida} onClick={() => onElegir({ tarjetaId: t.id })}
                  className={`w-full flex items-center gap-3 rounded-xl px-4 h-14 bg-neutral-800 border border-orange-900/50 text-left active:scale-[0.98] transition ${vencida ? "opacity-40" : ""}`}>
                  <CreditCard className="w-5 h-5 text-orange-500 shrink-0" />
                  <span className="text-white text-sm font-semibold flex-1">{nombreTarjeta(t)}</span>
                  <span className="text-[11px] text-neutral-400 shrink-0">{vencida ? "Vencida" : venceTarjeta(t) && `Vence ${venceTarjeta(t)}`}</span>
                </button>
              );
            })}
            <button onClick={() => setNueva(true)}
              className={`${BTN} !h-12 !text-sm bg-transparent border border-orange-500/60 text-orange-400`}>Usar otra tarjeta</button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ================= PERFIL DE USUARIO (ventana flotante, disponible en todas las pantallas) ================= */
// Logo oficial de PayPal
const PaypalLogo = () => (
  <svg viewBox="0 0 24 24" className="w-5 h-5 shrink-0">
    <path fill="#003087" d="M6.6 2.5h6.3c2.5 0 4.2 1.6 4 4.1-.2 3-2.4 4.6-5.3 4.6H9l-.9 5.6H5.3L6.6 2.5z" />
    <path fill="#009CDE" d="M10 6.2h5.3c2.2 0 3.6 1.4 3.4 3.6-.2 2.6-2.1 4-4.6 4h-2.2l-.8 4.9H8.6L10 6.2z" opacity=".92" />
  </svg>
);
// Banderas de tarjeta: Visa · Mastercard · American Express (a la DERECHA del texto)
const BanderasTarjeta = () => (
  <div className="flex items-center gap-1.5">
    <svg viewBox="0 0 34 22" className="h-4 w-auto"><rect width="34" height="22" rx="3" fill="#1A1F71" /><text x="17" y="15" textAnchor="middle" fontSize="9" fontStyle="italic" fontWeight="bold" fill="#fff" fontFamily="Arial, sans-serif">VISA</text></svg>
    <svg viewBox="0 0 34 22" className="h-4 w-auto"><rect width="34" height="22" rx="3" fill="#262626" /><circle cx="14" cy="11" r="6" fill="#EB001B" /><circle cx="20" cy="11" r="6" fill="#F79E1B" fillOpacity=".85" /></svg>
    <svg viewBox="0 0 34 22" className="h-4 w-auto"><rect width="34" height="22" rx="3" fill="#2E77BC" /><text x="17" y="14" textAnchor="middle" fontSize="7" fontWeight="bold" fill="#fff" fontFamily="Arial, sans-serif">AMEX</text></svg>
  </div>
);

/* Buzón de sugerencias: el texto va al servidor y solo lo lee el superusuario en Central (Panel de control). */
function BuzonSugerencias() {
  const [abierto, setAbierto] = useState(false);
  const [texto, setTexto] = useState("");
  const [estado, setEstado] = useState<"" | "enviando" | "enviado" | "error">("");
  const enviar = async () => {
    if (!texto.trim() || estado === "enviando") return;
    setEstado("enviando");
    try { await api.enviarSugerencia(texto.trim()); setTexto(""); setEstado("enviado"); }
    catch { setEstado("error"); }
  };
  return (
    <div className="mt-3">
      <button onClick={() => { setAbierto(v => !v); setEstado(""); }}
        className="w-full h-11 rounded-xl bg-neutral-800 border border-neutral-700 text-white text-sm font-semibold active:scale-[0.98] transition">
        Buzón de sugerencias
      </button>
      {abierto && (
        <div className="mt-2 space-y-2">
          <textarea value={texto} onChange={e => { setTexto(e.target.value.slice(0, 2000)); setEstado(""); }} rows={4}
            placeholder="Cuéntanos qué podemos mejorar…"
            className="w-full rounded-xl bg-neutral-800 border border-neutral-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-orange-600" />
          <button onClick={() => void enviar()} disabled={!texto.trim() || estado === "enviando"}
            className="w-full h-10 rounded-xl bg-orange-500 text-neutral-950 text-sm font-bold disabled:opacity-50 active:scale-[0.98] transition">
            {estado === "enviando" ? "Enviando…" : "Enviar sugerencia"}
          </button>
          {estado === "enviado" && <p className="text-emerald-400 text-xs text-center">¡Gracias! Recibimos tu sugerencia.</p>}
          {estado === "error" && <p className="text-red-400 text-xs text-center">No se pudo enviar. Intenta de nuevo en un rato.</p>}
        </div>
      )}
    </div>
  );
}

function PerfilUsuario({ rfc, onGuardarRfc, cuenta, onActualizarCuenta, foto, onCambiarFoto, fotoError, onFotoError, viajeActivo = false, onCerrarSesionTotal, onClose }: {
  rfc: string | null; onGuardarRfc: (r: string) => void;
  cuenta: Cuenta; onActualizarCuenta: (c: Cuenta) => void;
  foto: string; onCambiarFoto: (f: string) => void;
  fotoError: boolean; onFotoError: () => void; // si la imagen no carga, se muestra el icono base (nunca un círculo vacío)
  viajeActivo?: boolean;
  onCerrarSesionTotal: () => void; onClose: () => void;
}) {
  // Método de pago: persiste en el dispositivo — lo usa el VIAJE (y la pantalla de
  // servicio completado: la factura automática por API solo aplica con tarjeta)
  const [metodoState, setMetodoState] = useState(() => localStorage.getItem("towz_metodo_pago") || "efectivo");
  const setMetodo = (m: string) => { setMetodoState(m); localStorage.setItem("towz_metodo_pago", m); };
  const metodo = metodoState;
  // Tarjetas guardadas en el servidor (solo marca, últimos 4 y vencimiento)
  const [tarjetas, setTarjetas] = useState<TarjetaGuardada[]>([]);
  const [quitando, setQuitando] = useState<number | null>(null);   // 1er toque en "Quitar" → pide confirmar
  const [errorTarjetas, setErrorTarjetas] = useState("");
  const recargarTarjetas = useCallback(async () => { try { setTarjetas(await api.tarjetas()); } catch { /* sin servidor o sin permiso: la lista queda vacía */ } }, []);
  useEffect(() => {
    if (!hayApi || !metodoPagoActivo("tarjeta")) return;
    let vivo = true;
    api.tarjetas().then(l => { if (vivo) setTarjetas(l); }).catch(() => { /* sin servidor o sin permiso: la lista queda vacía */ });
    return () => { vivo = false; };
  }, []);
  const quitarTarjeta = async (id: number) => {
    setErrorTarjetas("");
    try { await api.borrarTarjeta(id); setQuitando(null); await recargarTarjetas(); }
    catch (e) { setQuitando(null); setErrorTarjetas(mensajeError(e)); }
  };
  const [editando, setEditando] = useState(false);
  // Confirmación de correo (cuentas con correo + contraseña): si el correo aún no
  // está confirmado se ofrece AQUÍ y en cualquier parte de la app donde aparezca
  const [confirmandoCorreo, setConfirmandoCorreo] = useState(false);
  const [correoConf, setCorreoConf] = useState(true) // el servidor solo deja entrar con el correo ya confirmado;
  // Historial de Viajes: ventana flotante que REEMPLAZA al perfil (su propio
  // botón Listo regresa al perfil; el Listo del perfil regresa a la app)
  const [viendoHistorial, setViendoHistorial] = useState(false);
  const [viajes, setViajes] = useState<ViajeHistorialApi[] | null>(null);   // null = cargando
  const [facturando, setFacturando] = useState<ViajeHistorialApi | null>(null);
  useEffect(() => {
    if (!viendoHistorial || !hayApi) return;
    let vivo = true;
    api.historial().then(l => { if (vivo) setViajes(l.filter(o => o.estatus === "completada" || o.estatus === "cancelada").sort((a, b) => b.ts_solicitud.localeCompare(a.ts_solicitud))); })
      .catch(() => { if (vivo) setViajes([]); });
    return () => { vivo = false; };
  }, [viendoHistorial]);
  const [conectandoRed, setConectandoRed] = useState<"google" | "apple" | "facebook" | null>(null);
  const [conectandoPaypal, setConectandoPaypal] = useState(false);   // ventana web de PayPal
  const [agregandoTarjeta, setAgregandoTarjeta] = useState(false);   // ventana de tarjeta
  const [armarCierre, setArmarCierre] = useState<string | null>(null);     // 1er clic: "Conectada" → "Cerrar Sesión"
  const [armarSalir, setArmarSalir] = useState(false);                       // botón fijo "Cerrar sesión": 1er toque arma, 2º confirma
  const [confirmarCierre, setConfirmarCierre] = useState<string | null>(null); // 2do clic: confirmación flotante
  // Nombre y foto: cuentas de CORREO (empresas/dependencias) muestran el nombre del
  // contacto responsable capturado en el alta (dato real, no simulación); cuentas
  // SOCIALES toman nombre y foto del perfil social. Con la simulación de usuario
  // Sin datos de ejemplo — su lugar espera al servidor
  const USUARIO = { nombre: cuenta.nombre || "Usuario TOWZ", foto: foto || "", red: "" };
  const esCuentaCorreo = cuenta.metodo === "correo";
  const [correo, setCorreo] = useState(cuenta.correo);
  const [telefono, setTelefono] = useState(cuenta.telefono);
  const [rfcInput, setRfcInput] = useState("");
  const [nombreEdit, setNombreEdit] = useState(cuenta.nombre ?? "");
  const [puestoEdit, setPuestoEdit] = useState(cuenta.puesto ?? "");
  const fileFotoRef = useRef<HTMLInputElement>(null);
  // Carga de fotografía desde el dispositivo (galería / archivos)
  const cargarFoto = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => { if (typeof reader.result === "string") onCambiarFoto(reader.result); };
    reader.readAsDataURL(file);
  };
  // Todas las cuentas (con cualquiera o con varias redes) guardan SIEMPRE los mismos datos
  // en la base de datos de la app — el perfil no depende de la red con la que entres
  // La red con la que se inició sesión (google/apple/facebook); cuentas de correo inician sin redes
  const metodoLogin = localStorage.getItem("towz_login_metodo") || "";
  const RED_NOMBRE: Record<string, string> = { google: "Google", apple: "Apple", facebook: "Facebook" };
  const redActual = RED_NOMBRE[metodoLogin] || "";
  const [conectadas, setConectadas] = useState<Set<string>>(new Set(redActual ? [metodoLogin] : []));
  const rfcValido = validarRFC(rfcInput).valido;

  // Métodos de pago: SOLO aparecen los que TOWZ Central ya ligó (tarjeta →
  // Conekta, PayPal → su conexión OAuth). Efectivo siempre disponible. Si una
  // conexión no está activa en Central, el método NO es seleccionable aquí.
  const METODOS = ([
    { id: "tarjeta", nombre: "Crédito o Débito", desc: "Procesado de forma segura" },
    { id: "paypal", nombre: "PayPal", desc: "Cargo con tu cuenta PayPal" },
    { id: "efectivo", nombre: "Efectivo", desc: "Paga directamente al conductor" },
  ] as const).filter(m => metodoPagoActivo(m.id));
  // Si el método guardado ya no está disponible (Central lo desactivó), cae a efectivo
  useEffect(() => { if (!metodoPagoActivo(metodoState as "tarjeta" | "paypal" | "efectivo")) setMetodo("efectivo"); }, []);
  // Redes sociales: SOLO las que Central activó — ocultas hasta entonces
  const REDES = ([
    { id: "google", nombre: "Google", Logo: GoogleLogo },
    { id: "apple", nombre: "Apple", Logo: AppleLogo },
    { id: "facebook", nombre: "Facebook", Logo: FacebookLogo },
  ] as const).filter(r => proveedorSocialActivo(r.id));

  const guardar = () => {
    if (!rfc && rfcValido) onGuardarRfc(rfcInput.trim().toUpperCase());
    // Si el correo CAMBIÓ en una cuenta de correo, el nuevo correo requiere confirmación
    if (cuenta.metodo === "correo" && correo.trim().toLowerCase() !== cuenta.correo.trim().toLowerCase()) setCorreoConf(true);
    onActualizarCuenta({ ...cuenta, correo, telefono,
      nombre: nombreEdit.trim() || cuenta.nombre, puesto: puestoEdit.trim() });
    setEditando(false);
  };

  // Cierre de sesión de una red: si era la ÚNICA conectada, se cierra toda la sesión y
  // se regresa al login; si hay más redes conectadas, la sesión y los datos se mantienen
  const cerrarRed = (id: string) => {
    const restantes = new Set(conectadas);
    restantes.delete(id);
    setConfirmarCierre(null); setArmarCierre(null);
    if (restantes.size === 0) { onCerrarSesionTotal(); return; }
    setConectadas(restantes);
  };

  // Ventana flotante del HISTORIAL DE VIAJES: reemplaza por completo al perfil.
  // En producción este historial (requisitos y maniobras de cada servicio) lo guarda
  // el SERVIDOR y es accesible para el usuario y para el portal de TOWZ Central.
  if (viendoHistorial) return (
    <div className="absolute inset-0 z-[900] bg-neutral-950/70 backdrop-blur-sm flex items-end justify-center" onClick={() => setViendoHistorial(false)}>
      <div className="w-full bg-neutral-900 rounded-t-3xl p-6 max-h-[88%] overflow-y-auto towz-noscroll" onClick={e => e.stopPropagation()}>
        <div className="w-10 h-1 bg-neutral-600 rounded-full mx-auto mb-5" />
        <div className="flex items-center gap-3 mb-1">
          <div className="w-10 h-10 rounded-xl bg-orange-500/15 flex items-center justify-center shrink-0">
            <History className="w-5 h-5 text-orange-500" />
          </div>
          <div className="text-white font-bold text-lg">Historial de Viajes</div>
        </div>
        <div className="space-y-3 mt-4">
          {viajes === null && hayApi && <p className="text-neutral-500 text-xs text-center py-4">Cargando…</p>}
          {(viajes ?? []).length === 0 && viajes !== null && (
            <p className="text-neutral-500 text-xs text-center py-4">Aún no tienes ningún viaje.</p>
          )}
          {(viajes ?? []).map(v => {
            const cancelado = v.estatus === "cancelada";
            const fecha = new Date(v.ts_fin ?? v.ts_solicitud).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });
            const km = v.distancia_estimada_km != null ? Number(v.distancia_estimada_km) : null;
            const monto = cancelado ? Number(v.cancelacion_cargo ?? 0) : Number(v.total_final);
            return (
              <div key={v.id} className="bg-neutral-800/60 border border-orange-900/40 rounded-2xl p-3.5 flex items-center gap-3 text-left">
                <div className="w-9 h-9 rounded-xl bg-orange-500/15 flex items-center justify-center shrink-0">
                  <Truck className="w-4 h-4 text-orange-500" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-white text-xs font-semibold">{fecha}{v.operador_info ? ` · ${v.operador_info.nombre_pila}` : ""}{cancelado ? " · Cancelado" : ""}</div>
                  <div className="text-neutral-400 text-[10px] mt-0.5 truncate">{v.origen_direccion} → {v.destino_direccion}</div>
                  <div className="text-neutral-500 text-[10px] mt-0.5">{v.folio_global ?? ""}{km != null && !Number.isNaN(km) ? ` · ${km.toFixed(1)} km` : ""} · ${monto.toLocaleString("es-MX", { minimumFractionDigits: 2 })} MXN{v.calificacion_estrellas ? ` · ${"★".repeat(v.calificacion_estrellas)}` : ""}</div>
                </div>
                {!cancelado && <button className="text-orange-400 text-[11px] font-semibold shrink-0 px-2 h-8" onClick={() => setFacturando(v)}>Factura</button>}
              </div>
            );
          })}
        </div>
        {facturando && <FacturaViaje ordenId={facturando.id} folio={facturando.folio_global ?? ""} rfcInicial={rfcInput || (cuenta.rfc ?? "")} nombreInicial={nombreEdit} onCerrar={() => setFacturando(null)} />}
        {/* Listo del historial: cierra esta ventana y REGRESA AL PERFIL (todo queda como estaba) */}
        <button onClick={() => setViendoHistorial(false)} className={`${BTN} mt-6 bg-orange-500 text-neutral-950 shadow-lg shadow-orange-500/25`}>Listo</button>
      </div>
    </div>
  );

  return (
    <div className="absolute inset-0 z-[900] bg-neutral-950/70 backdrop-blur-sm flex items-end justify-center" onClick={onClose}>
      <div className="w-full bg-neutral-900 rounded-t-3xl p-6 max-h-[88%] overflow-y-auto towz-noscroll" onClick={e => e.stopPropagation()}>
        <div className="w-10 h-1 bg-neutral-600 rounded-full mx-auto mb-5" />

        {/* Información básica — el nombre se extrae del perfil social;
            la fotografía puede reemplazarse con una imagen del dispositivo */}
        <div className="flex items-center gap-4 mb-4">
          <div className="relative shrink-0">
            {/* Foto: cuentas SOCIALES traen la del perfil (simulación); cuentas de
                CORREO solo muestran foto si el usuario cargó una desde su dispositivo;
                sin foto (o con la simulación apagada) se muestra el icono base */}
            {(!!foto && !fotoError) ? (
              <img src={foto} alt={USUARIO.nombre}
                className="w-16 h-16 rounded-full object-cover border-2 border-orange-500/60 bg-neutral-700"
                onError={onFotoError} />
            ) : (
              <div className="w-16 h-16 rounded-full border-2 border-orange-500/60 bg-neutral-700 flex items-center justify-center">
                <UserRound className="w-7 h-7 text-neutral-500" />
              </div>
            )}
            {/* Lápiz para editar la foto: solo aparece en modo edición */}
            {editando && (
              <button onClick={() => fileFotoRef.current?.click()} title="Cambiar fotografía"
                className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-full bg-orange-500 border-2 border-neutral-900 flex items-center justify-center shadow-lg active:scale-90 transition">
                <Pencil className="w-3 h-3 text-neutral-950" />
              </button>
            )}
            <input ref={fileFotoRef} type="file" accept="image/*" className="hidden"
              onChange={e => { cargarFoto(e.target.files?.[0]); e.target.value = ""; }} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-white font-bold text-lg truncate">{USUARIO.nombre}</div>
            <div className="text-neutral-400 text-xs truncate">{correo}</div>
            <div className="text-neutral-400 text-xs">{telefono}</div>
          </div>
        </div>
        {/* Cuentas de empresa/dependencia: el icono del tipo de cuenta ACOMPAÑADO del
            NOMBRE de la empresa/negocio/dependencia, debajo del nombre del usuario;
            cuentas sociales: nombre vinculado a la red (sin leyenda de fotografía) */}
        {esCuentaCorreo ? (
          <p className="mb-4 flex items-center gap-1.5 min-w-0" title={cuenta.tipoCuenta === "gobierno" ? "Cuenta de dependencia gubernamental" : "Cuenta de empresa"}>
            {cuenta.tipoCuenta === "gobierno" ? <Landmark className="w-3.5 h-3.5 text-orange-500 shrink-0" /> : <Building2 className="w-3.5 h-3.5 text-orange-500 shrink-0" />}
            {cuenta.empresa && <span className="text-orange-200/90 text-xs font-semibold truncate">{cuenta.empresa}</span>}
          </p>
        ) : (
          <p className="text-neutral-500 text-[11px] leading-snug mb-4 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-green-500 shrink-0" />
            Nombre vinculado a tu cuenta de {redActual || "la red social"}
          </p>
        )}

        {/* Confirmación de correo: TODOS los usuarios muestran su estatus. Las cuentas
            sociales traen el correo YA verificado por el proveedor (línea verde);
            las de correo + contraseña muestran el aviso ámbar mientras falte confirmar */}
        {cuenta.metodo !== "correo" || correoConf ? (
          <p className="text-green-400/90 text-[11px] leading-snug mb-4 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" /> Correo electrónico confirmado
          </p>
        ) : (
          <button onClick={() => setConfirmandoCorreo(true)}
            className="w-full mb-4 rounded-xl bg-amber-500/10 border border-amber-500/50 px-4 py-3 flex items-center gap-3 text-left active:scale-[0.98] transition">
            <Mail className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="flex-1 min-w-0">
              <span className="block text-amber-300 text-xs font-bold">Confirma tu correo electrónico</span>
              <span className="block text-neutral-400 text-[10px] leading-snug mt-0.5">Te enviamos un enlace de confirmación a {cuenta.correo}</span>
            </span>
            <ChevronRight className="w-4 h-4 text-amber-400 shrink-0" />
          </button>
        )}

        <button onClick={() => setEditando(e => !e)}
          className={`w-full h-11 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2 mb-4 active:scale-[0.98] transition ${editando ? "bg-orange-500/15 border-orange-500 text-white" : "bg-neutral-800 border-orange-900/50 text-white"}`}>
          <Pencil className="w-4 h-4 text-orange-500" /> {editando ? "Cerrar Edición" : "Editar Perfil"}
        </button>

        {/* Edición expandible: TODA la información de la cuenta. Editables: nombre del
            contacto, puesto, correo y teléfono. BLOQUEADOS (requieren autorización de
            TOWZ Central — se piden al correo en pantalla): razón social / nombre de la
            dependencia y RFC */}
        {editando && (
          <div className="bg-neutral-800/60 border border-orange-900/40 rounded-2xl p-4 mb-6 space-y-3">
            {esCuentaCorreo && (
              <>
                <div>
                  <label className="text-neutral-400 text-[10px] uppercase font-semibold">Nombre del contacto responsable</label>
                  <input value={nombreEdit} onChange={e => setNombreEdit(e.target.value)}
                    className="mt-1 w-full bg-neutral-900 border border-orange-900/50 rounded-xl px-3 py-2.5 text-white text-sm outline-none focus:border-orange-500" />
                </div>
                <div>
                  <label className="text-neutral-400 text-[10px] uppercase font-semibold">Puesto del contacto</label>
                  <input value={puestoEdit} onChange={e => setPuestoEdit(e.target.value)}
                    className="mt-1 w-full bg-neutral-900 border border-orange-900/50 rounded-xl px-3 py-2.5 text-white text-sm outline-none focus:border-orange-500" />
                </div>
                {cuenta.empresa && (
                  <div>
                    <label className="text-neutral-400 text-[10px] uppercase font-semibold">{cuenta.tipoCuenta === "gobierno" ? "Nombre de la dependencia" : "Razón social"}</label>
                    <input value={cuenta.empresa} disabled
                      className="mt-1 w-full bg-neutral-900/50 border border-neutral-700 rounded-xl px-3 py-2.5 text-neutral-500 text-sm outline-none cursor-not-allowed" />
                    <p className="text-neutral-500 text-[10px] leading-snug mt-1.5">
                      {cuenta.tipoCuenta === "gobierno" ? "El nombre de la dependencia" : "La razón social"} no puede modificarse desde la app — requiere autorización de TOWZ Central. Solicítala a <span className="text-orange-400">facturacion@towz.mx</span>
                    </p>
                  </div>
                )}
              </>
            )}
            <div>
              <label className="text-neutral-400 text-[10px] uppercase font-semibold">Correo electrónico</label>
              <input value={correo} onChange={e => setCorreo(e.target.value)} type="email"
                className="mt-1 w-full bg-neutral-900 border border-orange-900/50 rounded-xl px-3 py-2.5 text-white text-sm outline-none focus:border-orange-500" />
            </div>
            <div>
              <label className="text-neutral-400 text-[10px] uppercase font-semibold">Teléfono de contacto</label>
              <input value={telefono} onChange={e => setTelefono(e.target.value.replace(/\D/g, ""))} type="tel" inputMode="numeric" pattern="[0-9]*" maxLength={10}
                className="mt-1 w-full bg-neutral-900 border border-orange-900/50 rounded-xl px-3 py-2.5 text-white text-sm outline-none focus:border-orange-500" />
            </div>
            <div>
              <label className="text-neutral-400 text-[10px] uppercase font-semibold">RFC <span className="normal-case font-normal">(opcional · requerido para facturar)</span></label>
              {rfc ? (
                <>
                  <input value={rfc} disabled
                    className="mt-1 w-full bg-neutral-900/50 border border-neutral-700 rounded-xl px-3 py-2.5 text-neutral-500 text-sm outline-none cursor-not-allowed" />
                  <p className="text-neutral-500 text-[10px] leading-snug mt-1.5">
                    Tu RFC no puede modificarse desde la app. Para cambiarlo envía una solicitud a <span className="text-orange-400">facturacion@towz.mx</span>
                  </p>
                </>
              ) : (
                <>
                  <input value={rfcInput} onChange={e => setRfcInput(e.target.value.toUpperCase())} placeholder="XAXX010101000" maxLength={13}
                    className="mt-1 w-full bg-neutral-900 border border-orange-900/50 rounded-xl px-3 py-2.5 text-white text-sm outline-none focus:border-orange-500 font-mono uppercase" />
                  <p className="text-neutral-500 text-[10px] leading-snug mt-1.5">
                    Una vez registrado no podrá cambiarse desde la app (solo por solicitud por correo).
                    {rfcInput.length > 0 && !rfcValido && <span className="text-amber-400"> Formato de RFC no válido.</span>}
                  </p>
                </>
              )}
            </div>
            <button onClick={guardar} disabled={!rfc && rfcInput.length > 0 && !rfcValido}
              className="w-full h-10 rounded-xl bg-orange-500 text-neutral-950 text-sm font-bold disabled:opacity-40 active:scale-[0.98] transition">
              Guardar Cambios
            </button>
          </div>
        )}

        {/* Métodos de pago */}
        <label className="text-neutral-400 text-xs font-semibold uppercase tracking-wider">Método de pago</label>
        <div className="mt-2 space-y-3">
          {METODOS.map(m => (
            <button key={m.id} onClick={() => setMetodo(m.id)}
              className={`w-full flex items-center gap-3 rounded-xl px-4 h-14 border text-left transition active:scale-[0.98] ${metodo === m.id ? "bg-orange-500/15 border-orange-500" : "bg-neutral-800 border-orange-900/50"}`}>
              {m.id === "paypal" ? <PaypalLogo />
                : m.id === "tarjeta" ? <CreditCard className={`w-5 h-5 shrink-0 ${metodo === m.id ? "text-orange-500" : "text-neutral-500"}`} />
                : <Banknote className="w-5 h-5 shrink-0 text-green-500" />}
              <div className="min-w-0 flex-1">
                <div className="text-white text-sm font-semibold">{m.nombre}</div>
                <div className="text-neutral-500 text-[11px]">{m.desc}</div>
              </div>
              {/* Banderas DESPUÉS del texto: el texto queda centrado como en los demás botones */}
              {m.id === "tarjeta" && <div className="shrink-0"><BanderasTarjeta /></div>}
              <div className={`w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center ${metodo === m.id ? "border-orange-500" : "border-neutral-600"}`}>
                {metodo === m.id && <div className="w-2 h-2 rounded-full bg-orange-500" />}
              </div>
            </button>
          ))}
        </div>

        {/* Conectar redes sociales: solo las que TOWZ Central haya activado;
            si ninguna está conectada en Central, la sección completa se oculta */}
        {REDES.length > 0 && (<>
        <label className="text-neutral-400 text-xs font-semibold uppercase tracking-wider block mt-6">Cuentas conectadas</label>
        <p className="text-neutral-500 text-[11px] mb-2 mt-1">Vincula hasta tres cuentas para iniciar sesión con cualquiera.</p>
        {viajeActivo && (
          <p className="text-amber-400/90 text-[11px] mb-2 mt-1 leading-snug">
            Durante un viaje activo no puedes cerrar sesión ni desconectar cuentas.
          </p>
        )}
        <div className="space-y-3">
          {REDES.map(r => {
            const activa = conectadas.has(r.id);
            const bloqueada = activa && viajeActivo; // no desconectar durante un viaje
            return (
              <div key={r.id} className="flex items-center gap-3 rounded-xl px-4 h-14 bg-neutral-800 border border-orange-900/50">
                {/* Iconos del mismo tamaño; Apple en blanco y Facebook en su azul oficial */}
                <span className={`w-6 h-6 flex items-center justify-center shrink-0 ${r.id === "apple" ? "text-white" : r.id === "facebook" ? "text-[#1877F2]" : ""}`}><r.Logo /></span>
                <span className="text-white text-sm font-semibold flex-1">{r.nombre}</span>
                {/* Conectada → (clic) → Cerrar sesión → (clic) → confirmación flotante
                    (bloqueado mientras haya un viaje activo) */}
                <button onClick={() => {
                  if (bloqueada) return;
                  if (!activa) setConectandoRed(r.id as any);
                  else if (armarCierre !== r.id) setArmarCierre(r.id);
                  else setConfirmarCierre(r.id);
                }}
                  className={`text-xs font-bold w-[104px] py-1.5 rounded-full transition active:scale-95 text-center shrink-0 ${
                    !activa ? "bg-orange-500 text-neutral-950"
                    : bloqueada ? "bg-green-500/10 text-green-400/50 border border-green-500/20 cursor-not-allowed"
                    : armarCierre === r.id ? "bg-red-500/15 text-red-400 border border-red-500/40"
                    : "bg-green-500/15 text-green-400 border border-green-500/40"}`}>
                  {!activa ? "Conectar" : armarCierre === r.id && !bloqueada ? "Cerrar Sesión" : "Conectada"}
                </button>
              </div>
            );
          })}
        </div>
        </>)}

        {/* Cuentas de PAGO: solo las que TOWZ Central ya ligó — PayPal abre su
            ventana del proveedor; la tarjeta cobra vía Conekta. Si Central no ha
            conectado ningún procesador, esta sección NO aparece */}
        {(metodoPagoActivo("paypal") || metodoPagoActivo("tarjeta")) && (
        <div className="space-y-3 mt-5">
          {metodoPagoActivo("paypal") && (
          <div className="flex items-center gap-3 rounded-xl px-4 h-14 bg-neutral-800 border border-orange-900/50">
            <span className="w-6 h-6 flex items-center justify-center shrink-0"><PaypalLogo /></span>
            <span className="text-white text-sm font-semibold flex-1">Cuenta de PayPal</span>
            <button onClick={() => setConectandoPaypal(true)}
              className="text-xs font-bold w-[104px] py-1.5 rounded-full transition active:scale-95 text-center shrink-0 bg-orange-500 text-neutral-950">
              Conectar
            </button>
          </div>
          )}
          {metodoPagoActivo("tarjeta") && (
          <div className="flex items-center gap-3 rounded-xl px-4 h-14 bg-neutral-800 border border-orange-900/50">
            <span className="w-6 h-6 flex items-center justify-center shrink-0 text-orange-500"><CreditCard className="w-5 h-5" /></span>
            <span className="text-white text-sm font-semibold flex-1">Crédito o Débito</span>
            <button onClick={() => setAgregandoTarjeta(true)}
              className="text-xs font-bold w-[104px] py-1.5 rounded-full transition active:scale-95 text-center shrink-0 bg-orange-500 text-neutral-950">
              Agregar
            </button>
          </div>
          )}
          {/* Con servidor: las tarjetas guardadas (marca y últimos 4; el número no se conserva) */}
          {hayApi && metodoPagoActivo("tarjeta") && tarjetas.map(t => (
            <div key={t.id} className="flex items-center gap-3 rounded-xl px-4 h-12 bg-neutral-800/60 border border-orange-900/30">
              <span className="text-white text-sm flex-1">{nombreTarjeta(t)}{venceTarjeta(t) && <span className={`ml-2 text-[11px] ${tarjetaVencida(t) ? "text-red-400" : "text-neutral-500"}`}>{tarjetaVencida(t) ? "Vencida" : `Vence ${venceTarjeta(t)}`}</span>}</span>
              <button disabled={viajeActivo} onClick={() => (quitando === t.id ? void quitarTarjeta(t.id) : setQuitando(t.id))}
                className={`text-xs font-bold px-3 py-1.5 rounded-full transition active:scale-95 shrink-0 ${viajeActivo ? "opacity-40" : ""} ${quitando === t.id ? "bg-red-500/15 text-red-400 border border-red-500/40" : "bg-neutral-700 text-neutral-200"}`}>
                {quitando === t.id ? "¿Seguro?" : "Quitar"}
              </button>
            </div>
          ))}
          {errorTarjetas && <p className="text-red-400 text-xs leading-snug">{errorTarjetas}</p>}
        </div>
        )}

        {/* Ventana flotante de conexión con la red seleccionada */}
        {conectandoRed && (() => {
          const R = REDES.find(x => x.id === conectandoRed)!;
          return <ConexionSocial red={R.nombre} Logo={R.Logo} blanco={conectandoRed === "apple"}
            onCerrar={() => { setConectandoRed(null); setArmarCierre(null); }} />;
        })()}

        {/* Ventanas de pago: PayPal (interfaz web del proveedor) y tarjeta */}
        {conectandoPaypal && <VentanaPaypal onCerrar={() => setConectandoPaypal(false)} />}
        {agregandoTarjeta && <VentanaTarjeta onCerrar={() => setAgregandoTarjeta(false)}
          guardando={hayApi ? async (t: string) => { await api.guardarTarjeta(t); await recargarTarjetas(); } : undefined} />}

        {/* Confirmación de cierre de sesión de una red */}
        {confirmarCierre && (() => {
          const R = REDES.find(x => x.id === confirmarCierre)!;
          return (
            <div className="absolute inset-0 z-[960] bg-neutral-950/70 backdrop-blur-sm flex items-center justify-center p-8" onClick={() => setConfirmarCierre(null)}>
              <div className="bg-neutral-900 border border-orange-900/60 rounded-3xl p-6 w-full max-w-xs text-center" onClick={e => e.stopPropagation()}>
                <div className={`w-12 h-12 flex items-center justify-center mx-auto mb-3 [&_svg]:w-8 [&_svg]:h-8 ${confirmarCierre === "apple" ? "text-white" : confirmarCierre === "facebook" ? "text-[#1877F2]" : ""}`}><R.Logo /></div>
                <div className="text-white font-bold mb-2">¿Estás Seguro que Quieres Cerrar la Sesión de {R.nombre}?</div>
                <p className="text-neutral-400 text-xs leading-relaxed mb-5">
                  {conectadas.size === 1
                    ? "Es tu única cuenta conectada — se cerrará tu sesión en TOWZ."
                    : "Tu sesión y tus datos se mantendrán con tus otras cuentas conectadas."}
                </p>
                <button onClick={() => cerrarRed(confirmarCierre)}
                  className={`${BTN} !h-11 text-sm bg-red-500 text-white mb-2`}>
                  Sí, Cerrar Sesión
                </button>
                <button onClick={() => { setConfirmarCierre(null); setArmarCierre(null); }}
                  className="w-full h-11 rounded-xl bg-neutral-800 border border-orange-900/50 text-neutral-300 text-sm font-semibold">
                  Cancelar
                </button>
              </div>
            </div>
          );
        })()}

        {/* Historial de Viajes: abre la ventana flotante que reemplaza al perfil
            con todos los viajes anteriores (fecha, distancia, costo y conductor).
            En producción lo guarda el SERVIDOR al terminar cada viaje y es accesible
            para el usuario y para el portal de TOWZ Central */}
        <button onClick={() => setViendoHistorial(true)}
          className="w-full h-11 mt-6 rounded-xl bg-neutral-800 border border-orange-900/50 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition">
          <History className="w-4 h-4 text-orange-500" /> Historial de Viajes
        </button>

        {hayApi && <BuzonSugerencias />}

        {/* Cerrar sesión: siempre disponible (no depende de las redes sociales que Central
            haya activado). Se bloquea durante un viaje activo; pide un segundo toque */}
        <button disabled={viajeActivo}
          onClick={() => { if (armarSalir) { setArmarSalir(false); onCerrarSesionTotal(); } else setArmarSalir(true); }}
          className={`w-full h-11 mt-3 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition border ${
            viajeActivo ? "bg-neutral-800 border-neutral-700 text-neutral-500 cursor-not-allowed"
            : armarSalir ? "bg-red-500/15 border-red-500/40 text-red-400"
            : "bg-neutral-800 border-red-900/50 text-red-400"}`}>
          <LogOut className="w-4 h-4" /> {armarSalir && !viajeActivo ? "Toca otra vez para cerrar sesión" : "Cerrar sesión"}
        </button>
        {viajeActivo && <p className="text-amber-400/90 text-[11px] mt-1 text-center">No puedes cerrar sesión durante un viaje activo.</p>}
        {hayApi && <EliminarCuenta deshabilitado={viajeActivo} onEliminada={onCerrarSesionTotal} />}

        {/* Listo del perfil: cierra el perfil y regresa a la interfaz de la app */}
        <button onClick={onClose} className={`${BTN} mt-3 bg-orange-500 text-neutral-950 shadow-lg shadow-orange-500/25`}>Listo</button>

        {/* Confirmación de correo como ventana flotante SOBRE el perfil */}
        {confirmandoCorreo && (
          <div className="absolute inset-0 z-[970] bg-neutral-950/70 backdrop-blur-sm flex items-center justify-center p-6" onClick={() => setConfirmandoCorreo(false)}>
            <div className="w-full max-w-xs" onClick={e => e.stopPropagation()}>
              <ConfirmarCorreo correo={cuenta.correo} incrustado
                onConfirmado={() => { setCorreoConf(true); setConfirmandoCorreo(false); }} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Splash() {
  /* Calibración del splash (v6): tamaño del logo = 1/3 de la SUPERFICIE total de la pantalla (lado = √(W·H/3),
     logo 1:1). Dimensión completamente INDEPENDIENTE del login (302px) y de
     cualquier otra pantalla — se calcula del tamaño real del dispositivo */
  const [lado] = useState(() => {
    const w = window.innerWidth, h = window.innerHeight;
    return Math.round(Math.min(Math.sqrt((w * h) / 3), w - 32)); // nunca más ancho que la pantalla
  });
  return (
    <div className="absolute inset-0 z-[600] flex flex-col px-5 pb-5" style={PORTADA_BG}>
      {/* Sin copyright al fondo; tamaño propio del splash, desconectado del login */}
      <div className="mt-8 shrink-0 text-center towz-fadein" style={{ animationDelay: "0ms" }}>
        <img src="/towz-logo-lg.png" alt={BRAND.name} className="mx-auto object-contain"
          style={{ width: lado, height: lado }} />
      </div>
      {/* Bullets: misma posición centrada y uniforme */}
      <PortadaBullets animado />
    </div>
  );
}

/* ================= ACCESO CON CORREO ELECTRÓNICO =================
   Pensado para EMPRESAS y DEPENDENCIAS GUBERNAMENTALES (y cualquier usuario
   que prefiera correo): iniciar sesión con correo + contraseña, o crear una
   cuenta nueva capturando todos los datos de la organización.
   En producción las credenciales y la confirmación las maneja el SERVIDOR
   (contraseña cifrada, código de 6 dígitos enviado por correo). */

/* Pantalla: correo + contraseña → Continuar · debajo: Crear Cuenta Nueva */
function LoginCorreo({ onEntrar, onCrearCuenta, onVolver, onNoVerificado, aviso = "" }: {
  onEntrar: (datos: Cuenta) => void; onCrearCuenta: () => void; onVolver: () => void; onNoVerificado: (correo: string) => void; aviso?: string;
}) {
  const [cargando, setCargando] = useState(false);
  const [correo, setCorreo] = useState("");
  const [password, setPassword] = useState("");
  const [verPass, setVerPass] = useState(false); // ojo: una vez presionado la contraseña QUEDA visible hasta volverlo a tocar
  const [error, setError] = useState("");
  const teclado = useTecladoAbierto(); // con el teclado abierto el logo se COMPACTA: campos y botones siempre visibles
  const correoOk = CORREO_OK.test(correo) && !/\s/.test(correo);
  const passOk = password.length >= 8;
  const listo = correoOk && passOk;
  const inputCls = "w-full h-14 rounded-xl bg-white/[.07] border border-white/10 pl-11 pr-11 text-white text-sm placeholder:text-white/25 outline-none focus:border-[#FF6B00]/60 transition-colors";
  const [enviado, setEnviado] = useState(false);
  const olvide = async () => {
    if (!correoOk) { setError("Escribe tu correo arriba y vuelve a tocar «¿Olvidaste tu contraseña?»."); return; }
    setCargando(true); setError(""); setEnviado(false);
    try { await api.olvidePassword(correo.trim().toLowerCase()); setEnviado(true); }
    catch (e) { setError(mensajeError(e)); }
    finally { setCargando(false); }
  };
  const entrar = async () => {
    setCargando(true); setError("");
    try {
      const u = await api.login(correo.trim().toLowerCase(), password);
      onEntrar({
        correo: u.correo, telefono: u.telefono, metodo: "correo",
        nombre: `${u.nombre_pila} ${u.apellidos}`.trim(), rfc: u.rfc_facturacion || null,
      });
    } catch (e) {
      if (e instanceof ApiError && e.codigo === "correo_no_verificado") onNoVerificado(correo.trim().toLowerCase());
      else setError(mensajeError(e));
    } finally { setCargando(false); }
  };
  return (
    <div className={`absolute inset-0 z-[600] flex flex-col px-5 ${teclado ? "pb-10" : "pb-5"} transition-all duration-200`} style={PORTADA_BG}>
      {/* Volver FLOTANTE: no desplaza el logo — el logo queda EXACTAMENTE en el mismo
          tamaño y lugar que en la pantalla de login (302px, mt-12). Con el teclado
          abierto el botón respira 40px sobre el teclado (no queda pegado) */}
      <button onClick={onVolver} className="absolute top-5 left-5 z-10 w-fit flex items-center gap-1 text-neutral-400 text-sm towz-fadein">
        <ChevronLeft className="w-4 h-4" /> Volver
      </button>
      {/* Con el teclado abierto el logo se compacta PERO conserva el margen superior
          establecido (20px) y su aire respecto al contenido — nunca pegado al borde.
          El título y subtítulo se ocultan mientras se escribe; al cerrar el teclado
          el logo y los textos regresan a su lugar original */}
      <div className={`${teclado ? "mt-5 mb-3" : "mt-12"} shrink-0 text-center transition-all duration-200`}>
        <img src="/towz-logo-lg.png" alt={BRAND.name} className={`${teclado ? "w-20 h-20" : "w-[302px] h-[302px]"} mx-auto object-contain transition-all duration-200`} />
      </div>
      {!teclado && (
        <div className="text-center shrink-0 towz-fadein">
          <p className="text-white font-semibold text-lg">Inicia Sesión con tu Correo</p>
          {/* Solo organizaciones: los usuarios independientes se dan de alta A MANO
              desde TOWZ Central, no por esta pantalla */}
          <p className="text-white/50 text-xs mt-1">Para empresas y dependencias gubernamentales.</p>
        </div>
      )}
      <div className={`flex-1 flex flex-col justify-center gap-3 ${teclado ? "py-2" : "py-4"} towz-fadein`} style={{ animationDelay: "120ms" }}>
        <div className="relative">
          <Mail className="w-4 h-4 text-white/30 absolute left-4 top-1/2 -translate-y-1/2" />
          <input type="email" value={correo} onChange={e => { setCorreo(e.target.value); setError(""); }}
            placeholder="Correo Electrónico" autoComplete="email" className={inputCls} />
        </div>
        <div className="relative">
          <Lock className="w-4 h-4 text-white/30 absolute left-4 top-1/2 -translate-y-1/2" />
          <input type={verPass ? "text" : "password"} value={password} onChange={e => { setPassword(e.target.value); setError(""); }}
            placeholder="Contraseña (mínimo 8 caracteres)" autoComplete="current-password" className={inputCls} />
          {/* Ojo TOGGLE: por defecto la contraseña NO se ve; al tocarlo queda visible hasta volverlo a tocar */}
          <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => setVerPass(v => !v)} title={verPass ? "Ocultar contraseña" : "Ver contraseña"}
            className="absolute right-3 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center text-white/40 hover:text-orange-400 transition">
            {verPass ? <EyeOff className="w-[18px] h-[18px]" /> : <Eye className="w-[18px] h-[18px]" />}
          </button>
        </div>
        {aviso && !error && <p className="text-green-400 text-xs leading-snug ml-1">{aviso}</p>}
        {error && <p className="text-amber-400 text-xs leading-snug ml-1">{error}</p>}
        {enviado && !error && <p className="text-green-400 text-xs leading-snug ml-1">Si la cuenta existe, te enviamos un enlace para crear una contraseña nueva. Revisa tu correo.</p>}
        <button type="button" disabled={cargando} onClick={olvide}
          className="self-start ml-1 text-xs text-white/50 underline underline-offset-2 active:text-orange-400">¿Olvidaste tu contraseña?</button>
      </div>
      <div className="space-y-3 shrink-0 towz-fadein" style={{ animationDelay: "200ms" }}>
        <button disabled={!listo || cargando} onClick={() => listo && !cargando && entrar()}
          className={`${BTN} bg-[#FF6B00] text-neutral-950 font-semibold shadow-lg shadow-orange-500/25` + (!listo ? " opacity-40" : "")}>
          {cargando ? "Entrando…" : <>Continuar <ChevronRight className="w-4 h-4" /></>}
        </button>
        <button onClick={onCrearCuenta}
          className={`${BTN} bg-neutral-800 text-white border border-orange-900/50 text-base font-semibold`}>
          Crear Cuenta Nueva
        </button>
      </div>
    </div>
  );
}

/* Pantalla: CREAR CUENTA NUEVA — todos los datos de la empresa o dependencia.
   Datos sugeridos y capturados:
   · Tipo de organización (empresa / dependencia gubernamental)
   · Razón social (nombre fiscal de la empresa o nombre oficial de la dependencia)
   · RFC de persona moral (12 caracteres — validación SAT, necesario para facturar)
   · Nombre del contacto responsable y su puesto
   · Correo electrónico institucional (será el usuario de la cuenta — se confirma con LINK por correo desde confirma@towz.mx)
   · Contraseña + confirmación (mínimo 8 caracteres)
   · Teléfono de contacto (10 dígitos) */
function RegistroCorreo({ onRegistrado, onVolver }: {
  onRegistrado: (correo: string) => void; onVolver: () => void;
}) {
  const [cargando, setCargando] = useState(false);
  const [errorReg, setErrorReg] = useState("");
  const [tipoCuenta, setTipoCuenta] = useState<"empresa" | "gobierno">("empresa");
  const [empresa, setEmpresa] = useState("");
  const [rfcInput, setRfcInput] = useState("");
  const [contacto, setContacto] = useState("");
  const [puesto, setPuesto] = useState("");
  const [correo, setCorreo] = useState("");
  const [telefono, setTelefono] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [verPass, setVerPass] = useState(false); // ojo TOGGLE: una vez presionado queda visible
  const teclado = useTecladoAbierto(); // con teclado abierto el botón respira más sobre él
  const correoOk = CORREO_OK.test(correo) && !/\s/.test(correo);
  const rfcVal = rfcInput.trim().toUpperCase();
  // Empresas y dependencias = personas MORALES: RFC de 12 caracteres (validación SAT)
  const rfcOk = rfcVal.length === 12 && validarRFC(rfcVal).valido;
  const telOk = telefono.length >= 10;
  const passOk = password.length >= 8 && password === password2;
  // Nombre COMPLETO del contacto responsable: mínimo un nombre y DOS apellidos (3 palabras)
  const palabrasContacto = contacto.trim().split(/\s+/).filter(Boolean).length;
  const contactoOk = palabrasContacto >= 3;
  const listo = empresa.trim().length >= 3 && rfcOk && contactoOk && correoOk && telOk && passOk;
  const inputCls = "w-full h-12 rounded-xl bg-white/[.07] border border-white/10 px-4 text-white text-sm placeholder:text-white/25 outline-none focus:border-[#FF6B00]/60 transition-colors";
  const crear = async () => {
    // El servidor crea la cuenta y manda el enlace de confirmación por correo.
    // Razón social y RFC de la organización los da de alta Central (el registro solo crea a la persona).
    const palabras = contacto.trim().replace(/\s+/g, " ").split(" ");
    setCargando(true); setErrorReg("");
    try {
      await api.registro({
        correo: correo.trim().toLowerCase(), password, telefono,
        nombre_pila: palabras[0], apellidos: palabras.slice(1).join(" "),
      });
      onRegistrado(correo.trim().toLowerCase());
    } catch (e) {
      const d = e instanceof ApiError ? JSON.stringify(e.detalle ?? "") : "";
      setErrorReg(/password|contraseña/i.test(d) ? "La contraseña es muy común o muy débil. Usa una más larga y distinta." : mensajeError(e));
    } finally { setCargando(false); }
  };
  return (
    <div className="absolute inset-0 z-[600] flex flex-col" style={PORTADA_BG}>
      <div className="px-5 pt-5 shrink-0">
        <button onClick={onVolver} className="-ml-2 w-fit flex items-center gap-1 text-neutral-400 text-sm">
          <ChevronLeft className="w-4 h-4" /> Volver
        </button>
        <div className="mt-3 text-center">
          <p className="text-white font-semibold text-lg">Crear Cuenta Nueva</p>
          <p className="text-white/50 text-xs mt-1">Alta de empresas y dependencias gubernamentales.</p>
        </div>
      </div>
      {/* Campos AGRUPADOS EN PARES con separación entre grupos: organización ·
          contacto · comunicación · contraseña */}
      <div className="flex-1 overflow-y-auto towz-noscroll px-5 py-4 space-y-6">
        {/* Tipo de organización */}
        <div className="grid grid-cols-2 gap-3">
          {([{ id: "empresa", nombre: "Empresa", Icono: Building2 }, { id: "gobierno", nombre: "Dependencia Gubernamental", Icono: Landmark }] as const).map(t => (
            <button key={t.id} onClick={() => setTipoCuenta(t.id)}
              className={`h-14 px-3 rounded-xl border transition active:scale-[0.98] flex flex-col items-center justify-center gap-1 ${tipoCuenta === t.id ? "bg-orange-500/15 border-orange-500" : "bg-white/[.05] border-white/10"}`}>
              <t.Icono className={`w-5 h-5 ${tipoCuenta === t.id ? "text-orange-500" : "text-neutral-500"}`} />
              <div className="text-white text-[11px] font-semibold text-center leading-tight">{t.nombre}</div>
            </button>
          ))}
        </div>
        {/* Grupo 1 · la organización */}
        <div className="space-y-3">
          <input value={empresa} onChange={e => setEmpresa(e.target.value)}
            placeholder={tipoCuenta === "empresa" ? "Razón Social de la Empresa *" : "Nombre Oficial de la Dependencia *"} className={inputCls} />
          <div>
            <input value={rfcInput} onChange={e => setRfcInput(e.target.value.toUpperCase())} maxLength={12}
              placeholder="RFC de la Organización * (12 caracteres)" className={`${inputCls} font-mono uppercase`} />
            {rfcVal !== "" && !rfcOk && <p className="text-[10px] text-amber-400/80 mt-1 ml-2">RFC de persona moral: 12 caracteres con formato válido.</p>}
          </div>
        </div>
        {/* Grupo 2 · el contacto responsable */}
        <div className="space-y-3">
          <div>
            <input value={contacto} onChange={e => setContacto(e.target.value)}
              placeholder="Nombre Completo del Contacto Responsable *" className={inputCls} />
            {contacto.trim() !== "" && !contactoOk && <p className="text-[10px] text-amber-400/80 mt-1 ml-2">Escribe el nombre completo: mínimo un nombre y dos apellidos.</p>}
          </div>
          <input value={puesto} onChange={e => setPuesto(e.target.value)}
            placeholder="Puesto del Contacto (opcional)" className={inputCls} />
        </div>
        {/* Grupo 3 · cómo comunicarnos */}
        <div className="space-y-3">
          <div>
            <input type="email" value={correo} onChange={e => setCorreo(e.target.value)}
              placeholder="Correo Electrónico Institucional *" autoComplete="email" className={inputCls} />
            {correo !== "" && !correoOk && <p className="text-[10px] text-amber-400/80 mt-1 ml-2">Revisa tu correo — sin espacios y con formato válido.</p>}
          </div>
          <input type="tel" inputMode="numeric" pattern="[0-9]*" maxLength={10} value={telefono}
            onChange={e => setTelefono(e.target.value.replace(/\D/g, ""))}
            placeholder="Teléfono de Contacto * (solo números)" className={inputCls} />
        </div>
        {/* Grupo 4 · la contraseña de la cuenta (ojo TOGGLE: por defecto oculta;
            una vez presionado queda visible hasta volverlo a tocar — aplica a ambas) */}
        <div className="space-y-3">
          <div className="relative">
            <input type={verPass ? "text" : "password"} value={password} onChange={e => setPassword(e.target.value)}
              placeholder="Contraseña * (mínimo 8 caracteres)" autoComplete="new-password" className={inputCls.replace("px-4", "pl-4 pr-11")} />
            <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => setVerPass(v => !v)} title={verPass ? "Ocultar contraseña" : "Ver contraseña"}
              className="absolute right-3 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center text-white/40 hover:text-orange-400 transition">
              {verPass ? <EyeOff className="w-[18px] h-[18px]" /> : <Eye className="w-[18px] h-[18px]" />}
            </button>
          </div>
          <div className="relative">
            <input type={verPass ? "text" : "password"} value={password2} onChange={e => setPassword2(e.target.value)}
              placeholder="Confirmar Contraseña *" autoComplete="new-password" className={inputCls.replace("px-4", "pl-4 pr-11")} />
            <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => setVerPass(v => !v)} title={verPass ? "Ocultar contraseña" : "Ver contraseña"}
              className="absolute right-3 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center text-white/40 hover:text-orange-400 transition">
              {verPass ? <EyeOff className="w-[18px] h-[18px]" /> : <Eye className="w-[18px] h-[18px]" />}
            </button>
            {password2 !== "" && password !== password2 && <p className="text-[10px] text-amber-400/80 mt-1 ml-2">Las contraseñas no coinciden.</p>}
          </div>
        </div>
      </div>
      <div className={`px-5 ${teclado ? "pb-10" : "pb-5"} pt-2 shrink-0 transition-all duration-200`}>
        {errorReg && <p className="text-amber-400 text-xs text-center mb-2">{errorReg}</p>}
        <button disabled={!listo || cargando} onClick={() => listo && !cargando && crear()}
          className={`${BTN} bg-[#FF6B00] text-neutral-950 font-semibold shadow-lg shadow-orange-500/25` + (!listo ? " opacity-40" : "")}>
          {cargando ? "Creando…" : <>Crear Cuenta <ChevronRight className="w-4 h-4" /></>}
        </button>
      </div>
    </div>
  );
}

/* Confirmación de correo electrónico POR ENLACE (sin código): el servidor envía un
   link de un solo clic desde confirma@towz.mx (do not reply).
   Se usa como PANTALLA COMPLETA (al crear cuenta o iniciar sesión con correo
   aún no confirmado) y como ventana incrustada (desde el perfil).
   SWAP-POINT: puente local mientras no hay servidor de correo; en producción
     el usuario confirma tocando el enlace del correo desde confirma@towz.mx */
function ConfirmarCorreo({ correo, onConfirmado, onVolver, incrustado = false }: {
  correo: string; onConfirmado: () => void; onVolver?: () => void; incrustado?: boolean;
}) {
  // Confirmación POR ENLACE (no por código): el servidor manda un correo desde
  // confirma@towz.mx (do not reply) con un link de un solo clic — más barato y
  // sin SMS. El enlace lleva un token firmado de un solo uso con caducidad
  const [reenviado, setReenviado] = useState(false);
  const contenido = (
    <div className={incrustado ? "bg-neutral-900 border border-orange-900/60 rounded-3xl p-6" : "contents"}>
      <div className="w-12 h-12 rounded-full bg-orange-500/15 flex items-center justify-center mx-auto mb-4">
        <ShieldCheck className="w-6 h-6 text-orange-500" />
      </div>
      <div className="text-white font-bold text-center">Confirma tu Correo Electrónico</div>
      <p className="text-neutral-400 text-xs text-center leading-relaxed mt-2 mb-4">
        Enviamos un <span className="text-white font-semibold">enlace de confirmación</span> a <span className="text-white font-semibold">{correo}</span> desde <span className="text-orange-300 font-mono">confirma@towz.mx</span>. Abre el correo y toca el enlace — listo, no hay códigos que copiar.
      </p>
      <button onClick={onConfirmado}
        className={`${BTN} mt-1 bg-[#FF6B00] text-neutral-950 font-semibold`}>
        Ya confirmé, iniciar sesión
      </button>
      <button onClick={() => { void api.reenviarConfirmacion(correo).catch(() => {}); setReenviado(true); setTimeout(() => setReenviado(false), 3000); }}
        className="w-full text-center text-orange-400 text-xs font-semibold mt-3">
        {reenviado ? "Enlace reenviado — revisa tu bandeja" : "Reenviar enlace"}
      </button>
    </div>
  );
  if (incrustado) return contenido;
  return (
    <div className="absolute inset-0 z-[600] flex flex-col px-5 pb-5" style={PORTADA_BG}>
      {onVolver && (
        <button onClick={onVolver} className="mt-4 -ml-2 w-fit flex items-center gap-1 text-neutral-400 text-sm shrink-0">
          <ChevronLeft className="w-4 h-4" /> Volver
        </button>
      )}
      <div className="flex-1 flex flex-col justify-center">{contenido}</div>
    </div>
  );
}

/* ================= REGISTRO (primera vez: correo + teléfono obligatorios, RFC opcional) ================= */
function Registro({ cuenta, rfc, onRegistrar }: { cuenta: Cuenta; rfc: string | null; onRegistrar: (c: Cuenta, r: string | null) => void }) {
  const [correo, setCorreo] = useState(cuenta.correo);
  const [telefono, setTelefono] = useState(cuenta.telefono);
  const [rfcInput, setRfcInput] = useState(rfc ?? "");
  // Correo: sin espacios (ni al inicio/final ni intermedios) y con caracteres permitidos únicamente
  const correoConEspacios = correo !== correo.trim() || /\s/.test(correo);
  const correoOk = !correoConEspacios && /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(correo);
  // Teléfono: el input ya filtra a SOLO números (teclado numérico, sin espacios) — aquí solo se exige longitud
  const telOk = telefono.length >= 10;
  const rfcVal = rfcInput.trim().toUpperCase();
  const rfcOk = rfcVal === "" || validarRFC(rfcVal).valido;
  const listo = correoOk && telOk && rfcOk;
  const inputCls = "w-full h-[66px] rounded-2xl bg-white/[.07] border border-white/10 px-5 text-white text-sm placeholder:text-white/25 outline-none focus:border-[#FF6B00]/60 transition-colors";
  return (
    <div className="absolute inset-0 z-[600] flex flex-col px-5 pb-10" style={{ background: "linear-gradient(180deg, #1A1A1C 0%, #232324 55%, #FF6B00 175%)" }}>
      <div className="mt-12 text-center">
        <img src="/towz-logo.png" alt={BRAND.name} className="w-32 h-32 mx-auto object-contain mb-4" />
        <p className="text-white font-semibold text-lg">Completa tu Registro</p>
        <p className="text-white/50 text-xs mt-1">Solo necesitamos un par de datos para crear tu cuenta.</p>
      </div>
      <div className="flex-1 flex flex-col justify-center gap-3 py-6">
        <div>
          <input type="email" value={correo} onChange={e => setCorreo(e.target.value)} placeholder="Correo Electrónico *" autoComplete="email" className={inputCls} />
          {correo !== "" && !correoOk && (
            <p className="text-[10px] text-amber-400/80 mt-1 ml-2">
              {correoConEspacios ? "Tu correo no debe tener espacios, ni al inicio ni al final." : "Tu correo parece estar mal escrito — revísalo."}
            </p>
          )}
        </div>
        <input type="tel" inputMode="numeric" pattern="[0-9]*" maxLength={10} value={telefono}
          onChange={e => setTelefono(e.target.value.replace(/\D/g, ""))}
          placeholder="Teléfono de Contacto * (solo números)" className={inputCls} />
        <div>
          <input value={rfcInput} onChange={e => setRfcInput(e.target.value.toUpperCase())} placeholder="RFC (opcional · requerido para facturar)" maxLength={13} className={inputCls} />
          {rfcVal !== "" && !validarRFC(rfcVal).valido && <p className="text-[10px] text-amber-400/80 mt-1 ml-2">El RFC no tiene un formato válido (13 caracteres para personas físicas · 12 para empresas).</p>}
        </div>
      </div>
      <button disabled={!listo} onClick={() => listo && onRegistrar({ correo: correo.trim(), telefono }, validarRFC(rfcVal).valido ? rfcVal : null)}
        className={`${BTN} bg-[#FF6B00] font-semibold flex items-center justify-center gap-2` + (!listo ? " opacity-40" : "")}>
        Continuar <ChevronRight className="w-4 h-4" />
      </button>
    </div>
  );
}

/* ================= VIAJE COMPARTIDO (vista para usuarios EXTERNOS) =================
   Lo que ve la persona que recibe el enlace "Compartir Viaje": SOLO el mapa en vivo
   con el cuadro de estatus (en cuánto llega la grúa, placas y quién es el conductor).
   SIN botón de llamada al conductor y SIN costo del servicio — solo lectura. */
function ViajeCompartido() {
  const ORIGEN = { lat: 25.6714, lng: -100.3092, texto: "Origen del viaje" };
  const DESTINO = { lat: 25.6486, lng: -100.2873, texto: "Destino del viaje" };
  const [ruta, setRuta] = useState<Ruta | null>(null);
  useEffect(() => { (async () => setRuta(await fetchRuta(ORIGEN, DESTINO)))(); }, []);
  const truck = ruta && ruta.coords.length > 1 ? ruta.coords[Math.floor(ruta.coords.length * 0.45)] : null;
  const eta = 7; // ETA estimada (producción: desde TOWZ Drive vía adapter)

  return (
    <div className="flex-1 flex flex-col">
      <div className="flex-1 relative z-0">
        <MapView origen={ORIGEN} destino={DESTINO} truck={truck} route={ruta?.coords ?? null} animarRuta />
        {/* Cuadro de estatus: llegada estimada, placas y conductor — nada más */}
        <div className="absolute top-5 left-5 right-5 z-[600] bg-neutral-900/95 border border-orange-900/60 rounded-2xl p-4 flex items-center gap-4 shadow-xl">
          <div className="w-11 h-11 rounded-full bg-orange-500/15 flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5 text-orange-500" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-white font-bold text-sm">Tu Grúa Llega en ~{eta} min</div>
            <div className="text-neutral-400 text-xs truncate">
              "Placas y conductor · pendiente conexión con TOWZ Drive"
            </div>
          </div>
        </div>
      </div>
      {/* Pie de la vista compartida: solo la marca y el aviso de solo lectura */}
      <div className="relative bg-neutral-900 px-5 py-4 z-[600] text-center">
        <p className="text-neutral-500 text-[11px] leading-snug">
          Viaje compartido contigo · <span className="text-orange-500 font-bold">{BRAND.name}</span> · Vista en vivo de solo lectura
        </p>
      </div>
    </div>
  );
}
