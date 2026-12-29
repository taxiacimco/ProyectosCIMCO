// Versión Arquitectura: V18.0 - Búsqueda Polimórfica Ampliada (uid / userId / _id) y Telemetría de Diagnóstico 401
/**
 * Ubicación: C:\Users\USUARIO\ProyectosCIMCO\backend\src\middleware\auth.middleware.js
 * Misión: Securización estricta de JWT, inspección de tokens, estandarización de cabecera Bearer (soporte puerto 3000 local), 
 *          telemetría de depuración para sincronización Vercel/Railway/Render, bypass local, 
 *          compatibilidad multipart/form-data, validación estricta de existencia actual en BD (Usuario, Conductor, Pasajero)
 *          y emisión de respuestas HTTP 401 limpias.
 * Integridad: Fusión Atómica. Preserva la retrocompatibilidad, normalización de payloads, guardas de seguridad y el manejo unificado de errores.
 */

import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import Usuario from '#models/Usuario.js';
import Conductor from '#models/Conductor.js';
import Pasajero from '#models/Pasajero.js';

// 🛡️ Normalización y sanitizado estricto de process.env.JWT_SECRET (Sanea comillas o espacios residuales comunes entre Vercel, Railway y Render)
const rawSecret = process.env.JWT_SECRET ? process.env.JWT_SECRET.trim().replace(/^["']|["']$/g, '') : '';

if (!rawSecret && process.env.NODE_ENV === 'production') {
    console.error("💥 [CIMCO-FATAL] process.env.JWT_SECRET no está configurada en el entorno de producción.");
    process.exit(1);
}

const JWT_SECRET = rawSecret || 'Cimco_Master_Key_Secret_Tokens_2026_LaJagua';

// 🕵️ Telemetría de huella digital del Secret para depuración de descalces entre plataformas distribuidas
const secretFingerprint = `${JWT_SECRET.substring(0, 3)}***${JWT_SECRET.substring(JWT_SECRET.length - 3)} (Len: ${JWT_SECRET.length})`;

if (process.env.NODE_ENV !== 'production' || process.env.DEBUG_AUTH === 'true') {
    console.log(`🔐 [CIMCO-AUTH-INIT] JWT_SECRET activo. Huella criptográfica: ${secretFingerprint} | Entorno: ${process.env.NODE_ENV || 'development'}`);
}

// 🛡️ Diccionario de Gobernanza Unificado (Sincronizado exactamente con auth.controller.js)
const ROLES_PERMITIDOS = [
    'conductor', 
    'despachador', 
    'mototaxi', 
    'motoparrillero', 
    'motocarga', 
    'intermunicipal', 
    'pasajero',
    'secretaria',
    'staff',
    'admin',
    'ceo'
];

/**
 * Helper interno: busca la identidad en Usuario -> Conductor -> Pasajero
 * evitando CastError cuando idBúsqueda no es un ObjectId válido de MongoDB.
 */
const buscarEntidadPorId = async (idBúsqueda) => {
    if (!idBúsqueda) return null;

    const idStr = String(idBúsqueda).trim();
    if (!idStr) return null;

    const condiciones = [
        { uid: idStr },
        { userId: idStr }
    ];

    if (mongoose.Types.ObjectId.isValid(idStr)) {
        condiciones.unshift({ _id: idStr });
    }

    const filtro = { $or: condiciones };

    let encontrado = await Usuario.findOne(filtro).select('-password');
    if (encontrado) return { doc: encontrado, origenColeccion: 'usuarios' };

    encontrado = await Conductor.findOne(filtro).select('-password');
    if (encontrado) return { doc: encontrado, origenColeccion: 'conductores' };

    encontrado = await Pasajero.findOne(filtro).select('-password');
    if (encontrado) return { doc: encontrado, origenColeccion: 'pasajeros' };

    return null;
};

/**
 * Middleware: Aduana Perimetral de Registro
 * Valida la integridad estructural del payload en peticiones JSON o Multipart/Form-Data (Multer)
 * permitiendo atributos condicionales según el rol del usuario.
 */
export const validateRegisterPayload = (req, res, next) => {
    // 🛡️ GUARDA DE SEGURIDAD GENERAL: Anti-Undefined de payload completo
    if (!req || !req.body) {
        return res.status(400).json({ 
            success: false, 
            error: "⚠️ ALERTA DE ARQUITECTURA: Cuerpo de la petición (req.body) no detectado." 
        });
    }

    // Normalización anti-undefined para peticiones multipart/form-data y JSON
    const body = req.body || {};
    const email = (body.email || body.correo || '').toString().trim();
    const password = body.password;
    const nombre = (body.nombre || body.fullName || body.nombreCompleto || '').toString().trim();
    const rolRaw = (body.rol || body.role || 'pasajero').toString().trim();
    const rolEfectivo = rolRaw.toLowerCase();

    // 1. Guardas de Presencia Obligatoria Adaptativas (Compatibles con Multer y FormData)
    if (!email) {
        return res.status(400).json({ 
            success: false, 
            error: "El campo 'email' es obligatorio para el registro perimetral." 
        });
    }

    if (!password) {
        return res.status(400).json({ 
            success: false, 
            error: "El campo 'password' es obligatorio para la protección criptográfica." 
        });
    }

    if (!nombre) {
        return res.status(400).json({ 
            success: false, 
            error: "El campo 'nombre' (o 'fullName') es requerido para la trazabilidad de la cuenta." 
        });
    }

    if (!rolEfectivo) {
        return res.status(400).json({ 
            success: false, 
            error: "El campo 'rol' es obligatorio para la asignación de privilegios en el clúster." 
        });
    }

    // 2. Validación de Gobernanza de Roles de Negocio
    if (!ROLES_PERMITIDOS.includes(rolEfectivo)) {
        return res.status(400).json({
            success: false,
            error: `El rol '${rolEfectivo}' viola las políticas de TAXIA CIMCO. Roles admitidos: ${ROLES_PERMITIDOS.join(', ')}`
        });
    }

    // 🛡️ Sincronización In-Memory de Campos Equivalentes para evitar fallos aguas abajo
    req.body.email = email;
    req.body.nombre = nombre;
    req.body.fullName = body.fullName || nombre;
    req.body.rol = rolEfectivo;
    req.body.role = rolEfectivo;

    next();
};

/**
 * Middleware Principal: Verificar Autenticidad del Token (CIMCO-NEXUS)
 * Intercepta y valida el JSON Web Token inyectado en las cabeceras HTTP desde puerto 3000 / cliente Axios.
 */
export const verificarToken = async (req, res, next) => {
    // 🛡️ GUARDA ELECTIVA PARA CONCURRENCIA DE ENTORNO LOCAL (Bypass de Automatización)
    if (process.env.NODE_ENV !== 'production' && req.headers && req.headers['x-stress-test'] === 'true') {
        console.log("⚡ [CIMCO-BYPASS] Agente de concurrencia autenticado automáticamente como Despachador de Andén.");
        const usuarioBypass = {
            _id: "6a3880eb8d45b416cb92c531",
            uid: "6a3880eb8d45b416cb92c531",
            id: "6a3880eb8d45b416cb92c531",
            nombre: "Despachador Central La Jagua",
            email: "despacho_central_lajagua@taxiacimco.com",
            role: "despachador",
            rol: "despachador",
            subrol: "despachador",
            access_level: 30
        };
        req.usuario = usuarioBypass;
        req.user = usuarioBypass;
        return next();
    }

    // 🛡️ COMPUERTA DE BYPASS LOGÍSTICO HISTÓRICO: Test de Emulador
    const esEntornoDesarrollo = process.env.NODE_ENV === 'development' || process.env.FIRESTORE_EMULATOR_HOST;
    const esStressTestAgent = req.headers && (req.headers['user-agent']?.includes('StressTestAgent'));

    if (esEntornoDesarrollo && esStressTestAgent) {
        console.log("⚡ [CIMCO-BYPASS] Agente StressTestAgent autenticado automáticamente por regla de desarrollo local.");
        const usuarioBypass = {
            _id: "660000000000000000000001",
            uid: "660000000000000000000001",
            id: "660000000000000000000001",
            nombre: "Simulador Estrés CIMCO",
            email: "stress_test_local@taxiacimco.com",
            role: "staff",
            rol: "staff",
            subrol: "staff",
            access_level: 99
        };
        req.usuario = usuarioBypass;
        req.user = usuarioBypass;
        return next();
    }

    // Guardas de seguridad perimetral sobre la petición
    if (!req || !req.headers) {
        return res.status(401).json({ success: false, message: '❌ Acceso Denegado: Encabezados HTTP corruptos o inexistentes.' });
    }

    // 🛡️ Estandarización y normalización del token Bearer desde req.headers['authorization'] (Soporte Express / Axios puerto 3000)
    const rawAuthHeader = req.headers['authorization'] || req.headers['Authorization'] || req.headers['authorization-token'] || '';
    let token = null;

    if (typeof rawAuthHeader === 'string' && rawAuthHeader.trim()) {
        const parts = rawAuthHeader.trim().split(/\s+/);
        if (parts.length === 2 && /^Bearer$/i.test(parts[0])) {
            token = parts[1];
        } else if (parts.length === 1 && !parts[0].toLowerCase().startsWith('bearer')) {
            // Retrocompatibilidad con clientes que omiten el prefijo 'Bearer'
            token = parts[0];
        }
    }

    // Sanitización adicional anti-comillas dobles o comillas simples encapsuladas
    if (token) {
        token = token.replace(/^["']|["']$/g, '').trim();
    }

    if (!token) {
        return res.status(401).json({ success: false, message: '❌ Acceso Denegado: Token de sesión no suministrado en la cabecera.' });
    }

    try {
        // Decodificación atómica del token usando el secreto JWT_SECRET validado
        const decodificado = jwt.verify(token, JWT_SECRET);
        
        if (!decodificado || (!decodificado.id && !decodificado._id && !decodificado.uid)) {
            return res.status(401).json({ success: false, message: '❌ Acceso Denegado: Estructura del payload del token inválida.' });
        }

        const idBúsqueda = decodificado.id || decodificado._id || decodificado.uid;
        
        // Búsqueda polimórfica en Usuario -> Conductor -> Pasajero
        const resultado = await buscarEntidadPorId(idBúsqueda);

        // 🛡️ Validación explícita de existencia actual en BD y emisión de código 401 limpio
        if (!resultado || !resultado.doc) {
            console.warn(
                `⚠️ [CIMCO-AUTH-MISS] Identidad [${idBúsqueda}] no encontrada en colecciones [usuarios, conductores, pasajeros] | Ruta: ${req.method} ${req.originalUrl}`
            );
            return res.status(401).json({
                success: false,
                message: '❌ Acceso Denegado: El usuario no existe en la base de datos o su cuenta fue revocada.'
            });
        }

        const usuarioEncontrado = resultado.doc;

        // Inyección unificada del payload del usuario sincronizando propiedades críticas (Anti-Undefined)
        const rolPorDefecto = resultado.origenColeccion === 'conductores' ? 'conductor' : 'pasajero';
        const rolEfectivo = (usuarioEncontrado.rol || usuarioEncontrado.role || decodificado.rol || decodificado.role || rolPorDefecto).toLowerCase();
        const subrolEfectivo = usuarioEncontrado.subrol || decodificado.subrol || (rolEfectivo === 'conductor' ? 'mototaxi' : rolEfectivo);
        const levelEfectivo = usuarioEncontrado.access_level !== undefined 
            ? Number(usuarioEncontrado.access_level)
            : (decodificado.access_level !== undefined ? Number(decodificado.access_level) : 1);

        const usuarioContexto = {
            ...usuarioEncontrado.toObject(),
            _id: usuarioEncontrado._id,
            id: usuarioEncontrado._id.toString(),
            uid: usuarioEncontrado.uid || usuarioEncontrado._id.toString(),
            rol: rolEfectivo,
            role: rolEfectivo,
            subrol: subrolEfectivo,
            access_level: levelEfectivo,
            origenColeccion: resultado.origenColeccion
        };

        req.usuario = usuarioContexto;
        req.user = usuarioContexto; // Garantiza retrocompatibilidad con controladores que consumen req.user

        next();
    } catch (error) {
        // 🕵️ Si el error proviene puramente de la validación del JWT (Firma inválida, alterado o expirado)
        if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
            console.error(`🚨 [CIMCO-AUTH] Ruptura criptográfica [${error.name}]: ${error.message}`);
            console.error(`🔍 [CIMCO-DIAGNOSTIC] Secret activo huella: ${secretFingerprint} | Token (inicio): ${token ? token.substring(0, 15) + '...' : 'N/A'}`);
            return res.status(401).json({
                success: false,
                message: '❌ Acceso Denegado: Token de sesión alterado, expirado o con firma no válida.'
            });
        }

        // 📡 Si es un error de infraestructura (ej: desconexión de Atlas bajo estrés), se transfiere al manejador global
        console.error("💥 [CIMCO-SISTEMA] Error crítico en aduana de autenticación:", error.message);
        return res.status(500).json({
            success: false,
            error: "Error interno del servidor central durante la verificación de identidad."
        });
    }
};

/**
 * Middleware 2: Escudo de Máxima Jerarquía (Nodo Root / Nivel 99)
 */
export const esAdminCentral = (req, res, next) => {
    const usuario = req.usuario || req.user;
    // 🛡️ GUARDA DE SEGURIDAD: Previene ruptura si req.usuario/req.user no fue inyectado en la aduana
    if (!req || !usuario || usuario.access_level === undefined) {
        return res.status(403).json({ success: false, message: '❌ Acceso Denegado: Contexto de identidad no disponible para el Nodo Root.' });
    }

    if (usuario.access_level < 99 && usuario.rol !== 'admin' && usuario.rol !== 'ceo') {
        return res.status(403).json({ success: false, message: '❌ Acceso Denegado: Se requieren privilegios del Nodo Root.' });
    }
    next();
};

/**
 * Middleware 3: Escudo Intermedio (Staff / Operaciones)
 */
export const esStaffOAdmin = (req, res, next) => {
    const usuario = req.usuario || req.user;
    // 🛡️ GUARDA DE SEGURIDAD: Previene ruptura por falta de privilegios
    if (!req || !usuario || usuario.access_level === undefined) {
        return res.status(403).json({ success: false, message: '❌ Acceso Denegado: Contexto de identidad no disponible.' });
    }

    if (usuario.access_level < 50 && usuario.rol !== 'admin' && usuario.rol !== 'staff' && usuario.rol !== 'ceo') {
        return res.status(403).json({ success: false, message: '❌ Acceso Denegado: Privilegios de Staff insuficientes.' });
    }
    next();
};

/**
 * Middleware 4: Escudo Logístico (Despachador / Nivel 30+)
 */
export const esDespachador = (req, res, next) => {
    const usuario = req.usuario || req.user;
    // 🛡️ GUARDA DE SEGURIDAD: Previene ruptura si req.usuario/req.user no fue inyectado
    if (!req || !usuario || usuario.access_level === undefined) {
        return res.status(403).json({ success: false, message: '❌ Acceso Denegado: Contexto de identidad no disponible.' });
    }

    if (usuario.access_level < 30 && usuario.rol !== 'despachador' && usuario.rol !== 'admin' && usuario.rol !== 'ceo') {
        return res.status(403).json({ success: false, message: '❌ Acceso Denegado: Privilegios de Despacho insuficientes.' });
    }
    next();
};

// ==================================================================
// 📡 PUENTE DE RETROCOMPATIBILIDAD DETERMINISTA (ANTI-CRASH)
// ==================================================================
// Vincula la exportación histórica 'esAdmin', 'esAdminCentralMiddleware' y 'authMiddleware' con las directrices unificadas 
// para subsanar descalces de importación en el ecosistema.
export const esAdmin = esAdminCentral;
export const esAdminCentralMiddleware = esAdminCentral;
export const authMiddleware = verificarToken;

export default verificarToken;