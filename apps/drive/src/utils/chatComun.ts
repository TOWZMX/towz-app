/* =====================================================================================
   CHAT CLIENTE ↔ OPERADOR — lógica COMPARTIDA por TOWZ Drive y TOWZ Cliente.
   ZERO-MOCK (v2.0): el transporte es el CONTRATO HOMOLOGADO — tabla
   `chat_mensajes` vía TowzDataAdapter (db.chat: backend si VITE_TOWZ_API_URL,
   IndexedDB en modo offline) + canal realtime BroadcastChannel("towz_realtime")
   con respaldo storage (Safari/iOS). Ya NO existe bus localStorage de demo.

   Reglas del contrato:
   - El mensaje viaja con { par_id: `${cliente_id}_${operador_id}`, orden_id,
     emisor_rol: "cliente"|"operador", texto?, foto_url?, ts }.
   - CENSURA (spec 2.5): se BLOQUEA cualquier secuencia de 7+ dígitos (aun con
     separadores, lada +52 o pegada a texto). El aviso es LOCAL ("sistema") y
     NUNCA se persiste ni viaja a la otra app.
   - Historial PERSISTENTE por PAR (no por folio): si el mismo par inicia otro
     servicio, la conversación reaparece y el chat se reactiva.
===================================================================================== */

import { useEffect, useRef, useState } from "react";
import { db, realtime } from "../services/towzStorage";
import { hayApi, peticion } from "../services/api";
import type { ChatMensaje as ChatMensajeDB } from "../types/towzSchema";
import { notificar } from "./notificaciones";

export type ChatEmisor = "cliente" | "conductor" | "sistema"; // "sistema" = aviso LOCAL (nunca viaja)
export type ChatMensaje = { de: ChatEmisor; texto?: string; foto?: string; ts: string };

const aUI = (m: ChatMensajeDB): ChatMensaje => ({
  de: m.emisor_rol === "operador" ? "conductor" : m.emisor_rol === "cliente" ? "cliente" : "sistema",
  texto: m.texto,
  foto: m.foto_url,
  ts: m.ts,
});

/* Respuestas rápidas del CONDUCTOR (chips sobre la caja de texto) — conjunto BASE */
export const CHIPS_CONDUCTOR = ["Enterado", "En camino", "He llegado", "Permítame un momento"];

/* ===== CHIPS CONTEXTUALES por FASE del viaje =====
   El conjunto cambia según la fase (paso), la parada activa y si la ruta va
   por carretera/caseta. REGLAS:
   - Textos MUY cortos y orden FIJO dentro de cada fase (primero los
     contextuales, luego los base) para que el chofer los toque de memoria.
   - RETROCOMPATIBLE: las apps que no conocen la fase pueden seguir usando
     CHIPS_CONDUCTOR directamente (mismo resultado que chipsParaFase("otra")). */
export type FaseChips = "navOrigen" | "navDestino" | "descenso" | "concluir" | "otra";
export const CHIP_COMBUSTIBLE = "Nos detuvimos por combustible";
export const CHIPS_PARADA_TECNICA = ["Tenemos mucho tráfico", "Tráfico por un accidente"];
export const CHIPS_CASETA = ["Estamos pagando la caseta", "Esperando cruzar la caseta"];
export const CHIPS_DESCENSO = ["He llegado", "Estamos bajando su vehículo"];

export function chipsParaFase(fase: FaseChips | string, parada?: "combustible" | "falla" | null, caseta = false): string[] {
  const base = CHIPS_CONDUCTOR;
  /* Contextuales PRIMERO, luego los base (sin duplicar textos, orden FIJO) */
  const unir = (contextuales: string[]) => [...contextuales, ...base.filter(c => !contextuales.includes(c))];
  if (parada === "combustible") return unir([CHIP_COMBUSTIBLE]);
  if (parada === "falla") return unir(CHIPS_PARADA_TECNICA);
  if (fase === "descenso" || fase === "concluir") return unir(CHIPS_DESCENSO); // concluir = EXACTAMENTE los de descenso
  if (caseta && (fase === "navOrigen" || fase === "navDestino")) return unir(CHIPS_CASETA);
  return base; // navOrigen rumbo a recoger (y cualquier fase sin contexto): solo los base
}

/* Aviso LOCAL cuando la censura bloquea un mensaje (no se envía a la otra app) */
export const AVISO_CENSURA = "Por seguridad no se pueden compartir números de contacto. Toda la comunicación es dentro de la app.";

/* Texto cuando el servicio terminó (cancelado o concluido): conexión rota */
export const AVISO_ARCHIVADO = "El servicio terminó. La conversación quedó archivada.";

const MAX_MENSAJES = 100; // recorte defensivo del historial

/* Id para DEDUP (el propio eco del canal realtime no duplica el mensaje local) */
export const idMensaje = (m: ChatMensaje) => `${m.ts}|${m.de}|${m.texto ?? ""}|${m.foto ? "foto" : ""}`;

/* ===== CENSURA de números de contacto (MISMO algoritmo en ambas apps) =====
   Detecta secuencias de 7+ dígitos aunque vengan con espacios, guiones,
   paréntesis, puntos o lada (+52), y aunque estén pegadas al texto
   ("casa8112345678"). Se normaliza quitando separadores y se busca \d{7,}. */
export function contieneNumeroContacto(texto: string): boolean {
  const limpio = texto.replace(/[\s().\-+]/g, "");
  return /\d{7,}/.test(limpio);
}

/* Compresión de IMAGEN para el chat del cliente: MISMO pipeline que la
   evidencia del operador (CapturaFotos en Drive): recorte CUADRADO 1:1
   centrado, máximo 1500×1500 px, JPEG calidad 0.6 */
export function comprimirImagenCuadrada(archivo: File, maxPx = 1500): Promise<string> {
  return new Promise((resolver, rechazar) => {
    const url = URL.createObjectURL(archivo);
    const img = new Image();
    img.onload = () => {
      try {
        const vw = img.naturalWidth || 1280, vh = img.naturalHeight || 960;
        const lado = Math.min(vw, vh); // recorte 1:1 centrado
        const sx = Math.round((vw - lado) / 2), sy = Math.round((vh - lado) / 2);
        const salida = Math.min(lado, maxPx);
        const cv = document.createElement("canvas");
        cv.width = salida; cv.height = salida;
        cv.getContext("2d")!.drawImage(img, sx, sy, lado, lado, 0, 0, salida, salida);
        resolver(cv.toDataURL("image/jpeg", 0.6));
      } catch (e) { rechazar(e); }
      finally { URL.revokeObjectURL(url); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); rechazar(new Error("No se pudo leer la imagen")); };
    img.src = url;
  });
}

/* ===== HOOK compartido del chat (estado + contrato + historial + censura) =====
   `activo` = hay servicio en curso; al pasar a false la conexión se rompe
   (la ventana muestra AVISO_ARCHIVADO y la caja queda deshabilitada). El
   historial PERSISTE en la tabla chat_mensajes por PAR: si el mismo par inicia
   otro servicio, el chat se reactiva con la conversación previa. */
export function useChat(miApp: "drive" | "cliente", parId: string, ordenId: string, activo: boolean) {
  const [mensajes, setMensajes] = useState<ChatMensaje[]>([]);
  const [abierto, setAbiertoEstado] = useState(false);
  const [noLeidos, setNoLeidos] = useState(0);
  const abiertoRef = useRef(false);
  const idsRef = useRef<Set<string>>(new Set());
  useEffect(() => { abiertoRef.current = abierto; }, [abierto]);

  const agregar = (m: ChatMensaje) => {
    const id = idMensaje(m);
    if (idsRef.current.has(id)) return; // dedup: eco propio del canal
    idsRef.current.add(id);
    setMensajes(prev => [...prev, m].slice(-MAX_MENSAJES));
  };
  const agregarRef = useRef(agregar);
  agregarRef.current = agregar;

  /* Historial del PAR (tabla chat_mensajes; backend o IndexedDB offline) */
  useEffect(() => {
    if (hayApi && ordenId) return; // modo servidor: ver abajo
    if (!parId || parId === "sin_viaje") { setMensajes([]); return; }
    let vivo = true;
    void db.chat.listarPorPar(parId).then(rows => {
      if (!vivo) return;
      const lista = rows.sort((a, b) => a.ts.localeCompare(b.ts)).slice(-MAX_MENSAJES).map(aUI);
      idsRef.current = new Set(lista.map(idMensaje));
      setMensajes(lista);
    }).catch(() => { /* offline sin historial previo: lista vacía */ });
    return () => { vivo = false; };
  }, [parId, ordenId]);

  /* Canal realtime: mensajes de la OTRA app de ESTE par (badge + notificación
     del dispositivo si el chat está cerrado) */
  useEffect(() => {
    if ((hayApi && ordenId) || !parId || parId === "sin_viaje") return;
    return realtime.suscribir(msg => {
      if (msg.tipo !== "chat" || msg.origen === miApp) return;
      const row = msg.payload as ChatMensajeDB;
      if (!row || row.par_id !== parId) return;
      const m = aUI(row);
      agregarRef.current(m);
      if (!abiertoRef.current) {
        setNoLeidos(n => n + 1);
        const quien = miApp === "drive" ? "cliente" : "conductor";
        void notificar(`Mensaje del ${quien}`, m.texto ?? `El ${quien} te envió una foto`);
      }
    });
  }, [miApp, parId, ordenId]);

  /* ===== MODO SERVIDOR (VITE_API_URL + orden real): el chat vive en el backend =====
     Texto o foto. Se consulta cada 4 s mientras el servicio está en curso y una sola vez
     para leer el historial cuando ya terminó. Los avisos "sistema" siguen siendo locales. */
  const servidor = hayApi && !!ordenId;
  const ultimoTs = useRef("");
  const traerRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!servidor) return;
    let vivo = true;
    let primera = true;
    ultimoTs.current = "";
    idsRef.current = new Set();
    setMensajes([]);
    const quien = miApp === "drive" ? "cliente" : "conductor";
    const traer = async () => {
      try {
        const q = ultimoTs.current ? `?despues=${encodeURIComponent(ultimoTs.current)}` : "";
        const r = await peticion<{ mensajes: { id: string; de: "cliente" | "conductor"; texto: string; foto_url?: string; ts: string }[] }>(`/ordenes/${ordenId}/chat/${q}`);
        if (!vivo) return;
        for (const s of r.mensajes) {
          ultimoTs.current = s.ts;
          const m: ChatMensaje = { de: s.de, texto: s.texto || undefined, foto: s.foto_url, ts: s.ts };
          const id = idMensaje(m);
          if (idsRef.current.has(id)) continue;
          idsRef.current.add(id);
          setMensajes(prev => [...prev, m].slice(-MAX_MENSAJES));
          if (!primera && s.de === quien && !abiertoRef.current) {
            setNoLeidos(n => n + 1);
            void notificar(`Mensaje del ${quien}`, s.texto || `El ${quien} te envió una foto`);
          }
        }
        primera = false;
      } catch { /* sin conexión: se reintenta en el siguiente ciclo */ }
    };
    traerRef.current = traer;
    void traer();
    if (!activo) return () => { vivo = false; };
    const t = setInterval(() => void traer(), 4000);
    return () => { vivo = false; clearInterval(t); };
  }, [servidor, ordenId, activo, miApp]);

  const enviarAlServidor = (texto: string) => {
    void peticion(`/ordenes/${ordenId}/chat/`, { metodo: "POST", cuerpo: { texto } })
      .then(() => traerRef.current())
      .catch((e: { codigo?: string }) => {
        const aviso = e?.codigo === "numero_de_contacto" ? AVISO_CENSURA
          : e?.codigo === "chat_cerrado" ? AVISO_ARCHIVADO
          : e?.codigo === "demasiados_mensajes" ? "Estás enviando mensajes muy rápido. Espera un momento."
          : "No se pudo enviar el mensaje. Revisa tu conexión.";
        agregarRef.current({ de: "sistema", texto: aviso, ts: new Date().toISOString() });
      });
  };

  /* Foto en modo servidor: se sube con propósito "chat" ligada a la orden y luego se envía su dirección */
  const enviarFotoAlServidor = async (foto: string) => {
    try {
      const blob = await (await fetch(foto)).blob();
      const fd = new FormData();
      fd.append("archivo", blob, "foto.jpg");
      fd.append("proposito", "chat");
      fd.append("orden", String(ordenId));
      const j = await peticion<{ url: string }>("/archivos/", { formData: fd });
      await peticion(`/ordenes/${ordenId}/chat/`, { metodo: "POST", cuerpo: { foto_url: j.url } });
      await traerRef.current();
    } catch (e) {
      const codigo = (e as { codigo?: string })?.codigo;
      const aviso = codigo === "chat_cerrado" ? AVISO_ARCHIVADO
        : codigo === "demasiados_mensajes" ? "Estás enviando mensajes muy rápido. Espera un momento."
        : "No se pudo enviar la foto. Revisa tu conexión.";
      agregarRef.current({ de: "sistema", texto: aviso, ts: new Date().toISOString() });
    }
  };

  const setAbierto = (v: boolean) => { setAbiertoEstado(v); if (v) setNoLeidos(0); };

  const emisorRol: ChatMensajeDB["emisor_rol"] = miApp === "drive" ? "operador" : "cliente";
  const de: ChatEmisor = miApp === "drive" ? "conductor" : "cliente";

  /* Enviar TEXTO con CENSURA (spec 2.5): si trae un número de contacto NO se
     envía y se agrega el aviso LOCAL (mensaje "sistema", nunca se persiste) */
  const enviarTexto = (texto: string) => {
    const t = texto.trim();
    if (!t || !activo || !ordenId) return;
    if (contieneNumeroContacto(t)) {
      agregarRef.current({ de: "sistema", texto: AVISO_CENSURA, ts: new Date().toISOString() });
      return;
    }
    if (servidor) { enviarAlServidor(t); return; }
    const ts = new Date().toISOString();
    agregarRef.current({ de, texto: t, ts });
    void db.chat.enviar({ par_id: parId, orden_id: ordenId, emisor_rol: emisorRol, texto: t })
      .catch(() => { /* el mensaje local ya se pintó; el reintento lo hará el backend */ });
  };

  /* Enviar FOTO como dataURL (solo la usa el cliente) */
  const enviarFoto = (foto: string) => {
    if (!activo || !ordenId) return;
    if (servidor) { void enviarFotoAlServidor(foto); return; }
    const ts = new Date().toISOString();
    agregarRef.current({ de, foto, ts });
    void db.chat.enviar({ par_id: parId, orden_id: ordenId, emisor_rol: emisorRol, foto_url: foto })
      .catch(() => { /* idem enviarTexto */ });
  };

  return { mensajes, abierto, setAbierto, noLeidos, enviarTexto, enviarFoto };
}
