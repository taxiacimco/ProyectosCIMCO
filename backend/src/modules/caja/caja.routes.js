// Versión Arquitectura: V1.0 - Rutas Protegidas del Libro de Caja y Gastos TAXIA CIMCO
/**
 * Ubicación: backend/src/modules/caja/caja.routes.js
 */

import { Router } from 'express';
import {
    obtenerResumenCaja,
    registrarMovimientoCaja,
    listarMovimientosCaja
} from './caja.controller.js';
import authMiddlewareModule from '../../middleware/auth.middleware.js';

const router = Router();

const verificarToken =
    authMiddlewareModule?.verificarToken ||
    authMiddlewareModule?.default ||
    (typeof authMiddlewareModule === 'function' ? authMiddlewareModule : null);

const esAdminCentral =
    authMiddlewareModule?.esAdminCentralMiddleware ||
    authMiddlewareModule?.esAdminCentral ||
    authMiddlewareModule?.esAdmin ||
    ((req, res, next) => {
        const usuario = req.usuario || req.user;
        const level = Number(usuario?.access_level ?? 0);
        const rol = String(usuario?.rol || usuario?.role || '').toUpperCase();
        if (level >= 8 || ['ADMIN', 'CEO', 'ADMINISTRADOR'].includes(rol)) {
            return next();
        }
        return res.status(403).json({ success: false, message: 'Acceso denegado: Se requiere rol Admin/CEO.' });
    });

router.use(verificarToken);
router.use(esAdminCentral);

router.get('/resumen', obtenerResumenCaja);
router.get('/movimientos', listarMovimientosCaja);
router.post('/movimiento', registrarMovimientoCaja);

export default router;