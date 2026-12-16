/* =====================================================================================
   CHAT CLIENTE ↔ CONDUCTOR (v11) — lógica COMPARTIDA por TOWZ Drive y TOWZ Cliente.

   Contrato del bus: evento `chat_mensaje` con datos
   { parId, folio, de: "cliente"|"conductor", texto?, foto? (dataURL), ts }.

   Historial PERSISTENTE por PAR cliente↔conductor (NO por folio):
   localStorage[`towz_chat_${parId}`] — si el mismo par inicia otro servicio,
   la conversación reaparece y el chat se reactiva.

   SWAP POINT: reemplazar localStorage + BroadcastChannel por fetch() a backend
   PostgreSQL manteniendo la misma firma de useChat y funciones auxiliares.
===================================================================================== */

import { useEffect, useRef, useState } from "react";
import { emitirEvento, escucharEventos } from "./syncLog";
import { notificar } from "./notificaciones";
import { hayApi, peticion } from "../services/api";

export type ChatEmisor = "cliente" | "conductor" | "sistema"; // "sistema" = aviso LOCAL (nunca viaja por el bus)
export type ChatMensaje = { de: ChatEmisor; texto?: string; foto?: string; ts: string };

/* ParId real: se forma con los ids del cliente y conductor asignados por
   TOWZ Central (vía adapter / backend). El consumidor pasa el parId al hook. */

/* Respuestas rápidas del CONDUCTOR (chips sobre la caja de texto) */
export const CHIPS_CONDUCTOR = ["Enterado", "En camino", "He llegado", "Permítame un momento"];

/* Aviso LOCAL cuando la censura bloquea un mensaje (no se envía a la otra app) */
export const AVISO_CENSURA = "Por seguridad no se pueden compartir números de contacto. Toda la comunicación es dentro de la app.";

/* Texto cuando el servicio terminó (cancelado o concluido): conexión rota */
export const AVISO_ARCHIVADO = "El servicio terminó. La conversación quedó archivada.";

export const llaveChat = (parId: string) => `towz_chat_${parId}`;
const MAX_MENSAJES = 100; // recorte defensivo del historial

export function leerHistorial(parId: string): ChatMensaje[] {
  try {
    const v = JSON.parse(localStorage.getItem(llaveChat(parId)) || "[]");
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

export function guardarHistorial(parId: string, mensajes: ChatMensaje[]): void {
  try { localStorage.setItem(llaveChat(parId), JSON.stringify(mensajes.slice(-MAX_MENSAJES))); } catch { /* almacenamiento lleno */ }
}

/* Id aproximado para DEDUP (el propio eco del bus no duplica el mensaje local) */
export const idMensaje = (m: ChatMensaje) => `${m.ts}|${m.de}|${m.texto ?? ""}|${m.foto ? "foto" : ""}`;

/* ===== CENSURA de números de contacto (MISMO algoritmo en ambas apps) =====
   Detecta secuencias de 7+ dígitos aunque vengan con espacios, guiones,
   paréntesis, puntos o lada (+52), y aunque estén pegadas al texto
   ("casa8119876543"). Se normaliza quitando separadores y se busca \d{7,}. */
export function contieneNumeroContacto(texto: string): boolean {
  const limpio = texto.replace(/[\s().\-+]/g, "");
  return /\d{7,}/.test(limpio);
}

/* Emite un mensaje al bus compartido (contrato v11; MOCK: localStorage) */
export function enviarMensajeChat(app: "drive" | "cliente", parId: string, folio: string, m: ChatMensaje): void {
  emitirEvento("chat_mensaje", app, { parId, folio, de: m.de, texto: m.texto, foto: m.foto, ts: m.ts });
}

/* Suscripción a mensajes del chat de ESTE par (solo los que emite la OTRA app) */
export function escucharChat(miApp: "drive" | "cliente", parId: string, onMensaje: (m: ChatMensaje) => void): () => void {
  return escucharEventos("chat_mensaje", miApp, ev => {
    const d = ev.datos ?? {};
    if (d.parId !== parId) return;
    const de = d.de === "cliente" || d.de === "conductor" ? d.de : null;
    if (!de) return;
    onMensaje({ de, texto: typeof d.texto === "string" ? d.texto : undefined, foto: typeof d.foto === "string" ? d.foto : undefined, ts: typeof d.ts === "string" ? d.ts : ev.ts });
  });
}

/* Compresión de IMAGEN para el chat del cliente: MISMO pipeline que la
   evidencia del conductor (CapturaFotos en Drive): recorte CUADRADO 1:1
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

/* ===== HOOK compartido del chat (estado + bus + historial + censura) =====
   `activo` = hay servicio en curso; al pasar a false la conexión se rompe
   (la ventana muestra AVISO_ARCHIVADO y la caja queda deshabilitada). El
   historial PERSISTE en localStorage: si el mismo par inicia otro servicio,
   el chat se reactiva con la conversación previa. */
export function useChat(miApp: "drive" | "cliente", parId: string, folio: string, activo: boolean, ordenId: string | null = null) {
  const [mensajes, setMensajes] = useState<ChatMensaje[]>(() => leerHistorial(parId));
  const [abierto, setAbiertoEstado] = useState(false);
  const [noLeidos, setNoLeidos] = useState(0);
  const abiertoRef = useRef(false);
  const idsRef = useRef<Set<string>>(new Set(leerHistorial(parId).map(idMensaje)));
  useEffect(() => { abiertoRef.current = abierto; }, [abierto]);

  const agregar = (m: ChatMensaje) => {
    const id = idMensaje(m);
    if (idsRef.current.has(id)) return; // dedup: eco propio del bus
    idsRef.current.add(id);
    setMensajes(prev => {
      const sig = [...prev, m].slice(-MAX_MENSAJES);
      guardarHistorial(parId, sig);
      return sig;
    });
  };
  const agregarRef = useRef(agregar);
  agregarRef.current = agregar;

  /* Escucha del bus: mensajes de la OTRA app (badge si el chat está cerrado) */
  useEffect(() => hayApi && ordenId ? undefined : escucharChat(miApp, parId, m => {
    agregarRef.current(m);
    if (!abiertoRef.current) {
      setNoLeidos(n => n + 1);
      /* v13: notificación del dispositivo cuando el chat está CERRADO (o la app
         está en segundo plano) — `notificar` no hace nada si el documento está
         visible y el permiso no está concedido (todo sigue funcionando) */
      const quien = miApp === "drive" ? "cliente" : "conductor";
      void notificar(`Mensaje del ${quien}`, m.texto ?? `El ${quien} te envió una foto`);
    }
  }), [miApp, parId, ordenId]);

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

  const de: ChatEmisor = miApp === "drive" ? "conductor" : "cliente";

  /* Enviar TEXTO con CENSURA: si trae un número de contacto NO se envía y se
     agrega el aviso LOCAL (mensaje "sistema", nunca sale por el bus) */
  const enviarTexto = (texto: string) => {
    const t = texto.trim();
    if (!t || !activo) return;
    if (contieneNumeroContacto(t)) {
      agregarRef.current({ de: "sistema", texto: AVISO_CENSURA, ts: new Date().toISOString() });
      return;
    }
    if (servidor) { enviarAlServidor(t); return; }
    const m: ChatMensaje = { de, texto: t, ts: new Date().toISOString() };
    agregarRef.current(m);
    enviarMensajeChat(miApp, parId, folio, m);
  };

  /* Enviar FOTO como dataURL (solo la usa el cliente; el bus la transporta) */
  const enviarFoto = (foto: string) => {
    if (!activo) return;
    if (servidor) { void enviarFotoAlServidor(foto); return; }
    const m: ChatMensaje = { de, foto, ts: new Date().toISOString() };
    agregarRef.current(m);
    enviarMensajeChat(miApp, parId, folio, m);
  };

  return { mensajes, abierto, setAbierto, noLeidos, enviarTexto, enviarFoto };
}
