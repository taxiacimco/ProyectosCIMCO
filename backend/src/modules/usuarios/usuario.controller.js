// Versión Arquitectura: V21.0 - Exposición de Capital Circulante y Emisión Socket.io en Tiempo Real ante Ajustes de Saldo
/**
 * Ubicación: C:\Users\Carlos Fuentes\ProyectosCIMCO\backend\src\modules\usuarios\usuario.controller.js
 * Misión: Controlador unificado de usuarios (Admin, Despachador, Pasajero, Staff) desacoplado mediante servicios y repositorios (SRP).
 * Preserva la deduplicación del directorio global, inyección sincrónica de UID, trazabilidad de transacciones,
 * operaciones de billetera polimórfica, evaluación automática de estado operativo según saldo, emisión Socket.io en vivo
 * y validación rigurosa de jerarquía administrativa para mitigar auto-elevación de permisos.
 */

import usuarioService from './usuario.service.js';
import Usuario from '../../models/Usuario.js';

// Roles operativos sujetos al umbral mínimo de saldo ($2.000 COP)
const ROLES_OPERATIVOS = ['Mototaxi', 'Motoparrillero', 'Motocarga', 'Despachador', 'Conductor', 'mototaxi', 'motoparrillero', 'motocarga', 'despachador', 'conductor'];

/**
 * Auxiliar interno para resolver saldo canónico desde campos planos o anidados.
 */
const resolverSaldoCanónico = (doc) => {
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
 * Auxiliar interno para consolidar unívocamente el identificador de usuario objetivo
 * priorizando parámetros de ruta, payload HTTP (req.body) y contexto de usuario autenticado.
 */
const extraerTargetId = (req, campoEspecificoBody = null) => {
    if (!req) return null;
    const body = req.body || {};
    const params = req.params || {};
    const user = req.user || {};

    return (
        params.id ||
        params.uid ||
        (campoEspecificoBody ? body[campoEspecificoBody] : null) ||
        body.usuarioId ||
        body.idTarget ||
        body.despachadorId ||
        body.id ||
        body.uid ||
        user.id ||
        user._id ||
        user.uid ||
        null
    );
};

/**
 * Auxiliar interno para emitir eventos Socket.io en tiempo real tras mutaciones de saldo
 * para mantener sincronizados Consola, Directorio, Billeteras y Operadores.
 */
const emitirActualizacionSaldoSocket = async (req, { targetId, usuario, saldoAnterior, nuevoSaldo, origenDB }) => {
    try {
        const io = req?.app?.get('io');
        if (!io) return;

        const { capitalCirculante } = await usuarioService.calcularCapitalCirculante();
        const idFinal = usuario?._id?.toString() || usuario?.uid || String(targetId);

        const payload = {
            usuarioId: idFinal,
            _id: idFinal,
            uid: usuario?.uid || idFinal,
            nombre: usuario?.nombre || 'Usuario CIMCO',
            rol: usuario?.rol || usuario?.role || 'USUARIO',
            origenDB: origenDB || usuario?.origenDB || 'usuarios',
            saldoAnterior: Number(saldoAnterior ?? 0),
            nuevoSaldo: Number(nuevoSaldo ?? 0),
            saldoWallet: Number(nuevoSaldo ?? 0),
            saldo: Number(nuevoSaldo ?? 0),
            estadoOperativo: usuario?.estadoOperativo,
            capitalCirculante,
            timestamp: new Date().toISOString()
        };

        io.emit('admin_saldo_usuario_actualizado', payload);
        io.emit('saldo_actualizado', payload);
        io.emit('admin_capital_actualizado', {
            capitalCirculante,
            timestamp: payload.timestamp
        });
    } catch (socketErr) {
        console.warn('⚠️ [CIMCO-SOCKET-EMIT] No se pudo emitir evento de actualización de saldo:', socketErr.message);
    }
};

/**
 * Auxiliar interno para evaluar y sincronizar el estado operativo según el saldo resultante
 */
const evaluarEstadoOperativoPorSaldo = async (usuario, nuevoSaldo) => {
    if (!usuario) return usuario;

    const rolNormalizado = usuario.rol || usuario.role || '';
    const esRolOperativo = ROLES_OPERATIVOS.some(r => r.toLowerCase() === rolNormalizado.toLowerCase());

    if (!esRolOperativo) {
        return usuario;
    }

    const UMBRAL_MINIMO_OPERATIVO = 2000;
    const nuevoEstado = nuevoSaldo < UMBRAL_MINIMO_OPERATIVO ? 'NO_DISPONIBLE' : 'DISPONIBLE';
    const nuevoEstadoGeneral = nuevoSaldo < UMBRAL_MINIMO_OPERATIVO ? 'BLOQUEADO' : 'ACTIVO';

    // Se actualiza el estado operativo si difiere del actual
    if (usuario.estadoOperativo !== nuevoEstado || (usuario.estado !== 'INACTIVO' && usuario.estado !== nuevoEstadoGeneral)) {
        try {
            const actualizacion = {
                estadoOperativo: nuevoEstado,
                disponible: nuevoSaldo >= UMBRAL_MINIMO_OPERATIVO
            };

            // Solo actualizar estado general si no ha sido suspendido manualmente
            if (usuario.estado !== 'INACTIVO') {
                actualizacion.estado = nuevoEstadoGeneral;
            }

            const targetId = usuario._id || usuario.id || usuario.uid;
            const usuarioActualizado = await usuarioService.actualizarUsuario(targetId, actualizacion);
            return usuarioActualizado || usuario;
        } catch (err) {
            console.error(`⚠️ [CIMCO-ESTADO-OPERATIVO] Error al sincronizar estado por saldo para ${usuario._id}:`, err);
            return usuario;
        }
    }

    return usuario;
};

// ==================================================================
// 1. GESTIÓN GENERAL Y DIRECTORIO GLOBAL DE USUARIOS
// ==================================================================

/**
 * 📊 Obtener directorio de usuarios con proyección directa de saldos sincronizados (Admin / CEO)
 * Contempla saldoWallet, saldo y billetera.saldo directamente del esquema.
 */
export const obtenerDirectorioUsuarios = async (req, res, next) => {
    try {
        const usuarios = await Usuario.find(
            {},
            'nombre telefono email rol estadoOperativo saldoWallet saldo billetera'
        ).lean();

        const usuariosFormateados = (usuarios || []).map(u => {
            const saldoNormalizado = resolverSaldoCanónico(u);
            return {
                _id: u._id,
                nombre: u.nombre,
                telefono: u.telefono,
                email: u.email,
                rol: u.rol,
                estadoOperativo: u.estadoOperativo,
                saldoWallet: saldoNormalizado,
                saldo: saldoNormalizado
            };
        });

        const capitalCirculante = usuariosFormateados.reduce((acc, u) => acc + u.saldoWallet, 0);

        return res.status(200).json({
            success: true,
            status: 'OK',
            total: usuariosFormateados.length,
            capitalCirculante,
            data: usuariosFormateados,
            usuarios: usuariosFormateados
        });
    } catch (error) {
        console.error("❌ Error en obtenerDirectorioUsuarios:", error);
        if (next) return next(error);
        return res.status(500).json({ status: 'ERROR', message: error.message });
    }
};

/**
 * 🌐 Directorio Global Centralizado y Anti-Duplicados
 * Retorna todos los actores del sistema unificados (usuarios + pasajeros + conductores) y el capitalCirculante exacto.
 */
export const obtenerDirectorioGlobal = async (req, res, next) => {
    try {
        const listaLimpia = await usuarioService.obtenerDirectorioGlobal();
        const capitalCirculante = listaLimpia.reduce((acc, u) => acc + resolverSaldoCanónico(u), 0);

        return res.status(200).json({
            success: true,
            total: listaLimpia.length,
            capitalCirculante,
            usuarios: listaLimpia,
            data: listaLimpia
        });
    } catch (error) {
        console.error("❌ Error en obtenerDirectorioGlobal:", error);
        next(error);
    }
};

/**
 * 📋 Obtener listado de usuarios filtrado opcionalmente por rol
 */
export const obtenerUsuarios = async (req, res, next) => {
    try {
        const { rol } = req.query;
        const listaFiltrada = await usuarioService.obtenerUsuarios(rol);

        return res.status(200).json({
            success: true,
            contador: listaFiltrada.length,
            data: listaFiltrada
        });
    } catch (error) {
        next(error);
    }
};

/**
 * 🛡️ Middleware/Función de Validación Anti-Duplicados previo al registro
 */
export const validarRegistroUnico = async (req, res, next) => {
    try {
        await usuarioService.validarRegistroUnico(req.body || {});
        next();
    } catch (error) {
        if (error.code === 'DUPLICATE_USER' || error.code === 'DUPLICATE_KEY_E11000' || error.code === 11000 || (error.name === 'MongoServerError' && error.code === 11000)) {
            return res.status(400).json({
                success: false,
                code: error.code || 'DUPLICATE_USER',
                message: "⚠️ El correo, teléfono o UID ingresado ya pertenece a otro usuario."
            });
        }
        next(error);
    }
};

/**
 * 📝 Registrar / Crear Usuario (Admin, Secretaría, Despachador, Staff)
 * Inyección sincrónica de UID mediante Firebase Auth y blindaje contra colisiones de índice sparse E11000 por 'uid: null'
 */
export const registrarUsuario = async (req, res, next) => {
    try {
        const nuevoUsuario = await usuarioService.registrarUsuario(req.body || {});

        return res.status(201).json({
            success: true,
            message: 'Usuario registrado exitosamente.',
            data: nuevoUsuario,
            usuario: nuevoUsuario
        });
    } catch (error) {
        console.error("❌ [CIMCO-USUARIO-REG-ERROR] Error en registro de usuario:", error);

        if (error.code === 'MISSING_REQUIRED_FIELDS' || error.code === 'DUPLICATE_USER' || error.code === 'FIREBASE_AUTH_ERROR') {
            return res.status(400).json({
                success: false,
                code: error.code,
                message: error.message
            });
        }

        if (error.code === 11000 || (error.name === 'MongoServerError' && error.code === 11000)) {
            const campoDuplicado = error.keyValue ? Object.keys(error.keyValue).join(', ') : 'correo, teléfono o UID';
            return res.status(400).json({
                success: false,
                code: 'DUPLICATE_KEY_E11000',
                message: `⚠️ El ${campoDuplicado} ingresado ya se encuentra registrado por otro usuario.`
            });
        }

        next(error);
    }
};

/**
 * Alias explícito de creación para compatibilidad con rutas legacy / API
 */
export const crearUsuario = registrarUsuario;

/**
 * 👤 Obtener usuario por ID, UID o desde la sesión activa (req.user)
 */
export const obtenerUsuarioPorId = async (req, res, next) => {
    try {
        const targetId = extraerTargetId(req);
        if (!targetId) {
            return res.status(400).json({ success: false, message: "⚠️ Identificador de usuario ausente." });
        }

        const usuario = await usuarioService.obtenerUsuarioPorId(targetId);

        if (!usuario) {
            return res.status(404).json({ success: false, message: 'Usuario no encontrado' });
        }

        return res.status(200).json({ success: true, data: usuario, usuario });
    } catch (error) {
        next(error);
    }
};

/**
 * 🔄 Actualizar datos de usuario con sincronización a Firestore, saneamiento de UID y
 * validaciones estrictas de jerarquía administrativa para prevenir auto-elevación de permisos o mutación de estado no autorizada.
 */
export const actualizarUsuario = async (req, res, next) => {
    try {
        const targetId = extraerTargetId(req);
        if (!targetId) {
            return res.status(400).json({ success: false, message: "⚠️ Identificador de usuario ausente para actualización." });
        }

        const body = req.body || {};
        const currentUser = req.user || {};
        const requesterId = currentUser.id || currentUser._id || currentUser.uid;

        // Detección de intento de modificación de campos sensibles, roles o permisos
        const intentaCambiarRol = body.rol !== undefined || body.role !== undefined || body.roles !== undefined;
        const intentaCambiarPermisos = body.access_level !== undefined || body.accessLevel !== undefined || body.permisos !== undefined || body.esAdminCentral !== undefined || body.isSuperAdmin !== undefined;
        const intentaCambiarEstado = body.estado !== undefined || body.estadoOperativo !== undefined || body.activo !== undefined || body.bloqueado !== undefined || body.suspendido !== undefined;

        const esOperacionSensible = intentaCambiarRol || intentaCambiarPermisos || intentaCambiarEstado;

        if (esOperacionSensible) {
            const esMismoUsuario = Boolean(requesterId && targetId && (String(requesterId) === String(targetId)));

            // 1. Blindaje Anti Auto-Elevación: Un usuario NO puede elevar sus propios permisos, alterarse el rol ni modificar su propio estado
            if (esMismoUsuario) {
                return res.status(403).json({
                    success: false,
                    code: 'SELF_PERM_ELEVATION_DENIED',
                    message: "⛔ Acción denegada: No está permitido auto-elevar permisos, modificar el propio rol ni alterar el propio estado de la cuenta."
                });
            }

            // 2. Jerarquía Administrativa: Requerir bandera/rol de Administración Central para mutar roles, permisos o estado
            const esAdminCentral = Boolean(
                currentUser.esAdminCentral || 
                currentUser.access_level === 'SUPER_ADMIN' || 
                currentUser.accessLevel === 'SUPER_ADMIN' || 
                currentUser.rol === 'ADMIN_CENTRAL' ||
                currentUser.role === 'ADMIN_CENTRAL'
            );

            if (!esAdminCentral) {
                return res.status(403).json({
                    success: false,
                    code: 'ADMIN_HIERARCHY_VIOLATION',
                    message: "⛔ Acción denegada: Se requieren privilegios de Administrador Central para alterar roles, niveles de acceso o estado de cuentas."
                });
            }
        }

        const usuario = await usuarioService.actualizarUsuario(targetId, body);

        if (!usuario) {
            return res.status(404).json({ success: false, message: 'Usuario no encontrado' });
        }

        return res.status(200).json({ success: true, message: 'Usuario actualizado correctamente', data: usuario, usuario });
    } catch (error) {
        if (error.code === 11000 || (error.name === 'MongoServerError' && error.code === 11000)) {
            const campoDuplicado = error.keyValue ? Object.keys(error.keyValue).join(', ') : 'correo, teléfono o UID';
            return res.status(400).json({
                success: false,
                code: 'DUPLICATE_KEY_E11000',
                message: `⚠️ El ${campoDuplicado} ingresado ya está asignado a otro usuario.`
            });
        }
        next(error);
    }
};

/**
 * 🗑️ Eliminar usuario por ID o UID
 */
export const eliminarUsuario = async (req, res, next) => {
    try {
        const targetId = extraerTargetId(req);
        if (!targetId) {
            return res.status(400).json({ success: false, message: "⚠️ Identificador de usuario ausente para eliminación." });
        }

        const usuarioEliminado = await usuarioService.eliminarUsuario(targetId);

        if (!usuarioEliminado) {
            return res.status(404).json({ success: false, message: 'Usuario no encontrado' });
        }

        return res.status(200).json({ success: true, message: 'Usuario eliminado correctamente' });
    } catch (error) {
        next(error);
    }
};

// ==================================================================
// 2. GESTIÓN ESPECÍFICA DE DESPACHADORES Y TERMINALES
// ==================================================================

/**
 * 🎧 Obtener todos los usuarios con rol de despachador
 */
export const obtenerDespachadores = async (req, res, next) => {
    try {
        const despachadores = await usuarioService.obtenerDespachadores();
        return res.status(200).json({ success: true, contador: despachadores.length, data: despachadores });
    } catch (error) {
        next(error);
    }
};

/**
 * 🏢 Asignar Terminal y Código Operativo a Despachador (con réplica a Firestore)
 */
export const asignarTerminalDespachador = async (req, res, next) => {
    try {
        const { terminal_id, codigoDespachador } = req.body || {};
        const targetId = extraerTargetId(req, 'despachadorId');

        if (!targetId || !terminal_id) {
            return res.status(400).json({ success: false, message: "⚠️ `despachadorId` (o `usuarioId`/`id`) y `terminal_id` son requeridos." });
        }

        const usuario = await usuarioService.asignarTerminalDespachador({ targetId, terminal_id, codigoDespachador });

        if (!usuario) {
            return res.status(404).json({ success: false, message: "Despachador no encontrado." });
        }

        return res.status(200).json({
            success: true,
            message: "Terminal asignada con éxito al despachador.",
            data: usuario
        });
    } catch (error) {
        next(error);
    }
};

// ==================================================================
// 3. BILLETERA Y FINANZAS DE DESPACHADORES Y AJUSTES GLOBAL POLIMÓRFICOS
// ==================================================================

/**
 * 💰 Consultar saldo del despachador
 */
export const obtenerSaldoDespachador = async (req, res, next) => {
    try {
        const targetId = extraerTargetId(req);
        if (!targetId) {
            return res.status(400).json({ success: false, message: "⚠️ Identificador de despachador ausente." });
        }

        const usuario = await usuarioService.obtenerSaldoDespachador(targetId);

        if (!usuario) {
            return res.status(404).json({ success: false, message: 'Despachador no encontrado.' });
        }

        const saldoFinal = resolverSaldoCanónico(usuario);

        return res.status(200).json({
            success: true,
            saldo: saldoFinal,
            saldoWallet: saldoFinal,
            data: usuario
        });
    } catch (error) {
        next(error);
    }
};

/**
 * 💳 Recargar saldo a Despachador con incremento atómico y auditoría en Firestore + Socket.io
 */
export const recargarSaldoDespachador = async (req, res, next) => {
    try {
        const { monto, referencia, nota } = req.body || {};
        const targetId = extraerTargetId(req, 'despachadorId');
        const montoNum = parseFloat(monto);
        const adminId = req.user?.id || req.user?._id || 'ADMIN_CENTRAL';

        if (!targetId || isNaN(montoNum) || montoNum <= 0) {
            return res.status(400).json({ success: false, message: "Monto e ID de despachador válidos son requeridos." });
        }

        const resultado = await usuarioService.recargarSaldoDespachador({
            targetId,
            montoNum,
            referencia,
            nota,
            adminId
        });

        if (!resultado) {
            return res.status(404).json({ success: false, message: "Despachador no encontrado o rol no válido." });
        }

        let usuarioProcesado = resultado.usuario;
        if (usuarioProcesado) {
            usuarioProcesado = await evaluarEstadoOperativoPorSaldo(usuarioProcesado, resultado.saldoNuevo);
        }

        await emitirActualizacionSaldoSocket(req, {
            targetId,
            usuario: usuarioProcesado,
            saldoAnterior: resultado.saldoNuevo - montoNum,
            nuevoSaldo: resultado.saldoNuevo,
            origenDB: 'usuarios'
        });

        return res.status(200).json({
            success: true,
            message: `Saldo acreditado al despachador. Nuevo saldo: $${resultado.saldoNuevo} COP`,
            saldoNuevo: resultado.saldoNuevo,
            saldoActual: resultado.saldoNuevo,
            data: { saldoNuevo: resultado.saldoNuevo }
        });
    } catch (error) {
        next(error);
    }
};

/**
 * 💳 AJUSTE TRANSACCIONAL DE BILLETERA (Búsqueda Polimórfica Multi-Colección + Socket.io)
 */
export const ajustarSaldoBilletera = async (req, res, next) => {
    try {
        const { monto, concepto, rol } = req.body || {};
        const targetId = extraerTargetId(req, 'usuarioId');

        if (!targetId) {
            return res.status(400).json({ success: false, message: "El ID del destinatario es requerido." });
        }

        const montoNumerico = Number(monto);
        if (isNaN(montoNumerico) || montoNumerico === 0) {
            return res.status(400).json({ success: false, message: "Monto inválido para el ajuste." });
        }

        const adminId = req.user?.id || req.user?._id || 'SISTEMA';

        const resultado = await usuarioService.ajustarSaldoBilletera({
            targetId,
            montoNumerico,
            concepto,
            rol,
            adminId
        });

        if (!resultado) {
            return res.status(404).json({ 
                success: false, 
                message: "Usuario no encontrado en ninguna colección del sistema." 
            });
        }

        // Evaluar y actualizar estado operativo según saldo resultante
        let usuarioProcesado = resultado.usuario;
        if (usuarioProcesado) {
            usuarioProcesado = await evaluarEstadoOperativoPorSaldo(usuarioProcesado, resultado.nuevoSaldo);
        }

        await emitirActualizacionSaldoSocket(req, {
            targetId,
            usuario: usuarioProcesado || resultado.usuario,
            saldoAnterior: resultado.saldoActual,
            nuevoSaldo: resultado.nuevoSaldo,
            origenDB: resultado.origenDB
        });

        return res.status(200).json({
            success: true,
            message: "Ajuste de billetera procesado con éxito.",
            saldoAnterior: resultado.saldoActual,
            nuevoSaldo: resultado.nuevoSaldo,
            usuario: usuarioProcesado || resultado.usuario
        });
    } catch (error) {
        console.error("🚨 [CIMCO-WALLET-FATAL] Error al ajustar saldo de billetera:", error);
        next(error);
    }
};

/**
 * 💰 Ajuste Manual de Saldo (Abono / Débito - CEO)
 * Permite abonar saldo o realizar devoluciones/débitos a cualquier actor en las 3 colecciones y emite actualización por Socket.io.
 */
export const recargarSaldo = async (req, res, next) => {
    try {
        const targetId = extraerTargetId(req);
        const { monto, tipoOperacion = 'RECARGA', motivo = 'Ajuste Gerencial' } = req.body || {};
        const adminId = req.user?.id || req.user?._id || 'ADMIN_CENTRAL';

        const montoNumerico = parseFloat(monto);
        if (!targetId || isNaN(montoNumerico) || montoNumerico <= 0) {
            return res.status(400).json({ 
                success: false, 
                message: "⚠️ Debe proporcionar un ID de usuario válido y un monto mayor a 0." 
            });
        }

        const resultado = await usuarioService.recargarSaldo({
            targetId,
            montoNumerico,
            tipoOperacion,
            motivo,
            adminId
        });

        // Obtener usuario actualizado y evaluar estado operativo por saldo
        const usuarioActual = await usuarioService.obtenerUsuarioPorId(targetId);
        let usuarioProcesado = usuarioActual || resultado.usuario;
        if (usuarioProcesado) {
            usuarioProcesado = await evaluarEstadoOperativoPorSaldo(usuarioProcesado, resultado.saldoNuevo);
        }

        const deltaAplicado = tipoOperacion === 'DEBITO' ? -Math.abs(montoNumerico) : Math.abs(montoNumerico);
        await emitirActualizacionSaldoSocket(req, {
            targetId,
            usuario: usuarioProcesado,
            saldoAnterior: resultado.saldoNuevo - deltaAplicado,
            nuevoSaldo: resultado.saldoNuevo,
            origenDB: resultado.origenDB
        });

        return res.status(200).json({
            success: true,
            message: tipoOperacion === 'DEBITO' 
                ? `Devolución de $${montoNumerico.toLocaleString('es-CO')} COP procesada. Nuevo saldo: $${resultado.saldoNuevo.toLocaleString('es-CO')} COP`
                : `Abono de $${montoNumerico.toLocaleString('es-CO')} COP acreditado. Nuevo saldo: $${resultado.saldoNuevo.toLocaleString('es-CO')} COP`,
            saldoNuevo: resultado.saldoNuevo,
            saldoActual: resultado.saldoNuevo,
            data: { saldoNuevo: resultado.saldoNuevo }
        });
    } catch (error) {
        if (error.code === 'USER_NOT_FOUND') {
            return res.status(404).json({ success: false, message: error.message });
        }
        if (error.code === 'INSUFFICIENT_BALANCE') {
            return res.status(400).json({ success: false, message: error.message });
        }
        console.error("❌ Error en recargarSaldo:", error);
        next(error);
    }
};

export default {
    obtenerDirectorioUsuarios,
    obtenerDirectorioGlobal,
    obtenerUsuarios,
    validarRegistroUnico,
    registrarUsuario,
    crearUsuario,
    obtenerUsuarioPorId,
    actualizarUsuario,
    eliminarUsuario,
    obtenerDespachadores,
    asignarTerminalDespachador,
    obtenerSaldoDespachador,
    recargarSaldoDespachador,
    ajustarSaldoBilletera,
    recargarSaldo
};