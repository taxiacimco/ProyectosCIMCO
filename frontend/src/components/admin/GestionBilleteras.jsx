// Versión Arquitectura: V17.0 - Unificación Canónica de Saldos y Sincronización Tiempo Real Socket.io
/**
 * Ubicación: C:\Users\USUARIO\ProyectosCIMCO\frontend\src\components\admin\GestionBilleteras.jsx
 * Misión: Monitoreo global de saldos y ejecución de ajustes de capital (Abono / Débito Manual) para todos los actores:
 *         Pasajeros, Mototaxistas, Motoparrilleros, Montacargas, Despachadores y Conductores.
 * Ajustes V17.0:
 *   1. Incorporación de resolverSaldoUnificado(u) para evitar que campos legacy en 0 (ej. saldoWallet: 0)
 *      oculten saldos reales activos almacenados en billetera.saldo, saldo o balance.
 *   2. Suscripción reactiva en tiempo real al evento Socket.io 'admin_saldo_usuario_actualizado'
 *      para reflejar recargas, devoluciones y cobros de comisión sin recargar manualmente.
 *   3. Preservación atómica de token híbrido, idempotencia persistente y timeouts de red de V16.0.
 */

import React, { useState, useEffect, useRef } from 'react';
import { db, auth, FIRESTORE_PATHS } from '@/config/firebase';
import { collection, onSnapshot, query } from 'firebase/firestore';
import {
    Wallet, Search, RefreshCw, ArrowUpRight, DollarSign,
    AlertCircle, CheckCircle2, ShieldAlert, ServerOff, Loader, Info
} from 'lucide-react';
import { deduplicarEntidades } from '@/utils/deduplicar';
import { useSocket } from '@/hooks/useSocket';

// ✅ Normalización segura de API_BASE_URL (Puerto 8080 en local, sin localhost en producción)
const RAW_API_URL = import.meta.env.VITE_API_BASE_URL || (import.meta.env.DEV ? 'http://localhost:8080' : '');
const API_BASE_URL = RAW_API_URL.replace(/\/api\/?$/, '');

// 💰 Helper canónico para resolución unificada de saldo multirrol (idéntico a DirectorioGlobal)
const resolverSaldoUnificado = (u) => {
    try {
        if (!u || typeof u !== 'object') return 0;
        const candidatos = [
            u?.billetera?.saldo,
            u?.saldoWallet,
            u?.saldo,
            u?.balance,
            typeof u?.billetera === 'number' ? u.billetera : undefined
        ]
            .filter((v) => v !== undefined && v !== null && !Number.isNaN(Number(v)))
            .map((v) => Math.round(Number(v)));

        if (candidatos.length === 0) return 0;
        const saldoPositivo = candidatos.find((v) => v > 0);
        return saldoPositivo !== undefined ? saldoPositivo : candidatos[0];
    } catch (err) {
        console.error('❌ [CIMCO-BILLETERAS] Error al resolver saldo unificado:', err);
        return 0;
    }
};

// 🛡️ Helper global de desduplicación para el Frontend con garantía de _reactKey
const deduplicarUsuarios = (lista) => {
    if (!Array.isArray(lista)) return [];
    let deduplicados = [];
    if (typeof deduplicarEntidades === 'function') {
        deduplicados = deduplicarEntidades(lista);
    } else {
        const mapaUnico = new Map();
        lista.forEach((item) => {
            if (!item) return;
            const key = item._id || item.uid || item.id || item.email || item.telefono;
            if (key && !mapaUnico.has(key)) {
                mapaUnico.set(key, item);
            }
        });
        deduplicados = Array.from(mapaUnico.values());
    }
    return deduplicados.map((item, idx) => ({
        ...item,
        _reactKey: item._reactKey || `${item.id || item._id || item.uid || item.email || 'cuenta'}_${idx}`
    }));
};

// 🔑 Helper de Generación de Claves de Idempotencia (UUID v4)
const generarIdempotencyKey = () => {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
        return crypto.randomUUID();
    }
    return `ik_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
};

// 🔐 Resolución híbrida de Token (JWT localStorage o Firebase Auth ID Token)
const obtenerTokenAutorizacion = async () => {
    const localToken = localStorage.getItem('cimco_token');
    if (localToken && localToken !== 'null' && localToken !== 'undefined') {
        return localToken;
    }
    try {
        if (auth?.currentUser) {
            return await auth.currentUser.getIdToken();
        }
    } catch (err) {
        console.warn('⚠️ [CIMCO-AUTH] No se pudo obtener token de Firebase Auth:', err);
    }
    return '';
};

export const GestionBilleteras = ({ socket: socketProp = null }) => {
    const socketContext = useSocket?.() || {};
    const socket = socketProp || socketContext?.socket || null;

    const [cuentas, setCuentas] = useState([]);
    const [walletsMap, setWalletsMap] = useState({});
    const [cargando, setCargando] = useState(true);
    const [busqueda, setBusqueda] = useState('');
    const [cuentaSeleccionada, setCuentaSeleccionada] = useState(null);
    const [montoRecarga, setMontoRecarga] = useState('');
    const [referenciaComprobante, setReferenciaComprobante] = useState('');
    const [tipoOperacion, setTipoOperacion] = useState('RECARGA'); // 'RECARGA' | 'DEBITO'
    const [procesandoRecarga, setProcesandoRecarga] = useState(false);
    const [mensajeNotificacion, setMensajeNotificacion] = useState(null);

    const isMounted = useRef(true);
    const unsubscribesRef = useRef([]);
    const notifTimeoutRef = useRef(null);
    // Conserva la misma llave de idempotencia si el admin reintenta la misma operación tras fallo de red
    const pendingIdempotencyRef = useRef({ firma: '', key: '' });

    const limpiarSuscripciones = () => {
        unsubscribesRef.current.forEach(unsub => {
            if (typeof unsub === 'function') unsub();
        });
        unsubscribesRef.current = [];
    };

    const mostrarNotificacion = (texto, tipo = 'exito') => {
        if (!isMounted.current) return;
        if (notifTimeoutRef.current) clearTimeout(notifTimeoutRef.current);
        setMensajeNotificacion({ texto, tipo });
        notifTimeoutRef.current = setTimeout(() => {
            if (isMounted.current) setMensajeNotificacion(null);
        }, 4500);
    };

    const obtenerNombreMostrar = (nodo) => {
        if (!nodo) return 'NODO DESCONOCIDO';
        const nombreDirecto = nodo.nombreUsuario ||
                              nodo.nombreCompleto ||
                              nodo.nombre ||
                              nodo.fullName ||
                              nodo.displayName ||
                              nodo.userName;

        if (nombreDirecto && nombreDirecto !== 'SIN REGISTRO') {
            return nombreDirecto;
        }

        if (nodo.email) {
            return nodo.email.split('@')[0].replace(/[._-]/g, ' ').toUpperCase();
        }

        return `ACTOR ${(nodo.rol || nodo.role || nodo.subrol || 'USUARIO').toUpperCase()}`;
    };

    const obtenerReglaComision = (rol, subrol) => {
        const val = (subrol || rol || '').toUpperCase();
        if (val.includes('MOTOTAXI') || val.includes('PARRILLERO')) {
            return "Comisión: 10% por servicio aceptado | Min $2.000 COP";
        }
        if (val.includes('CARGA')) {
            return "Comisión: $500 COP fijo por servicio | Min $2.000 COP";
        }
        if (val.includes('DESPACHADOR')) {
            return "Comisión: $500 COP fijo por servicio despachado | Min $2.000 COP";
        }
        if (val.includes('INTERMUNICIPAL')) {
            return "Comisión: $0 COP (Asumida por Despachador)";
        }
        if (val.includes('PASAJERO')) {
            return "Saldo Opcional (Pago con Billetera)";
        }
        return "Comisión Estándar de Plataforma | Min $2.000 COP";
    };

    // 🚀 OBTENER BÓVEDAS GLOBALMENTE (API REST + FALLBACK FIRESTORE REACTIVO SOLO LECTURA)
    const obtenerBovedasGlobales = async () => {
        isMounted.current = true;
        setCargando(true);
        limpiarSuscripciones();

        if (!API_BASE_URL) {
            console.warn('⚠️ [CIMCO-BILLETERAS] VITE_API_BASE_URL no configurada. Activando modo contingencia Firestore.');
        } else {
            try {
                const token = await obtenerTokenAutorizacion();
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 12000);

                const res = await fetch(`${API_BASE_URL}/api/usuarios/directorio-global`, {
                    headers: {
                        'Authorization': token ? `Bearer ${token}` : '',
                        'Content-Type': 'application/json'
                    },
                    signal: controller.signal
                });
                clearTimeout(timeoutId);

                if (res.ok) {
                    const data = await res.json();
                    const listaUsuariosBruta = data.usuarios || data.data || (Array.isArray(data) ? data : []);
                    const listaUsuarios = deduplicarUsuarios(listaUsuariosBruta);

                    if (isMounted.current) {
                        const listaProcesada = listaUsuarios.map(u => {
                            const saldoUnificado = resolverSaldoUnificado(u);
                            const idResuelto = u.id || u._id || u.uid;
                            return {
                                ...u,
                                _id: idResuelto,
                                uid: idResuelto,
                                id: idResuelto,
                                nombre: obtenerNombreMostrar(u),
                                telefono: u.telefono || u.telefonoMovil || 'N/A',
                                email: u.email || 'SIN_CORREO',
                                rol: u.rol || u.role || 'USUARIO',
                                subrol: u.subrol,
                                entidad: u.entidad,
                                origen: u.origen || 'USUARIOS',
                                saldo: saldoUnificado,
                                saldoWallet: saldoUnificado,
                                rawUserData: u
                            };
                        });

                        setCuentas(listaProcesada);
                        setCargando(false);
                        return;
                    }
                }
            } catch (err) {
                console.warn('⚠️ [CIMCO-BILLETERAS] Fallo al consultar directorio-global REST, ejecutando sincronización reactiva Firestore (Solo Lectura)...', err);
            }
        }

        if (!isMounted.current) return;

        // Fallback Firestore en SOLO LECTURA
        const pathUsuarios = FIRESTORE_PATHS?.users || 'usuarios';
        const qUsers = query(collection(db, pathUsuarios));

        const unsubscribeUsers = onSnapshot(qUsers,
            (snapshot) => {
                if (!isMounted.current) return;
                const listaUsersBruta = snapshot.docs.map(docSnap => {
                    const u = docSnap.data();
                    const idDoc = docSnap.id;
                    const idResuelto = u.id || u._id || u.uid || idDoc;
                    const saldoUnificado = resolverSaldoUnificado(u);
                    return {
                        ...u,
                        _id: idResuelto,
                        uid: idResuelto,
                        id: idResuelto,
                        nombre: obtenerNombreMostrar({ id: idResuelto, ...u }),
                        telefono: u.telefono || u.telefonoMovil || 'N/A',
                        email: u.email || 'SIN_CORREO',
                        rol: u.rol || u.role || 'USUARIO',
                        subrol: u.subrol,
                        entidad: u.entidad,
                        origen: u.origen || 'USUARIOS',
                        saldo: saldoUnificado,
                        saldoWallet: saldoUnificado,
                        rawUserData: u
                    };
                });

                const listaUsers = deduplicarUsuarios(listaUsersBruta);
                setCuentas(listaUsers);
                setCargando(false);
            },
            (err) => {
                console.error('❌ [CIMCO-USERS-STREAM-ERROR]:', err);
                if (isMounted.current) {
                    mostrarNotificacion('Error al sincronizar directorio central de la flota', 'error');
                    setCargando(false);
                }
            }
        );

        const pathBilleteras = FIRESTORE_PATHS?.wallets || 'billeteras';
        const qWallets = query(collection(db, pathBilleteras));

        const unsubscribeWallets = onSnapshot(qWallets,
            (snapshot) => {
                if (!isMounted.current) return;
                const map = {};
                snapshot.docs.forEach(docSnap => {
                    map[docSnap.id] = {
                        id: docSnap.id,
                        ...docSnap.data()
                    };
                });
                setWalletsMap(map);
            },
            (err) => {
                console.error('❌ [CIMCO-WALLETS-STREAM-ERROR]:', err);
            }
        );

        unsubscribesRef.current.push(unsubscribeUsers, unsubscribeWallets);
    };

    useEffect(() => {
        obtenerBovedasGlobales();
        return () => {
            isMounted.current = false;
            limpiarSuscripciones();
            if (notifTimeoutRef.current) clearTimeout(notifTimeoutRef.current);
        };
    }, []);

    // ⚡ LISTENER SOCKET.IO EN TIEMPO REAL - ACTUALIZACIÓN REACTIVA DE BÓVEDAS
    useEffect(() => {
        if (!socket) return;

        const manejarActualizacionSaldo = (payload) => {
            try {
                if (!payload || !isMounted.current) return;
                const { usuarioId, targetUserId, nuevoSaldo } = payload;
                const idBuscado = usuarioId || targetUserId;
                if (!idBuscado) return;

                const saldoActualizado = Math.round(Number(nuevoSaldo) || 0);

                setCuentas((prevCuentas) =>
                    (prevCuentas || []).map((u) => {
                        const uId = u.id || u._id || u.uid;
                        if (String(uId || '') !== String(idBuscado)) return u;

                        return {
                            ...u,
                            saldo: saldoActualizado,
                            saldoWallet: saldoActualizado,
                            balance: saldoActualizado,
                            billetera: {
                                ...(typeof u.billetera === 'object' && u.billetera !== null ? u.billetera : {}),
                                saldo: saldoActualizado
                            }
                        };
                    })
                );

                setWalletsMap((prevMap) => {
                    if (!prevMap || !prevMap[idBuscado]) return prevMap;
                    return {
                        ...prevMap,
                        [idBuscado]: {
                            ...prevMap[idBuscado],
                            balance: saldoActualizado,
                            saldo: saldoActualizado
                        }
                    };
                });
            } catch (err) {
                console.error('❌ [CIMCO-BILLETERAS] Error al procesar actualización de saldo vía socket:', err);
            }
        };

        try {
            socket.on('admin_saldo_usuario_actualizado', manejarActualizacionSaldo);
        } catch (err) {
            console.error('❌ [CIMCO-BILLETERAS] Error al registrar listener socket:', err);
        }

        return () => {
            try {
                socket.off('admin_saldo_usuario_actualizado', manejarActualizacionSaldo);
            } catch (err) {
                console.error('❌ [CIMCO-BILLETERAS] Error al remover listener socket:', err);
            }
        };
    }, [socket]);

    const cuentasMapeadas = cuentas.map(c => {
        const keyId = c.id || c._id || c.uid;
        const wData = walletsMap[keyId] || {};
        const saldoWalletMap = resolverSaldoUnificado(wData);
        const saldoBase = resolverSaldoUnificado(c);
        const saldoFinal = walletsMap[keyId] ? (saldoWalletMap > 0 ? saldoWalletMap : saldoBase) : saldoBase;

        return {
            ...c,
            saldo: saldoFinal,
            saldoWallet: saldoFinal,
            existeEnWallets: Boolean(walletsMap[keyId])
        };
    });

    const cuentasUnificadas = deduplicarUsuarios(cuentasMapeadas);

    useEffect(() => {
        if (cuentaSeleccionada) {
            const idSel = cuentaSeleccionada.id || cuentaSeleccionada._id || cuentaSeleccionada.uid;
            const actualizada = cuentasUnificadas.find(c => (c.id || c._id || c.uid) === idSel);
            if (actualizada && isMounted.current) {
                if (actualizada.saldo !== cuentaSeleccionada.saldo || (actualizada.id !== cuentaSeleccionada.id)) {
                    setCuentaSeleccionada(actualizada);
                }
            }
        }
    }, [walletsMap, cuentas]);

    const cuentasFiltradas = cuentasUnificadas.filter(c => {
        const queryStr = busqueda.toLowerCase().trim();
        const nombre = (c.nombre || '').toLowerCase();
        const telefono = (c.telefono || '').toLowerCase();
        const email = (c.email || '').toLowerCase();
        const rol = (c.rol || '').toLowerCase();
        const subrol = (c.subrol || '').toLowerCase();
        const id = String(c.id || c._id || c.uid || '').toLowerCase();

        return (
            nombre.includes(queryStr) ||
            telefono.includes(queryStr) ||
            email.includes(queryStr) ||
            rol.includes(queryStr) ||
            subrol.includes(queryStr) ||
            id.includes(queryStr)
        );
    });

    const handleMontoChange = (e) => {
        const valRaw = e.target.value.replace(/\D/g, '');
        setMontoRecarga(valRaw);
    };

    // 💳 PROCESAR AJUSTE MULTIRROL DE SALDO EXCLUSIVAMENTE POR API REST CON IDEMPOTENCIA PERSISTENTE
    const ejecutarRecarga = async (e) => {
        e.preventDefault();
        if (!cuentaSeleccionada || !montoRecarga || procesandoRecarga) return;

        if (!API_BASE_URL) {
            mostrarNotificacion('Error de configuración: VITE_API_BASE_URL no está definida.', 'error');
            return;
        }

        const montoLimpio = parseFloat(montoRecarga.toString().replace(/[^0-9.]/g, ''));
        const montoNumerico = Math.round(montoLimpio);

        if (isNaN(montoNumerico) || montoNumerico <= 0) {
            mostrarNotificacion('Ingrese un monto válido superior a $0 COP', 'error');
            return;
        }

        const saldoDisponible = resolverSaldoUnificado(cuentaSeleccionada);

        if (tipoOperacion === 'DEBITO' && montoNumerico > saldoDisponible) {
            mostrarNotificacion(`No puedes debitar más del saldo disponible ($${saldoDisponible.toLocaleString('es-CO')} COP)`, 'error');
            return;
        }

        setProcesandoRecarga(true);

        const destinatario = cuentaSeleccionada;
        const idTarget = destinatario.id || destinatario._id || destinatario.uid;

        // 🔑 Reutilizar misma llave UUID si es un reintento de la misma transacción exacta
        const firmaOperacion = `${idTarget}_${tipoOperacion}_${montoNumerico}`;
        if (pendingIdempotencyRef.current.firma !== firmaOperacion) {
            pendingIdempotencyRef.current = {
                firma: firmaOperacion,
                key: generarIdempotencyKey()
            };
        }
        const idempotencyKey = pendingIdempotencyRef.current.key;

        const baseMotivo = tipoOperacion === 'DEBITO' ? 'Devolución de Saldo' : 'Recarga de Saldo';
        const refLimpia = referenciaComprobante.trim();
        const motivoOperacion = refLimpia ? `${baseMotivo} (Ref: ${refLimpia})` : baseMotivo;

        const endpointDestino = `${API_BASE_URL}/api/billetera/admin/operacion-manual`;
        const payload = {
            targetUserId: idTarget,
            monto: Number(montoNumerico),
            tipoOperacion,
            concepto: motivoOperacion
        };

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);

        try {
            const token = await obtenerTokenAutorizacion();
            const res = await fetch(endpointDestino, {
                method: 'POST',
                headers: {
                    'Authorization': token ? `Bearer ${token}` : '',
                    'Content-Type': 'application/json',
                    'X-Idempotency-Key': idempotencyKey
                },
                body: JSON.stringify(payload),
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            const respuesta = await res.json().catch(() => ({}));

            if (res.ok && (respuesta.success || res.status === 200 || res.status === 201)) {
                // Limpiar firma de idempotencia tras confirmación exitosa
                pendingIdempotencyRef.current = { firma: '', key: '' };

                if (isMounted.current) {
                    const msgConfirmacion = tipoOperacion === 'DEBITO'
                        ? `Devolución exitosa de $${montoNumerico.toLocaleString('es-CO')} COP a ${cuentaSeleccionada.nombre}`
                        : `Abono exitoso de $${montoNumerico.toLocaleString('es-CO')} COP a ${cuentaSeleccionada.nombre}`;

                    const nuevoSaldoDevuelto = respuesta.nuevoSaldo !== undefined
                        ? respuesta.nuevoSaldo
                        : (respuesta.saldo !== undefined
                            ? respuesta.saldo
                            : (respuesta.billetera?.saldo !== undefined
                                ? respuesta.billetera.saldo
                                : (respuesta.data?.saldo !== undefined
                                    ? respuesta.data.saldo
                                    : (tipoOperacion === 'DEBITO'
                                        ? Math.max(0, saldoDisponible - montoNumerico)
                                        : saldoDisponible + montoNumerico))));

                    const nuevoSaldoCalculado = Math.round(Number(nuevoSaldoDevuelto) || 0);

                    setCuentas(prevCuentas =>
                        (prevCuentas || []).map(u => {
                            const uId = u.id || u._id || u.uid;
                            if (uId === idTarget) {
                                return {
                                    ...u,
                                    saldo: nuevoSaldoCalculado,
                                    saldoWallet: nuevoSaldoCalculado,
                                    balance: nuevoSaldoCalculado,
                                    billetera: {
                                        ...(typeof u.billetera === 'object' && u.billetera !== null ? u.billetera : {}),
                                        saldo: nuevoSaldoCalculado
                                    }
                                };
                            }
                            return u;
                        })
                    );

                    setWalletsMap(prevMap => {
                        if (!prevMap || !prevMap[idTarget]) return prevMap;
                        return {
                            ...prevMap,
                            [idTarget]: {
                                ...prevMap[idTarget],
                                balance: nuevoSaldoCalculado,
                                saldo: nuevoSaldoCalculado
                            }
                        };
                    });

                    mostrarNotificacion(msgConfirmacion, 'exito');
                    setMontoRecarga('');
                    setReferenciaComprobante('');
                    setCuentaSeleccionada(null);
                    setProcesandoRecarga(false);
                }
            } else {
                const mensajeError = respuesta.message || respuesta.error || 'Fallo transaccional en el servidor central API REST';
                throw new Error(mensajeError);
            }
        } catch (err) {
            clearTimeout(timeoutId);
            console.error('❌ [CIMCO-RECARGA-ERROR]:', err);
            if (isMounted.current) {
                const msgError = err.name === 'AbortError'
                    ? 'Tiempo de espera agotado (15s). Verifica tu conexión antes de reintentar (operación protegida contra duplicados).'
                    : (err.message || 'Error de comunicación con el servidor central de pagos');
                mostrarNotificacion(msgError, 'error');
                setProcesandoRecarga(false);
            }
        }
    };

    const renderBadgeRol = (rol, subrol) => {
        const val = (subrol || rol || '').toUpperCase();
        if (val.includes('DESPACHADOR')) return <span className="px-2 py-0.5 rounded text-[9px] font-black bg-amber-500/10 text-amber-400 border border-amber-500/20">DESPACHADOR TERMINAL</span>;
        if (val.includes('MOTOTAXI')) return <span className="px-2 py-0.5 rounded text-[9px] font-black bg-yellow-500/10 text-yellow-400 border border-yellow-500/20">MOTOTAXI</span>;
        if (val.includes('PARRILLERO')) return <span className="px-2 py-0.5 rounded text-[9px] font-black bg-orange-500/10 text-orange-400 border border-orange-500/20">MOTOPARRILLERO</span>;
        if (val.includes('CARGA')) return <span className="px-2 py-0.5 rounded text-[9px] font-black bg-blue-500/10 text-blue-400 border border-blue-500/20">MONTACARGA</span>;
        if (val.includes('INTERMUNICIPAL')) return <span className="px-2 py-0.5 rounded text-[9px] font-black bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">INTERMUNICIPAL</span>;
        if (val.includes('PASAJERO')) return <span className="px-2 py-0.5 rounded text-[9px] font-black bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">PASAJERO CLIENTE</span>;
        return <span className="px-2 py-0.5 rounded text-[9px] font-black bg-purple-500/10 text-purple-400 border border-purple-500/20">{val}</span>;
    };

    return (
        <div className="space-y-6 font-mono text-zinc-100 antialiased">

            {/* NOTIFICACIÓN FLOTANTE */}
            {mensajeNotificacion && (
                <div className={`fixed top-20 right-6 z-50 p-4 rounded-xl border backdrop-blur-md shadow-2xl flex items-center gap-3 text-xs font-bold animate-in slide-in-from-top-4 ${
                    mensajeNotificacion.tipo === 'exito'
                        ? 'bg-emerald-950/80 border-emerald-500/30 text-emerald-300'
                        : 'bg-red-950/80 border-red-500/30 text-red-300'
                }`}>
                    {mensajeNotificacion.tipo === 'exito' ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
                    <span>{mensajeNotificacion.texto}</span>
                </div>
            )}

            {/* HEADER DE BARRA DE BÚSQUEDA Y CONTROL DE BÓVEDAS */}
            <div className="flex flex-col md:flex-row gap-4 items-center justify-between bg-[#121214]/80 p-4 rounded-2xl border border-white/5 backdrop-blur-md shadow-lg">
                <div className="relative w-full md:w-96">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" size={16} />
                    <input
                        type="text"
                        value={busqueda}
                        onChange={(e) => setBusqueda(e.target.value)}
                        placeholder="Buscar pasajero, mototaxi, despachador, ID..."
                        className="w-full bg-zinc-950/80 border border-white/10 rounded-xl pl-10 pr-4 py-2.5 text-xs font-bold text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500/50 transition-colors uppercase tracking-wider"
                    />
                </div>

                <div className="flex items-center gap-4 w-full md:w-auto justify-between md:justify-end">
                    <div className="bg-cyan-500/10 border border-cyan-500/20 px-4 py-2 rounded-xl text-right">
                        <p className="text-[9px] text-zinc-400 font-bold uppercase tracking-wider">Bóvedas Registradas</p>
                        <p className="text-sm font-black text-cyan-400">{cuentasUnificadas.length} ACTORES</p>
                    </div>

                    <button
                        onClick={obtenerBovedasGlobales}
                        disabled={cargando}
                        className="p-2.5 bg-zinc-900 hover:bg-zinc-800 border border-white/10 rounded-xl text-zinc-300 hover:text-white transition-all active:scale-95 disabled:opacity-50"
                        title="Refrescar saldos"
                    >
                        <RefreshCw size={16} className={cargando ? "animate-spin text-cyan-400" : ""} />
                    </button>
                </div>
            </div>

            {/* GRILLA PRINCIPAL Y CONSOLA DE RECARGA */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

                {/* GRILLA DE BÓVEDAS (2 COLUMNAS EN LG) */}
                <div className="lg:col-span-2 backdrop-blur-md bg-[#121214]/80 border border-white/5 rounded-2xl p-4 shadow-xl space-y-3">
                    <h3 className="text-xs font-black uppercase tracking-widest text-zinc-400 flex items-center gap-2 px-1">
                        <Wallet size={14} className="text-cyan-400" /> GRILLA LOGÍSTICA DE SALDOS MULTIRROL
                    </h3>

                    {cargando ? (
                        <div className="p-12 text-center border border-white/5 bg-zinc-900/30 rounded-2xl text-zinc-500 text-xs flex flex-col items-center justify-center gap-2">
                            <Loader size={24} className="animate-spin text-cyan-400" />
                            Sincronizando estado financiero global...
                        </div>
                    ) : cuentasFiltradas.length === 0 ? (
                        <div className="p-12 text-center border border-dashed border-white/5 bg-zinc-900/30 rounded-2xl text-zinc-500 text-xs flex flex-col items-center justify-center gap-2">
                            <ServerOff size={28} className="text-zinc-700" />
                            No se encontraron usuarios o conductores coincidentes.
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-[520px] overflow-y-auto pr-1">
                            {deduplicarUsuarios(cuentasFiltradas).map((cuenta) => {
                                const idCuenta = cuenta.id || cuenta._id || cuenta.uid;
                                const idSel = cuentaSeleccionada?.id || cuentaSeleccionada?._id || cuentaSeleccionada?.uid;
                                const esSeleccionado = idSel === idCuenta;
                                const saldoCuenta = resolverSaldoUnificado(cuenta);
                                const esSaldoBajo = saldoCuenta < 2000;
                                const esSaldoCero = saldoCuenta <= 0;

                                return (
                                    <div
                                        key={cuenta._reactKey}
                                        onClick={() => setCuentaSeleccionada(cuenta)}
                                        className={`p-4 rounded-2xl border transition-all cursor-pointer flex flex-col justify-between gap-3 ${
                                            esSeleccionado
                                                ? 'bg-cyan-500/10 border-cyan-500/50 shadow-[0_0_20px_rgba(34,211,238,0.1)] scale-[1.01]'
                                                : esSaldoCero
                                                ? 'bg-red-950/20 border-red-500/30 hover:border-red-500/50 hover:bg-red-900/30'
                                                : esSaldoBajo
                                                ? 'bg-amber-950/20 border-amber-500/30 hover:border-amber-500/50 hover:bg-amber-900/30'
                                                : 'bg-zinc-950/40 border-white/5 hover:border-white/20 hover:bg-zinc-900/80'
                                        }`}
                                    >
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="truncate">
                                                <div className="flex items-center gap-1.5 truncate">
                                                    <h4 className="text-xs font-black text-white uppercase truncate">{cuenta.nombre}</h4>
                                                    {esSaldoBajo && (
                                                        <span className="flex-shrink-0 relative flex h-2 w-2" title="Saldo Inferior al Mínimo Requerido ($2.000 COP)">
                                                            <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${esSaldoCero ? 'bg-red-400' : 'bg-amber-400'}`}></span>
                                                            <span className={`relative inline-flex rounded-full h-2 w-2 ${esSaldoCero ? 'bg-red-500' : 'bg-amber-500'}`}></span>
                                                        </span>
                                                    )}
                                                </div>
                                                <p className="text-[10px] text-zinc-500 truncate">TEL: {cuenta.telefono}</p>
                                            </div>
                                            {renderBadgeRol(cuenta.rol, cuenta.subrol)}
                                        </div>

                                        <div className="flex items-end justify-between pt-2 border-t border-white/5">
                                            <div>
                                                <div className="flex items-center gap-1">
                                                    <p className="text-[9px] text-zinc-500 uppercase font-bold tracking-wider">Saldo Disponible</p>
                                                    {esSaldoBajo && (
                                                        <span className={`text-[8px] font-black uppercase px-1 py-0.2 rounded ${
                                                            esSaldoCero ? 'bg-red-500/20 text-red-400 border border-red-500/30' : 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                                                        }`}>
                                                            {esSaldoCero ? 'CRÍTICO' : 'ALERTA'}
                                                        </span>
                                                    )}
                                                </div>
                                                <p className={`text-sm font-black ${
                                                    esSaldoCero
                                                        ? 'text-red-400'
                                                        : esSaldoBajo
                                                        ? 'text-amber-400'
                                                        : 'text-emerald-400'
                                                }`}>
                                                    ${saldoCuenta.toLocaleString('es-CO')} <span className="text-[9px] text-zinc-500">COP</span>
                                                </p>
                                            </div>

                                            <button className={`p-2 rounded-lg text-xs font-bold transition-colors ${
                                                esSeleccionado
                                                    ? 'bg-cyan-500 text-black'
                                                    : 'bg-white/5 text-zinc-400 hover:text-white hover:bg-white/10'
                                            }`}>
                                                <ArrowUpRight size={14} />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>

                {/* CONSOLA DE TRANSMISIÓN / RECARGA (1 COLUMNA EN LG) */}
                <div className="backdrop-blur-md bg-[#121214]/80 border border-white/5 rounded-2xl p-4 shadow-xl space-y-3">
                    <h3 className="text-xs font-black uppercase tracking-widest text-zinc-400 flex items-center gap-2 px-1">
                        <DollarSign size={14} className="text-emerald-400" /> CONSOLA DE AJUSTE DE SALDO
                    </h3>

                    <div className="bg-zinc-900/60 border border-white/5 rounded-2xl p-5 sticky top-24">
                        {!cuentaSeleccionada ? (
                            <div className="py-16 text-center space-y-3 text-zinc-500">
                                <div className="w-12 h-12 rounded-2xl bg-white/5 border border-white/5 flex items-center justify-center mx-auto text-zinc-400">
                                    <ShieldAlert size={20} className="animate-pulse" />
                                </div>
                                <p className="text-xs font-bold uppercase tracking-wider">
                                    Selecciona un usuario o conductor de la grilla para abrir compuerta transaccional.
                                </p>
                            </div>
                        ) : (
                            <form onSubmit={ejecutarRecarga} className="space-y-4 animate-in fade-in duration-200">
                                <div className="bg-zinc-950 p-3.5 rounded-xl border border-cyan-500/30 space-y-2">
                                    <div className="flex items-center justify-between">
                                        <span className="text-[9px] font-bold text-cyan-400 uppercase tracking-widest">Destinatario</span>
                                        {renderBadgeRol(cuentaSeleccionada.rol, cuentaSeleccionada.subrol)}
                                    </div>
                                    <p className="text-xs font-black text-white uppercase">{cuentaSeleccionada.nombre}</p>
                                    <p className="text-[10px] text-zinc-400 truncate">
                                        ID: {cuentaSeleccionada.id || cuentaSeleccionada._id || cuentaSeleccionada.uid}
                                    </p>
                                    <div className="pt-2 flex justify-between items-center text-[10px] border-t border-white/5 text-zinc-400">
                                        <span>Saldo Actual:</span>
                                        <span className={`font-bold ${
                                            resolverSaldoUnificado(cuentaSeleccionada) < 2000 ? 'text-amber-400' : 'text-emerald-400'
                                        }`}>${resolverSaldoUnificado(cuentaSeleccionada).toLocaleString('es-CO')} COP</span>
                                    </div>

                                    {/* 📜 Despliegue de la Regla de Comisión */}
                                    <div className="mt-2 p-2 rounded-lg bg-cyan-500/5 border border-cyan-500/20 flex items-start gap-2 text-[10px] text-cyan-300">
                                        <Info size={14} className="text-cyan-400 flex-shrink-0 mt-0.5" />
                                        <span className="leading-tight font-medium">
                                            {obtenerReglaComision(cuentaSeleccionada.rol, cuentaSeleccionada.subrol)}
                                        </span>
                                    </div>
                                </div>

                                {/* Toggle Selector de Operación */}
                                <div className="flex gap-2 mb-4 bg-zinc-950 p-1 rounded-lg border border-white/10">
                                    <button
                                        type="button"
                                        onClick={() => setTipoOperacion('RECARGA')}
                                        className={`flex-1 py-1.5 text-xs font-bold rounded-md transition-all ${
                                            tipoOperacion === 'RECARGA'
                                                ? 'bg-emerald-500 text-black shadow-lg shadow-emerald-500/20'
                                                : 'text-zinc-400 hover:text-white'
                                        }`}
                                    >
                                        + Recargar / Abonar
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setTipoOperacion('DEBITO')}
                                        className={`flex-1 py-1.5 text-xs font-bold rounded-md transition-all ${
                                            tipoOperacion === 'DEBITO'
                                                ? 'bg-red-500 text-white shadow-lg shadow-red-500/20'
                                                : 'text-zinc-400 hover:text-white'
                                        }`}
                                    >
                                        - Débito / Devolución
                                    </button>
                                </div>

                                <div className="space-y-1">
                                    <label className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">
                                        {tipoOperacion === 'DEBITO' ? 'Monto a Debitar (COP)' : 'Monto a Recargar (COP)'}
                                    </label>
                                    <div className="relative">
                                        <span className={`absolute left-3.5 top-1/2 -translate-y-1/2 font-bold ${tipoOperacion === 'DEBITO' ? 'text-red-400' : 'text-emerald-400'}`}>$</span>
                                        <input
                                            type="text"
                                            value={montoRecarga}
                                            onChange={handleMontoChange}
                                            placeholder="Ej: 20000"
                                            disabled={procesandoRecarga}
                                            required
                                            className={`w-full bg-zinc-950 border border-white/10 rounded-xl pl-8 pr-4 py-2.5 text-sm font-bold text-white placeholder-zinc-600 focus:outline-none transition-colors ${
                                                tipoOperacion === 'DEBITO' ? 'focus:border-red-500/50' : 'focus:border-emerald-500/50'
                                            }`}
                                        />
                                    </div>
                                </div>

                                {/* BOTONES RÁPIDOS DE RECARGA */}
                                <div className="grid grid-cols-3 gap-2">
                                    {[10000, 20000, 50000].map((valor) => (
                                        <button
                                            type="button"
                                            key={valor}
                                            onClick={() => setMontoRecarga(valor.toString())}
                                            disabled={procesandoRecarga}
                                            className="py-1.5 bg-white/5 hover:bg-white/10 border border-white/5 rounded-lg text-[10px] font-bold text-zinc-300 hover:text-white transition-colors"
                                        >
                                            {tipoOperacion === 'DEBITO' ? '-' : '+'}${(valor / 1000)}k
                                        </button>
                                    ))}
                                </div>

                                {/* REFERENCIA / COMPROBANTE PARA AUDITORÍA CONTABLE */}
                                <div className="space-y-1">
                                    <label className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">
                                        Referencia / Comprobante (Opcional)
                                    </label>
                                    <input
                                        type="text"
                                        value={referenciaComprobante}
                                        onChange={(e) => setReferenciaComprobante(e.target.value)}
                                        placeholder="Ej: NEQUI-8492 / Efectivo caja"
                                        disabled={procesandoRecarga}
                                        maxLength={60}
                                        className="w-full bg-zinc-950 border border-white/10 rounded-xl px-3.5 py-2 text-xs font-bold text-white placeholder-zinc-600 focus:outline-none focus:border-cyan-500/50 transition-colors"
                                    />
                                </div>

                                <div className="pt-2 flex gap-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCuentaSeleccionada(null);
                                            setReferenciaComprobante('');
                                        }}
                                        disabled={procesandoRecarga}
                                        className="w-1/3 py-2.5 rounded-xl border border-white/10 bg-zinc-900 text-zinc-400 hover:text-white text-xs font-bold uppercase transition-colors"
                                    >
                                        Cancelar
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={procesandoRecarga || !montoRecarga}
                                        className={`w-2/3 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-2 ${
                                            tipoOperacion === 'DEBITO'
                                                ? 'bg-red-600 hover:bg-red-500 text-white shadow-[0_0_15px_rgba(220,38,38,0.3)]'
                                                : 'bg-emerald-500 hover:bg-emerald-400 text-black shadow-[0_0_15px_rgba(16,185,129,0.2)]'
                                        }`}
                                    >
                                        {procesandoRecarga ? (
                                            <>
                                                <Loader size={14} className={`animate-spin ${tipoOperacion === 'DEBITO' ? 'text-white' : 'text-black'}`} />
                                                <span>Procesando...</span>
                                            </>
                                        ) : (
                                            tipoOperacion === 'DEBITO' ? 'PROCESAR DEVOLUCIÓN' : 'ABONAR SALDO'
                                        )}
                                    </button>
                                </div>
                            </form>
                        )}
                    </div>
                </div>

            </div>
        </div>
    );
};

export default GestionBilleteras;