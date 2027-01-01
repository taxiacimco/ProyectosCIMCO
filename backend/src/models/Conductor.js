// Versión Arquitectura: V21.38 - Remoción de $unset forzado de saldoWallet en hook pre-update
/**
 * Ubicación: C:\Users\Carlos Fuentes\ProyectosCIMCO\backend\src\models\Conductor.js
 * Misión: Mapeo y normalización de la colección física 'conductores' en MongoDB Atlas.
 * Integridad: Fusión Atómica. Preserva todo el ecosistema previo (Hooks GeoJSON, compatibilidad ES6 Modules,
 * unificación de billetera en 'saldo', índice 2dsphere, estadoAdministrativo, URLs documentales, cifrado Bcrypt anti-doble hashing,
 * método de negocio puedeOperar).
 * Ajuste V21.38: Se elimina `update.$unset.saldoWallet = ""` forzado en el hook pre(['updateOne', 'findOneAndUpdate', 'updateMany'])
 * para evitar conflictos y sobrescrituras innecesarias con las sincronizaciones realizadas vía driver nativo en wallet.controller.js.
 * Ajuste V21.37: Adición de propiedades virtuales 'billetera', 'saldoWallet' y 'saldoCredito' para garantizar mapeo continuo
 * de saldos en consultas de administración (/api/admin/usuarios) previniendo valores undefined en serialización.
 */

import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const coordenadasSchema = new mongoose.Schema({
    latitud: { type: Number },
    longitud: { type: Number },
    ultimaActualizacion: { type: Date, default: Date.now }
}, { _id: false });

const ConductorSchema = new mongoose.Schema({
    nombre: { 
        type: String, 
        required: [true, '⚠️ El nombre es obligatorio.'], 
        trim: true 
    },
    email: { 
        type: String, 
        unique: true, 
        required: [true, '⚠️ El correo es obligatorio.'], 
        lowercase: true, 
        trim: true 
    },
    conductorId: { 
        type: String, 
        unique: true, 
        sparse: true 
    },
    telefono: { 
        type: String, 
        required: true,
        unique: true, 
        sparse: true 
    },
    telefonoMovil: {
        type: String,
        sparse: true
    },
    password: { 
        type: String, 
        required: true,
        select: false
    },
    role: { 
        type: String, 
        default: 'conductor', 
        lowercase: true, 
        trim: true 
    },
    rol: { 
        type: String, 
        default: 'conductor', 
        lowercase: true, 
        trim: true 
    },
    subrol: { 
        type: String, 
        enum: ['motocarga', 'mototaxi', 'motoparrillero', 'conductor_intermunicipal'],
        required: true 
    },
    access_level: { 
        type: Number, 
        default: 10 
    },
    // 🏷️ ATRIBUTOS VEHICULARES Y OPERATIVOS
    placa: {
        type: String,
        required: true,
        trim: true,
        uppercase: true
    },
    numeroInterno: {
        type: String,
        required: true,
        trim: true
    },
    cooperativa: {
        type: String,
        trim: true,
        default: 'Particular'
    },
    empresa: {
        type: String,
        trim: true,
        default: 'Particular'
    },
    // 📷 DOCUMENTACIÓN Y ADJUNTOS MULTIMEDIA (Estándar Único: foto_perfil)
    foto_perfil: {
        type: String,
        default: null
    },
    fotoPerfil: {
        type: String,
        default: null
    },
    documento_cedula: {
        type: String,
        default: null
    },
    documento_licencia: {
        type: String,
        default: null
    },
    doc_tarjeta: {
        type: String,
        default: null
    },
    // 🔴 SEGURIDAD Y APROBACIÓN ADMINISTRATIVA: Estado de auditoría manual
    estadoAdministrativo: {
        type: String,
        enum: ['PENDIENTE', 'APROBADO', 'SUSPENDIDO', 'RECHAZADO'],
        default: 'PENDIENTE',
        uppercase: true
    },
    // Campo tradicional extendido para soportar los estados del controlador
    estado: { 
        type: String, 
        enum: ['active', 'busy', 'offline', 'disponible', 'ocupado', 'en_ruta', 'asignado', 'PENDIENTE', 'APROBADO', 'SUSPENDIDO', 'RECHAZADO'],
        default: 'PENDIENTE' 
    },
    // 🛡️ GUARDA SEMÁNTICA OPERATIVA: Control atómico e inequívoco para bloqueos transaccionales rápidos
    estadoOperativo: {
        type: String,
        enum: ['DISPONIBLE', 'OCUPADO', 'NO_DISPONIBLE'],
        default: 'NO_DISPONIBLE',
        uppercase: true
    },
    isActive: { 
        type: Boolean, 
        default: false 
    },
    uid: { 
        type: String,
        unique: true,
        sparse: true
    },
    flota_id: { 
        type: String, 
        default: 'GENERAL' 
    },
    viajeActualId: {
        type: String,
        default: null
    },
    // Unificado a un solo campo GeoJSON nativo para evitar sobrecostos de indexación doble
    ubicacion: {
        type: { type: String, enum: ['Point'], default: 'Point' },
        coordinates: { type: [Number], default: [-73.3332, 9.5661] } // [longitud, latitud]
    },
    coordenadas: { 
        type: coordenadasSchema, 
        default: () => ({}) 
    },
    // 🛡️ ESTÁNDAR ÚNICO DE BILLETERA
    saldo: { 
        type: Number, 
        default: 0, 
        min: [0, 'El saldo no puede ser inferior a $0 COP.'] 
    }
}, { 
    timestamps: true,
    strict: true,
    toJSON: { virtuals: true, getters: true },
    toObject: { virtuals: true, getters: true }
});

// Alias virtual para garantizar compatibilidad con fotoPerfil manteniendo foto_perfil como estándar único de Mongoose
ConductorSchema.virtual('avatarUrl')
    .get(function () {
        return this.foto_perfil || this.fotoPerfil || null;
    });

// 💳 PROPIEDADES VIRTUALES DE BILLETERA Y SALDOS (HOMOLOGACIÓN UNIFICADA DE INTERFAZ MULTIRROL)
ConductorSchema.virtual('billetera').get(function () {
    return { saldo: this.saldo || 0 };
});

ConductorSchema.virtual('saldoWallet').get(function () {
    return this.saldo || 0;
});

ConductorSchema.virtual('saldoCredito').get(function () {
    return this.saldo || 0;
});

// Índices optimizados para el motor de geolocalización y bloqueos transaccionales
ConductorSchema.index({ ubicacion: "2dsphere" });
ConductorSchema.index({ estadoOperativo: 1 });
ConductorSchema.index({ estadoAdministrativo: 1 });

// 🛠️ HOOK PRE-SAVE: Sincronización Automática de Estados, Geometría, Cifrado de Password, Naming foto_perfil y Sanitización Financiera
ConductorSchema.pre('save', async function(next) {
    try {
        const cond = this;

        // Sincronización de espejo para teléfono y teléfonoMóvil
        if (cond.telefono && !cond.telefonoMovil) {
            cond.telefonoMovil = cond.telefono;
        } else if (cond.telefonoMovil && !cond.telefono) {
            cond.telefono = cond.telefonoMovil;
        }

        // 📷 Estandarización de naming: Sincronización de foto_perfil y fotoPerfil
        if (cond.isModified('fotoPerfil') && cond.fotoPerfil && !cond.isModified('foto_perfil')) {
            cond.foto_perfil = cond.fotoPerfil;
        } else if (cond.isModified('foto_perfil') && cond.foto_perfil && !cond.isModified('fotoPerfil')) {
            cond.fotoPerfil = cond.foto_perfil;
        } else if (!cond.foto_perfil && cond.fotoPerfil) {
            cond.foto_perfil = cond.fotoPerfil;
        } else if (!cond.fotoPerfil && cond.foto_perfil) {
            cond.fotoPerfil = cond.foto_perfil;
        }

        // Normalización de Estado Administrativo vs Estado Operativo
        if (cond.isModified('estado') || cond.isModified('estadoAdministrativo') || cond.isModified('viajeActualId')) {
            const est = cond.estado ? String(cond.estado).toUpperCase() : 'PENDIENTE';
            
            if (['PENDIENTE', 'SUSPENDIDO', 'RECHAZADO'].includes(est) || cond.estadoAdministrativo === 'PENDIENTE') {
                cond.isActive = false;
                cond.estadoOperativo = 'NO_DISPONIBLE';
            } else if (cond.viajeActualId || ['BUSY', 'OCUPADO', 'EN_RUTA', 'ASIGNADO'].includes(est)) {
                cond.estadoOperativo = 'OCUPADO';
            } else if (['ACTIVE', 'DISPONIBLE', 'APROBADO'].includes(est)) {
                cond.estadoOperativo = 'DISPONIBLE';
            } else {
                cond.estadoOperativo = 'NO_DISPONIBLE';
            }
        }

        // Sincronización de espejo para la estructura incrustada coordenadasSchema
        if (cond.ubicacion && Array.isArray(cond.ubicacion.coordinates) && cond.ubicacion.coordinates.length === 2) {
            cond.coordenadas.longitud = cond.ubicacion.coordinates[0];
            cond.coordenadas.latitud = cond.ubicacion.coordinates[1];
            cond.coordenadas.ultimaActualizacion = new Date();
        } else if (cond.coordenadas && cond.coordenadas.longitud && cond.coordenadas.latitud) {
            cond.ubicacion = {
                type: 'Point',
                coordinates: [cond.coordenadas.longitud, cond.coordenadas.latitud]
            };
        } else {
            cond.ubicacion = { type: 'Point', coordinates: [-73.3332, 9.5661] };
            cond.coordenadas = { longitud: -73.3332, latitud: 9.5661, ultimaActualizacion: new Date() };
        }

        // 🛡️ UNIFICACIÓN Y SANITIZACIÓN FINANCIERA ATÓMICA
        let saldoConsolidado = cond.saldo;
        
        if (cond._doc.saldoWallet !== undefined && cond._doc.saldoWallet !== null) {
            const valorWallet = Number(cond._doc.saldoWallet);
            if (!isNaN(valorWallet) && (saldoConsolidado === undefined || saldoConsolidado === 0)) {
                saldoConsolidado = valorWallet;
            }
            delete cond._doc.saldoWallet;
        }

        saldoConsolidado = Number(saldoConsolidado);
        cond.saldo = isNaN(saldoConsolidado) || saldoConsolidado < 0 ? 0 : saldoConsolidado;

        // Sincronización bidireccional homóloga de roles operativos
        if (cond.isModified('rol') && cond.rol) {
            cond.role = cond.rol;
        } else if (cond.isModified('role') && cond.role) {
            cond.rol = cond.role;
        }

        // 🔒 BLINDAJE Y CIFRADO DE CONTRASEÑA ANTI-DOBLE HASHING
        if (cond.isModified('password') && cond.password) {
            const isAlreadyHashed = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(cond.password);
            if (!isAlreadyHashed) {
                const salt = await bcrypt.genSalt(10);
                cond.password = await bcrypt.hash(cond.password, salt);
            }
        }

        next();
    } catch (error) {
        next(error);
    }
});

// 🛠️ HOOK PRE-UPDATE: Sanitización en operaciones de actualización directa
ConductorSchema.pre(['updateOne', 'findOneAndUpdate', 'updateMany'], function(next) {
    const update = this.getUpdate();
    if (!update) return next();

    if (update.$set) {
        if (update.$set.fotoPerfil && !update.$set.foto_perfil) {
            update.$set.foto_perfil = update.$set.fotoPerfil;
        } else if (update.$set.foto_perfil && !update.$set.fotoPerfil) {
            update.$set.fotoPerfil = update.$set.foto_perfil;
        }
    }

    if (update.$set && update.$set.saldoWallet !== undefined) {
        if (update.$set.saldo === undefined && update.$set.saldoWallet !== null) {
            const valorWallet = Number(update.$set.saldoWallet);
            if (!isNaN(valorWallet)) {
                update.$set.saldo = valorWallet;
            }
        }
        delete update.$set.saldoWallet;
    }

    next();
});

// 💳 MÉTODO HELPER DE NEGOCIO: Evaluación de umbral operativo por saldo de billetera ($2.000 COP)
ConductorSchema.methods.puedeOperar = function () {
    if (this.subrol === 'conductor_intermunicipal') return true;
    return (Number(this.saldo) || 0) >= 2000;
};

// 🛡️ ENLACE BLINDADO DEFINITIVO: Persistencia estricta en la colección 'conductores'
const Conductor = mongoose.models.Conductor || mongoose.model('Conductor', ConductorSchema, 'conductores');

export default Conductor;