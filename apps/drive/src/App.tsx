import { Routes, Route } from 'react-router'
import Home from './pages/Home'
import PaginaCuenta from './pages/PaginaCuenta'
import { Privacidad, EliminarCuentaInfo } from './pages/Legal'

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/privacidad" element={<Privacidad />} />
      <Route path="/eliminar-cuenta" element={<EliminarCuentaInfo />} />
      <Route path="/restablecer" element={<PaginaCuenta modo="restablecer" app="drive" />} />
      <Route path="/confirmar" element={<PaginaCuenta modo="confirmar" app="drive" />} />
    </Routes>
  )
}
