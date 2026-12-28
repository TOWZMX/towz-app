/* Páginas públicas (sin sesión) que pide Google Play:
   · /privacidad       → aviso de privacidad
   · /eliminar-cuenta  → cómo borrar la cuenta y qué se conserva */
import { AVISO_PRIVACIDAD, CORREO_PRIVACIDAD } from "../data/avisoPrivacidad";

function Marco({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-200 px-6 py-10">
      <div className="max-w-xl mx-auto">
        <img src="/towz-logo.png" alt="TOWZ" className="w-16" />
        <h1 className="text-xl font-bold text-white mt-6 mb-4">{titulo}</h1>
        <div className="space-y-3 text-sm leading-relaxed text-neutral-300">{children}</div>
      </div>
    </div>
  );
}

export function Privacidad() {
  return (
    <Marco titulo="Aviso de privacidad de TOWZ Drive">
      {AVISO_PRIVACIDAD.length > 0
        ? AVISO_PRIVACIDAD.map((p, i) => <p key={i}>{p}</p>)
        : <p>El aviso de privacidad está en preparación.</p>}
      <p>Para ejercer tus derechos de acceso, rectificación, cancelación u oposición escribe a <a className="text-orange-400 underline" href={`mailto:${CORREO_PRIVACIDAD}`}>{CORREO_PRIVACIDAD}</a>.</p>
    </Marco>
  );
}

export function EliminarCuentaInfo() {
  return (
    <Marco titulo="Eliminar mi cuenta de TOWZ Drive">
      <p><b>Desde la app:</b> abre tu perfil, toca «Eliminar mi cuenta», escribe ELIMINAR y confirma.</p>
      <p><b>Sin la app:</b> escribe a <a className="text-orange-400 underline" href={`mailto:${CORREO_PRIVACIDAD}`}>{CORREO_PRIVACIDAD}</a> desde el correo de tu cuenta y la eliminamos.</p>
      <p><b>Qué se borra:</b> tu nombre, correo, teléfono, foto, datos fiscales y, en su caso, CLABE y licencia. Se cierran todas tus sesiones y deja de recibir avisos.</p>
      <p><b>Qué se conserva:</b> los registros técnicos de los viajes (horas, rutas, fotos y firmas del servicio, cobros) sin ningún dato que te identifique, por necesidades operativas.</p>
    </Marco>
  );
}
