// Versión Arquitectura: V21.0 - Consolidación Multi-Colección (usuarios + pasajeros + conductores) y Sincronización Triple de Saldos
// Ubicación: C:\Users\Carlos Fuentes\ProyectosCIMCO\backend\src\modules\usuarios\usuario.service.js

import mongoose from 'mongoose';

/**
 * Roles operativos sujetos a la regla de negocio de saldo mínimo ($2.000 COP)
 */
const ROLES_OPERATIVOS = [
    'Mototaxi', 'Motoparrillero', 'Motocarga', 'Despachador', 'Conductor',
    'mototaxi', 'motoparrillero', 'motocarga', 'despachador', 'conductor'
];

const UMBRAL_MINIMO_OPERATIVO = 2000;

/**
 * Auxiliar interno para construir consultas seguras por ID (_id o uid).
 * Evita fallos CastError de Mongoose cuando se envían UIDs alfanuméricos de Firebase Auth.
 */
const buildTargetQuery = (targetId) => {
    if (!targetId) return { _id: null, uid: null };
    const idStr = String(targetId).trim();
    const isObjectId = mongoose.Types.ObjectId.isValid(idStr);
    const condiciones = [{ uid: idStr }];
    if (isObjectId) {
        condiciones.unshift({ _id: new mongoose.Types.ObjectId(idStr) });
    }
    return { $or: condiciones };
};

/**
 * Resolución canónica de saldo compatible con campos planos y anidados.
 */
const resolverSaldoUnificado = (doc) => {
    if (!doc || typeof doc !== 'object') return 0;
    const candidatos = [
        doc.saldoWallet,
        doc.saldo,
        doc.billetera?.saldo,
        doc.wallet?.saldo,
        doc.balance
    ];
    for (const val of candidatos) {
        if (val !== undefined && val !== null && !Number.isNaN(Number(val))) {
            return Number(val);
        }
    }
    return 0;
};

/**
 * Obtención dinámica segura de modelos de Mongoose ('Usuario', 'Pasajero', 'Conductor').
 */
const getDynamicModel = (modelNames, collectionName) => {
    for (const name of modelNames) {
        if (mongoose.models[name]) return mongoose.models[name];
    }
    const genericSchema = new mongoose.Schema({}, { strict: false, timestamps: true });
    return mongoose.model(modelNames[0], genericSchema, collectionName);
};

const getUsuarioModel = () => getDynamicModel(['Usuario', 'User'], 'usuarios');
const getPasajeroModel = () => getDynamicModel(['Pasajero', 'Passenger'], 'pasajeros');
const getConductorModel = () => getDynamicModel(['Conductor', 'Driver'], 'conductores');

export class UsuarioService {

    /**
     * Búsqueda polimórfica en las 3 colecciones del ecosistema (usuarios -> pasajeros -> conductores).
     */
    async _buscarActorPolimorfico(targetId) {
        if (!targetId) return null;
        const query = buildTargetQuery(targetId);

        const Usuario = getUsuarioModel();
        let doc = await Usuario.findOne(query);
        if (doc) return { doc, origenDB: 'usuarios', modelo: Usuario };

        const Pasajero = getPasajeroModel();
        doc = await Pasajero.findOne(query);
        if (doc) return { doc, origenDB: 'pasajeros', modelo: Pasajero };

        const Conductor = getConductorModel();
        doc = await Conductor.findOne(query);
        if (doc) return { doc, origenDB: 'conductores', modelo: Conductor };

        return null;
    }

    /**
     * Replicación consistente hacia Firebase Firestore (colección de origen y espejo en 'billeteras').
     */
    async _sincronizarFirestore(docActor, cambios = {}, coleccionOrigen = 'usuarios') {
        if (!docActor) return;
        const uidTarget = docActor.uid || docActor._id?.toString();
        if (!uidTarget) return;

        try {
            let db;
            try {
                const firebaseModule = await import('../../config/firebase.js');
                db = firebaseModule.db || firebaseModule.default;
            } catch (importErr) {
                // Fallback silencioso si no existe o no está inicializado en el entorno
            }

            if (!db) return;

            const payloadFirestore = {};
            const camposReplicables = [
                'rol', 'role', 'subrol', 'estado', 'estadoOperativo', 'isActive',
                'disponible', 'nombre', 'telefono', 'email', 'terminal_id',
                'codigoDespachador', 'saldoWallet', 'saldo'
            ];

            camposReplicables.forEach(campo => {
                const valor = cambios[campo] !== undefined ? cambios[campo] : docActor[campo];
                if (valor !== undefined) {
                    if (campo === 'role') payloadFirestore.rol = valor;
                    else payloadFirestore[campo] = valor;
                }
            });

            if (Object.keys(payloadFirestore).length > 0) {
                payloadFirestore.updatedAt = new Date().toISOString();
                await db.collection(coleccionOrigen).doc(uidTarget).set(payloadFirestore, { merge: true });

                // Si hubo mutación financiera, mantener también el espejo en 'billeteras'
                if (payloadFirestore.saldoWallet !== undefined || payloadFirestore.saldo !== undefined) {
                    const saldoSync = payloadFirestore.saldoWallet ?? payloadFirestore.saldo ?? 0;
                    await db.collection('billeteras').doc(uidTarget).set({
                        usuarioId: uidTarget,
                        nombre: docActor.nombre || 'Usuario CIMCO',
                        rol: docActor.rol || docActor.role || 'USUARIO',
                        origenDB: coleccionOrigen,
                        saldo: saldoSync,
                        saldoWallet: saldoSync,
                        updatedAt: payloadFirestore.updatedAt
                    }, { merge: true });
                }
            }
        } catch (error) {
            console.error(`⚠️ [CIMCO-FIRESTORE-SYNC] Error sincronizando ${coleccionOrigen}/${uidTarget} en Firestore:`, error);
        }
    }

    /**
     * Evalúa y actualiza la disponibilidad del usuario/conductor según su saldo resultante.
     * Regla: Saldo < 2.000 COP => estadoOperativo = 'NO_DISPONIBLE', isActive = false
     *        Saldo >= 2.000 COP => estadoOperativo = 'DISPONIBLE', isActive = true
     */
    async _sincronizarEstadoPorSaldo(docActor, origenDB = 'usuarios') {
        if (!docActor) return docActor;

        const rolNormalizado = docActor.rol || docActor.role || (origenDB === 'conductores' ? 'CONDUCTOR' : '');
        const esRolOperativo = origenDB === 'conductores' || ROLES_OPERATIVOS.some(r => r.toLowerCase() === rolNormalizado.toLowerCase());

        const saldoActual = resolverSaldoUnificado(docActor);

        if (!esRolOperativo) {
            if (typeof docActor.save === 'function') {
                await docActor.save();
            }
            await this._sincronizarFirestore(docActor, {
                saldoWallet: saldoActual,
                saldo: saldoActual
            }, origenDB);
            return docActor;
        }

        const estaHabilitado = saldoActual >= UMBRAL_MINIMO_OPERATIVO;
        const nuevoEstadoOperativo = estaHabilitado ? 'DISPONIBLE' : 'NO_DISPONIBLE';

        docActor.estadoOperativo = nuevoEstadoOperativo;
        docActor.isActive = estaHabilitado;
        docActor.disponible = estaHabilitado;

        if (docActor.estado !== 'INACTIVO' && docActor.estado !== 'SUSPENDIDO') {
            docActor.estado = estaHabilitado ? 'ACTIVO' : 'BLOQUEADO';
        }

        let actorGuardado;
        if (typeof docActor.save === 'function') {
            actorGuardado = await docActor.save();
        } else {
            const Modelo = origenDB === 'conductores'
                ? getConductorModel()
                : (origenDB === 'pasajeros' ? getPasajeroModel() : getUsuarioModel());

            actorGuardado = await Modelo.findByIdAndUpdate(
                docActor._id,
                {
                    $set: {
                        saldoWallet: saldoActual,
                        saldo: saldoActual,
                        'billetera.saldo': saldoActual,
                        estadoOperativo: nuevoEstadoOperativo,
                        isActive: estaHabilitado,
                        disponible: estaHabilitado,
                        ...(docActor.estado !== 'INACTIVO' && docActor.estado !== 'SUSPENDIDO' && {
                            estado: estaHabilitado ? 'ACTIVO' : 'BLOQUEADO'
                        })
                    }
                },
                { new: true }
            );
        }

        if (actorGuardado) {
            await this._sincronizarFirestore(actorGuardado, {
                saldoWallet: saldoActual,
                saldo: saldoActual,
                estadoOperativo: nuevoEstadoOperativo,
                isActive: estaHabilitado,
                disponible: estaHabilitado,
                estado: actorGuardado.estado
            }, origenDB);
        }

        return actorGuardado || docActor;
    }

    /**
     * 🌐 Directorio Global Consolidado Multi-Colección (usuarios + pasajeros + conductores)
     */
    async obtenerDirectorioGlobal() {
        const Usuario = getUsuarioModel();
        const Pasajero = getPasajeroModel();
        const Conductor = getConductorModel();

        const [usuariosMongo, pasajerosMongo, conductoresMongo] = await Promise.all([
            Usuario.find().lean(),
            Pasajero.find().lean(),
            Conductor.find().lean()
        ]);

        const mapaUnico = new Map();

        const registrarActor = (doc, origenDB, rolFallback) => {
            if (!doc) return;
            const idStr = doc._id?.toString() || doc.uid || '';
            const key = idStr || doc.email || doc.telefono;
            if (!key || mapaUnico.has(key)) return;

            const saldoNormalizado = resolverSaldoUnificado(doc);
            const rolDetectado = (doc.rol || doc.role || rolFallback || 'PASAJERO').toUpperCase();

            mapaUnico.set(key, {
                ...doc,
                _id: doc._id,
                rol: rolDetectado,
                subrol: doc.subrol || doc.tipoVehiculo || doc.categoria || (rolDetectado === 'CONDUCTOR' ? 'MOTOTAXI' : rolDetectado),
                saldoWallet: saldoNormalizado,
                saldo: saldoNormalizado,
                origenDB
            });
        };

        for (const u of usuariosMongo) registrarActor(u, 'usuarios', 'PASAJERO');
        for (const p of pasajerosMongo) registrarActor(p, 'pasajeros', 'PASAJERO');
        for (const c of conductoresMongo) registrarActor(c, 'conductores', 'CONDUCTOR');

        return Array.from(mapaUnico.values());
    }

    /**
     * 💰 Calcula el Capital Circulante Global exacto de toda la plataforma en MongoDB Atlas.
     */
    async calcularCapitalCirculante() {
        const directorio = await this.obtenerDirectorioGlobal();
        const capitalCirculante = directorio.reduce((acc, actor) => acc + resolverSaldoUnificado(actor), 0);
        return {
            capitalCirculante,
            totalActores: directorio.length
        };
    }

    async obtenerUsuarios(rol) {
        const Usuario = getUsuarioModel();
        const filtro = rol ? { rol } : {};
        return await Usuario.find(filtro).lean();
    }

    async validarRegistroUnico({ email, correo, telefono, uid }) {
        const Usuario = getUsuarioModel();
        const mailTarget = email || correo;
        const condiciones = [];

        if (mailTarget) condiciones.push({ email: mailTarget }, { correo: mailTarget });
        if (telefono) condiciones.push({ telefono });
        if (uid) condiciones.push({ uid });

        if (condiciones.length === 0) return true;

        const existente = await Usuario.findOne({ $or: condiciones }).lean();
        if (existente) {
            const error = new Error("⚠️ El correo, teléfono o UID ingresado ya pertenece a otro usuario.");
            error.code = 'DUPLICATE_USER';
            throw error;
        }
        return true;
    }

    async registrarUsuario(datos) {
        const Usuario = getUsuarioModel();
        const mailTarget = datos.email || datos.correo;
        if (!mailTarget) {
            const error = new Error("⚠️ El correo electrónico es requerido.");
            error.code = 'MISSING_REQUIRED_FIELDS';
            throw error;
        }

        await this.validarRegistroUnico(datos);

        const saldoInicial = Number(datos.saldoWallet ?? datos.saldo ?? 0) || 0;
        const rolNormalizado = datos.rol || datos.role || '';
        const esRolOperativo = ROLES_OPERATIVOS.some(r => r.toLowerCase() === rolNormalizado.toLowerCase());
        const estaHabilitado = !esRolOperativo || saldoInicial >= UMBRAL_MINIMO_OPERATIVO;

        const nuevoUsuario = new Usuario({
            ...datos,
            email: mailTarget,
            saldoWallet: saldoInicial,
            saldo: saldoInicial,
            billetera: { ...(datos.billetera || {}), saldo: saldoInicial },
            estadoOperativo: datos.estadoOperativo || (estaHabilitado ? 'DISPONIBLE' : 'NO_DISPONIBLE'),
            isActive: datos.isActive ?? estaHabilitado
        });

        const usuarioCreado = await nuevoUsuario.save();
        await this._sincronizarFirestore(usuarioCreado, { ...datos, saldoWallet: saldoInicial, saldo: saldoInicial }, 'usuarios');
        return usuarioCreado;
    }

    async obtenerUsuarioPorId(targetId) {
        const encontrado = await this._buscarActorPolimorfico(targetId);
        if (!encontrado) return null;
        const obj = typeof encontrado.doc.toObject === 'function' ? encontrado.doc.toObject() : encontrado.doc;
        const saldoSync = resolverSaldoUnificado(obj);
        return {
            ...obj,
            saldoWallet: saldoSync,
            saldo: saldoSync,
            origenDB: encontrado.origenDB
        };
    }

    async actualizarUsuario(targetId, datos) {
        const encontrado = await this._buscarActorPolimorfico(targetId);
        if (!encontrado) return null;

        const { doc, origenDB, modelo } = encontrado;

        if (datos.saldoWallet !== undefined || datos.saldo !== undefined) {
            const saldoEvaluado = Number(datos.saldoWallet ?? datos.saldo) || 0;
            datos.saldoWallet = saldoEvaluado;
            datos.saldo = saldoEvaluado;
            datos['billetera.saldo'] = saldoEvaluado;

            const rolNormalizado = datos.rol || datos.role || doc.rol || doc.role || '';
            const esRolOperativo = origenDB === 'conductores' || ROLES_OPERATIVOS.some(r => r.toLowerCase() === rolNormalizado.toLowerCase());

            if (esRolOperativo) {
                const estaHabilitado = saldoEvaluado >= UMBRAL_MINIMO_OPERATIVO;
                datos.estadoOperativo = estaHabilitado ? 'DISPONIBLE' : 'NO_DISPONIBLE';
                datos.isActive = estaHabilitado;
            }
        }

        const actorActualizado = await modelo.findByIdAndUpdate(
            doc._id,
            { $set: datos },
            { new: true, runValidators: false }
        );

        if (actorActualizado) {
            await this._sincronizarFirestore(actorActualizado, datos, origenDB);
        }

        return actorActualizado;
    }

    async eliminarUsuario(targetId) {
        const encontrado = await this._buscarActorPolimorfico(targetId);
        if (!encontrado) return null;
        return await encontrado.modelo.findByIdAndDelete(encontrado.doc._id);
    }

    async obtenerDespachadores() {
        const Usuario = getUsuarioModel();
        return await Usuario.find({ rol: 'DESPACHADOR' }).lean();
    }

    async asignarTerminalDespachador({ targetId, terminal_id, codigoDespachador }) {
        const Usuario = getUsuarioModel();
        const cambios = {
            terminal_id,
            ...(codigoDespachador && { codigoDespachador })
        };

        const usuario = await Usuario.findOneAndUpdate(
            buildTargetQuery(targetId),
            { $set: cambios },
            { new: true }
        );

        if (usuario) {
            await this._sincronizarFirestore(usuario, cambios, 'usuarios');
        }

        return usuario;
    }

    async obtenerSaldoDespachador(targetId) {
        return await this.obtenerUsuarioPorId(targetId);
    }

    async recargarSaldoDespachador({ targetId, montoNum }) {
        const resultado = await this.ajustarSaldoBilletera({
            targetId,
            montoNumerico: Math.abs(montoNum)
        });
        if (!resultado) return null;
        return {
            saldoNuevo: resultado.nuevoSaldo,
            usuario: resultado.usuario
        };
    }

    async ajustarSaldoBilletera({ targetId, montoNumerico }) {
        const encontrado = await this._buscarActorPolimorfico(targetId);
        if (!encontrado) return null;

        const { doc, origenDB, modelo } = encontrado;
        const saldoAnterior = resolverSaldoUnificado(doc);
        const saldoCalculado = saldoAnterior + montoNumerico;

        const actorActualizado = await modelo.findByIdAndUpdate(
            doc._id,
            {
                $set: {
                    saldoWallet: saldoCalculado,
                    saldo: saldoCalculado,
                    'billetera.saldo': saldoCalculado
                }
            },
            { new: true }
        );

        const actorSincronizado = await this._sincronizarEstadoPorSaldo(actorActualizado || doc, origenDB);
        const nuevoSaldo = resolverSaldoUnificado(actorSincronizado);

        return {
            saldoActual: saldoAnterior,
            nuevoSaldo,
            origenDB,
            usuario: actorSincronizado
        };
    }

    async recargarSaldo({ targetId, montoNumerico, tipoOperacion }) {
        const encontrado = await this._buscarActorPolimorfico(targetId);
        if (!encontrado) {
            const err = new Error("Usuario no encontrado en ninguna colección del sistema.");
            err.code = 'USER_NOT_FOUND';
            throw err;
        }

        const { doc, origenDB, modelo } = encontrado;
        const saldoActual = resolverSaldoUnificado(doc);
        const delta = tipoOperacion === 'DEBITO' ? -Math.abs(montoNumerico) : Math.abs(montoNumerico);

        if (tipoOperacion === 'DEBITO' && saldoActual < Math.abs(montoNumerico)) {
            const err = new Error("Saldo insuficiente para realizar el débito.");
            err.code = 'INSUFFICIENT_BALANCE';
            throw err;
        }

        const saldoCalculado = saldoActual + delta;

        const actorActualizado = await modelo.findByIdAndUpdate(
            doc._id,
            {
                $set: {
                    saldoWallet: saldoCalculado,
                    saldo: saldoCalculado,
                    'billetera.saldo': saldoCalculado
                }
            },
            { new: true }
        );

        const actorSincronizado = await this._sincronizarEstadoPorSaldo(actorActualizado || doc, origenDB);

        return {
            saldoNuevo: resolverSaldoUnificado(actorSincronizado),
            origenDB,
            usuario: actorSincronizado
        };
    }
}

const usuarioServiceInstance = new UsuarioService();
export default usuarioServiceInstance;