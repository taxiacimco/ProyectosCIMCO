// Versión Arquitectura: V3.3 - Soporte 'pago_viaje', categoriaComision, tipoServicio y alineación tipo/tipoOperacion
/**
 * Ubicación: C:\Users\Carlos Fuentes\ProyectosCIMCO\backend\src\models\HistorialSaldo.js
 * Misión: Persistir cada movimiento financiero y auditoría contable ejecutada en el sistema,
 * extendiendo el soporte relacional a Conductores, Pasajeros y Usuarios generales.
 * Ajuste V3.3: Se agrega 'pago_viaje' al enum de tipo, campos categoriaComision, tipoServicio y tipoOperacion,
 * sincronización automática tipo <-> tipoOperacion en pre('save') e índice para consultas de comisiones.
 */

import mongoose from 'mongoose';

// 🛡️ Registro explícito de dependencias relacionales en el pool de Mongoose
import '#models/Conductor.js';
import '#models/Usuario.js';
import '#models/Viaje.js';

const HistorialSaldoSchema = new mongoose.Schema({
    // 🛡️ IDENTIFICADOR POLIMÓRFICO: Permite ObjectId o cadenas de texto para máxima flexibilidad entre colecciones
    entidadId: {
        type: mongoose.Schema.Types.Mixed,
        required: true
    },
    // 🏷️ TIPO DE ENTIDAD POLIMÓRFICA: Define el modelo referenciado dinámicamente
    tipoEntidad: {
        type: String,
        enum: ['Conductor', 'Usuario'],
        default: 'Conductor',
        required: true
    },
    // 🚀 CAMPO HEREDADO (COMPATIBILIDAD CONDUCTOR): Mantiene retrocompatibilidad con controladores existentes
    conductorId: {
        type: mongoose.Schema.Types.Mixed,
        required: false
    },
    // 🚀 CAMPO ESPECÍFICO / HEREDADO (COMPATIBILIDAD PASAJERO): Facilita consultas directas de historial para pasajeros
    pasajeroId: {
        type: mongoose.Schema.Types.Mixed,
        required: false
    },
    viajeId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Viaje',
        required: false // Opcional ya que recargas manuales o transferencias no están atadas a viajes
    },
    tipo: {
        type: String,
        enum: ['descuento_comision', 'pago_viaje', 'recarga', 'recarga_manual', 'devolucion', 'transferencia'],
        required: true
    },
    // 🏷️ COMPATIBILIDAD CON DRIVER NATIVO (wallet.controller.js)
    tipoOperacion: {
        type: String,
        enum: ['RECARGA', 'DEBITO', 'COMISION', 'PAGO_VIAJE', 'DEVOLUCION', 'TRANSFERENCIA', null],
        default: null
    },
    // 💰 CLASIFICACIÓN EXACTA DE COMISIÓN (TAXIA CIMCO)
    categoriaComision: {
        type: String,
        enum: ['PORCENTAJE_10', 'FIJO_500', null],
        default: null
    },
    // 🛵 SUBROL / SERVICIO QUE GENERÓ EL MOVIMIENTO
    tipoServicio: {
        type: String,
        lowercase: true,
        trim: true,
        default: null
    },
    monto: {
        type: Number,
        required: true // El valor absoluto de la transacción
    },
    saldoAnterior: {
        type: Number,
        required: true
    },
    saldoNuevo: {
        type: Number,
        required: true
    },
    procesadoPor: {
        type: String,
        default: 'ADMIN_CENTRAL' // Almacena identificador, email o rol del operador (CEO/Secretaría/Sistema)
    },
    descripcion: {
        type: String,
        default: ''
    }
}, {
    timestamps: true // Trazabilidad temporal automática (createdAt, updatedAt)
});

// 🚀 ÍNDICES COMPUESTOS: Optimización de consultas de auditoría, kardex, comisiones y reportes cronológicos
HistorialSaldoSchema.index({ entidadId: 1, createdAt: -1 });
HistorialSaldoSchema.index({ conductorId: 1, createdAt: -1 });
HistorialSaldoSchema.index({ pasajeroId: 1, createdAt: -1 });
HistorialSaldoSchema.index({ tipo: 1, categoriaComision: 1, createdAt: -1 });

// 🛡️ GUARDA DE SEGURIDAD Y SINCRONIZACIÓN POLIMÓRFICA (Anti-Undefined / Multi-Modelo)
HistorialSaldoSchema.pre('save', function(next) {
    // Sincronización automática de campos entre la entidad genérica y conductorId/pasajeroId para prevenir regresiones
    if (this.entidadId && !this.conductorId && this.tipoEntidad === 'Conductor') {
        this.conductorId = this.entidadId;
    } else if (this.conductorId && !this.entidadId) {
        this.entidadId = this.conductorId;
        this.tipoEntidad = 'Conductor';
    }

    if (this.entidadId && !this.pasajeroId && this.tipoEntidad === 'Usuario') {
        this.pasajeroId = this.entidadId;
    } else if (this.pasajeroId && !this.entidadId) {
        this.entidadId = this.pasajeroId;
        this.tipoEntidad = 'Usuario';
    }

    // Sincronización bidireccional tipo <-> tipoOperacion
    if (!this.tipoOperacion && this.tipo) {
        const mapaOperacion = {
            descuento_comision: 'COMISION',
            pago_viaje: 'PAGO_VIAJE',
            recarga: 'RECARGA',
            recarga_manual: 'RECARGA',
            devolucion: 'DEVOLUCION',
            transferencia: 'TRANSFERENCIA'
        };
        this.tipoOperacion = mapaOperacion[this.tipo] || null;
    } else if (!this.tipo && this.tipoOperacion) {
        const mapaTipo = {
            RECARGA: 'recarga_manual',
            DEBITO: 'descuento_comision',
            COMISION: 'descuento_comision',
            PAGO_VIAJE: 'pago_viaje',
            DEVOLUCION: 'devolucion',
            TRANSFERENCIA: 'transferencia'
        };
        this.tipo = mapaTipo[this.tipoOperacion] || 'descuento_comision';
    }

    // Sanitización numérica estricta contra corruptores de datos o valores vacíos
    if (this.monto === undefined || this.monto === null || isNaN(this.monto)) this.monto = 0;
    if (this.saldoAnterior === undefined || this.saldoAnterior === null || isNaN(this.saldoAnterior)) this.saldoAnterior = 0;
    if (this.saldoNuevo === undefined || this.saldoNuevo === null || isNaN(this.saldoNuevo)) this.saldoNuevo = 0;
    
    next();
});

// 🛡️ ENLACE BLINDADO: Persistencia estricta en la colección física 'historialsaldos'
export default mongoose.models.HistorialSaldo || mongoose.model('HistorialSaldo', HistorialSaldoSchema, 'historialsaldos');