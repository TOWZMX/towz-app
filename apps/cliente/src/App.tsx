import { Routes, Route } from 'react-router'
import Home from './pages/Home'
import RastreoPublico from './pages/Rastreo'
import PaginaCuenta from './pages/PaginaCuenta'
import { Privacidad, EliminarCuentaInfo } from './pages/Legal'

export default function App() {
  return (
    <Routes>
      <Route path="/rastreo/:token" element={<RastreoPublico />} />
      <Route path="/privacidad" element={<Privacidad />} />
      <Route path="/eliminar-cuenta" element={<EliminarCuentaInfo />} />
      <Route path="/restablecer" element={<PaginaCuenta modo="restablecer" app="cliente" />} />
      {/* "/confirmar?token=" (enlace del correo) lo atiende Home; cualquier otra dirección vuelve al inicio */}
      <Route path="*" element={<Home />} />
    </Routes>
  )
}
