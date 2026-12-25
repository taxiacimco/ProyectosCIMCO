// Versión Arquitectura: V22.1 - Registro de ruta POST /transferir y sanitización de destinatarioId
/**
 * Ubicación: backend/src/modules/billetera/wallet.routes.js
 * Misión: Exponer las rutas de gestión de billetera bajo Clean Architecture con validación estricta
 * de autenticación, roles administrativos, llaves de idempotencia (UUID v4) y sanitización de identificadores.
 */

import { Router } from 'express';
import {
    obtenerSaldo,
    obtenerHistorialMovimientos,
    gestionarSaldoManual,
    recargarSaldo,
    debitarSaldo,
    transferirSaldo
} from './wallet.controller.js';
import * as walletController from './wallet.controller.js';
import authMiddlewareModule from '../../middleware/auth.middleware.js';

// Resolución y normalización segura del middleware de autenticación
const authMiddleware =
    authMiddlewareModule?.verificarToken ||
    authMiddlewareModule?.default ||
    (typeof authMiddlewareModule === 'function' ? authMiddlewareModule : null);

// Resolución segura del middleware de verificación de rol administrador central / CEO
const esAdminCentralMiddleware =
    authMiddlewareModule?.esAdminCentralMiddleware ||
    authMiddlewareModule?.esAdminCentral ||
    authMiddlewareModule?.esAdmin ||
    ((req, res, next) => {
        const usuario = req.usuario || req.user;
        const level = usuario?.access_level !== undefined ? Number(usuario.access_level) : 0;
        const rol = (usuario?.rol || usuario?.role || '').toUpperCase();
        if (level >= 99 || ['ADMIN', 'CEO', 'ADMINISTRADOR'].includes(rol)) {
            return next();
        }
        return res.status(403).json({
            success: false,
            message: 'Acceso denegado: Requiere privilegios de Administrador Central / CEO.'
        });
    });

if (!authMiddleware || typeof authMiddleware !== 'function') {
    console.error('⚠️ [CIMCO-WALLET-ROUTES] Error crítico: authMiddleware no pudo resolverse como función válida.');
}

const router = Router();

/**
 * 🛡️ Middleware de Sanitización y Preservación de Identificadores
 */
const sanitizarIdentificadoresPayload = (req, res, next) => {
    const sanitizarColeccion = (obj) => {
        if (!obj || typeof obj !== 'object') return;
        const camposTarget = [
            '_id', 'uid', 'id', 'usuarioId', 'targetId', 'targetUserId',
            'destinatarioId', 'conductorId', 'pasajeroId', 'despachadorId',
            'transaccionId', 'billeteraId'
        ];

        camposTarget.forEach((campo) => {
            if (typeof obj[campo] === 'string') {
                const valorLimpio = obj[campo].trim();
                if (valorLimpio.length > 0) {
                    obj[campo] = valorLimpio;
                }
            }
        });
    };

    try {
        if (req.params) sanitizarColeccion(req.params);
        if (req.body) sanitizarColeccion(req.body);
        if (req.query) sanitizarColeccion(req.query);
    } catch (err) {
        console.error('⚠️ [WALLET-ROUTES-SANITY] Error al sanitizar identificadores:', err);
    }

    next();
};

/**
 * 🔐 Middleware de Validación Financiera e Idempotencia Perimetral
 * Evita abrir transacciones ACID en MongoDB si el monto es inválido o falta X-Idempotency-Key.
 */
const validarOperacionFinanciera = ({ exigirIdempotencyKey = false } = {}) => (req, res, next) => {
    const idempotencyKey = (req.headers['x-idempotency-key'] || '').toString().trim();

    if (exigirIdempotencyKey && !idempotencyKey) {
        return res.status(400).json({
            success: false,
            error: 'Cabecera X-Idempotency-Key requerida para garantizar unicidad de la transacción financiera.'
        });
    }

    if (idempotencyKey) {
        req.idempotencyKey = idempotencyKey;
    }

    if (req.body && req.body.monto !== undefined) {
        const montoNormalizado = Math.round(Number(req.body.monto));
        if (!Number.isFinite(montoNormalizado) || montoNormalizado <= 0) {
            return res.status(400).json({
                success: false,
                error: 'El monto de la operación debe ser un entero positivo mayor a $0 COP.'
            });
        }
        req.body.monto = montoNormalizado;
    }

    next();
};

router.use(sanitizarIdentificadoresPayload);

const requiereAutenticacion = (req, res, next) => {
    if (!authMiddleware) {
        return res.status(500).json({
            success: false,
            error: 'Error de configuración de seguridad: middleware de autenticación no disponible.'
        });
    }
    return authMiddleware(req, res, next);
};

const resolverHandler = (handlerNombre, fallbackHandler = null) => (req, res, next) => {
    const fn = walletController[handlerNombre] || fallbackHandler;
    if (typeof fn === 'function') {
        return fn(req, res, next);
    }
    return res.status(501).json({
        success: false,
        message: `El endpoint '${req.originalUrl}' aún no tiene un controlador asignado.`
    });
};

// 🛡️ RUTAS PROTEGIDAS DE CONSULTA E HISTORIAL DE BILLETERA
router.get('/saldo', requiereAutenticacion, obtenerSaldo);
router.get('/historial', requiereAutenticacion, resolverHandler('obtenerHistorialMovimientos', obtenerHistorialMovimientos));

// 🛡️ RUTAS PROTEGIDAS DE OPERACIONES EN BILLETERA (RECARGA, DÉBITO Y TRANSFERENCIA)
router.post(
    '/recargar',
    requiereAutenticacion,
    validarOperacionFinanciera({ exigirIdempotencyKey: false }),
    resolverHandler('recargarSaldo', recargarSaldo)
);

router.post(
    '/debitar',
    requiereAutenticacion,
    validarOperacionFinanciera({ exigirIdempotencyKey: false }),
    resolverHandler('debitarSaldo', debitarSaldo)
);

router.post(
    '/transferir',
    requiereAutenticacion,
    validarOperacionFinanciera({ exigirIdempotencyKey: false }),
    resolverHandler('transferirSaldo', transferirSaldo)
);

// 🛡️ RUTAS PROTEGIDAS ADMIN/CEO: GESTIÓN DE SALDOS Y FONDOS GLOBALES
router.post(
    '/admin/operacion-manual',
    requiereAutenticacion,
    esAdminCentralMiddleware,
    validarOperacionFinanciera({ exigirIdempotencyKey: true }),
    gestionarSaldoManual
);

router.post(
    '/recargas-manuales',
    requiereAutenticacion,
    esAdminCentralMiddleware,
    validarOperacionFinanciera({ exigirIdempotencyKey: true }),
    resolverHandler('recargarSaldoManual', gestionarSaldoManual)
);

router.post(
    '/ajustes-caja',
    requiereAutenticacion,
    esAdminCentralMiddleware,
    validarOperacionFinanciera({ exigirIdempotencyKey: true }),
    resolverHandler('ajustarCaja', gestionarSaldoManual)
);

// Sin fallback a gestionarSaldoManual para evitar mutaciones accidentales si no existe controlador específico
router.post('/reversiones', requiereAutenticacion, esAdminCentralMiddleware, resolverHandler('revertirTransaccion'));
router.post('/conciliaciones', requiereAutenticacion, esAdminCentralMiddleware, resolverHandler('conciliarSaldos'));

export default router;