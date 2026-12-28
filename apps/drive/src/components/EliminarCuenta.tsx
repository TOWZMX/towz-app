/* Eliminar mi cuenta: la tienda de Google Play exige que la app permita borrar la cuenta.
   Llama a DELETE /api/auth/me/ (anonimiza nombre, correo, teléfono, foto y datos fiscales; los registros
   operativos se conservan sin vínculo a la persona). Pide escribir ELIMINAR y, si la cuenta tiene
   contraseña, la contraseña. */
import { useState } from "react";
import { Trash2, Loader2, AlertTriangle, X } from "lucide-react";
import { apiDrive, ApiError } from "../services/api";

export default function EliminarCuenta({ deshabilitado = false, onEliminada }: { deshabilitado?: boolean; onEliminada: () => void }) {
  const [abierto, setAbierto] = useState(false);
  const [texto, setTexto] = useState("");
  const [password, setPassword] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState("");

  const cerrar = () => { if (enviando) return; setAbierto(false); setTexto(""); setPassword(""); setError(""); };

  const enviar = async () => {
    setEnviando(true); setError("");
    try {
      await apiDrive.eliminarCuenta(texto.trim(), password);
      setAbierto(false);
      onEliminada();
    } catch (e) {
      if (e instanceof ApiError && e.codigo === "credenciales_invalidas") setError("La contraseña no es correcta.");
      else if (e instanceof ApiError && e.codigo === "cuenta_de_personal_no_se_elimina_aqui") setError("Las cuentas del personal las elimina TOWZ Central.");
      else if (e instanceof ApiError && e.codigo === "sin_conexion") setError("Sin conexión con el servidor. Revisa tu internet.");
      else setError("No se pudo eliminar la cuenta. Intenta de nuevo.");
    } finally { setEnviando(false); }
  };

  return (
    <>
      <button disabled={deshabilitado} onClick={() => setAbierto(true)}
        className={`w-full h-10 mt-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 border ${deshabilitado ? "border-neutral-800 text-neutral-600 cursor-not-allowed" : "border-neutral-800 text-neutral-400 active:scale-[0.98] transition"}`}>
        <Trash2 className="w-3.5 h-3.5" /> Eliminar mi cuenta
      </button>
      {abierto && (
        <div className="fixed inset-0 z-[3000] bg-black/70 flex items-center justify-center p-5" role="dialog" aria-modal="true">
          <div className="w-full max-w-sm rounded-2xl bg-neutral-900 border border-red-900/50 p-5 text-left">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-red-400 font-bold"><AlertTriangle className="w-5 h-5" /> Eliminar cuenta</div>
              <button onClick={cerrar} aria-label="Cerrar" className="text-neutral-500"><X className="w-5 h-5" /></button>
            </div>
            <p className="text-neutral-300 text-sm mt-3 leading-relaxed">
              Se borran tu nombre, correo, teléfono, foto y datos fiscales, y se cierran tus sesiones. No se puede deshacer.
              Los registros de los viajes se conservan sin tus datos personales.
            </p>
            <label className="block text-neutral-400 text-xs mt-4">Escribe <b className="text-neutral-200">ELIMINAR</b> para confirmar</label>
            <input value={texto} onChange={(e) => setTexto(e.target.value)} autoCapitalize="characters" autoComplete="off"
              className="w-full h-11 mt-1 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-neutral-100 text-sm" />
            <label className="block text-neutral-400 text-xs mt-3">Contraseña (si tu cuenta tiene una)</label>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password"
              className="w-full h-11 mt-1 rounded-xl bg-neutral-800 border border-neutral-700 px-3 text-neutral-100 text-sm" />
            {error && <p className="text-red-400 text-xs mt-3" role="alert">{error}</p>}
            <button disabled={texto.trim() !== "ELIMINAR" || enviando} onClick={() => void enviar()}
              className="w-full h-12 mt-4 rounded-xl bg-red-600 disabled:bg-neutral-800 disabled:text-neutral-600 text-white font-bold text-sm flex items-center justify-center gap-2">
              {enviando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />} Eliminar definitivamente
            </button>
            <button onClick={cerrar} className="w-full h-10 mt-2 text-neutral-400 text-sm">Cancelar</button>
          </div>
        </div>
      )}
    </>
  );
}
