// Versión Arquitectura: V16.7 - Persistencia Tri-Capa (REST + LocalStorage + Firestore), Auth Bearer, Fallback JSON y Blindaje de Avatar/Correo
import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  User, Phone, Mail, Lock, Camera, ShieldCheck,
  Bike, Landmark, Save, X, ArrowLeft, AlertCircle, CheckCircle2, Loader2
} from 'lucide-react';
import { doc, setDoc } from 'firebase/firestore';
import { db, FIRESTORE_PATHS } from '@/config/firebase';
import { useAuth } from '@/hooks/useAuth';
import api from '@/config/api';

// Helper para resolver la URL de foto sin importar cómo la devuelva MongoDB/Firestore
const resolverFotoUsuario = (u) => {
  if (!u || typeof u !== 'object') return '';
  return (
    u.fotoUrl ||
    u.foto ||
    u.foto_perfil ||
    u.fotoPerfil ||
    u.avatar ||
    u.photoURL ||
    ''
  );
};

// Helper para persistir en localStorage las llaves comunes de sesión
const persistirUsuarioEnLocalStorage = (usuarioFusionado) => {
  if (typeof window === 'undefined' || !usuarioFusionado) return;
  try {
    const serializado = JSON.stringify(usuarioFusionado);
    const llaves = ['user', 'usuario', 'cimco_user'];
    llaves.forEach((key) => {
      if (localStorage.getItem(key) !== null) {
        localStorage.setItem(key, serializado);
      }
    });
    // Garantizar al menos 'user' actualizado
    localStorage.setItem('user', serializado);
  } catch (err) {
    console.warn('⚠️ [CIMCO-PERFIL] No se pudo persistir el perfil en localStorage:', err);
  }
};

export default function AjustesPerfil({ isOpen, onClose, onBack, onUpdateSuccess }) {
  const navigate = useNavigate();
  const authContext = useAuth() || {};
  const user = authContext.user || null;
  const updateUser = authContext.updateUser || null;

  const [loading, setLoading] = useState(false);
  const [mensajeStatus, setMensajeStatus] = useState({ tipo: '', texto: '' });

  // Estados de formulario
  const [fotoPerfil, setFotoPerfil] = useState(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [nombre, setNombre] = useState('');
  const [telefono, setTelefono] = useState('');
  const [correo, setCorreo] = useState('');
  const [clave, setClave] = useState('');

  // Campos operativos y de rol
  const [placa, setPlaca] = useState('');
  const [numeroInterno, setNumeroInterno] = useState('');
  const [cooperativa, setCooperativa] = useState('');

  // Referencias para limpieza de memoria, temporizadores y evitar resincronización agresiva
  const closeTimerRef = useRef(null);
  const blobUrlRef = useRef(null);
  const inicializadoRef = useRef(false);

  // Identificación dinámica del rol
  const rolUsuario = (user?.rol || user?.role || user?.tipoUsuario || 'pasajero').toLowerCase();
  const esVehicular = ['mototaxi', 'motoparrillero', 'motocarga', 'intermunicipal', 'conductor'].includes(rolUsuario);
  const esDespachador = ['despachador', 'admin', 'operador'].includes(rolUsuario);

  // Sincronización controlada: solo hidrata al abrir el modal o la primera vez, evitando pisar cambios en curso
  useEffect(() => {
    if (isOpen === false) {
      inicializadoRef.current = false;
      return;
    }

    if (user && !inicializadoRef.current) {
      setNombre(user?.nombre || user?.fullName || user?.displayName || '');
      setTelefono(user?.telefono || user?.telefonoMovil || user?.phoneNumber || '');
      setCorreo(user?.correo || user?.email || '');
      setPlaca(user?.placa || user?.vehiculo?.placa || '');
      setNumeroInterno(user?.numeroInterno || user?.vehiculo?.numeroInterno || '');
      setCooperativa(user?.cooperativa || user?.empresa || user?.terminal_sede || '');
      setPreviewUrl(resolverFotoUsuario(user));
      setFotoPerfil(null);
      setClave('');
      setMensajeStatus({ tipo: '', texto: '' });
      inicializadoRef.current = true;
    }
  }, [user, isOpen]);

  // Limpieza estricta de temporizadores y blobs al desmontar
  useEffect(() => {
    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
      }
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
      }
    };
  }, []);

  // Si se utiliza como modal y isOpen viene definido como false, se oculta
  if (isOpen === false) return null;

  // Sanitización en tiempo real para el teléfono (solo dígitos, máximo 10)
  const handleTelefonoChange = (e) => {
    const valorLimpio = (e.target.value || '').replace(/\D/g, '').slice(0, 10);
    setTelefono(valorLimpio);
  };

  // Previsualización y validación de peso de imagen con reseteo de input para re-selección
  const handleImageChange = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > 5 * 1024 * 1024) {
        setMensajeStatus({ tipo: 'error', texto: 'La imagen supera el límite permitido de 5MB.' });
        e.target.value = '';
        return;
      }

      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
      }

      const newBlobUrl = URL.createObjectURL(file);
      blobUrlRef.current = newBlobUrl;

      setFotoPerfil(file);
      setPreviewUrl(newBlobUrl);
      setMensajeStatus({ tipo: '', texto: '' });
    }
  };

  // Manejador centralizado de cierre con fallback seguro
  const handleBackNavigation = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
    }
    inicializadoRef.current = false;
    if (typeof onClose === 'function') {
      onClose();
    } else if (typeof onBack === 'function') {
      onBack();
    } else {
      navigate(-1);
    }
  };

  // Sincronización defensiva en Firestore para sostener cambios tras recargar la app
  const sincronizarFirestore = async (uid, payload) => {
    if (!uid || !db) return;
    const datosFirestore = {
      nombre: payload.nombre,
      fullName: payload.nombre,
      telefono: payload.telefono,
      telefonoMovil: payload.telefono,
      correo: payload.correo,
      email: payload.correo,
      ...(esVehicular ? {
        placa: payload.placa,
        numeroInterno: payload.numeroInterno,
        cooperativa: payload.cooperativa,
        empresa: payload.cooperativa,
      } : {}),
      ...(esDespachador ? {
        cooperativa: payload.cooperativa,
        empresa: payload.cooperativa,
        terminal_sede: payload.cooperativa,
      } : {}),
      ...(payload.fotoUrl ? {
        fotoUrl: payload.fotoUrl,
        foto: payload.fotoUrl,
        fotoPerfil: payload.fotoUrl,
        foto_perfil: payload.fotoUrl,
      } : {}),
      updatedAt: new Date().toISOString(),
    };

    try {
      const pathPrincipal = esVehicular
        ? (FIRESTORE_PATHS?.conductores || 'conductores')
        : (FIRESTORE_PATHS?.usuarios || 'usuarios');
      await setDoc(doc(db, pathPrincipal, String(uid)), datosFirestore, { merge: true });

      // Si es vehicular, reflejar también en `usuarios` por compatibilidad de consultas
      if (esVehicular) {
        const pathUsuarios = FIRESTORE_PATHS?.usuarios || 'usuarios';
        if (pathUsuarios !== pathPrincipal) {
          await setDoc(doc(db, pathUsuarios, String(uid)), datosFirestore, { merge: true }).catch(() => {});
        }
      }
    } catch (fsErr) {
      console.warn('⚠️ [CIMCO-PERFIL-FS] Fallback Firestore no disponible:', fsErr?.message || fsErr);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setMensajeStatus({ tipo: '', texto: '' });

    const nombreSanitizado = nombre.trim();
    const telefonoLimpio = telefono.trim();
    const correoSanitizado = correo.trim().toLowerCase();
    const claveTrimmed = clave.trim();
    const placaSanitizada = placa.trim().toUpperCase();
    const numeroInternoSanitizado = numeroInterno.trim();
    const cooperativaSanitizada = cooperativa.trim();

    if (!nombreSanitizado) {
      setMensajeStatus({ tipo: 'error', texto: 'El nombre completo es obligatorio.' });
      setLoading(false);
      return;
    }

    // Validación de correo electrónico
    const regexCorreo = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!regexCorreo.test(correoSanitizado)) {
      setMensajeStatus({ tipo: 'error', texto: 'Ingrese un correo electrónico válido.' });
      setLoading(false);
      return;
    }

    // Validación estricta de longitud mínima de clave antes de invocar la API
    if (claveTrimmed !== '' && claveTrimmed.length < 6) {
      setMensajeStatus({
        tipo: 'error',
        texto: 'La nueva clave debe tener una longitud mínima de 6 caracteres.'
      });
      setLoading(false);
      return;
    }

    // Validación estricta con RegEx para celular en Colombia (10 dígitos iniciando en 3)
    const regexTelefonoColombia = /^3\d{9}$/;
    if (!regexTelefonoColombia.test(telefonoLimpio)) {
      setMensajeStatus({
        tipo: 'error',
        texto: 'Ingrese un número celular válido de Colombia (10 dígitos iniciando con 3).'
      });
      setLoading(false);
      return;
    }

    const currentToken =
      (typeof window !== 'undefined' && (localStorage.getItem('token') || localStorage.getItem('cimco_token'))) ||
      user?.token ||
      '';
    const authHeader = currentToken ? { Authorization: `Bearer ${currentToken}` } : {};
    const endpoint = rolUsuario === 'pasajero' ? '/pasajeros/perfil' : '/auth/update-profile';

    let usuarioActualizadoApi = {};
    let exitoRest = false;

    try {
      const formData = new FormData();
      formData.append('nombre', nombreSanitizado);
      formData.append('fullName', nombreSanitizado);
      formData.append('telefono', telefonoLimpio);
      formData.append('telefonoMovil', telefonoLimpio);
      formData.append('correo', correoSanitizado);
      formData.append('email', correoSanitizado);
      formData.append('rol', rolUsuario);

      if (claveTrimmed !== '') {
        formData.append('clave', claveTrimmed);
        formData.append('password', claveTrimmed);
      }

      if (esVehicular) {
        formData.append('placa', placaSanitizada);
        formData.append('numeroInterno', numeroInternoSanitizado);
        formData.append('cooperativa', cooperativaSanitizada);
        formData.append('empresa', cooperativaSanitizada);
      } else if (esDespachador) {
        formData.append('cooperativa', cooperativaSanitizada);
        formData.append('empresa', cooperativaSanitizada);
        formData.append('terminal_sede', cooperativaSanitizada);
      } else if (cooperativaSanitizada !== '') {
        formData.append('cooperativa', cooperativaSanitizada);
        formData.append('empresa', cooperativaSanitizada);
      }

      if (fotoPerfil) {
        formData.append('fotoPerfil', fotoPerfil);
        formData.append('foto_perfil', fotoPerfil);
      }

      try {
        const response = await api.put(endpoint, formData, {
          headers: {
            ...authHeader,
            'Content-Type': 'multipart/form-data',
          },
          timeout: 15000,
        });
        usuarioActualizadoApi = response?.data?.usuario || response?.data?.user || response?.data?.pasajero || response?.data || {};
        exitoRest = true;
      } catch (multipartErr) {
        console.warn('⚠️ [CIMCO-PERFIL] Fallo multipart/form-data, intentando fallback JSON:', multipartErr?.message || multipartErr);
        const jsonPayload = {
          nombre: nombreSanitizado,
          fullName: nombreSanitizado,
          telefono: telefonoLimpio,
          telefonoMovil: telefonoLimpio,
          correo: correoSanitizado,
          email: correoSanitizado,
          rol: rolUsuario,
          ...(claveTrimmed !== '' ? { clave: claveTrimmed, password: claveTrimmed } : {}),
          ...(esVehicular ? {
            placa: placaSanitizada,
            numeroInterno: numeroInternoSanitizado,
            cooperativa: cooperativaSanitizada,
            empresa: cooperativaSanitizada,
          } : {}),
          ...(esDespachador ? {
            cooperativa: cooperativaSanitizada,
            empresa: cooperativaSanitizada,
            terminal_sede: cooperativaSanitizada,
          } : {}),
        };
        const responseJson = await api.put(endpoint, jsonPayload, {
          headers: {
            ...authHeader,
            'Content-Type': 'application/json',
          },
          timeout: 12000,
        });
        usuarioActualizadoApi = responseJson?.data?.usuario || responseJson?.data?.user || responseJson?.data?.pasajero || responseJson?.data || {};
        exitoRest = true;
      }

      // Resolver foto persistida (priorizar la URL real devuelta por backend o la existente si no es blob:)
      const fotoApi = resolverFotoUsuario(usuarioActualizadoApi);
      const fotoPrevia = resolverFotoUsuario(user);
      const fotoFinal = fotoApi || (fotoPrevia && !String(fotoPrevia).startsWith('blob:') ? fotoPrevia : '');

      const usuarioFusionado = {
        ...(user || {}),
        ...(typeof usuarioActualizadoApi === 'object' ? usuarioActualizadoApi : {}),
        nombre: nombreSanitizado,
        fullName: nombreSanitizado,
        telefono: telefonoLimpio,
        telefonoMovil: telefonoLimpio,
        correo: correoSanitizado,
        email: correoSanitizado,
        placa: esVehicular ? placaSanitizada : (user?.placa || ''),
        numeroInterno: esVehicular ? numeroInternoSanitizado : (user?.numeroInterno || ''),
        cooperativa: cooperativaSanitizada,
        empresa: cooperativaSanitizada,
        ...(fotoFinal ? {
          fotoUrl: fotoFinal,
          foto: fotoFinal,
          fotoPerfil: fotoFinal,
          foto_perfil: fotoFinal,
          avatar: fotoFinal,
        } : {}),
      };

      // Sincronización en Firestore como respaldo persistente entre recargas
      const uidTarget = user?.uid || user?.id || user?._id || usuarioFusionado?.uid || usuarioFusionado?.id;
      await sincronizarFirestore(uidTarget, usuarioFusionado);

      // Persistir en localStorage y en el contexto global useAuth
      persistirUsuarioEnLocalStorage(usuarioFusionado);

      if (typeof updateUser === 'function') {
        updateUser(usuarioFusionado);
      }

      if (typeof onUpdateSuccess === 'function') {
        onUpdateSuccess(usuarioFusionado);
      }

      if (exitoRest && fotoFinal) {
        setPreviewUrl(fotoFinal);
      }

      setMensajeStatus({ tipo: 'exito', texto: 'Perfil y credenciales actualizados correctamente.' });
      setClave('');
      setFotoPerfil(null);

      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      closeTimerRef.current = setTimeout(() => {
        handleBackNavigation();
      }, 1000);

    } catch (error) {
      console.error('❌ Error actualizando perfil unificado:', error);
      const errorMsg = error?.response?.data?.mensaje || error?.response?.data?.message || 'Error de conexión al actualizar el perfil.';
      setMensajeStatus({ tipo: 'error', texto: errorMsg });
    } finally {
      setLoading(false);
    }
  };

  const esModal = isOpen !== undefined;

  return (
    <div className={esModal
      ? "fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-in fade-in duration-200"
      : "min-h-screen bg-[#080d1a] bg-gradient-to-br from-[#080d1a] via-[#0f172a] to-[#1e1b4b] flex items-center justify-center p-4 font-sans text-slate-100 relative overflow-hidden"
    }>
      <div className="w-full max-w-xl bg-[#121214]/95 border border-white/10 rounded-3xl p-6 shadow-2xl relative overflow-hidden text-white space-y-5 max-h-[90vh] overflow-y-auto">

        {/* Resplandores ambientales CIMCO-UI V9.3 */}
        <div className="absolute -top-12 -left-12 w-36 h-36 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-12 -right-12 w-36 h-36 bg-amber-600/10 rounded-full blur-3xl pointer-events-none" />

        {/* Cabecera */}
        <div className="flex items-center justify-between border-b border-white/10 pb-4">
          <div className="flex items-center gap-3">
            <button
              onClick={handleBackNavigation}
              type="button"
              className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white transition"
            >
              {esModal ? <X size={18} /> : <ArrowLeft size={18} />}
            </button>
            <div>
              <h2 className="text-base font-black uppercase tracking-wider text-amber-500">
                Ajustes del Perfil
              </h2>
              <p className="text-[10px] font-mono uppercase tracking-wider text-zinc-400">
                Rol Activo: <span className="text-amber-400 font-bold">{rolUsuario}</span>
              </p>
            </div>
          </div>
          <div className="hidden sm:flex items-center gap-1.5 px-3 py-1 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-full text-[10px] font-mono uppercase font-bold">
            <ShieldCheck size={12} />
            <span>Perfil Autenticado</span>
          </div>
        </div>

        {/* Feedback de estado */}
        {mensajeStatus.texto && (
          <div className={`p-3 rounded-xl border text-xs font-mono flex items-center gap-2 ${
            mensajeStatus.tipo === 'exito'
              ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/15 border-rose-500/30 text-rose-300'
          }`}>
            {mensajeStatus.tipo === 'exito' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
            <span>{mensajeStatus.texto}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">

          {/* Módulo 1: Identidad y Avatar */}
          <div className="bg-[#0c0c0e]/80 border border-white/5 rounded-2xl p-4 space-y-4">
            <div className="text-[10px] font-mono uppercase tracking-wider text-amber-400 font-bold flex items-center gap-2">
              <User size={14} /> 1. Datos Personales y Foto
            </div>

            <div className="flex flex-col sm:flex-row items-center gap-4">
              <div className="relative">
                <div className="w-20 h-20 rounded-2xl bg-zinc-900 border border-white/10 flex items-center justify-center overflow-hidden">
                  {previewUrl ? (
                    <img src={previewUrl} alt="Avatar" className="w-full h-full object-cover" />
                  ) : (
                    <User size={32} className="text-zinc-600" />
                  )}
                </div>
                <label className="absolute -bottom-2 -right-2 p-2 bg-amber-500 hover:bg-amber-400 text-black rounded-xl cursor-pointer shadow-lg transition active:scale-95">
                  <Camera size={14} />
                  <input type="file" accept="image/*" className="hidden" onChange={handleImageChange} />
                </label>
              </div>

              <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1 text-left">
                  <label className="text-[9px] font-mono uppercase text-zinc-400">Nombre Completo</label>
                  <input
                    type="text"
                    value={nombre}
                    onChange={(e) => setNombre(e.target.value)}
                    required
                    placeholder="Ej: Carlos Fuentes"
                    className="w-full bg-[#121214] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:border-amber-500/50 outline-none font-mono"
                  />
                </div>
                <div className="space-y-1 text-left">
                  <label className="text-[9px] font-mono uppercase text-zinc-400">Celular Contacto (10 Dígitos)</label>
                  <div className="relative">
                    <Phone className="absolute left-3 top-2.5 text-zinc-500" size={14} />
                    <input
                      type="tel"
                      value={telefono}
                      onChange={handleTelefonoChange}
                      required
                      maxLength={10}
                      placeholder="Ej: 3101234567"
                      className="w-full bg-[#121214] border border-white/10 rounded-xl pl-9 pr-3 py-2 text-xs text-white focus:border-amber-500/50 outline-none font-mono"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Módulo 2: Configuración por Rol */}
          {(esVehicular || esDespachador) && (
            <div className="bg-[#0c0c0e]/80 border border-white/5 rounded-2xl p-4 space-y-3">
              <div className="text-[10px] font-mono uppercase tracking-wider text-amber-400 font-bold flex items-center gap-2">
                {esVehicular ? <Bike size={14} /> : <Landmark size={14} />}
                2. Configuración {esVehicular ? 'Operativa y Vehicular' : 'de Terminal/Central'}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {esVehicular && (
                  <>
                    <div className="space-y-1 text-left">
                      <label className="text-[9px] font-mono uppercase text-zinc-400">Placa Vehículo</label>
                      <input
                        type="text"
                        value={placa}
                        onChange={(e) => setPlaca(e.target.value)}
                        placeholder="Ej: ABC123D"
                        className="w-full bg-[#121214] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:border-amber-500/50 outline-none font-mono uppercase"
                      />
                    </div>
                    <div className="space-y-1 text-left">
                      <label className="text-[9px] font-mono uppercase text-zinc-400">Número Interno</label>
                      <input
                        type="text"
                        value={numeroInterno}
                        onChange={(e) => setNumeroInterno(e.target.value)}
                        placeholder="Ej: 045"
                        className="w-full bg-[#121214] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:border-amber-500/50 outline-none font-mono"
                      />
                    </div>
                  </>
                )}

                <div className="space-y-1 text-left sm:col-span-2">
                  <label className="text-[9px] font-mono uppercase text-zinc-400">Empresa / Cooperativa / Terminal</label>
                  <input
                    type="text"
                    value={cooperativa}
                    onChange={(e) => setCooperativa(e.target.value)}
                    placeholder="Ej: Terminal La Jagua"
                    className="w-full bg-[#121214] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:border-amber-500/50 outline-none font-mono"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Módulo 3: Credenciales y Seguridad */}
          <div className="bg-[#0c0c0e]/80 border border-white/5 rounded-2xl p-4 space-y-3">
            <div className="text-[10px] font-mono uppercase tracking-wider text-amber-400 font-bold flex items-center gap-2">
              <Lock size={14} /> {esVehicular || esDespachador ? '3' : '2'}. Credenciales y Acceso
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1 text-left">
                <label className="text-[9px] font-mono uppercase text-zinc-400">Correo Electrónico</label>
                <div className="relative">
                  <Mail className="absolute left-3 top-2.5 text-zinc-500" size={14} />
                  <input
                    type="email"
                    value={correo}
                    onChange={(e) => setCorreo(e.target.value)}
                    required
                    placeholder="ejemplo@correo.com"
                    className="w-full bg-[#121214] border border-white/10 rounded-xl pl-9 pr-3 py-2 text-xs text-white focus:border-amber-500/50 outline-none font-mono"
                  />
                </div>
              </div>

              <div className="space-y-1 text-left">
                <label className="text-[9px] font-mono uppercase text-zinc-400">Nueva Clave (Opcional)</label>
                <div className="relative">
                  <Lock className="absolute left-3 top-2.5 text-zinc-500" size={14} />
                  <input
                    type="password"
                    value={clave}
                    onChange={(e) => setClave(e.target.value)}
                    placeholder="••••••••"
                    className="w-full bg-[#121214] border border-white/10 rounded-xl pl-9 pr-3 py-2 text-xs text-white focus:border-amber-500/50 outline-none font-mono"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Acciones */}
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={handleBackNavigation}
              className="flex-1 py-3 bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-400 hover:text-white text-[10px] font-mono uppercase tracking-wider rounded-xl transition cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex-1 py-3 bg-amber-500 hover:bg-amber-600 text-black font-black text-[10px] font-mono uppercase tracking-wider rounded-xl transition shadow-lg shadow-amber-500/10 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {loading ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>Guardando...</span>
                </>
              ) : (
                <>
                  <Save size={14} />
                  <span>Guardar Cambios</span>
                </>
              )}
            </button>
          </div>

        </form>
      </div>
    </div>
  );
}