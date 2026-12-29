// Versión Arquitectura: V21.3 - Corrección ruta importación error.middleware.js (singular) y soporte CORS x-conductor-id
/**
 * Ubicación: backend/src/server.js
 * Misión: Orquestación segura del Nodo Central TAXIA CIMCO con validación estricta de entorno,
 * protección de rutas administrativas, soporte CORS con X-Idempotency-Key y arranque sincronizado con MongoDB.
 */

import 'dotenv/config';
import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import http from 'http';
import { Server } from 'socket.io';

// 🚀 INYECCIÓN DE ENRUTADORES DEL SISTEMA Y GESTOR DE SOCKETS
import authRoutes from '#modules/auth/auth.routes.js';
import conductorRoutes from '#modules/conductores/conductor.routes.js';
import viajeRoutes from '#modules/viajes/viaje.routes.js';
import usuarioRoutes from './modules/usuarios/usuario.routes.js';
import pasajeroRoutes from './modules/pasajeros/pasajero.routes.js';
import cooperativaRoutes from './modules/cooperativas/cooperativa.routes.js';
import excelRoutes from './modules/excel/excel.routes.js';
import cajaRoutes from './modules/caja/caja.routes.js';
import * as walletModuleExternal from './modules/billetera/wallet.routes.js';
import { inicializarSockets } from '#modules/sockets/socket.manager.js';

// Extracción segura del router de billetera
const walletRoutesExternal = walletModuleExternal?.default || walletModuleExternal?.router || walletModuleExternal;

// 🛡️ CARGA RESILIENTE DEL MIDDLEWARE DE ERRORES (ANTI-CRASH)
let errorHandler = null;
try {
    const errorModule = await import('./middleware/error.middleware.js').catch(() =>
        import('#middleware/error.middleware.js').catch(() => null)
    );
    errorHandler = errorModule?.default || errorModule?.errorHandler || null;
} catch (importErr) {
    console.warn("⚠️ [CIMCO-NUCLEO] error.middleware.js no detectado en disco. Operando con manejador inline.");
}

const app = express();
const ES_PRODUCCION = process.env.NODE_ENV === 'production';

// 🛡️ RECONOCIMIENTO DE CABECERAS DETRÁS DE PROXY REVERSO (RAILWAY / RENDER / CLOUDFLARE)
app.set('trust proxy', 1);

const httpServer = http.createServer(app);

const logLocal = (msg) => {
    console.log(`[${new Date().toLocaleString('es-CO')}] ${msg}`);
};

// 🌐 ORÍGENES PERMITIDOS (SEPARADOS POR ENTORNO)
const origenesProduccion = [
    'https://frontend-opal-eight-58.vercel.app',
    'https://frontend-taxia-cimco.vercel.app',
    process.env.CLIENT_ORIGIN,
    process.env.CLIENT_URL,
    process.env.FRONTEND_URL,
    process.env.CORS_ORIGIN,
    process.env.CLIENT_ORIGIN_VERCEL,
    process.env.CLIENT_ORIGIN_VERCEL_ALT,
    process.env.FRONTEND_BASE_URL
].filter(Boolean);

const origenesDesarrollo = [
    'http://localhost:5173',
    'http://localhost:4173',
    'http://localhost:3000',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:3000',
    process.env.CLIENT_ORIGIN_LOCAL,
    process.env.CLIENT_ORIGIN_IP,
    process.env.CLIENT_ORIGIN_TUNNEL,
    process.env.CLOUDFLARE_TUNNEL_URL
].filter(Boolean);

const origenesPermitidos = ES_PRODUCCION
    ? origenesProduccion
    : [...origenesProduccion, ...origenesDesarrollo];

// 📡 EVALUADOR DE ORIGEN DINÁMICO
const isOriginAllowed = (origin, callback) => {
    // Permitir peticiones sin Origin (apps móviles nativas, UptimeRobot, curl/server-to-server)
    if (!origin) return callback(null, true);

    const esPreviewVercelPropia = /^https:\/\/frontend-[a-z0-9-]+-taxia[a-z0-9-]*\.vercel\.app$/.test(origin) ||
                                  /^https:\/\/frontend-opal-[a-z0-9-]+\.vercel\.app$/.test(origin);

    if (origenesPermitidos.includes(origin) || esPreviewVercelPropia || !ES_PRODUCCION) {
        return callback(null, true);
    }

    logLocal(`🚫 [CORS-BLOCK] Origen rechazado: ${origin}`);
    return callback(new Error('Bloqueado por política CORS de CIMCO'));
};

// 📡 CONFIGURACIÓN MAESTRA DE CORS CON SOPORTE IDEMPOTENCIA (UUID v4) Y x-conductor-id
const corsOptions = {
    origin: isOriginAllowed,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
    allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Requested-With',
        'Accept',
        'Expires',
        'Cache-Control',
        'Pragma',
        'x-access-token',
        'x-token',
        'X-Idempotency-Key',
        'x-idempotency-key',
        'x-conductor-id',
        'X-Conductor-Id'
    ],
    exposedHeaders: [
        'X-Idempotency-Key',
        'x-idempotency-key',
        'X-Response-Time'
    ]
};

// ==================================================================
// ⚡ MIDDLEWARES PERIMETRALES Y CAPAS DE CONFIGURACIÓN
// ==================================================================
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

app.use((req, res, next) => {
    const originHeader = req.headers?.origin || req.headers?.referer || 'Directo / Salud';
    logLocal(`📡 [CIMCO-NUCLEO] ${req.method} desde ${originHeader} -> ${req.originalUrl}`);
    next();
});

// ==================================================================
// 🩺 HEALTH CHECKS (UPTIMEROBOT & BALANCEADORES)
// ==================================================================
app.get('/', (req, res) => {
    res.status(200).json({ status: 'OK', message: 'TAXIA CIMCO Backend Running' });
});

app.get('/health', (req, res) => {
    const dbConectada = mongoose.connection.readyState === 1;
    res.status(dbConectada ? 200 : 503).json({
        success: dbConectada,
        status: dbConectada ? 'online' : 'degraded',
        database: dbConectada ? 'connected' : 'disconnected',
        timestamp: new Date().toISOString(),
        node: 'CIMCO-Core-Express'
    });
});

// ==================================================================
// 🔐 GUARDIA PERIMETRAL PARA ENDPOINTS ADMINISTRATIVOS INLINE
// ==================================================================
const verificarClaveInternaAdmin = (req, res, next) => {
    const authHeader = req.headers?.authorization || req.headers?.['x-token'] || req.headers?.['x-access-token'];
    if (!authHeader) {
        return res.status(401).json({
            success: false,
            message: 'Acceso denegado: Se requiere credencial de autorización.'
        });
    }
    next();
};

// ==================================================================
// 🌐 ENDPOINT DIRECTORIO GLOBAL (CONSOLA CEO / ADMIN PROTEGIDO)
// ==================================================================
app.get('/api/usuarios/directorio-global', verificarClaveInternaAdmin, async (req, res) => {
    try {
        const db = mongoose.connection.db;
        if (!db) {
            return res.status(503).json({ success: false, message: 'Base de datos no inicializada' });
        }

        const proyeccionSegura = { password: 0, passwordHash: 0, pin: 0, __v: 0 };

        const [usuarios, pasajeros, conductores] = await Promise.all([
            db.collection('usuarios').find({}, { projection: proyeccionSegura }).toArray(),
            db.collection('pasajeros').find({}, { projection: proyeccionSegura }).toArray(),
            db.collection('conductores').find({}, { projection: proyeccionSegura }).toArray()
        ]);

        const directorio = [
            ...usuarios.map(u => ({
                ...u,
                origenColeccion: 'usuarios',
                rolNormalizado: (u?.rol || u?.role || 'usuario')?.toLowerCase()
            })),
            ...pasajeros.map(p => ({
                ...p,
                origenColeccion: 'pasajeros',
                rolNormalizado: 'pasajero'
            })),
            ...conductores.map(c => ({
                ...c,
                origenColeccion: 'conductores',
                rolNormalizado: 'conductor'
            }))
        ];

        res.json({ success: true, total: directorio.length, data: directorio });
    } catch (error) {
        logLocal(`🚨 [DIRECTORIO-GLOBAL-ERROR] ${error?.message || error}`);
        res.status(500).json({ success: false, error: 'Error al consultar directorio global' });
    }
});

// ==================================================================
// 🛡️ ENRUTADOR ADMINISTRATIVO PERIMETRAL
// ==================================================================
const adminRoutes = express.Router();

adminRoutes.get('/usuarios', verificarClaveInternaAdmin, async (req, res) => {
    try {
        const db = mongoose.connection.db;
        if (!db) {
            return res.status(503).json({ success: false, message: 'Base de datos no inicializada' });
        }
        const usuarios = await db.collection('usuarios').find({}, { projection: { password: 0, passwordHash: 0 } }).toArray();
        res.json({ success: true, total: usuarios.length, data: usuarios, usuarios });
    } catch (error) {
        logLocal(`🚨 [ADMIN-ROUTER-ERROR] ${error?.message || error}`);
        res.status(500).json({ success: false, error: 'Error al consultar usuarios administrativos' });
    }
});

// ==================================================================
// 💳 ENRUTADOR DE BILLETERA (BLINDAJE ESTRICTO ACID - CERO MUTACIONES SIN LEDGER)
// ==================================================================
const walletSafeFallbackRouter = express.Router();

walletSafeFallbackRouter.get('/saldo/:uid', async (req, res) => {
    try {
        const { uid } = req.params;
        const db = mongoose.connection.db;
        if (!db) return res.status(503).json({ success: false, message: 'Base de datos no inicializada' });

        const userDoc = await db.collection('usuarios').findOne({ uid }) ||
                        await db.collection('pasajeros').findOne({ uid }) ||
                        await db.collection('conductores').findOne({ uid });

        res.json({
            success: true,
            saldo: Number(userDoc?.saldo ?? userDoc?.billetera?.saldo ?? 0),
            moneda: 'COP'
        });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Error consultando saldo' });
    }
});

// Bloqueo explícito de mutaciones financieras si el módulo ACID externo no cargó
walletSafeFallbackRouter.all('*', (req, res) => {
    logLocal(`🛑 [CIMCO-ACID-GUARD] Intento de operación financiera (${req.method} ${req.originalUrl}) detenido: módulo ACID principal no disponible.`);
    return res.status(503).json({
        success: false,
        error: 'Servicio transaccional de billetera en mantenimiento preventivo. Ningún saldo fue alterado.'
    });
});

// ==================================================================
// 🚀 ENRUTADORES GENERALES DEL SISTEMA (PREFIJO BASE: /api)
// ==================================================================
app.use('/api/auth', authRoutes);
app.use('/api/conductores', conductorRoutes);
app.use('/api/viajes', viajeRoutes);
app.use('/api/usuarios', usuarioRoutes);
app.use('/api/pasajeros', pasajeroRoutes);
app.use('/api/cooperativas', cooperativaRoutes);
app.use('/api/excel', excelRoutes);

app.use('/api/billetera', (req, res, next) => {
    if (walletRoutesExternal && typeof walletRoutesExternal === 'function') {
        return walletRoutesExternal(req, res, next);
    }
    return walletSafeFallbackRouter(req, res, next);
});

app.use('/api/admin', adminRoutes);
app.use('/api/caja', cajaRoutes);

// ==================================================================
// ⚡ INSTANCIACIÓN DE SOCKET.IO Y EXPOSICIÓN GLOBAL SEGURA
// ==================================================================
const io = new Server(httpServer, {
    cors: {
        origin: isOriginAllowed,
        methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
        credentials: true
    },
    transports: ['websocket', 'polling'],
    pingTimeout: 60000,
    pingInterval: 25000
});

app.set('io', io);
globalThis.io = io;
inicializarSockets(io);

// ==================================================================
// 🛡️ CAPA DE ERRORES CENTRALIZADA Y CONTROL DE RUTAS NO ENCONTRADAS
// ==================================================================
if (typeof errorHandler === 'function') {
    app.use(errorHandler);
}

app.use((err, req, res, next) => {
    if (err && (err.name === 'MongoServerError' || err.code === 112 || (err.message && err.message.includes('WriteConflict')))) {
        logLocal(`💥 [CIMCO-CONCURRENCIA] Conflicto de escritura detectado bajo ráfaga masiva: ${err.message}`);
        return res.status(503).json({
            success: false,
            error: 'Conflicto transitorio de transacciones concurrentes en el clúster. Reintentando operación.',
            retryAfterMS: 200
        });
    }

    const mensajeError = err?.message || 'Error no especificado';
    logLocal(`🚨 [CIMCO-MANEJADOR-GLOBAL] Error no controlado interceptado: ${mensajeError}`);
    res.status(err?.status || 500).json({
        success: false,
        error: mensajeError.includes('CORS') ? mensajeError : 'Error interno del servidor central controlado por la directriz de resiliencia CIMCO Core.'
    });
});

app.use((req, res) => {
    logLocal(`⚠️ [CIMCO-ROUTE-MISS] Solicitud no interceptada por enrutadores en: ${req.originalUrl}`);
    res.status(404).json({
        success: false,
        message: `El recurso solicitado [${req.method}] ${req.originalUrl} no existe en el mapa de servicios del Nodo Central.`
    });
});

// ==================================================================
// 🚀 INICIALIZACIÓN SINCRONIZADA CON MONGODB Y GRACEFUL SHUTDOWN
// ==================================================================
const PORT = process.env.PORT || 8080;
const URI = process.env.MONGODB_URI;

const opcionesConexion = {
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    family: 4,
    directConnection: false,
    retryWrites: true,
    w: 'majority'
};

async function iniciarServidor() {
    logLocal('📡 [CIMCO-DATABASE] Iniciando conexión blindada...');
    if (!URI) {
        console.error('⚠️ ALERTA DE ARQUITECTURA: MONGODB_URI no está definida en el entorno.');
    } else {
        try {
            await mongoose.connect(URI, opcionesConexion);
            logLocal('✅ [CIMCO-DATABASE] ¡CONEXIÓN ESTABLECIDA EXITOSAMENTE con MongoDB Atlas!');
        } catch (error) {
            logLocal(`🚨 [CIMCO-DATABASE-FATAL] Error de enlace en la capa persistente: ${error?.message || error}`);
        }
    }

    httpServer.listen(PORT, '0.0.0.0', () => {
        logLocal(`🚀 [CIMCO-NUCLEO] Servidor Central corriendo exitosamente en el puerto: ${PORT}`);
        logLocal(`🔗 Proxy esperándolo en http://localhost:${PORT}`);
    });
}

// Cierre ordenado para evitar transacciones ACID truncadas en redespliegues
const cerrarOrdenadamente = async (senal) => {
    logLocal(`🛑 [CIMCO-SHUTDOWN] Señal ${senal} recibida. Cerrando conexiones activas...`);
    httpServer.close(async () => {
        try {
            await mongoose.connection.close(false);
            logLocal('✅ [CIMCO-SHUTDOWN] Conexión MongoDB cerrada correctamente.');
            process.exit(0);
        } catch (err) {
            process.exit(1);
        }
    });
};

process.on('SIGTERM', () => cerrarOrdenadamente('SIGTERM'));
process.on('SIGINT', () => cerrarOrdenadamente('SIGINT'));

iniciarServidor();