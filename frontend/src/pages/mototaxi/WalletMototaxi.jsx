// Versión Arquitectura: V12.6 - Resolución unificada de conductorUid (user?.uid || user?.id || user?._id)
// Ajustes V12.6:
//  - Se reemplaza el uso directo de `user?.uid` por `const conductorUid = user?.uid || user?.id || user?._id;`
//    en `consultarSaldoRest`, el `useEffect` principal, `BotonRecarga` y `TransactionHistory`.
// Ajustes previos V12.5:
//  - Prioridad de Saldo Contable REST (/billetera/saldo) + Fallback en vivo Firestore (wallets/conductores).

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { db, FIRESTORE_PATHS } from '@/config/firebase';
import { SALDO_MINIMO_OPERATIVO } from '@/config/constants';
import { doc, onSnapshot } from 'firebase/firestore';
import { Wallet, Activity, AlertCircle, RefreshCw } from 'lucide-react';
import BotonRecarga from '@/components/wallet/BotonRecarga';
import TransactionHistory from '@/components/wallet/TransactionHistory';
import api from '@/config/api';
import { logger } from '@/utils/logger';

/**
 * 🛡️ PROTOCOLO DE PURGA Y LOGOUT DEFENSIVO
 * Limpia el almacenamiento local en caché y reorienta al operador al formulario de autenticación.
 */
const ejecutarLogoutDefensivo = async (logoutFn) => {
    if (typeof window !== 'undefined') {
        localStorage.clear();
        sessionStorage.clear();
    }
    try {
        if (typeof logoutFn === 'function') {
            await logoutFn();
        }
    } catch (err) {
        if (logger && typeof logger.error === 'function') {
            logger.error("🚨 [CIMCO-AUTH-DEFENSE] Error en logout del contexto:", err);
        }
    } finally {
        if (typeof window !== 'undefined') {
            window.location.replace('/login');
        }
    }
};

const WalletMototaxi = () => {
    const { user, logout } = useAuth();
    const conductorUid = user?.uid || user?.id || user?._id;
    const [balance, setBalance] = useState(0);
    const [cargando, setCargando] = useState(true);
    const [sincronizandoRest, setSincronizandoRest] = useState(false);
    const [fuenteSaldo, setFuenteSaldo] = useState('CARGANDO'); // 'REST' | 'FIRESTORE' | 'CARGANDO'
    const [errorUsuario, setErrorUsuario] = useState(null);

    // Evita que un snapshot viejo de Firestore sobrescriba el saldo real ya confirmado por MongoDB
    const saldoRestConfirmadoRef = useRef(false);

    // 🛡️ Blindaje Anti-Undefined: Evaluación defensiva del límite de configuración global
    const limiteMinimoOperativo = Number(SALDO_MINIMO_OPERATIVO) || 2000;

    const handlePurgaSesion = useCallback(async (mensaje) => {
        if (typeof window !== 'undefined') {
            alert(mensaje || "🔒 Sesión Expirada o Usuario no Encontrado: Por favor reingrese con un usuario válido.");
        }
        await ejecutarLogoutDefensivo(logout);
    }, [logout]);

    // 🔄 Consulta directa del saldo contable real en MongoDB vía API REST
    const consultarSaldoRest = useCallback(async () => {
        if (!conductorUid) return;
        setSincronizandoRest(true);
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
                setBalance(Math.max(0, Math.round(Number(saldoApi))));
                setFuenteSaldo('REST');
                setErrorUsuario(null);
            }
        } catch (err) {
            if (logger && typeof logger.warn === 'function') {
                logger.warn("⚠️ [CIMCO-WALLET-REST] Fallo al consultar /billetera/saldo, usando fallback Firestore:", err?.message || err);
            }
            if (err?.response?.status === 401) {
                setErrorUsuario("No se pudo verificar el saldo en el servidor en este momento. Mostrando respaldo en vivo.");
            }
        } finally {
            setSincronizandoRest(false);
            setCargando(false);
        }
    }, [conductorUid, user?.token]);

    useEffect(() => {
        let unsubWallet = null;
        let unsubUser = null;
        let unsubConductor = null;

        if (!conductorUid) {
            setCargando(false);
            return;
        }

        let walletExiste = false;
        saldoRestConfirmadoRef.current = false;

        // 0. Prioridad Absoluta: Consultar saldo contable real desde MongoDB (/api/billetera/saldo)
        consultarSaldoRest();

        // 1. Sincronización y Validación previa del documento del usuario (NO destructivo si no existe en `usuarios`)
        const pathUsuarios = FIRESTORE_PATHS?.usuarios || FIRESTORE_PATHS?.conductores || 'usuarios';
        const userDocRef = doc(db, pathUsuarios, conductorUid);

        unsubUser = onSnapshot(
            userDocRef,
            (userSnap) => {
                if (!userSnap.exists()) {
                    if (logger && typeof logger.warn === 'function') {
                        logger.warn("ℹ️ [CIMCO-FINANCE-SYNC] Documento no hallado en colección de usuarios. Se mantiene sesión activa.");
                    }
                    if (!saldoRestConfirmadoRef.current) {
                        setErrorUsuario("Sincronizando perfil operativo desde la red de conductores...");
                    }
                    return;
                }
                setErrorUsuario(null);
            },
            (error) => {
                if (logger && typeof logger.error === 'function') {
                    logger.error("🚨 [CIMCO-USER-SYNC-ERROR] Error al verificar existencia del usuario:", error);
                }
                if (error?.code === 'permission-denied' || error?.status === 401 || String(error).includes('401')) {
                    handlePurgaSesion("🔒 401 Unauthorized: Acceso no autorizado o token caducado. Limpiando memoria caché...");
                }
            }
        );

        // 2. Verificación complementaria vía API REST (modo no destructivo ante 401 temporal)
        const verificarUsuarioApi = async () => {
            try {
                const res = await api.get(`/conductores/verificar/${conductorUid}`);
                if (res?.data?.success === false) {
                    if (logger && typeof logger.warn === 'function') {
                        logger.warn("⚠️ [CIMCO-REST-CHECK] El servidor reportó verificación negativa para el conductor.");
                    }
                    setErrorUsuario("Verificación de cuenta pendiente en el servidor.");
                }
            } catch (err) {
                if (err?.response?.status === 401) {
                    if (logger && typeof logger.warn === 'function') {
                        logger.warn("⚠️ [CIMCO-REST-401] Respuesta 401 en verificación auxiliar de cartera. Se omite logout agresivo.");
                    }
                    setErrorUsuario("No se pudo verificar la cuenta con el servidor en este momento.");
                }
            }
        };

        verificarUsuarioApi();

        // 3. Fallback en tiempo real (Wallet principal en Firestore)
        const pathWallets = FIRESTORE_PATHS?.wallets || 'wallets';
        const walletDocRef = doc(db, pathWallets, conductorUid);

        unsubWallet = onSnapshot(
            walletDocRef,
            (docRef) => {
                if (docRef?.exists()) {
                    walletExiste = true;
                    if (!saldoRestConfirmadoRef.current) {
                        const data = docRef.data();
                        const saldoCalculado = data?.balance ?? data?.saldo ?? 0;
                        setBalance(Math.max(0, Math.round(Number(saldoCalculado) || 0)));
                        setFuenteSaldo('FIRESTORE');
                    }
                } else {
                    walletExiste = false;
                }
                setCargando(false);
            },
            (error) => {
                if (logger && typeof logger.error === 'function') {
                    logger.error("🚨 [CIMCO-WALLET-SYNC-ERROR] Fallo en la lectura del estado financiero:", error);
                }
                if (error?.code === 'permission-denied' || error?.status === 401 || String(error).includes('401')) {
                    handlePurgaSesion("🔒 401 Unauthorized: Sin autorización para consultar saldo.");
                }
                setCargando(false);
            }
        );

        // 4. Respaldo en vivo desde `conductores/{uid}` cuando `wallets/{uid}` no existe y REST no ha confirmado
        const pathConductores = FIRESTORE_PATHS?.conductores || 'conductores';
        const conductorDocRef = doc(db, pathConductores, conductorUid);

        unsubConductor = onSnapshot(
            conductorDocRef,
            (docSnap) => {
                if (walletExiste || saldoRestConfirmadoRef.current) return;

                if (docSnap?.exists()) {
                    const data = docSnap.data();
                    const saldoConductor =
                        data?.saldo ??
                        data?.balance ??
                        data?.billetera?.saldo ??
                        user?.saldoWallet ??
                        user?.billetera?.saldo ??
                        user?.saldo ??
                        0;
                    setBalance(Math.max(0, Math.round(Number(saldoConductor) || 0)));
                    setFuenteSaldo('FIRESTORE');
                    setErrorUsuario(null);
                } else {
                    const saldoFallback = user?.saldoWallet ?? user?.billetera?.saldo ?? user?.saldo ?? 0;
                    setBalance(Math.max(0, Math.round(Number(saldoFallback) || 0)));
                }
                setCargando(false);
            },
            (error) => {
                if (logger && typeof logger.warn === 'function') {
                    logger.warn("⚠️ [CIMCO-CONDUCTOR-WALLET-FALLBACK] Error leyendo saldo de respaldo en conductores:", error?.message || error);
                }
                setCargando(false);
            }
        );

        return () => {
            if (unsubWallet) unsubWallet();
            if (unsubUser) unsubUser();
            if (unsubConductor) unsubConductor();
        };
    }, [conductorUid, user?.saldoWallet, user?.billetera?.saldo, user?.saldo, handlePurgaSesion, consultarSaldoRest]);

    const saldoEfectivo = balance;

    return (
        <div className="min-h-screen bg-[#0e0e11] font-sans text-zinc-100 p-6 flex flex-col gap-6 selection:bg-cyan-400 selection:text-black">
            
            {/* 🔝 ENCABEZADO: Módulo de Identidad Financiera */}
            <header className="flex items-center gap-4 bg-[#121214]/80 backdrop-blur-md border border-white/5 p-4 rounded-xl shadow-lg">
                <div className="p-2.5 bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 rounded-lg shrink-0">
                    <Wallet size={24} strokeWidth={2.5} />
                </div>
                <div>
                    <h1 className="text-xl font-bold tracking-wide text-white leading-none">Mi Billetera</h1>
                    <p className="text-xs text-zinc-400 font-medium mt-1">Consola de fondos y conciliación de saldos TAXIA</p>
                </div>
            </header>

            {/* ⚠️ Indicador de Estado de Sincronización de Usuario */}
            {errorUsuario && (
                <div className="p-4 rounded-xl border bg-amber-500/10 border-amber-500/30 text-amber-300 backdrop-blur-md flex items-center gap-3">
                    <AlertCircle size={20} className="shrink-0 text-amber-400" />
                    <p className="text-xs font-semibold">{errorUsuario}</p>
                </div>
            )}

            {/* 🚦 StatusBanner: Indicador Visual de Estado (CIMCO-UI V9.3) */}
            <div className={`p-4 rounded-xl border backdrop-blur-md ${
                saldoEfectivo >= limiteMinimoOperativo 
                    ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400' 
                    : 'bg-rose-500/10 border-rose-500/20 text-rose-400'
            }`}>
                <p className="font-semibold text-sm">
                    {saldoEfectivo >= limiteMinimoOperativo 
                        ? '✅ Cuenta Operativa - Habilitado para recibir carreras' 
                        : `🚫 Cuenta Inactiva - Requiere recarga mínima de $${limiteMinimoOperativo.toLocaleString('es-CO')} COP`}
                </p>
            </div>

            {/* 💳 PANEL DE CONTROL DE SALDO */}
            <div className="bg-[#121214]/80 backdrop-blur-md border border-white/5 p-6 rounded-xl shadow-lg flex flex-col relative overflow-hidden">
                <div className="absolute top-4 right-4 flex items-center gap-2">
                    <button
                        type="button"
                        onClick={consultarSaldoRest}
                        disabled={sincronizandoRest}
                        title="Sincronizar saldo desde el servidor"
                        className="p-1.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-zinc-400 hover:text-cyan-400 transition-colors disabled:opacity-50"
                    >
                        <RefreshCw size={14} className={sincronizandoRest ? 'animate-spin' : ''} />
                    </button>
                    <div className="text-xs font-semibold px-2.5 py-1 bg-white/5 border border-white/10 rounded-lg text-zinc-400 select-none">
                        COP
                    </div>
                </div>

                <div className="relative z-10">
                    <p className="text-xs text-zinc-400 font-medium mb-1 flex items-center gap-2">
                        <span>Saldo Disponible en Red</span>
                        {fuenteSaldo === 'REST' && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 font-mono">
                                REST
                            </span>
                        )}
                        {fuenteSaldo === 'FIRESTORE' && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/20 text-amber-400 font-mono">
                                SYNC
                            </span>
                        )}
                    </p>
                    <h2 className="text-3xl font-bold text-emerald-400 tracking-tight border-b border-white/5 pb-4 mb-5">
                        ${(balance ?? 0).toLocaleString('es-CO')} COP
                    </h2>
                    
                    {/* Botonera Operativa Inyectada */}
                    <div className="flex gap-4">
                        <BotonRecarga usuarioId={conductorUid} rol={user?.role || user?.rol} />
                    </div>
                </div>
            </div>

            {/* 📊 PANEL DE AUDITORÍA TRANSACCIONAL */}
            <div className="flex-1 bg-[#121214]/80 backdrop-blur-md border border-white/5 p-6 rounded-xl shadow-lg flex flex-col gap-4">
                <div className="flex items-center gap-2.5 border-b border-white/5 pb-3">
                    <Activity size={16} className="text-cyan-400" strokeWidth={2.5} />
                    <h3 className="text-sm font-semibold text-zinc-200">
                        Auditoría Financiera Reciente
                    </h3>
                </div>
                
                {/* Contenedor del Historial */}
                <div className="flex-1 overflow-y-auto pr-1 scrollbar-thin scrollbar-thumb-zinc-700 scrollbar-track-transparent">
                    <TransactionHistory usuarioId={conductorUid} />
                </div>
            </div>

        </div>
    );
};

export default WalletMototaxi;