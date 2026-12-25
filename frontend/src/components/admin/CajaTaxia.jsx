// Versión Arquitectura: V1.1 - Limpieza automática de alertas previas en cargarDatosCaja (TAXIA CIMCO)
/**
 * Ubicación: frontend/src/components/admin/CajaTaxia.jsx
 * Misión: Gestionar el Libro de Caja propio de TAXIA CIMCO (entradas extras, salidas/gastos operativos),
 *         visualizar capitales separados (Pasajeros/Oficina vs Flota Conductores) y exportar reporte CSV.
 * UI Standard: CIMCO-UI Pure Glassmorphism.
 */

import React, { useState, useEffect, useCallback } from 'react';
import {
    Wallet,
    ArrowUpCircle,
    ArrowDownCircle,
    Download,
    RefreshCw,
    PlusCircle,
    Receipt,
    Users,
    Bike,
    DollarSign,
    Loader
} from 'lucide-react';
import api from '@/config/api';

const formatCOP = (valor) => `$${Number(valor || 0).toLocaleString('es-CO')}`;

const CATEGORIAS_ENTRADA = [
    { value: 'INGRESO_EXTRA', label: 'Ingreso Extra' },
    { value: 'COMISION_10', label: 'Comisión 10% (Manual)' },
    { value: 'COMISION_500', label: 'Comisión $500 (Manual)' }
];

const CATEGORIAS_SALIDA = [
    { value: 'GASTO_OPERATIVO', label: 'Gasto Operativo' },
    { value: 'INFRAESTRUCTURA', label: 'Infraestructura / Nube' },
    { value: 'PUBLICIDAD', label: 'Publicidad / Marketing' }
];

const METODOS_PAGO = ['EFECTIVO', 'NEQUI', 'BANCOLOMBIA', 'SISTEMA'];

export default function CajaTaxia() {
    const [resumen, setResumen] = useState({
        capitalPasajerosOficina: 0,
        capitalFlotaConductores: 0,
        comisiones10Porciento: 0,
        comisiones500Fijos: 0,
        totalComisiones: 0,
        totalEntradasExtra: 0,
        totalGastosSalidas: 0,
        balanceNetoCajaTaxia: 0
    });

    const [movimientos, setMovimientos] = useState([]);
    const [filtroTipo, setFiltroTipo] = useState('TODOS');
    const [cargando, setCargando] = useState(true);
    const [guardando, setGuardando] = useState(false);
    const [mensaje, setMensaje] = useState(null);

    const [form, setForm] = useState({
        tipo: 'SALIDA',
        categoria: 'GASTO_OPERATIVO',
        monto: '',
        concepto: '',
        metodo: 'EFECTIVO'
    });

    const cargarDatosCaja = useCallback(async () => {
        try {
            setMensaje(null);
            setCargando(true);
            const params = filtroTipo !== 'TODOS' ? { tipo: filtroTipo } : {};

            const [resResumen, resMovs] = await Promise.all([
                api.get('/caja/resumen'),
                api.get('/caja/movimientos', { params })
            ]);

            if (resResumen?.data?.success && resResumen.data.data) {
                setResumen(resResumen.data.data);
            }
            if (resMovs?.data?.success && Array.isArray(resMovs.data.data)) {
                setMovimientos(resMovs.data.data);
            }
        } catch (err) {
            setMensaje({
                tipo: 'error',
                texto: err?.response?.data?.message || 'No se pudo cargar la información de caja.'
            });
        } finally {
            setCargando(false);
        }
    }, [filtroTipo]);

    useEffect(() => {
        cargarDatosCaja();
    }, [cargarDatosCaja]);

    const handleCambiarTipo = (nuevoTipo) => {
        setForm((prev) => ({
            ...prev,
            tipo: nuevoTipo,
            categoria: nuevoTipo === 'SALIDA' ? 'GASTO_OPERATIVO' : 'INGRESO_EXTRA'
        }));
    };

    const handleRegistrarMovimiento = async (e) => {
        e.preventDefault();
        setMensaje(null);

        const montoNum = Math.round(Number(form.monto));
        if (!Number.isFinite(montoNum) || montoNum <= 0) {
            setMensaje({ tipo: 'error', texto: 'Ingresa un monto válido mayor a $0 COP.' });
            return;
        }
        if (!form.concepto.trim()) {
            setMensaje({ tipo: 'error', texto: 'El concepto o descripción es obligatorio.' });
            return;
        }

        try {
            setGuardando(true);
            const { data } = await api.post('/caja/movimiento', {
                tipo: form.tipo,
                categoria: form.categoria,
                monto: montoNum,
                concepto: form.concepto.trim(),
                metodo: form.metodo
            });

            if (data?.success) {
                setMensaje({ tipo: 'ok', texto: 'Movimiento registrado correctamente en Caja TAXIA.' });
                setForm((prev) => ({ ...prev, monto: '', concepto: '' }));
                await cargarDatosCaja();
            }
        } catch (err) {
            setMensaje({
                tipo: 'error',
                texto: err?.response?.data?.message || 'Error al registrar el movimiento.'
            });
        } finally {
            setGuardando(false);
        }
    };

    const handleExportarCSV = () => {
        if (!movimientos.length) {
            setMensaje({ tipo: 'error', texto: 'No hay movimientos para exportar.' });
            return;
        }

        const encabezados = ['Fecha', 'Tipo', 'Categoria', 'Concepto', 'Metodo', 'Monto COP', 'Registrado Por'];
        const filas = movimientos.map((m) => [
            m.fecha ? new Date(m.fecha).toLocaleString('es-CO') : '',
            m.tipo || '',
            m.categoria || '',
            `"${String(m.concepto || '').replace(/"/g, '""')}"`,
            m.metodo || '',
            Number(m.monto || 0),
            `"${String(m.registradoPor || '').replace(/"/g, '""')}"`
        ]);

        const csvContenido = [
            encabezados.join(';'),
            ...filas.map((f) => f.join(';'))
        ].join('\n');

        // BOM UTF-8 para abrir tildes y eñes correctamente en Microsoft Excel
        const blob = new Blob(['\uFEFF' + csvContenido], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const enlace = document.createElement('a');
        enlace.href = url;
        enlace.setAttribute('download', `Caja_TAXIA_${new Date().toISOString().slice(0, 10)}.csv`);
        document.body.appendChild(enlace);
        enlace.click();
        document.body.removeChild(enlace);
        URL.revokeObjectURL(url);
    };

    const categoriasDisponibles = form.tipo === 'SALIDA' ? CATEGORIAS_SALIDA : CATEGORIAS_ENTRADA;

    return (
        <div className="space-y-6 animate-in fade-in duration-300 font-mono">

            {/* ENCABEZADO DEL MÓDULO */}
            <div className="backdrop-blur-md bg-[#121214]/80 border border-white/5 rounded-3xl p-5 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 shadow-xl">
                <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400">
                        <Receipt size={20} />
                    </div>
                    <div>
                        <h2 className="text-base font-black text-white uppercase tracking-wider">
                            Libro de Caja & Gastos TAXIA
                        </h2>
                        <p className="text-[10px] text-zinc-400 uppercase">
                            Capitales separados, comisiones reales (10% + $500) y control de gastos
                        </p>
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    <button
                        onClick={cargarDatosCaja}
                        disabled={cargando}
                        className="flex items-center gap-2 px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-[10px] font-black uppercase text-zinc-200 cursor-pointer transition-colors"
                    >
                        <RefreshCw size={13} className={cargando ? 'animate-spin' : ''} />
                        Actualizar
                    </button>
                    <button
                        onClick={handleExportarCSV}
                        className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-[10px] font-black uppercase text-emerald-400 cursor-pointer transition-colors"
                    >
                        <Download size={13} />
                        Exportar CSV
                    </button>
                </div>
            </div>

            {/* TARJETAS KPI FINANCIERAS SEPARADAS */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="backdrop-blur-md bg-[#121214]/80 border border-cyan-500/20 rounded-2xl p-4 shadow-xl">
                    <div className="flex justify-between items-center mb-2">
                        <span className="text-[9px] font-black uppercase text-cyan-400">Capital Pasajeros / Oficina</span>
                        <Users size={15} className="text-cyan-400" />
                    </div>
                    <p className="text-2xl font-black text-white">{formatCOP(resumen.capitalPasajerosOficina)}</p>
                    <span className="text-[9px] text-zinc-500 uppercase">Pasivo en billeteras clientes</span>
                </div>

                <div className="backdrop-blur-md bg-[#121214]/80 border border-indigo-500/20 rounded-2xl p-4 shadow-xl">
                    <div className="flex justify-between items-center mb-2">
                        <span className="text-[9px] font-black uppercase text-indigo-400">Capital Flota Conductores</span>
                        <Bike size={15} className="text-indigo-400" />
                    </div>
                    <p className="text-2xl font-black text-white">{formatCOP(resumen.capitalFlotaConductores)}</p>
                    <span className="text-[9px] text-zinc-500 uppercase">Saldo operativo flota</span>
                </div>

                <div className="backdrop-blur-md bg-[#121214]/80 border border-amber-500/20 rounded-2xl p-4 shadow-xl">
                    <div className="flex justify-between items-center mb-2">
                        <span className="text-[9px] font-black uppercase text-amber-400">Comisiones Ganadas</span>
                        <DollarSign size={15} className="text-amber-400" />
                    </div>
                    <p className="text-2xl font-black text-amber-400">{formatCOP(resumen.totalComisiones)}</p>
                    <span className="text-[9px] text-zinc-400 uppercase block mt-0.5">
                        10%: {formatCOP(resumen.comisiones10Porciento)} | $500: {formatCOP(resumen.comisiones500Fijos)}
                    </span>
                </div>

                <div className="backdrop-blur-md bg-[#121214]/80 border border-emerald-500/30 rounded-2xl p-4 shadow-xl">
                    <div className="flex justify-between items-center mb-2">
                        <span className="text-[9px] font-black uppercase text-emerald-400">Balance Neto Caja TAXIA</span>
                        <Wallet size={15} className="text-emerald-400" />
                    </div>
                    <p className={`text-2xl font-black ${resumen.balanceNetoCajaTaxia >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {formatCOP(resumen.balanceNetoCajaTaxia)}
                    </p>
                    <span className="text-[9px] text-zinc-400 uppercase block mt-0.5">
                        Extra: {formatCOP(resumen.totalEntradasExtra)} | Gastos: -{formatCOP(resumen.totalGastosSalidas)}
                    </span>
                </div>
            </div>

            {/* ALERTAS DE ESTADO */}
            {mensaje && (
                <div className={`px-4 py-3 rounded-xl border text-xs font-bold uppercase ${
                    mensaje.tipo === 'ok'
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                        : 'bg-red-500/10 border-red-500/30 text-red-400'
                }`}>
                    {mensaje.texto}
                </div>
            )}

            {/* FORMULARIO RÁPIDO DE REGISTRO */}
            <form
                onSubmit={handleRegistrarMovimiento}
                className="backdrop-blur-md bg-[#121214]/80 border border-white/5 rounded-3xl p-5 shadow-xl space-y-4"
            >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/5 pb-3">
                    <h3 className="text-xs font-black text-white uppercase tracking-wider flex items-center gap-2">
                        <PlusCircle size={15} className="text-amber-400" />
                        Registrar Movimiento en Caja
                    </h3>

                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => handleCambiarTipo('SALIDA')}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase cursor-pointer transition-all ${
                                form.tipo === 'SALIDA'
                                    ? 'bg-red-500 text-black'
                                    : 'bg-zinc-900 text-zinc-400 border border-white/10 hover:text-white'
                            }`}
                        >
                            <ArrowDownCircle size={13} />
                            Salida / Gasto
                        </button>
                        <button
                            type="button"
                            onClick={() => handleCambiarTipo('ENTRADA')}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase cursor-pointer transition-all ${
                                form.tipo === 'ENTRADA'
                                    ? 'bg-emerald-500 text-black'
                                    : 'bg-zinc-900 text-zinc-400 border border-white/10 hover:text-white'
                            }`}
                        >
                            <ArrowUpCircle size={13} />
                            Entrada
                        </button>
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <div>
                        <label className="block text-[9px] text-zinc-400 font-bold uppercase mb-1">Categoría</label>
                        <select
                            value={form.categoria}
                            onChange={(e) => setForm((prev) => ({ ...prev, categoria: e.target.value }))}
                            className="w-full bg-zinc-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-400"
                        >
                            {categoriasDisponibles.map((cat) => (
                                <option key={cat.value} value={cat.value}>{cat.label}</option>
                            ))}
                        </select>
                    </div>

                    <div>
                        <label className="block text-[9px] text-zinc-400 font-bold uppercase mb-1">Monto (COP)</label>
                        <input
                            type="number"
                            min="1"
                            step="1"
                            placeholder="Ej: 15000"
                            value={form.monto}
                            onChange={(e) => setForm((prev) => ({ ...prev, monto: e.target.value }))}
                            className="w-full bg-zinc-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-400"
                        />
                    </div>

                    <div>
                        <label className="block text-[9px] text-zinc-400 font-bold uppercase mb-1">Método</label>
                        <select
                            value={form.metodo}
                            onChange={(e) => setForm((prev) => ({ ...prev, metodo: e.target.value }))}
                            className="w-full bg-zinc-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-400"
                        >
                            {METODOS_PAGO.map((met) => (
                                <option key={met} value={met}>{met}</option>
                            ))}
                        </select>
                    </div>

                    <div className="flex items-end">
                        <button
                            type="submit"
                            disabled={guardando}
                            className="w-full py-2 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-black font-black text-xs uppercase cursor-pointer transition-colors"
                        >
                            {guardando ? 'Guardando...' : 'Guardar Movimiento'}
                        </button>
                    </div>
                </div>

                <div>
                    <label className="block text-[9px] text-zinc-400 font-bold uppercase mb-1">Concepto / Descripción</label>
                    <input
                        type="text"
                        placeholder="Ej: Pago hosting Railway, volantes de publicidad, café y papelería..."
                        value={form.concepto}
                        onChange={(e) => setForm((prev) => ({ ...prev, concepto: e.target.value }))}
                        className="w-full bg-zinc-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-400"
                    />
                </div>
            </form>

            {/* TABLA AUDITABLE DE MOVIMIENTOS */}
            <div className="backdrop-blur-md bg-[#121214]/80 border border-white/5 rounded-3xl p-5 shadow-xl space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3 className="text-xs font-black text-zinc-200 uppercase tracking-wider">
                        Historial Auditable ({movimientos.length})
                    </h3>
                    <div className="flex items-center gap-1.5">
                        {['TODOS', 'ENTRADA', 'SALIDA'].map((tipo) => (
                            <button
                                key={tipo}
                                type="button"
                                onClick={() => setFiltroTipo(tipo)}
                                className={`px-3 py-1 rounded-lg text-[10px] font-black uppercase cursor-pointer transition-colors ${
                                    filtroTipo === tipo
                                        ? 'bg-amber-500 text-black'
                                        : 'bg-zinc-900 text-zinc-400 hover:text-white border border-white/5'
                                }`}
                            >
                                {tipo}
                            </button>
                        ))}
                    </div>
                </div>

                {cargando ? (
                    <div className="py-12 flex flex-col items-center justify-center gap-2 text-zinc-400">
                        <Loader size={22} className="animate-spin text-amber-400" />
                        <span className="text-[10px] uppercase font-bold">Consultando libro de caja...</span>
                    </div>
                ) : movimientos.length === 0 ? (
                    <div className="py-10 text-center text-zinc-500 text-xs uppercase">
                        No hay movimientos registrados para el filtro seleccionado.
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                            <thead>
                                <tr className="border-b border-white/10 text-[9px] text-zinc-400 uppercase">
                                    <th className="py-2.5 pr-3">Fecha</th>
                                    <th className="py-2.5 px-3">Tipo</th>
                                    <th className="py-2.5 px-3">Categoría</th>
                                    <th className="py-2.5 px-3">Concepto</th>
                                    <th className="py-2.5 px-3">Método</th>
                                    <th className="py-2.5 px-3 text-right">Monto</th>
                                    <th className="py-2.5 pl-3">Operador</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-white/5">
                                {movimientos.map((m) => (
                                    <tr key={m._id} className="hover:bg-white/[0.02] transition-colors">
                                        <td className="py-2.5 pr-3 text-zinc-400 whitespace-nowrap">
                                            {m.fecha ? new Date(m.fecha).toLocaleDateString('es-CO') : '—'}
                                        </td>
                                        <td className="py-2.5 px-3 whitespace-nowrap">
                                            <span className={`px-2 py-0.5 rounded-md text-[9px] font-black uppercase ${
                                                m.tipo === 'ENTRADA'
                                                    ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                                                    : 'bg-red-500/15 text-red-400 border border-red-500/30'
                                            }`}>
                                                {m.tipo}
                                            </span>
                                        </td>
                                        <td className="py-2.5 px-3 text-zinc-300 whitespace-nowrap text-[10px] uppercase">
                                            {m.categoria}
                                        </td>
                                        <td className="py-2.5 px-3 text-white">{m.concepto}</td>
                                        <td className="py-2.5 px-3 text-zinc-400 whitespace-nowrap text-[10px] uppercase">
                                            {m.metodo}
                                        </td>
                                        <td className={`py-2.5 px-3 text-right font-black whitespace-nowrap ${
                                            m.tipo === 'ENTRADA' ? 'text-emerald-400' : 'text-red-400'
                                        }`}>
                                            {m.tipo === 'ENTRADA' ? '+' : '-'}{formatCOP(m.monto)}
                                        </td>
                                        <td className="py-2.5 pl-3 text-zinc-500 text-[10px] whitespace-nowrap">
                                            {m.registradoPor || 'CEO_ADMIN'}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}