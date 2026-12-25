// Versión Arquitectura: V1.0 - Controlador Financiero de Caja, Comisiones (10% + $500) y Gastos TAXIA
/**
 * Ubicación: backend/src/modules/caja/caja.controller.js
 */

import mongoose from 'mongoose';
import MovimientoCajaTaxia from '../../models/MovimientoCajaTaxia.js';

const resolverSaldo = (doc) => {
    if (!doc || typeof doc !== 'object') return 0;
    const val = doc.saldo ?? doc.billetera?.saldo ?? doc.saldoWallet ?? doc.balance ?? 0;
    const num = Number(val);
    return Number.isFinite(num) ? num : 0;
};

/**
 * GET /api/caja/resumen
 * Devuelve la fotografía contable separada: Capital Pasajeros/Oficina, Capital Flota,
 * Comisiones ganadas (10% + $500) y Balance Neto de Caja TAXIA.
 */
export const obtenerResumenCaja = async (req, res) => {
    try {
        const db = mongoose.connection.db;
        if (!db) {
            return res.status(503).json({ success: false, message: 'Base de datos no inicializada.' });
        }

        const [usuarios, pasajeros, conductores, movimientosCaja, historialComisiones] = await Promise.all([
            db.collection('usuarios').find({}, { projection: { saldo: 1, billetera: 1, balance: 1, rol: 1, role: 1 } }).toArray(),
            db.collection('pasajeros').find({}, { projection: { saldo: 1, billetera: 1, balance: 1 } }).toArray(),
            db.collection('conductores').find({}, { projection: { saldo: 1, billetera: 1, balance: 1, subrol: 1 } }).toArray(),
            MovimientoCajaTaxia.find({}).sort({ fecha: -1 }).lean(),
            db.collection('historialsaldos').find({
                $or: [
                    { tipo: 'descuento_comision' },
                    { tipoOperacion: 'COMISION' }
                ]
            }).toArray()
        ]);

        // 1. Capitales separados (pasivo operativo, NO es ganancia de la empresa)
        const capitalUsuarios = usuarios.reduce((acc, u) => acc + resolverSaldo(u), 0);
        const capitalPasajeros = pasajeros.reduce((acc, p) => acc + resolverSaldo(p), 0);
        const capitalPasajerosOficina = capitalUsuarios + capitalPasajeros;
        const capitalFlotaConductores = conductores.reduce((acc, c) => acc + resolverSaldo(c), 0);

        // 2. Desglose de comisiones ganadas desde HistorialSaldo
        // Excluimos pagos completos de pasajero ('Pago de viaje #...' / 'Cobro automático digital')
        let comisiones10Porciento = 0;
        let comisiones500Fijos = 0;

        for (const mov of historialComisiones) {
            const desc = String(mov.descripcion || mov.motivo || '').toLowerCase();
            if (desc.includes('pago de viaje') || desc.includes('cobro automático digital')) {
                continue;
            }
            const monto = Math.abs(Number(mov.monto) || 0);
            if (monto <= 0) continue;

            const esFijo500 =
                mov.categoriaComision === 'FIJO_500' ||
                desc.includes('motocarga') ||
                desc.includes('despach') ||
                desc.includes('intermunicipal') ||
                monto === 500;

            if (esFijo500) {
                comisiones500Fijos += monto;
            } else {
                comisiones10Porciento += monto;
            }
        }

        // Sumar también cualquier comisión asentada manualmente en movimientos_caja_taxia
        let totalEntradasExtra = 0;
        let totalGastosSalidas = 0;

        for (const m of movimientosCaja) {
            const monto = Math.abs(Number(m.monto) || 0);
            if (m.tipo === 'ENTRADA') {
                if (m.categoria === 'COMISION_10') {
                    comisiones10Porciento += monto;
                } else if (m.categoria === 'COMISION_500') {
                    comisiones500Fijos += monto;
                } else {
                    totalEntradasExtra += monto;
                }
            } else if (m.tipo === 'SALIDA') {
                totalGastosSalidas += monto;
            }
        }

        const totalComisiones = comisiones10Porciento + comisiones500Fijos;
        const balanceNetoCajaTaxia = totalComisiones + totalEntradasExtra - totalGastosSalidas;

        return res.status(200).json({
            success: true,
            data: {
                capitalPasajerosOficina,
                capitalFlotaConductores,
                comisiones10Porciento,
                comisiones500Fijos,
                totalComisiones,
                totalEntradasExtra,
                totalGastosSalidas,
                balanceNetoCajaTaxia
            }
        });
    } catch (error) {
        console.error('🚨 [CAJA-RESUMEN-ERR]:', error);
        return res.status(500).json({ success: false, message: 'Error al calcular el resumen de caja TAXIA.' });
    }
};

/**
 * POST /api/caja/movimiento
 * Registra una nueva entrada adicional o salida (gasto operativo) en el Libro de Caja TAXIA.
 */
export const registrarMovimientoCaja = async (req, res) => {
    try {
        const { tipo, categoria, monto, concepto, metodo, fecha } = req.body || {};
        const montoNum = Math.round(Number(monto));

        if (!['ENTRADA', 'SALIDA'].includes(String(tipo || '').toUpperCase())) {
            return res.status(400).json({ success: false, message: "El campo 'tipo' debe ser 'ENTRADA' o 'SALIDA'." });
        }
        if (!Number.isFinite(montoNum) || montoNum <= 0) {
            return res.status(400).json({ success: false, message: 'El monto debe ser un entero positivo mayor a $0 COP.' });
        }
        if (!concepto || String(concepto).trim().length === 0) {
            return res.status(400).json({ success: false, message: 'El concepto o descripción es obligatorio.' });
        }

        const operador = req.user || req.usuario || {};
        const registradoPor = operador.nombre || operador.email || operador.uid || 'CEO_ADMIN';

        const nuevoMovimiento = await MovimientoCajaTaxia.create({
            tipo: String(tipo).toUpperCase(),
            categoria: String(categoria || (tipo === 'SALIDA' ? 'GASTO_OPERATIVO' : 'INGRESO_EXTRA')).toUpperCase(),
            monto: montoNum,
            concepto: String(concepto).trim(),
            metodo: String(metodo || 'EFECTIVO').toUpperCase(),
            registradoPor,
            fecha: fecha ? new Date(fecha) : new Date()
        });

        const io = req.app?.get('io');
        if (io) {
            io.to('sala_admins').emit('admin_caja_actualizada', nuevoMovimiento);
        }

        return res.status(201).json({
            success: true,
            message: 'Movimiento de caja registrado correctamente.',
            data: nuevoMovimiento
        });
    } catch (error) {
        console.error('🚨 [CAJA-MOVIMIENTO-ERR]:', error);
        return res.status(500).json({ success: false, message: error?.message || 'Error al registrar movimiento de caja.' });
    }
};

/**
 * GET /api/caja/movimientos
 * Lista el historial auditable de entradas y salidas de caja TAXIA.
 */
export const listarMovimientosCaja = async (req, res) => {
    try {
        const { tipo, categoria, limit = 100 } = req.query || {};
        const filtro = {};

        if (tipo && ['ENTRADA', 'SALIDA'].includes(String(tipo).toUpperCase())) {
            filtro.tipo = String(tipo).toUpperCase();
        }
        if (categoria) {
            filtro.categoria = String(categoria).toUpperCase();
        }

        const movimientos = await MovimientoCajaTaxia.find(filtro)
            .sort({ fecha: -1, createdAt: -1 })
            .limit(Number(limit))
            .lean();

        return res.status(200).json({
            success: true,
            total: movimientos.length,
            data: movimientos
        });
    } catch (error) {
        console.error('🚨 [CAJA-LISTAR-ERR]:', error);
        return res.status(500).json({ success: false, message: 'Error al consultar el historial de caja.' });
    }
};