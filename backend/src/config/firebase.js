// Versión Arquitectura: V5.2 - Prioridad FIREBASE_SERVICE_ACCOUNT (Render), validación existsSync local y eliminación de falso positivo applicationDefault()
/**
 * Ubicación: C:\Users\Carlos Fuentes\ProyectosCIMCO\backend\src\config\firebase.js
 * Misión: Configuración del Firebase Admin SDK con soporte prioritario para credenciales JSON
 *         en variables de entorno (Render/Producción), fallback seguro a /config/serviceAccountKey.json
 *         (Desarrollo local), conexión directa a Firebase Cloud y auditoría centralizada en Firestore.
 */

import admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { existsSync, readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ==================================================================
// 📐 GOBERNANZA DE RUTAS TOPOLÓGICAS (FIRESTORE_PATHS)
// ==================================================================
export const RUTA_VIAJES_PROD = "artifacts/taxiacimco-app/public/data/viajes";

export const FIRESTORE_PATHS = {
    conductores: 'conductores_activos',
    viajes: 'viajes',
    transacciones: 'transacciones',
    users: 'usuarios',
    wallets: 'billeteras'
};

// 🛡️ CONTROLADORES DE ENTORNO (ANTI-UNDEFINED Y FORZADO A CLOUD REAL)
// Se deshabilitan las anulaciones por emulador local para garantizar la persistencia en Firebase Cloud Real
// process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8085";
// process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:8085";

const projectIdConfig =
    process.env.FIREBASE_PROJECT_ID ||
    process.env.CIMCO_PROJECT_ID ||
    'pelagic-chalice-467818-e1';

if (!admin.apps.length) {
    console.log("📡 [CIMCO-CONFIG] Inicializando Firebase Admin SDK con Credenciales de Producción Cloud...");

    const envServiceAccount =
        process.env.FIREBASE_SERVICE_ACCOUNT ||
        process.env.FIREBASE_SERVICE_ACCOUNT_KEY ||
        null;

    // Prioridad 1: Variable de entorno JSON (Render / Producción)
    if (envServiceAccount) {
        try {
            const serviceAccount = JSON.parse(envServiceAccount);
            if (serviceAccount?.private_key && typeof serviceAccount.private_key === 'string') {
                serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
            }

            admin.initializeApp({
                credential: admin.credential.cert(serviceAccount),
                projectId: serviceAccount.project_id || projectIdConfig
            });
            console.log(`✅ [CIMCO-FIREBASE] Inicializado desde variable de entorno (${serviceAccount.project_id || projectIdConfig}).`);
        } catch (err) {
            console.error(
                "🚨 [CIMCO-FIREBASE-ERROR] Fallo al parsear/inicializar FIREBASE_SERVICE_ACCOUNT:",
                err?.message || err
            );
        }
    } else {
        // Prioridad 2: Archivo físico local (solo si existe en disco)
        const serviceAccountPath =
            process.env.GOOGLE_APPLICATION_CREDENTIALS ||
            resolve(__dirname, '..', '..', 'config', 'serviceAccountKey.json');

        if (existsSync(serviceAccountPath)) {
            try {
                const serviceAccount = JSON.parse(readFileSync(serviceAccountPath, 'utf8'));
                if (serviceAccount?.private_key && typeof serviceAccount.private_key === 'string') {
                    serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
                }

                admin.initializeApp({
                    credential: admin.credential.cert(serviceAccount),
                    projectId: serviceAccount.project_id || projectIdConfig
                });
                console.log(`✅ [CIMCO-FIREBASE] Inicializado desde archivo local (${serviceAccountPath}).`);
            } catch (err) {
                console.error(
                    `🚨 [CIMCO-FIREBASE-ERROR] No se pudo inicializar Firebase Admin SDK desde archivo (${serviceAccountPath}):`,
                    err?.message || err
                );
            }
        } else {
            console.warn(
                `⚠️ [CIMCO-FIREBASE-WARN] Credenciales no disponibles: no se encontró FIREBASE_SERVICE_ACCOUNT ni el archivo (${serviceAccountPath}). Firestore quedará deshabilitado (db = null).`
            );
        }
    }
}

// 📡 Instanciación e Inyección de la base de datos para soporte de doble firma de exportación
export const db = admin.apps.length ? admin.firestore() : null;
export const dbFirestore = db;

/**
 * 💻 HELPER CENTRALIZADO PARA AUDITORÍA EN FIRESTORE
 */
export const registrarTransaccionFirestore = async ({
    idUsuario,
    rol,
    subrol = 'N/A',
    monto,
    saldoAnterior,
    saldoNuevo,
    tipoOperacion,
    autorizadoPor,
    referencia
}) => {
    try {
        if (!dbFirestore) return;
        const coleccionTransacciones = FIRESTORE_PATHS?.transacciones || 'transacciones';

        await dbFirestore.collection(coleccionTransacciones).add({
            idUsuario: String(idUsuario || ''),
            rol: String(rol || '').toLowerCase(),
            subrol: String(subrol || 'N/A').toLowerCase(),
            monto: Number(monto || 0),
            saldoAnterior: Number(saldoAnterior || 0),
            saldoNuevo: Number(saldoNuevo || 0),
            tipoOperacion: String(tipoOperacion || 'DESCONOCIDO').toUpperCase(),
            autorizadoPor: String(autorizadoPor || 'SISTEMA'),
            referencia: referencia || `TRX-${Date.now()}`,
            timestamp: FieldValue.serverTimestamp()
        });
        
    } catch (error) {
        console.warn("⚠️ [CIMCO-FIRESTORE-AUDIT-WARN] Error registrando auditoría de transacción:", error?.message || error);
    }
};

export default {
    db,
    dbFirestore,
    FIRESTORE_PATHS,
    RUTA_VIAJES_PROD,
    registrarTransaccionFirestore
};