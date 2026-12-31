// Versión Arquitectura: V13.2 - Soporte user?._id y respaldo REST GET /billetera/saldo para confirmación inicial
/**
 * Ubicación: C:\Users\Carlos Fuentes\ProyectosCIMCO\frontend\src\pages\pasajero\WalletPasajero.jsx
 * Misión: Proveer al pasajero una interfaz optimizada para consultar saldo y gestionar recargas vía WhatsApp Central
 *         con blindaje de sesión, respaldo REST de confirmación y actualización reactiva en tiempo real vía useWallet.
 * Estilo: CIMCO-UI V9.3 Dark Mode Premium Glassmorphism (Identidad Amarilla).
 */

import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { useWallet } from '@/hooks/useWallet';
import api from '@/config/api';
import { db, FIRESTORE_PATHS } from '@/config/firebase';
import { doc, onSnapshot } from 'firebase/firestore';
import { Wallet, Activity, CreditCard, AlertCircle, PlusCircle } from 'lucide-react';
import TransactionHistory from '@/components/wallet/TransactionHistory';
import BilleteraPasajeroModal from '@/components/pasajero/BilleteraPasajeroModal';

const WalletPasajero = () => {
    const { user, logout } = useAuth();
    const walletContext = useWallet();

    // Extracción defensiva del saldo provisto por el hook useWallet (escucha de eventos Sockets y WebSockets de actualización)
    const saldoHook = typeof walletContext?.saldo === 'number'
        ? walletContext.saldo
        : (typeof walletContext?.balance === 'number' ? walletContext.balance : null);

    const [balance, setBalance] = useState(0);
    const [errorReactor, setErrorReactor] = useState(null);
    const [isModalOpen, setIsModalOpen] = useState(false);

    // Resolución unificada de UID (Firebase / MongoDB / alias)
    const uidUsuario = user?.uid || user?.id || user?._id;

    // Ref para leer el último saldoHook dentro de onSnapshot sin re-suscribir el listener
    const saldoHookRef = useRef(saldoHook);
    useEffect(() => {
        saldoHookRef.current = saldoHook;
        if (typeof saldoHook === 'number' && !isNaN(saldoHook)) {
            setBalance(saldoHook);
        }
    }, [saldoHook]);

    // Respaldo REST silencioso si useWallet() no entrega saldo numérico al montar
    useEffect(() => {
        if (!uidUsuario) return;
        const hookActual = saldoHookRef.current;
        if (typeof hookActual === 'number' && !isNaN(hookActual)) return;

        let cancelado = false;

        const confirmarSaldoREST = async () => {
            try {
                const response = await api.get('/billetera/saldo');
                const payload = response?.data || {};
                const saldoRemotoRaw =
                    payload?.saldo ??
                    payload?.balance ??
                    payload?.data?.saldo ??
                    payload?.data?.balance;

                const saldoRemoto = Number(saldoRemotoRaw);
                if (!cancelado && saldoRemotoRaw !== undefined && saldoRemotoRaw !== null && Number.isFinite(saldoRemoto)) {
                    const hookVigente = saldoHookRef.current;
                    if (typeof hookVigente !== 'number' || isNaN(hookVigente)) {
                        setBalance(saldoRemoto);
                    }
                }
            } catch (restErr) {
                console.warn("⚠️ [BILLETERA-REST] No se pudo confirmar saldo vía GET /billetera/saldo:", restErr?.message || restErr);
            }
        };

        confirmarSaldoREST();

        return () => {
            cancelado = true;
        };
    }, [uidUsuario]);

    useEffect(() => {
        if (!uidUsuario) return;

        setErrorReactor(null);

        // Conexión unificada a la colección de finanzas consumiendo FIRESTORE_PATHS global con fallbacks
        const pathColeccion = FIRESTORE_PATHS?.wallets || FIRESTORE_PATHS?.billeteras || 'wallets';

        const unsubscribe = onSnapshot(
            doc(db, pathColeccion, uidUsuario),
            (docRef) => {
                const hookActual = saldoHookRef.current;
                const tieneSaldoHook = typeof hookActual === 'number' && !isNaN(hookActual);

                if (docRef.exists()) {
                    const data = docRef.data() || {};
                    const saldoCalculado = Number(data?.balance ?? data?.saldo ?? 0);
                    const saldoValido = isNaN(saldoCalculado) ? 0 : saldoCalculado;

                    setBalance(tieneSaldoHook ? hookActual : saldoValido);
                } else if (!tieneSaldoHook) {
                    setBalance(0);
                }
                setErrorReactor(null);
            },
            (error) => {
                console.error("❌ [BILLETERA-REACTOR-ERROR] Fallo transaccional o rechazo de credenciales:", error);

                const errorCode = error?.code || '';
                const errorStatus = error?.status || error?.response?.status;

                // Detección estricta de expiración de sesión o permisos denegados (sin falsos positivos por texto)
                const isSessionExpired =
                    errorCode === 'permission-denied' ||
                    errorCode === 'unauthenticated' ||
                    errorStatus === 401;

                if (isSessionExpired) {
                    setErrorReactor("Sesión inválida o expirada. Cerrando sesión por seguridad...");
                    if (typeof logout === 'function') {
                        setTimeout(() => {
                            logout();
                        }, 1500);
                    }
                } else {
                    setErrorReactor("Fallo de comunicación en tiempo real con la bóveda de fondos.");
                }
            }
        );

        return () => unsubscribe();
    }, [uidUsuario, logout]);

    // Consolidación de saldo efectivo con prioridad al hook reactivo `useWallet`
    const saldoEfectivo = typeof saldoHook === 'number' && !isNaN(saldoHook) ? saldoHook : balance;

    // Sincronización inmediata del saldo tras recarga exitosa en el modal
    const handleRecargaExitosa = (nuevoSaldo) => {
        const valorNumerico = Number(nuevoSaldo);
        if (nuevoSaldo !== undefined && !isNaN(valorNumerico)) {
            setBalance(valorNumerico);
            if (typeof walletContext?.actualizarSaldo === 'function') {
                walletContext.actualizarSaldo(valorNumerico);
            } else if (typeof walletContext?.setSaldo === 'function') {
                walletContext.setSaldo(valorNumerico);
            }
        }
    };

    // Handlers para gestión de estado del modal
    const handleOpenModal = () => {
        setIsModalOpen(true);
    };

    const handleCloseModal = () => {
        setIsModalOpen(false);
    };

    return (
        <div className="min-h-screen bg-[#09090b] text-zinc-100 p-4 md:p-8 font-mono antialiased flex flex-col items-center justify-center relative overflow-hidden">
            {/* Gradiente ambiental premium */}
            <div className="absolute top-[-10%] right-[-10%] w-[500px] h-[500px] bg-yellow-500/5 rounded-full blur-[130px] pointer-events-none" />

            <div className="w-full max-w-4xl flex flex-col md:flex-row gap-6 relative z-10">

                {/* TARJETA DE BALANCE PRINCIPAL */}
                <div className="flex-1 backdrop-blur-md bg-[#121214]/80 border border-white/5 rounded-3xl p-6 md:p-8 shadow-2xl flex flex-col justify-between relative overflow-hidden group transition-all duration-300 hover:border-white/10">
                    <div className="absolute top-0 right-0 w-40 h-40 bg-yellow-500/5 rounded-full blur-3xl pointer-events-none group-hover:bg-yellow-500/10 transition-all duration-500" />

                    <div className="relative z-10">
                        <div className="flex items-center justify-between border-b border-white/5 pb-4 mb-6">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-xl bg-yellow-500/10 border border-yellow-500/20 flex items-center justify-center shadow-[0_0_15px_rgba(234,179,8,0.1)]">
                                    <Wallet size={20} className="text-yellow-500" />
                                </div>
                                <div>
                                    <h2 className="text-xs font-black uppercase tracking-widest text-zinc-400">Billetera Digital</h2>
                                    <p className="text-[9px] text-zinc-500 font-bold uppercase tracking-wider mt-0.5 font-mono">
                                        ID Operador: <span className="text-zinc-400">{String(uidUsuario || 'ANÓNIMO').slice(0, 8)}</span>
                                    </p>
                                </div>
                            </div>
                            <CreditCard size={18} className="text-zinc-600" />
                        </div>

                        {errorReactor && (
                            <div className="mb-4 bg-red-500/10 border border-red-500/20 rounded-xl p-2.5 flex items-center gap-2 text-red-400 text-[9px] font-bold uppercase tracking-wider animate-pulse">
                                <AlertCircle size={14} className="shrink-0" />
                                <span>{errorReactor}</span>
                            </div>
                        )}

                        <div className="py-2">
                            <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">Fondos Disponibles</p>
                            <h2 className="text-4xl md:text-5xl font-black text-white mb-6 tracking-tight mt-1">
                                ${Number(saldoEfectivo || 0).toLocaleString()} <span className="text-lg text-zinc-500 font-normal">COP</span>
                            </h2>
                        </div>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-3 relative z-10 mt-2 border-t border-white/5 pt-6">
                        {/* Botón único para apertura del modal de recarga */}
                        <button
                            type="button"
                            onClick={handleOpenModal}
                            className="w-full py-3.5 px-4 bg-yellow-500 hover:bg-yellow-400 text-black font-black text-xs uppercase tracking-wider rounded-2xl transition-all shadow-[0_0_20px_rgba(234,179,8,0.2)] active:scale-95 flex items-center justify-center gap-2 cursor-pointer"
                        >
                            <PlusCircle size={16} />
                            <span>Recargar Billetera</span>
                        </button>
                    </div>
                </div>

                {/* HISTORIAL DE TRANSACCIONES */}
                <div className="flex-1 backdrop-blur-md bg-[#121214]/60 rounded-3xl p-6 border border-white/5 shadow-lg flex flex-col gap-4">
                    <div className="flex items-center gap-2 border-b border-white/5 pb-3">
                        <Activity size={18} className="text-yellow-500" />
                        <h3 className="text-xs font-bold uppercase tracking-widest text-zinc-300">Movimientos Recientes</h3>
                    </div>

                    <div className="flex-1 overflow-y-auto h-96 pr-2 custom-scrollbar">
                        <TransactionHistory usuarioId={uidUsuario} targetUid={uidUsuario} />
                    </div>
                </div>

            </div>

            {/* MODAL DE RECARGA DE BILLETERA DE PASAJERO */}
            {isModalOpen && (
                <BilleteraPasajeroModal
                    isOpen={isModalOpen}
                    onClose={handleCloseModal}
                    usuarioId={uidUsuario}
                    usuario={user}
                    saldoActual={saldoEfectivo}
                    saldo={saldoEfectivo}
                    onSuccess={handleRecargaExitosa}
                    onRecargaCompletada={handleRecargaExitosa}
                />
            )}
        </div>
    );
};

export default WalletPasajero;