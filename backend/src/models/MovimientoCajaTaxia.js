// Versión Arquitectura: V1.0 - Modelo del Libro de Caja y Gastos Operativos TAXIA CIMCO
/**
 * Ubicación: backend/src/models/MovimientoCajaTaxia.js
 * Misión: Registrar entradas adicionales y salidas/gastos operativos propios del proyecto TAXIA CIMCO,
 *         completamente aislados de las billeteras de clientes y conductores.
 */

import mongoose from 'mongoose';

const MovimientoCajaTaxiaSchema = new mongoose.Schema({
    tipo: {
        type: String,
        enum: ['ENTRADA', 'SALIDA'],
        required: [true, 'El tipo de movimiento (ENTRADA o SALIDA) es obligatorio.'],
        uppercase: true
    },
    categoria: {
        type: String,
        enum: [
            'COMISION_10',
            'COMISION_500',
            'GASTO_OPERATIVO',
            'INGRESO_EXTRA',
            'PUBLICIDAD',
            'INFRAESTRUCTURA'
        ],
        required: [true, 'La categoría es obligatoria.'],
        uppercase: true
    },
    monto: {
        type: Number,
        required: [true, 'El monto en COP es obligatorio.'],
        min: [1, 'El monto debe ser mayor a $0 COP.']
    },
    concepto: {
        type: String,
        required: [true, 'El concepto o descripción del movimiento es obligatorio.'],
        trim: true
    },
    metodo: {
        type: String,
        enum: ['EFECTIVO', 'NEQUI', 'BANCOLOMBIA', 'SISTEMA'],
        default: 'EFECTIVO',
        uppercase: true
    },
    registradoPor: {
        type: String,
        default: 'CEO_ADMIN',
        trim: true
    },
    fecha: {
        type: Date,
        default: Date.now
    }
}, {
    timestamps: true,
    versionKey: false
});

MovimientoCajaTaxiaSchema.index({ tipo: 1, fecha: -1 });
MovimientoCajaTaxiaSchema.index({ categoria: 1, fecha: -1 });

export default mongoose.models.MovimientoCajaTaxia ||
    mongoose.model('MovimientoCajaTaxia', MovimientoCajaTaxiaSchema, 'movimientos_caja_taxia');