// Versión Arquitectura: V22.6 - Fallback Firestore en fetchHistorial cuando REST devuelve [] y prioridad a colección 'viajes' antes de 'rides'
/**
 * Ubicación: frontend/src/pages/mototaxi/HomeMototaxi.jsx
 * Misión: Dashboard táctico para conductores de Mototaxi con telemetría GPS en tiempo real,
 *          saldo sincronizado en vivo con prioridad REST (MongoDB) y fallback Firestore,
 *          historial multi-estado con recarga manual, aceptación atómica idempotente,
 *          navegación GPS al pasajero, chat en vivo, avatar real en header y CIMCO-UI V9.3.
 * Ajustes V22.6:
 *  - `fetchHistorial`: solo hace `return` si `Array.isArray(viajesRest) && viajesRest.length > 0`.
 *    Si REST devuelve `[]` o falla, consulta Firestore priorizando primero la colección `'viajes'`
 *    (`FIRESTORE_PATHS?.viajes || 'viajes'`) y luego `'rides'` (`FIRESTORE_PATHS?.rides || 'rides'`).
 * Ajustes previos V22.5:
 *  - `saldoRestConfirmadoRef`: impide que un snapshot viejo de Firestore pise el saldo real de MongoDB.
 *  - `fetchHistorial` unificado (`viajes` / `rides`), manejo explícito de `errorHistorial`, contador y botón Actualizar.
 *  - `resolverFotoUsuario` + `formData.fotoUrl` + render de `<img>` en el encabezado y actualización desde `AjustesPerfil`.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { doc, onSnapshot, collection, query, where, updateDoc, serverTimestamp, runTransaction, getDocs } from 'firebase/firestore';
import { db, FIRESTORE_PATHS } from '@/config/firebase';
import { useAuth } from '@/hooks/useAuth';
import { useWallet } from '@/hooks/useWallet';
import { useSocket } from '@/hooks/useSocket';
import api from '@/config/api';
import { logger } from '@/utils/logger';
import ModalCalificacion from '@/components/ModalCalificacion';
import AjustesPerfil from '@/components/shared/AjustesPerfil';
import {
  MapPin, Navigation, Wallet, Clock, User, LogOut, Loader,
  Wifi, WifiOff, Settings, Bike, MessageSquare, Send, ExternalLink, X, RefreshCw
} from 'lucide-react';

/**
 * 🛡️ HELPER DE SEGURIDAD: Decodificación y Verificación Local de Expiración JWT
 */
const isTokenExpired = (rawToken) => {
  if (!rawToken || typeof rawToken !== 'string') return true;
  try {
    const parts = rawToken.split('.');
    if (parts.length !== 3) return true;
    const payloadBase64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const base64 = payloadBase64.padEnd(payloadBase64.length + (4 - payloadBase64.length % 4) % 4, '=');
    const decodedJson = JSON.parse(window.atob(base64));
    if (!decodedJson || !decodedJson.exp) return false;

    const currentTimeInSeconds = Math.floor(Date.now() / 1000);
    return decodedJson.exp <= (currentTimeInSeconds + 10);
  } catch (err) {
    logger.error("🚨 [CIMCO-AUTH-GUARD] Error al decodificar JWT:", err);
    return true;
  }
};

// 🔑 Helper de Generación de Claves de Idempotencia (UUID v4)
const generarIdempotencyKey = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `ik_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
};

// 🆔 Helper Defensivo de Identificador de Viaje (MongoDB + Firestore)
const resolverViajeId = (v) => {
  if (!v || typeof v !== 'object') return '';
  return String(v.viajeId || v._id || v.id || '').trim();
};

// 🖼️ Helper para resolver URL de foto desde cualquier contrato de backend/Firestore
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

// 💰 Helper Unificado de Tarifa (Compatible con HomePasajero V21.56 + contratos legacy)
const obtenerTarifaViaje = (v) => {
  if (!v || typeof v !== 'object') return 0;
  const raw =
    v.tarifa ??
    v.tarifaPropuesta ??
    v.valorEstimado ??
    v.valorTarifa ??
    v.valor ??
    v.precio ??
    0;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : 0;
};

// 📍 Helpers Unificados de Origen / Destino
const obtenerOrigenViaje = (v, fallback = 'Ubicación seleccionada') => {
  if (!v || typeof v !== 'object') return fallback;
  if (typeof v.origen === 'string' && v.origen.trim()) return v.origen;
  return (
    v.origenTexto ||
    v.origenDireccion ||
    v.origenManual ||
    v.origen?.direccion ||
    v.origen?.address ||
    v.origen?.nombre ||
    fallback
  );
};

const obtenerDestinoViaje = (v, fallback = '') => {
  if (!v || typeof v !== 'object') return fallback;
  if (typeof v.destino === 'string' && v.destino.trim()) return v.destino;
  return (
    v.destinoTexto ||
    v.destinoDireccion ||
    v.destino?.direccion ||
    v.destino?.address ||
    v.destino?.nombre ||
    fallback
  );
};

// 🗺️ Helper para construir enlace de Google Maps con coordenadas reales de recogida
const obtenerUrlMapaRecogida = (viaje) => {
  const origen = viaje?.origen;
  if (origen && typeof origen === 'object') {
    const lat = origen.lat ?? origen.latitude;
    const lng = origen.lng ?? origen.longitude;
    if (lat !== undefined && lng !== undefined && !isNaN(Number(lat)) && !isNaN(Number(lng))) {
      return `https://www.google.com/maps/dir/?api=1&destination=${Number(lat)},${Number(lng)}`;
    }
  }
  const texto = obtenerOrigenViaje(viaje, '');
  if (texto && texto !== 'Ubicación seleccionada') {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${texto}, La Jagua de Ibirico, Cesar`)}`;
  }
  return null;
};

// 📅 Helper para formatear fechas de MongoDB (ISO) o Firestore (Timestamp)
const formatearFechaViaje = (item) => {
  const raw = item?.createdAt || item?.fechaCreacion || item?.fechacreacion;
  if (!raw) return 'Fecha reciente';
  if (typeof raw === 'object' && raw?.seconds) {
    return new Date(raw.seconds * 1000).toLocaleDateString('es-CO');
  }
  const parsed = new Date(raw);
  return isNaN(parsed.getTime()) ? 'Fecha reciente' : parsed.toLocaleDateString('es-CO');
};

const UMBRAL_MINIMO_COP = 2000;

export default function HomeMototaxi() {
  const { user, logout } = useAuth();
  const { walletData } = useWallet();
  const { socket, isConnected } = useSocket();

  const nombreInicialFallback = user?.email ? user.email.split('@')[0].toUpperCase() : "CIMCO CONDUCTOR";
  const [nombreConductor, setNombreConductor] = useState(nombreInicialFallback);

  const [isOnline, setIsOnline] = useState(false);
  const [loading, setLoading] = useState(false);
  const [solicitudViaje, setSolicitudViaje] = useState(null);
  const [servicioActivo, setServicioActivo] = useState(null);
  const [ofertasDisponibles, setOfertasDisponibles] = useState([]);
  const [cargandoOfertas, setCargandoOfertas] = useState(true);
  const [coords, setCoords] = useState({ lat: 9.5610, lng: -73.3332 }); // La Jagua de Ibirico
  const [mostrarModalCalificacion, setMostrarModalCalificacion] = useState(false);
  const [datosParaCalificar, setDatosParaCalificar] = useState(null);
  const [errorInterno, setErrorInterno] = useState(null);
  const [saldoEnVivo, setSaldoEnVivo] = useState(null);

  // 💬 Estados de Chat Rápido en Vivo durante SERVICIO EN CURSO
  const [chatAbierto, setChatAbierto] = useState(false);
  const [mensajesChat, setMensajesChat] = useState([]);
  const [nuevoMensaje, setNuevoMensaje] = useState('');

  // 🌐 Estado de Conectividad a Internet
  const [isNetworkOnline, setIsNetworkOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  // 📝 Estado Unificado para AjustesPerfil
  const [modoEdicionAjustes, setModoEdicionAjustes] = useState(false);

  const [formData, setFormData] = useState({
    nombre: '',
    telefono: '',
    placa: '',
    vehiculoModelo: '',
    vehiculoColor: '',
    modalidad: 'Mototaxi',
    fotoUrl: ''
  });

  // 📜 Estados para Navegación e Historial
  const [activeTab, setActiveTab] = useState('radar');
  const [historial, setHistorial] = useState([]);
  const [cargandoHistorial, setCargandoHistorial] = useState(false);
  const [errorHistorial, setErrorHistorial] = useState(null);

  const geoWatchRef = useRef(null);
  const formDataRef = useRef(formData);
  const conductorIdRef = useRef(null);
  const servicioActivoRef = useRef(servicioActivo);
  const solicitudViajeRef = useRef(solicitudViaje);
  const socketRef = useRef(socket);
  const acceptLockRef = useRef(false);

  // 🛡️ Evita que un snapshot desincronizado de Firestore pise el saldo real ya confirmado por MongoDB REST / Socket
  const saldoRestConfirmadoRef = useRef(false);

  const conductorId = user?.uid || user?.id || user?._id || localStorage.getItem('conductorId');

  // Monitoreo de red móvil (Online / Offline)
  useEffect(() => {
    const handleOnline = () => {
      logger.info("🌐 [CIMCO-NETWORK] Conexión a red restablecida.");
      setIsNetworkOnline(true);
    };
    const handleOffline = () => {
      logger.warn("⚠️ [CIMCO-NETWORK] Cobertura de red interrumpida.");
      setIsNetworkOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => { formDataRef.current = formData; }, [formData]);
  useEffect(() => { conductorIdRef.current = conductorId; }, [conductorId]);
  useEffect(() => { servicioActivoRef.current = servicioActivo; }, [servicioActivo]);
  useEffect(() => { solicitudViajeRef.current = solicitudViaje; }, [solicitudViaje]);
  useEffect(() => { socketRef.current = socket; }, [socket]);

  // 💰 Resolución estricta de saldo real (Prioriza saldoEnVivo desde REST/Socket/Firestore)
  const saldoBase =
    saldoEnVivo ??
    user?.saldoWallet ??
    user?.billetera?.saldo ??
    user?.saldo ??
    walletData?.saldo ??
    walletData?.balance ??
    0;

  const saldoEfectivo = Math.max(0, Math.round(Number(saldoBase) || 0));
  const puedeOperar = saldoEfectivo >= UMBRAL_MINIMO_COP;

  // Cálculo dinámico de comisión según modalidad operativa
  const calcularComisionServicio = useCallback((valorCarrera) => {
    const modalidadUpper = (formDataRef.current?.modalidad || '').toUpperCase();
    if (modalidadUpper.includes('CARGA')) return 500;
    if (modalidadUpper.includes('INTERMUNICIPAL')) return 0;
    return Math.round(Number(valorCarrera || 0) * 0.10);
  }, []);

  // 🔄 Consulta directa del saldo real en el backend Express/MongoDB
  const consultarSaldoBackend = useCallback(async () => {
    if (!conductorId) return;
    try {
      const currentToken = localStorage.getItem('token') || localStorage.getItem('cimco_token') || user?.token;
      const headers = currentToken ? { Authorization: `Bearer ${currentToken}` } : {};
      const res = await api.get('/billetera/saldo', { headers, timeout: 10000 });
      const saldoApi =
        res?.data?.saldo ??
        res?.data?.balance ??
        res?.data?.data?.saldo ??
        res?.data?.billetera?.saldo;
      if (saldoApi !== undefined && !isNaN(Number(saldoApi))) {
        saldoRestConfirmadoRef.current = true;
        setSaldoEnVivo(Math.max(0, Math.round(Number(saldoApi))));
      }
    } catch (err) {
      logger.warn("⚠️ [CIMCO-SALDO-REST] No se pudo consultar /billetera/saldo:", err?.message || err);
    }
  }, [conductorId, user?.token]);

  // Al montar y cada vez que se abre la pestaña BILLETERA, sincronizar saldo desde MongoDB
  useEffect(() => {
    if (activeTab === 'billetera' || saldoEnVivo === null) {
      consultarSaldoBackend();
    }
  }, [activeTab, consultarSaldoBackend, saldoEnVivo]);

  // 🛡️ Guarda de seguridad: Desconecta si no hay ID válido o si el saldo cae bajo $2.000 COP estando libre
  useEffect(() => {
    if (!conductorId) {
      setIsOnline(false);
      return;
    }
    if (isOnline && !puedeOperar && !servicioActivo) {
      setErrorInterno("⚠️ Saldo inferior a $2.000 COP. Radar pausado hasta realizar una recarga.");
      setIsOnline(false);
    }
  }, [conductorId, isOnline, puedeOperar, servicioActivo]);

  useEffect(() => {
    if (user) {
      const nombreCarga = user?.nombre || user?.displayName || user?.nombreCompleto || nombreInicialFallback;
      const fotoCarga = resolverFotoUsuario(user);
      setNombreConductor(nombreCarga.toUpperCase());
      setFormData({
        nombre: nombreCarga,
        telefono: user?.telefono || user?.lineaContacto || user?.phoneNumber || user?.telefonoMovil || '',
        placa: user?.placa || 'SIN PLACA',
        vehiculoModelo: user?.vehiculoModelo || user?.modelo || '',
        vehiculoColor: user?.vehiculoColor || user?.color || '',
        modalidad: user?.modalidad || user?.tipoServicio || 'Mototaxi',
        fotoUrl: fotoCarga
      });
    }
  }, [user, nombreInicialFallback]);

  // ==================================================================
  // 1. ESCUCHA REACTIVA DE IDENTIDAD Y SALDO FALLBACK EN FIRESTORE
  // ==================================================================
  useEffect(() => {
    let unsubscribe = null;
    if (!user?.uid) return;

    const pathConductores = FIRESTORE_PATHS?.conductores || FIRESTORE_PATHS?.usuarios || 'usuarios';
    const conductorRef = doc(db, pathConductores, user.uid);

    unsubscribe = onSnapshot(conductorRef, (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        const nombreCompleto = data?.nombre || data?.displayName || data?.nombreCompleto || nombreInicialFallback;
        const fotoDoc = resolverFotoUsuario(data);

        // 🛡️ Solo usar saldo de Firestore si MongoDB REST / Socket aún no han confirmado el saldo real
        if (!saldoRestConfirmadoRef.current && (data?.saldo !== undefined || data?.billetera?.saldo !== undefined)) {
          const saldoDoc = Math.round(Number(data?.saldo ?? data?.billetera?.saldo ?? 0));
          setSaldoEnVivo(saldoDoc);
        }

        setNombreConductor(nombreCompleto.toUpperCase());
        setFormData((prev) => ({
          ...prev,
          nombre: nombreCompleto,
          telefono: data?.telefonoMovil || data?.telefono || data?.lineaContacto || prev.telefono,
          placa: data?.placa || prev.placa,
          vehiculoModelo: data?.vehiculoModelo || data?.modelo || prev.vehiculoModelo,
          vehiculoColor: data?.vehiculoColor || data?.color || prev.vehiculoColor,
          modalidad: data?.modalidad || data?.tipoServicio || prev.modalidad,
          fotoUrl: fotoDoc || prev.fotoUrl
        }));
      }
    }, (error) => {
      logger.error("🚨 [CIMCO-IDENTITY-ERROR] Fallo en lectura de perfil:", error);
    });

    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, [user?.uid, nombreInicialFallback]);

  // ==================================================================
  // 2. TRANSMISIÓN DE TELEMETRÍA Y DESCONEXIÓN PERIMETRAL
  // ==================================================================
  const desconectarEcosistema = useCallback(() => {
    if (geoWatchRef.current !== null) {
      navigator.geolocation.clearWatch(geoWatchRef.current);
      geoWatchRef.current = null;
      logger.info("🛰️ [CIMCO-TELEMETRIA] Receptor GPS apagado de forma segura.");
    }
    const currentSocket = socketRef.current;
    if (currentSocket && (currentSocket.connected || isConnected)) {
      const currentUid = conductorIdRef.current;
      const currentFormData = formDataRef.current;
      if (currentUid) {
        currentSocket.emit('conductor:offline', {
          uid: currentUid,
          nombre: currentFormData.nombre,
          placa: currentFormData.placa
        });
        currentSocket.emit('desactivar_conductor', { conductorId: currentUid });
      }
      logger.info("📡 [CIMCO-SOCKET] Notificación de desactivación enviada al socket unificado.");
    }
  }, [isConnected]);

  const ejecutarLogoutDefensivo = useCallback(async () => {
    logger.warn("🚨 [CIMCO-AUTH-DEFENSE] Capturado estado 401 / Token expirado. Ejecutando protocolo de logout defensivo.");

    if (geoWatchRef.current !== null) {
      navigator.geolocation.clearWatch(geoWatchRef.current);
      geoWatchRef.current = null;
    }

    desconectarEcosistema();
    localStorage.clear();
    sessionStorage.clear();

    try {
      if (typeof logout === 'function') {
        await logout();
      }
    } catch (err) {
      logger.error("🚨 [CIMCO-AUTH-DEFENSE] Error al invocar logout de contexto:", err);
    } finally {
      window.location.replace('/login');
    }
  }, [desconectarEcosistema, logout]);

  // Telemetría GPS con Cleanup Estricto
  useEffect(() => {
    let watchId = null;

    if (!isOnline) {
      if (geoWatchRef.current !== null) {
        navigator.geolocation.clearWatch(geoWatchRef.current);
        geoWatchRef.current = null;
      }
      return;
    }

    if (!('geolocation' in navigator)) {
      setErrorInterno("⚠️ Este dispositivo no soporta geolocalización GPS.");
      return;
    }

    logger.info('🛰️ [CIMCO-TELEMETRIA] Encendiendo receptor GPS...');

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (!pos || !pos.coords) return;
        const newCoords = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude
        };
        setCoords(newCoords);

        const activeSocket = socketRef.current;
        const currentUid = conductorIdRef.current || user?.uid;

        if (activeSocket && activeSocket.connected && currentUid) {
          const coordsArray = [pos.coords.longitude, pos.coords.latitude];
          activeSocket.emit('actualizar_ubicacion', { uid: currentUid, coords: coordsArray });

          const currentFormData = formDataRef.current;
          activeSocket.emit('telemetria:location', {
            uid: currentUid,
            coords: newCoords,
            rol: 'mototaxi',
            placa: currentFormData.placa || 'SIN PLACA'
          });
          activeSocket.emit('actualizar_radar_gps', {
            conductorId: currentUid,
            lat: newCoords.lat,
            lng: newCoords.lng
          });
        }
      },
      (err) => logger.error("🚨 Error GPS:", err),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 3000 }
    );

    geoWatchRef.current = watchId;

    return () => {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      if (geoWatchRef.current !== null) {
        navigator.geolocation.clearWatch(geoWatchRef.current);
        geoWatchRef.current = null;
      }
    };
  }, [isOnline, user?.uid]);

  // ==================================================================
  // 3. GOBERNANZA DEL CANAL WEBSOCKET CENTRALIZADO + CHAT EN VIVO
  // ==================================================================
  useEffect(() => {
    if (!socket || !conductorId) return;

    const handleSaldoActualizado = (payload) => {
      const nuevo = payload?.nuevoSaldo ?? payload?.saldo;
      if (nuevo !== undefined && !isNaN(Number(nuevo))) {
        saldoRestConfirmadoRef.current = true;
        setSaldoEnVivo(Math.max(0, Math.round(Number(nuevo))));
        setErrorInterno(null);
      }
    };

    const handleMensajeChat = (payload) => {
      if (!payload?.texto) return;
      const viajeActivoId = resolverViajeId(servicioActivoRef.current);
      if (payload.viajeId && viajeActivoId && String(payload.viajeId) !== String(viajeActivoId)) return;
      setMensajesChat((prev) => [
        ...prev,
        {
          id: `${Date.now()}_${Math.random()}`,
          remitente: payload.remitente || 'pasajero',
          texto: payload.texto,
          hora: new Date().toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })
        }
      ]);
    };

    socket.on('saldo_actualizado', handleSaldoActualizado);
    socket.on('saldo_actualizado_cliente', handleSaldoActualizado);
    socket.on('mensaje_chat_viaje', handleMensajeChat);

    return () => {
      socket.off('saldo_actualizado', handleSaldoActualizado);
      socket.off('saldo_actualizado_cliente', handleSaldoActualizado);
      socket.off('mensaje_chat_viaje', handleMensajeChat);
    };
  }, [socket, conductorId]);

  // Limpiar mensajes cuando termina o cambia el viaje activo
  useEffect(() => {
    if (!servicioActivo) {
      setMensajesChat([]);
      setChatAbierto(false);
    }
  }, [servicioActivo]);

  const enviarMensajeChat = (e) => {
    e.preventDefault();
    const texto = nuevoMensaje.trim();
    const viajeId = resolverViajeId(servicioActivo);
    if (!texto || !viajeId) return;

    const msgObj = {
      viajeId,
      remitente: 'conductor',
      nombre: formDataRef.current.nombre || nombreConductor,
      texto,
      timestamp: new Date().toISOString()
    };

    if (socket && (socket.connected || isConnected)) {
      socket.emit('enviar_mensaje_chat', msgObj);
    }

    setMensajesChat((prev) => [
      ...prev,
      {
        id: `${Date.now()}_local`,
        remitente: 'conductor',
        texto,
        hora: new Date().toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })
      }
    ]);
    setNuevoMensaje('');
  };

  useEffect(() => {
    if (isOnline) {
      if (!conductorId) {
        alert("⚠️ AUTENTICACIÓN REQUERIDA: No se detectó un identificador de conductor válido.");
        setIsOnline(false);
        return;
      }

      if (!puedeOperar) {
        setErrorInterno("⚠️ Saldo insuficiente (< $2.000 COP). Realiza una recarga con el Administrador para operar.");
        setIsOnline(false);
        return;
      }

      if (!socket) {
        logger.warn("⚠️ [CIMCO-SOCKET] Instancia global de Socket no disponible en este momento.");
        return;
      }

      const registrarYUnirSalas = () => {
        socket.emit('conductor:online', {
          uid: conductorId,
          nombre: formDataRef.current.nombre,
          placa: formDataRef.current.placa,
          tipoServicio: formDataRef.current.modalidad || 'Mototaxi'
        });

        socket.emit('registrar_conductor', {
          conductorId,
          tipoServicio: formDataRef.current.modalidad || 'Mototaxi',
          email: user?.email || localStorage.getItem('conductorEmail') || ''
        });

        socket.emit('join_room', 'sala_conductores');
        socket.emit('join_room', 'mototaxi');
        socket.emit('join_room', `conductor_${conductorId}`);
        socket.emit('unir_sala', { sala: 'mototaxi' });
      };

      if (socket.connected || isConnected) {
        registrarYUnirSalas();
      }

      socket.on('connect', registrarYUnirSalas);

      const handleSocketAuthError = (err) => {
        const status = err?.status || err?.statusCode || err?.data?.status;
        const msg = String(err?.message || err?.error || err || '').toLowerCase();

        if (status === 401 || msg.includes('401') || msg.includes('unauthorized') || msg.includes('jwt expired') || msg.includes('token invalid')) {
          logger.error("🚨 [CIMCO-SOCKET-401] Evento de no-autorización capturado en canal Socket:", err);
          alert("🔒 Sesión Expirada: Su token de seguridad ha caducado. Inicie sesión nuevamente.");
          ejecutarLogoutDefensivo();
        }
      };

      const handleNuevaSolicitud = (data) => {
        if (!data) return;

        const activeToken = localStorage.getItem('token') || localStorage.getItem('cimco_token') || user?.token;
        if (isTokenExpired(activeToken)) {
          logger.warn("⚠️ [CIMCO-AUTH-GUARD] JWT expirado detectado al recibir solicitud.");
          ejecutarLogoutDefensivo();
          return;
        }

        let viaje = Array.isArray(data) ? data[0] : data;
        if (viaje && typeof viaje === 'object' && viaje.viaje) {
          viaje = viaje.viaje;
        }

        if (!viaje) return;

        if (!servicioActivoRef.current && !solicitudViajeRef.current) {
          setSolicitudViaje(viaje);
        }
      };

      const handleViajeRemovido = (payload) => {
        const viajeIdRemover = payload?.viajeId || payload?._id || payload?.id;
        if (!viajeIdRemover) return;

        setOfertasDisponibles((prev) => prev.filter((v) => v.id !== viajeIdRemover && v._id !== viajeIdRemover && v.viajeId !== viajeIdRemover));
        setSolicitudViaje((prev) => {
          if (!prev) return null;
          const currentId = resolverViajeId(prev);
          return currentId === String(viajeIdRemover) ? null : prev;
        });
      };

      socket.on('connect_error', handleSocketAuthError);
      socket.on('error', handleSocketAuthError);
      socket.on('exception', handleSocketAuthError);
      socket.on('viaje_difundido', handleNuevaSolicitud);
      socket.on('solicitud_servicio', handleNuevaSolicitud);
      socket.on('nuevo_viaje', handleNuevaSolicitud);
      socket.on('servicio_disponible', handleNuevaSolicitud);
      socket.on('nuevo_servicio_mototaxi', handleNuevaSolicitud);
      socket.on('nuevo_viaje_disponible', handleNuevaSolicitud);
      socket.on('viaje_removido_radar', handleViajeRemovido);

      return () => {
        if (socket) {
          socket.off('connect', registrarYUnirSalas);
          socket.off('connect_error', handleSocketAuthError);
          socket.off('error', handleSocketAuthError);
          socket.off('exception', handleSocketAuthError);
          socket.off('viaje_difundido', handleNuevaSolicitud);
          socket.off('solicitud_servicio', handleNuevaSolicitud);
          socket.off('nuevo_viaje', handleNuevaSolicitud);
          socket.off('servicio_disponible', handleNuevaSolicitud);
          socket.off('nuevo_servicio_mototaxi', handleNuevaSolicitud);
          socket.off('nuevo_viaje_disponible', handleNuevaSolicitud);
          socket.off('viaje_removido_radar', handleViajeRemovido);
        }
      };
    }
  }, [
    isOnline,
    conductorId,
    puedeOperar,
    socket,
    isConnected,
    user?.email,
    user?.token,
    ejecutarLogoutDefensivo
  ]);

  useEffect(() => {
    return () => {
      if (geoWatchRef.current !== null) {
        navigator.geolocation.clearWatch(geoWatchRef.current);
        geoWatchRef.current = null;
      }
      desconectarEcosistema();
    };
  }, [desconectarEcosistema]);

  const handleToggleState = () => {
    setErrorInterno(null);
    if (!isOnline && !isNetworkOnline) {
      setErrorInterno("⚠️ Sin conexión a internet. Verifica tus datos móviles antes de activar el radar.");
      return;
    }
    if (!isOnline && !puedeOperar) {
      setErrorInterno("⚠️ Saldo insuficiente (< $2.000 COP). Realiza una recarga con el Administrador para operar.");
      alert("⚠️ FONDO INSUFICIENTE: Su cuenta TAXIA CIMCO requiere un saldo mínimo de $2.000 COP para activarse en red.");
      return;
    }

    const nextState = !isOnline;
    setIsOnline(nextState);

    if (socket && (socket.connected || isConnected)) {
      if (!nextState) {
        desconectarEcosistema();
      } else {
        socket.emit('conductor:online', {
          uid: conductorId,
          nombre: formData.nombre,
          placa: formData.placa
        });
      }
    }
  };

  const handleAceptarCarrera = async (carrera) => {
    setErrorInterno(null);
    if (!carrera || loading || acceptLockRef.current) return;

    if (!isNetworkOnline) {
      setErrorInterno("⚠️ Sin conexión a internet. No se puede aceptar el servicio en este momento.");
      return;
    }

    if (!puedeOperar) {
      setErrorInterno("⚠️ Saldo insuficiente (< $2.000 COP). Realiza una recarga con el Administrador para operar.");
      alert("⚠️ Saldo insuficiente (< $2.000 COP). Realiza una recarga con el Administrador para operar.");
      return;
    }

    const valorCarrera = obtenerTarifaViaje(carrera);
    const comisionRequerida = calcularComisionServicio(valorCarrera);
    if (saldoEfectivo < comisionRequerida) {
      setErrorInterno(`⚠️ Saldo insuficiente ($${saldoEfectivo.toLocaleString('es-CO')} COP) para cubrir la comisión ($${comisionRequerida.toLocaleString('es-CO')} COP).`);
      alert("⚠️ Saldo insuficiente para cubrir la comisión de este servicio.");
      return;
    }

    const carreraIdTarget = resolverViajeId(carrera);
    await aceptarViaje(carreraIdTarget);
  };

  // ==================================================================
  // 4. HISTORIAL URBANO RESILIENTE (REST solo si length > 0 + FALLBACK 'viajes' -> 'rides')
  // ==================================================================
  const fetchHistorial = useCallback(async () => {
    const conductorIdTarget = user?.uid || user?.id || user?._id || conductorId;

    if (!conductorIdTarget) {
      setCargandoHistorial(false);
      return;
    }

    setCargandoHistorial(true);
    setErrorHistorial(null);

    try {
      const res = await api.get(`/viajes/historial?conductorId=${conductorIdTarget}`);
      const viajesRest =
        res?.data?.data ||
        res?.data?.viajes ||
        (Array.isArray(res?.data) ? res.data : null);

      // Solo retornar de REST si realmente trae registros; si viene [] continúa al fallback Firestore
      if (Array.isArray(viajesRest) && viajesRest.length > 0) {
        setHistorial(viajesRest);
        setCargandoHistorial(false);
        return;
      }
    } catch (err) {
      if (err?.response && err.response.status === 401) {
        logger.error("🚨 [CIMCO-REST-401] Token inválido o expirado al consultar historial.");
        await ejecutarLogoutDefensivo();
        return;
      }
      logger.warn("⚠️ Fallo en API REST, ejecutando respaldo Firestore:", err);
    }

    try {
      const estadosFinalizados = ['COMPLETADO', 'FINALIZADO', 'finalizado', 'completado'];
      const coleccionesOrden = Array.from(new Set([
        FIRESTORE_PATHS?.viajes || 'viajes',
        FIRESTORE_PATHS?.rides || 'rides'
      ]));

      let docs = [];
      for (const pathCol of coleccionesOrden) {
        const q = query(
          collection(db, pathCol),
          where('conductorId', '==', conductorIdTarget),
          where('estado', 'in', estadosFinalizados)
        );
        const snapshot = await getDocs(q);
        if (!snapshot.empty) {
          docs = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
          break;
        }
      }

      docs.sort((a, b) => {
        const timestampA = a.fechaCreacion?.seconds || a.fechacreacion?.seconds || (a.createdAt ? new Date(a.createdAt).getTime() / 1000 : 0);
        const timestampB = b.fechaCreacion?.seconds || b.fechacreacion?.seconds || (b.createdAt ? new Date(b.createdAt).getTime() / 1000 : 0);
        return timestampB - timestampA;
      });

      setHistorial(docs);
    } catch (noSqlErr) {
      logger.error("❌ Fallo en fallback NoSQL:", noSqlErr);
      setErrorHistorial("No se pudo cargar el historial en este momento.");
    } finally {
      setCargandoHistorial(false);
    }
  }, [user, conductorId, ejecutarLogoutDefensivo]);

  useEffect(() => {
    if (activeTab === 'historial') {
      fetchHistorial();
    }
  }, [activeTab, fetchHistorial]);

  // ==================================================================
  // 5. ESCUCHA ATÓMICA DE OFERTAS EN RADAR FIRESTORE
  // ==================================================================
  useEffect(() => {
    let unsubscribe = null;

    if (!user?.uid || !isOnline) {
      setOfertasDisponibles([]);
      return;
    }

    setCargandoOfertas(true);
    const pathViajes = FIRESTORE_PATHS?.viajes || 'viajes';
    const q = query(
      collection(db, pathViajes),
      where('estado', '==', 'SOLICITADO')
    );

    unsubscribe = onSnapshot(q, (snapshot) => {
      const ofertas = [];
      snapshot.forEach((docSnap) => {
        ofertas.push({ id: docSnap.id, ...docSnap.data() });
      });
      setOfertasDisponibles(ofertas);
      setCargandoOfertas(false);
    }, (error) => {
      logger.error("🚨 [CIMCO-RADAR-ERROR] Fallo en la escucha de viajes:", error);
      setCargandoOfertas(false);
    });

    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, [user?.uid, isOnline]);

  // ==================================================================
  // 6. MONITOR DE VIAJE ACTIVO EN HILO DEL CONDUCTOR (SIN RE-SUSCRIPCIONES)
  // ==================================================================
  useEffect(() => {
    let unsubscribe = null;
    if (!user?.uid) return;

    const pathViajes = FIRESTORE_PATHS?.viajes || 'viajes';
    const q = query(
      collection(db, pathViajes),
      where('conductorId', '==', user.uid),
      where('estado', 'in', ['ACEPTADO', 'EN_SITIO', 'EN_VIAJE'])
    );

    unsubscribe = onSnapshot(q, (snapshot) => {
      if (!snapshot.empty) {
        const docActivo = snapshot.docs[0];
        setServicioActivo({ id: docActivo.id, ...docActivo.data() });
        setSolicitudViaje(null);
      } else {
        const previo = servicioActivoRef.current;
        const viajeIdResuelto = resolverViajeId(previo);
        if (previo && viajeIdResuelto && (previo.estado === 'EN_VIAJE' || previo.estado === 'FINALIZADO' || previo.estado === 'COMPLETADO')) {
          setDatosParaCalificar({
            id: viajeIdResuelto,
            clienteNombre: previo.clienteNombre || previo.nombrePasajero || 'Pasajero CIMCO'
          });
          setMostrarModalCalificacion(true);
        }
        setServicioActivo(null);
      }
    });

    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, [user?.uid]);

  // ==================================================================
  // 7. ACCIONES DE GESTIÓN DE DESPACHOS (IDEMPOTENTE Y ATÓMICO)
  // ==================================================================
  const aceptarViaje = async (viajeIdParam) => {
    const viajeIdTarget = viajeIdParam || resolverViajeId(solicitudViaje) || solicitudViaje?.idViaje;
    if (!viajeIdTarget && !solicitudViaje) return;
    if (acceptLockRef.current) return;

    if (!puedeOperar) {
      setErrorInterno("⚠️ Saldo insuficiente (< $2.000 COP). Realiza una recarga con el Administrador para operar.");
      setSolicitudViaje(null);
      return;
    }

    const currentToken = localStorage.getItem('token') || localStorage.getItem('cimco_token') || user?.token;
    if (isTokenExpired(currentToken)) {
      logger.warn("⚠️ [CIMCO-AUTH-GUARD] Intento de aceptación con JWT expirado.");
      setSolicitudViaje(null);
      await ejecutarLogoutDefensivo();
      return;
    }

    acceptLockRef.current = true;
    setLoading(true);
    const idCorrecto = String(viajeIdTarget).trim();
    const idConductorActual = user?.uid || user?.id || user?._id || conductorId || localStorage.getItem('conductorId');
    const idempotencyKey = generarIdempotencyKey();

    try {
      logger.info(`⚡ [ACID-DESPACHO] Reclamando viaje ID: ${idCorrecto} para Conductor: ${idConductorActual}`);

      const headers = {
        'X-Idempotency-Key': idempotencyKey
      };
      if (currentToken) headers['Authorization'] = `Bearer ${currentToken}`;
      if (idConductorActual) headers['x-conductor-id'] = idConductorActual;

      const respuesta = await api.post('/viajes/aceptar', {
        viajeId: idCorrecto,
        conductorId: idConductorActual
      }, { headers, timeout: 12000 });

      if (respuesta?.data?.success) {
        if (socket && (socket.connected || isConnected)) {
          socket.emit('aceptar_carrera', { carreraId: idCorrecto, conductorId: idConductorActual });
        }
        const viajeBackend = respuesta.data.viaje || respuesta.data.data || {};
        setServicioActivo({
          ...solicitudViaje,
          ...viajeBackend,
          id: resolverViajeId(viajeBackend) || idCorrecto,
          viajeId: idCorrecto,
          estado: 'ACEPTADO'
        });
        setSolicitudViaje(null);
        logger.info("✅ [ACID-DESPACHO] Viaje adjudicado y sincronizado con éxito.");
      }
    } catch (error) {
      logger.error("Error al aceptar viaje:", error);

      if (error.response && error.response.status === 401) {
        alert("⚠️ Tu cuenta requiere reautenticación. Inicia sesión nuevamente.");
        await ejecutarLogoutDefensivo();
        return;
      }

      if (error?.response && error.response.status === 409) {
        const msgConflicto = error.response.data?.error || error.response.data?.message || 'La solicitud caducó o fue tomada por otro operador.';
        alert(msgConflicto);
        setOfertasDisponibles((prev) => prev.filter((v) => v.id !== idCorrecto && v._id !== idCorrecto && v.viajeId !== idCorrecto));
        setSolicitudViaje(null);
      } else {
        const msgError = error?.response?.data?.message || error?.response?.data?.error || "Error de conexión al procesar la solicitud.";
        alert(msgError);
        setSolicitudViaje(null);
      }
    } finally {
      setLoading(false);
      acceptLockRef.current = false;
    }
  };

  const capturarOferta = async (viajeId) => {
    if (loading || acceptLockRef.current) return;

    const ofertaObj = ofertasDisponibles.find((v) => v.id === viajeId || v._id === viajeId);
    if (ofertaObj) {
      await handleAceptarCarrera(ofertaObj);
      return;
    }

    if (!puedeOperar) {
      setErrorInterno("⚠️ Saldo insuficiente (< $2.000 COP). Realiza una recarga con el Administrador para operar.");
      return;
    }

    const currentToken = localStorage.getItem('token') || localStorage.getItem('cimco_token') || user?.token;
    if (isTokenExpired(currentToken)) {
      await ejecutarLogoutDefensivo();
      return;
    }

    try {
      const pathViajes = FIRESTORE_PATHS?.viajes || 'viajes';
      const viajeRef = doc(db, pathViajes, viajeId);
      await runTransaction(db, async (transaction) => {
        const viajeSnap = await transaction.get(viajeRef);
        if (!viajeSnap.exists()) throw new Error("El viaje no existe en la matriz distribuidora.");

        const datosViaje = viajeSnap.data();
        if (datosViaje?.estado !== 'SOLICITADO') {
          throw new Error("Lo sentimos, este servicio ya fue capturado por otra unidad.");
        }

        const valorCarrera = obtenerTarifaViaje(datosViaje);
        const comisionRequerida = calcularComisionServicio(valorCarrera);
        if (saldoEfectivo < comisionRequerida) {
          throw new Error("⚠️ Saldo insuficiente para cubrir la comisión de este servicio.");
        }

        transaction.update(viajeRef, {
          estado: 'ACEPTADO',
          conductorId: user?.uid,
          conductorNombre: nombreConductor,
          conductorPlaca: formData.placa,
          conductorTipoServicio: formData.modalidad,
          fechaAceptado: serverTimestamp()
        });
      });
    } catch (err) {
      logger.error("🚨 [CIMCO-CAPTURE-FAIL] Bloqueo transaccional:", err?.message);
      alert(err?.message);
      setOfertasDisponibles((prev) => prev.filter((v) => v.id !== viajeId && v._id !== viajeId));
    }
  };

  const transicionarEstadoViaje = async (nuevoEstado) => {
    const viajeIdResuelto = resolverViajeId(servicioActivo);
    if (!viajeIdResuelto) return;
    if (!isNetworkOnline) {
      setErrorInterno("⚠️ Sin conexión a internet. Reconecta para actualizar el estado del viaje.");
      return;
    }

    // 🛡️ Fijar datos de calificación inmediatamente al finalizar para no perder el ID
    if (nuevoEstado === 'COMPLETADO') {
      setDatosParaCalificar({
        id: viajeIdResuelto,
        clienteNombre: servicioActivo?.clienteNombre || servicioActivo?.nombrePasajero || 'Pasajero CIMCO'
      });
      setMostrarModalCalificacion(true);
    }

    try {
      const pathViajes = FIRESTORE_PATHS?.viajes || 'viajes';
      const viajeRef = doc(db, pathViajes, viajeIdResuelto);

      // 🔄 Sincronización con el Core Express/MongoDB al completar el viaje + actualización inmediata de saldo
      if (nuevoEstado === 'COMPLETADO') {
        const currentToken = localStorage.getItem('token') || localStorage.getItem('cimco_token') || user?.token;
        const headers = currentToken ? { Authorization: `Bearer ${currentToken}` } : {};
        api.post('/viajes/completar', { viajeId: viajeIdResuelto }, { headers, timeout: 12000 })
          .then((res) => {
            const saldoRestante =
              res?.data?.saldoRestante ??
              res?.data?.saldoFinalConductor ??
              res?.data?.nuevoSaldo ??
              res?.data?.data?.saldoRestante;
            if (saldoRestante !== undefined && !isNaN(Number(saldoRestante))) {
              saldoRestConfirmadoRef.current = true;
              setSaldoEnVivo(Math.max(0, Math.round(Number(saldoRestante))));
            }
          })
          .catch((apiErr) => {
            logger.warn("⚠️ [CIMCO-COMPLETAR-REST] Fallo no bloqueante al sincronizar cierre con Core:", apiErr?.message || apiErr);
          });
      }

      await updateDoc(viajeRef, {
        estado: nuevoEstado,
        [`fecha_${nuevoEstado.toLowerCase()}`]: serverTimestamp()
      });
    } catch (err) {
      logger.error("🚨 [CIMCO-STATE-FAIL] Error al mutar estado:", err);
      setErrorInterno("⚠️ Error al actualizar estado del servicio. Reintenta en unos segundos.");
    }
  };

  const rechazarViaje = () => {
    logger.info("👎 [CIMCO-RADAR] Operador rechaza visualmente la oferta.");
    setSolicitudViaje(null);
  };

  const handleCerrarSesion = async () => {
    if (window.confirm("¿Desea cerrar sesión y salir de la consola de operaciones?")) {
      await ejecutarLogoutDefensivo();
    }
  };

  const currentDriverName = formData.nombre || nombreConductor || 'CONDUCTOR';
  const currentPlate = formData.placa || 'SIN PLACA';
  const currentDriverPhoto = formData.fotoUrl || resolverFotoUsuario(user);
  const urlMapaRecogida = servicioActivo ? obtenerUrlMapaRecogida(servicioActivo) : null;

  if (modoEdicionAjustes) {
    return (
      <AjustesPerfil
        onBack={() => setModoEdicionAjustes(false)}
        onUpdateSuccess={(datosActualizados) => {
          if (datosActualizados && typeof datosActualizados === 'object') {
            const nuevoNombre = datosActualizados.nombre || datosActualizados.displayName || datosActualizados.nombreCompleto;
            const nuevaFoto = resolverFotoUsuario(datosActualizados);
            if (nuevoNombre) {
              setNombreConductor(String(nuevoNombre).toUpperCase());
            }
            setFormData((prev) => ({
              ...prev,
              nombre: nuevoNombre || prev.nombre,
              telefono: datosActualizados.telefonoMovil || datosActualizados.telefono || datosActualizados.lineaContacto || prev.telefono,
              placa: datosActualizados.placa || prev.placa,
              vehiculoModelo: datosActualizados.vehiculoModelo || datosActualizados.modelo || prev.vehiculoModelo,
              vehiculoColor: datosActualizados.vehiculoColor || datosActualizados.color || prev.vehiculoColor,
              modalidad: datosActualizados.modalidad || datosActualizados.tipoServicio || prev.modalidad,
              fotoUrl: nuevaFoto || prev.fotoUrl
            }));
          }
          setModoEdicionAjustes(false);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#0d0e12] text-slate-100 flex flex-col justify-between font-sans relative overflow-x-hidden selection:bg-sky-500 selection:text-white">

      {/* 📡 ALERTA DE COBERTURA DE RED */}
      {!isNetworkOnline && (
        <div className="bg-red-500/90 text-white text-xs text-center py-1 font-bold flex items-center justify-center gap-2 animate-pulse sticky top-0 z-50 shadow-md">
          <WifiOff className="w-3.5 h-3.5" />
          <span>Sin conexión a internet. Reintentando...</span>
        </div>
      )}

      {/* ⚠️ NOTIFICACIÓN DE SALDO / CONECTIVIDAD */}
      {errorInterno && (
        <div className="bg-amber-500/90 text-slate-950 text-xs text-center py-1.5 px-4 font-bold flex items-center justify-center gap-2 sticky top-0 z-50 shadow-md">
          <span>{errorInterno}</span>
        </div>
      )}

      {/* ════════════════ HEADER SUPERIOR TAQUÍMETRO Y NAVEGACIÓN ════════════════ */}
      <header className="sticky top-0 z-40 bg-[#121214]/80 backdrop-blur-md border-b border-white/5 px-4 py-3 flex items-center justify-between shadow-xl">

        {/* ID Conductor & Vehículo */}
        <div className="flex items-center gap-3">
          <button
            onClick={() => setModoEdicionAjustes(true)}
            className="relative group p-0.5 rounded-xl bg-gradient-to-tr from-sky-500/20 to-amber-500/20 border border-white/10 hover:border-white/30 transition-all duration-300 active:scale-95 text-left"
            title="Configurar Perfil General"
          >
            <div className="bg-[#181920] px-3 py-1.5 rounded-[10px] flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-sky-500/10 border border-sky-500/30 flex items-center justify-center text-sky-400 font-bold shadow-inner shrink-0 overflow-hidden">
                {currentDriverPhoto ? (
                  <img
                    src={currentDriverPhoto}
                    alt={currentDriverName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <User className="w-4 h-4" />
                )}
              </div>
              <div className="text-left">
                <p className="text-xs font-bold text-white tracking-wide uppercase max-w-[120px] sm:max-w-[180px] truncate">
                  {currentDriverName}
                </p>
                <div className="flex items-center gap-1.5 text-[10px] text-slate-400 font-mono">
                  <span className="text-sky-400 font-bold tracking-wider">{currentPlate}</span>
                  <span>•</span>
                  <span className="text-slate-300">{formData.modalidad}</span>
                </div>
              </div>
              <Settings className="w-3.5 h-3.5 text-slate-400 group-hover:text-amber-400 transition-colors ml-1 shrink-0" />
            </div>
          </button>
        </div>

        {/* Acciones de Estado (ONLINE / OFFLINE) y Billetera */}
        <div className="flex items-center gap-2 sm:gap-3">

          <button
            onClick={handleToggleState}
            disabled={!puedeOperar && !isOnline}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-black tracking-wider transition-all duration-300 active:scale-95 border ${
              !puedeOperar && !isOnline
                ? 'bg-slate-800/50 text-slate-500 border-slate-700/50 cursor-not-allowed opacity-60'
                : isOnline
                ? 'bg-gradient-to-r from-sky-500/20 via-blue-500/15 to-sky-600/20 text-sky-300 border-sky-400/40 shadow-[0_0_20px_rgba(56,189,248,0.25)] hover:bg-sky-500/30'
                : 'bg-gradient-to-r from-amber-500/20 via-orange-500/15 to-amber-600/20 text-amber-300 border-amber-500/40 shadow-[0_0_20px_rgba(245,158,11,0.20)] hover:bg-amber-500/30'
            }`}
          >
            {isOnline ? (
              <>
                <span className="relative flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-sky-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-sky-400"></span>
                </span>
                <Wifi className="w-3.5 h-3.5 text-sky-400" />
                <span>ONLINE</span>
              </>
            ) : (
              <>
                <span className="h-2.5 w-2.5 rounded-full bg-amber-500"></span>
                <WifiOff className="w-3.5 h-3.5 text-amber-400" />
                <span>OFFLINE</span>
              </>
            )}
          </button>

          {/* Saldo de Billetera */}
          <div className={`bg-[#181920] border px-3 py-1.5 rounded-xl flex items-center gap-1.5 text-xs font-mono font-bold shadow-sm ${
            saldoEfectivo < UMBRAL_MINIMO_COP ? 'border-amber-500/40 text-amber-400' : 'border-white/10 text-emerald-400'
          }`}>
            <Wallet className="w-3.5 h-3.5" />
            <span>${saldoEfectivo.toLocaleString('es-CO')}</span>
          </div>

          {/* Cerrar Sesión */}
          <button
            onClick={handleCerrarSesion}
            className="p-2 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 hover:bg-red-500/20 hover:text-red-300 transition-colors"
            title="Cerrar Sesión"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* ════════════════ ÁREA CENTRAL: RADAR / TELEMETRÍA ════════════════ */}
      <main className="flex-1 flex flex-col items-center justify-center p-4 relative z-10 my-auto">
        {activeTab === 'radar' && (
          <div className="w-full max-w-lg mx-auto flex flex-col items-center">

            {/* Tarjeta de Servicio Activo */}
            {servicioActivo ? (
              <div className="w-full bg-[#121214]/90 backdrop-blur-md border border-emerald-500/40 rounded-2xl p-6 shadow-2xl relative overflow-hidden mb-6">
                <div className="flex justify-between items-center pb-4 border-b border-white/10 mb-4">
                  <span className="text-xs font-bold text-emerald-400 uppercase tracking-widest flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping"></span>
                    SERVICIO EN CURSO
                  </span>
                  <span className="text-xs font-mono font-bold text-white bg-emerald-500/20 px-2.5 py-1 rounded-lg border border-emerald-500/30">
                    {servicioActivo.estado}
                  </span>
                </div>
                <div className="space-y-3 mb-5 text-left">
                  <p className="text-sm font-bold text-white flex items-center gap-2">
                    <User className="w-4 h-4 text-sky-400" />
                    {servicioActivo.clienteNombre || servicioActivo.nombrePasajero || 'Pasajero CIMCO'}
                  </p>
                  <p className="text-xs text-slate-300 flex items-start gap-2">
                    <MapPin className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span><strong>Origen:</strong> {obtenerOrigenViaje(servicioActivo)}</span>
                  </p>
                  {obtenerDestinoViaje(servicioActivo) && (
                    <p className="text-xs text-slate-300 flex items-start gap-2">
                      <Navigation className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                      <span><strong>Destino:</strong> {obtenerDestinoViaje(servicioActivo)}</span>
                    </p>
                  )}
                  <p className="text-lg font-mono font-bold text-emerald-400 pt-2">
                    ${obtenerTarifaViaje(servicioActivo).toLocaleString('es-CO')} COP
                  </p>
                </div>

                {/* 🗺️ ACCIONES RÁPIDAS: MAPA DE RECOGIDA + CHAT CON PASAJERO */}
                <div className="grid grid-cols-2 gap-2.5 mb-4">
                  {urlMapaRecogida ? (
                    <a
                      href={urlMapaRecogida}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-300 font-bold text-[11px] uppercase tracking-wider transition-all"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Ver ruta / Mapa</span>
                    </a>
                  ) : (
                    <div className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-slate-800/40 border border-white/5 text-slate-500 font-bold text-[11px] uppercase">
                      <MapPin className="w-3.5 h-3.5" />
                      <span>Sin GPS origen</span>
                    </div>
                  )}

                  <button
                    onClick={() => setChatAbierto((prev) => !prev)}
                    className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl border font-bold text-[11px] uppercase tracking-wider transition-all ${
                      chatAbierto
                        ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                        : 'bg-zinc-900/70 hover:bg-zinc-800 border-white/10 text-slate-200'
                    }`}
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>Chat ({mensajesChat.length})</span>
                  </button>
                </div>

                {/* 💬 PANEL DESPLEGABLE DE CHAT RÁPIDO EN VIVO */}
                {chatAbierto && (
                  <div className="mb-4 bg-[#0d0e12]/90 border border-white/10 rounded-xl p-3 flex flex-col gap-2">
                    <div className="flex items-center justify-between border-b border-white/10 pb-1.5">
                      <span className="text-[10px] font-bold text-sky-400 uppercase tracking-wider">
                        Chat con Pasajero (ID ...{resolverViajeId(servicioActivo).slice(-5).toUpperCase()})
                      </span>
                      <button
                        onClick={() => setChatAbierto(false)}
                        className="text-slate-400 hover:text-white"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1 text-left">
                      {mensajesChat.length === 0 ? (
                        <p className="text-[11px] text-slate-500 text-center py-3">
                          Aún no hay mensajes. Escribe al pasajero para coordinar la recogida.
                        </p>
                      ) : (
                        mensajesChat.map((m) => (
                          <div
                            key={m.id}
                            className={`p-2 rounded-lg text-xs max-w-[85%] ${
                              m.remitente === 'conductor'
                                ? 'ml-auto bg-sky-500/20 border border-sky-500/30 text-sky-100'
                                : 'mr-auto bg-zinc-800 border border-white/10 text-slate-200'
                            }`}
                          >
                            <p>{m.texto}</p>
                            <span className="text-[9px] text-slate-400 block mt-0.5 text-right">{m.hora}</span>
                          </div>
                        ))
                      )}
                    </div>

                    <form onSubmit={enviarMensajeChat} className="flex gap-2 pt-1">
                      <input
                        type="text"
                        value={nuevoMensaje}
                        onChange={(e) => setNuevoMensaje(e.target.value)}
                        placeholder="Escribe un mensaje..."
                        className="flex-1 bg-zinc-900 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-500/50"
                      />
                      <button
                        type="submit"
                        disabled={!nuevoMensaje.trim()}
                        className="px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-white disabled:opacity-40 transition-all"
                      >
                        <Send className="w-3.5 h-3.5" />
                      </button>
                    </form>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  {servicioActivo.estado === 'ACEPTADO' && (
                    <button
                      onClick={() => transicionarEstadoViaje('EN_SITIO')}
                      className="col-span-2 py-3 rounded-xl bg-sky-500 hover:bg-sky-400 text-white font-bold text-xs uppercase tracking-wider transition-all"
                    >
                      LLEGUÉ AL SITIO DE RECOGIDA
                    </button>
                  )}
                  {servicioActivo.estado === 'EN_SITIO' && (
                    <button
                      onClick={() => transicionarEstadoViaje('EN_VIAJE')}
                      className="col-span-2 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white font-bold text-xs uppercase tracking-wider transition-all"
                    >
                      INICIAR CARRERA CON PASAJERO
                    </button>
                  )}
                  {servicioActivo.estado === 'EN_VIAJE' && (
                    <button
                      onClick={() => transicionarEstadoViaje('COMPLETADO')}
                      className="col-span-2 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs uppercase tracking-wider transition-all"
                    >
                      FINALIZAR SERVICIO
                    </button>
                  )}
                </div>
              </div>
            ) : solicitudViaje ? (
              <div className="w-full bg-[#121214]/95 backdrop-blur-md border border-amber-500/50 rounded-2xl p-6 shadow-2xl relative overflow-hidden animate-pulse mb-6">
                <div className="flex justify-between items-center mb-4">
                  <span className="text-xs font-black text-amber-400 uppercase tracking-widest flex items-center gap-2">
                    ⚡ NUEVA SOLICITUD DE SERVICIO
                  </span>
                  <span className="text-[10px] font-mono font-bold text-amber-300 bg-amber-500/20 px-2 py-0.5 rounded border border-amber-500/30 flex items-center gap-1">
                    <Clock className="w-3 h-3 animate-spin" /> 60s RADAR
                  </span>
                </div>
                <div className="space-y-2 text-left mb-6">
                  <p className="text-sm font-bold text-white">{obtenerOrigenViaje(solicitudViaje, 'Origen solicitado')}</p>
                  {obtenerDestinoViaje(solicitudViaje) && (
                    <p className="text-xs text-slate-300">Destino: {obtenerDestinoViaje(solicitudViaje)}</p>
                  )}
                  <p className="text-xl font-mono font-bold text-emerald-400">${obtenerTarifaViaje(solicitudViaje).toLocaleString('es-CO')} COP</p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    onClick={rechazarViaje}
                    disabled={loading}
                    className="py-2.5 rounded-xl bg-red-500/20 text-red-300 border border-red-500/30 font-bold text-xs hover:bg-red-500/30 transition-all disabled:opacity-50"
                  >
                    IGNORAR
                  </button>
                  <button
                    onClick={() => handleAceptarCarrera(solicitudViaje)}
                    disabled={loading}
                    className="py-2.5 rounded-xl bg-emerald-500 text-white font-bold text-xs hover:bg-emerald-400 transition-all shadow-lg shadow-emerald-500/20 disabled:opacity-50"
                  >
                    {loading ? 'TOMANDO...' : 'ACEPTAR VIAJE'}
                  </button>
                </div>
              </div>
            ) : null}

            {!isOnline ? (
              <div className="w-full bg-[#121214]/80 backdrop-blur-md border border-amber-500/20 rounded-2xl p-6 sm:p-8 text-center shadow-2xl relative overflow-hidden transition-all">
                <div className="absolute -top-12 -right-12 w-32 h-32 bg-amber-500/10 rounded-full blur-2xl pointer-events-none"></div>

                <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400 shadow-[0_0_25px_rgba(245,158,11,0.15)]">
                  <WifiOff className="w-8 h-8" />
                </div>

                <h2 className="text-base sm:text-lg font-black tracking-wider text-amber-200 uppercase mb-2">
                  UNIDAD EN PAUSA OPERATIVA
                </h2>

                <p className="text-xs text-slate-400 max-w-xs mx-auto leading-relaxed mb-6 font-medium">
                  ESTABLEZCA EL INTERRUPTOR EN <span className="text-sky-400 font-bold">ONLINE</span> PARA ACOPLAR SU POSICIÓN AL RADAR SATELITAL DE LA JAGUA DE IBIRICO.
                </p>

                <button
                  onClick={handleToggleState}
                  disabled={!puedeOperar}
                  className={`w-full py-3 px-4 rounded-xl font-black text-xs tracking-wider uppercase transition-all ${
                    puedeOperar
                      ? 'bg-gradient-to-r from-sky-500 to-blue-600 text-white shadow-lg shadow-sky-500/20 hover:from-sky-400 hover:to-blue-500 active:scale-95'
                      : 'bg-slate-800 text-slate-500 border border-slate-700/50 cursor-not-allowed'
                  }`}
                >
                  {puedeOperar ? 'ACTIVAR RADAR Y RECIBIR VIAJES' : 'SALDO INSUFICIENTE (MÍN. $2.000)'}
                </button>
              </div>
            ) : (
              <div className="w-full bg-[#121214]/80 backdrop-blur-md border border-sky-500/30 rounded-2xl p-6 sm:p-8 text-center shadow-2xl relative overflow-hidden transition-all">
                <div className="absolute -top-16 -left-16 w-40 h-40 bg-sky-500/10 rounded-full blur-3xl pointer-events-none"></div>

                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-sky-500/10 border border-sky-500/20 text-[11px] font-mono text-sky-300 mb-6">
                  <Navigation className="w-3.5 h-3.5 animate-spin text-sky-400" />
                  <span>GPS: {coords.lat.toFixed(5)}, {coords.lng.toFixed(5)}</span>
                </div>

                <div className="relative w-28 h-28 mx-auto mb-6 flex items-center justify-center">
                  <div className="absolute inset-0 rounded-full border border-sky-500/20 animate-ping"></div>
                  <div className="absolute inset-2 rounded-full border border-sky-400/30 animate-pulse"></div>
                  <div className="w-20 h-20 rounded-full bg-sky-500/10 border border-sky-400/40 flex items-center justify-center text-sky-400 shadow-[0_0_30px_rgba(56,189,248,0.3)]">
                    <Bike className="w-10 h-10 animate-bounce" />
                  </div>
                </div>

                <h2 className="text-sm sm:text-base font-black tracking-widest text-sky-200 uppercase mb-2">
                  ESCUCHANDO SOLICITUDES EN LA JAGUA DE IBIRICO...
                </h2>

                <p className="text-xs text-slate-400 max-w-xs mx-auto leading-relaxed font-medium mb-6">
                  Túnel dúplex activo. El centro de despacho asignará las solicitudes más cercanas a su ubicación.
                </p>

                {ofertasDisponibles.length > 0 && (
                  <div className="mt-4 text-left border-t border-white/10 pt-4">
                    <p className="text-[11px] font-bold text-amber-400 uppercase tracking-wider mb-2">
                      Ofertas disponibles en zona ({ofertasDisponibles.length}):
                    </p>
                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                      {ofertasDisponibles.map((of) => (
                        <div key={of.id} className="bg-[#181920] p-3 rounded-xl border border-white/5 flex justify-between items-center">
                          <div className="text-xs">
                            <p className="font-bold text-white">{obtenerOrigenViaje(of, 'Origen sin especificar')}</p>
                            <p className="text-emerald-400 font-mono font-bold">${obtenerTarifaViaje(of).toLocaleString('es-CO')}</p>
                          </div>
                          <button
                            onClick={() => capturarOferta(of.id)}
                            disabled={loading}
                            className="px-3 py-1.5 bg-sky-500 hover:bg-sky-400 text-white rounded-lg text-xs font-bold transition-all disabled:opacity-50"
                          >
                            {loading ? '...' : 'CAPTURAR'}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

          </div>
        )}

        {activeTab === 'historial' && (
          <div className="w-full max-w-lg bg-[#121214]/80 backdrop-blur-md border border-white/5 rounded-2xl p-6 text-center shadow-xl">
            <div className="flex items-center justify-between border-b border-white/10 pb-3 mb-4">
              <div className="flex items-center gap-2">
                <Clock className="w-5 h-5 text-sky-400" />
                <div className="text-left">
                  <h3 className="text-sm font-bold text-white uppercase tracking-wider leading-none">Historial de Carreras</h3>
                  <p className="text-[10px] text-slate-400 font-mono mt-0.5">{historial.length} registros</p>
                </div>
              </div>
              <button
                type="button"
                onClick={fetchHistorial}
                disabled={cargandoHistorial}
                title="Actualizar historial"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-[10px] font-bold text-sky-400 uppercase tracking-wider transition-all disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${cargandoHistorial ? 'animate-spin' : ''}`} />
                <span>Actualizar</span>
              </button>
            </div>

            {errorHistorial ? (
              <div className="py-4 px-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs">
                {errorHistorial}
              </div>
            ) : cargandoHistorial ? (
              <div className="flex justify-center items-center py-6">
                <Loader className="w-6 h-6 text-sky-400 animate-spin" />
              </div>
            ) : historial.length > 0 ? (
              <div className="space-y-2 max-h-80 overflow-y-auto text-left pr-1">
                {historial.map((item) => (
                  <div key={item.id || item._id || item.viajeId} className="bg-[#181920] p-3 rounded-xl border border-white/5 flex justify-between items-center">
                    <div>
                      <p className="text-xs font-bold text-white">
                        {obtenerOrigenViaje(item, 'Carrera Local')}
                        {obtenerDestinoViaje(item) ? ` → ${obtenerDestinoViaje(item)}` : ''}
                      </p>
                      <p className="text-[10px] text-slate-400">{formatearFechaViaje(item)}</p>
                    </div>
                    <span className="text-xs font-mono font-bold text-emerald-400">${obtenerTarifaViaje(item).toLocaleString('es-CO')}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400 mt-1 py-4">Sin servicios registrados en el turno actual.</p>
            )}
          </div>
        )}

        {activeTab === 'billetera' && (
          <div className="w-full max-w-lg bg-[#121214]/80 backdrop-blur-md border border-white/5 rounded-2xl p-6 text-center shadow-xl">
            <Wallet className="w-10 h-10 text-emerald-400 mx-auto mb-3" />
            <h3 className="text-sm font-bold text-white uppercase tracking-wider">Billetera Digital CIMCO</h3>
            <p className="text-2xl font-mono font-bold text-emerald-400 mt-2">${saldoEfectivo.toLocaleString('es-CO')} COP</p>
            <p className="text-xs text-slate-400 mt-2 leading-relaxed">
              Saldo disponible para recarga y comisión de carreras. Recuerde mantener un saldo mínimo de $2.000 COP para operar en red.
            </p>
          </div>
        )}
      </main>

      {/* ════════════════ BARRA DE NAVEGACIÓN INFERIOR ════════════════ */}
      <nav className="sticky bottom-0 z-40 bg-[#121214]/90 backdrop-blur-lg border-t border-white/5 py-2.5 px-6 flex justify-around items-center">
        <button
          onClick={() => setActiveTab('radar')}
          className={`flex flex-col items-center gap-1 text-[11px] font-bold tracking-wider transition-colors ${
            activeTab === 'radar' ? 'text-sky-400' : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          <Navigation className="w-4 h-4" />
          <span>RADAR</span>
        </button>

        <button
          onClick={() => setActiveTab('historial')}
          className={`flex flex-col items-center gap-1 text-[11px] font-bold tracking-wider transition-colors ${
            activeTab === 'historial' ? 'text-sky-400' : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          <Clock className="w-4 h-4" />
          <span>HISTORIAL</span>
        </button>

        <button
          onClick={() => setActiveTab('billetera')}
          className={`flex flex-col items-center gap-1 text-[11px] font-bold tracking-wider transition-colors ${
            activeTab === 'billetera' ? 'text-sky-400' : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          <Wallet className="w-4 h-4" />
          <span>BILLETERA</span>
        </button>
      </nav>

      {/* Modal de Calificación */}
      {mostrarModalCalificacion && datosParaCalificar && (
        <ModalCalificacion
          isOpen={mostrarModalCalificacion}
          idViaje={datosParaCalificar.id}
          rolUsuario="conductor"
          onFinalizarCalificacion={() => {
            setMostrarModalCalificacion(false);
            setDatosParaCalificar(null);
          }}
        />
      )}

    </div>
  );
}