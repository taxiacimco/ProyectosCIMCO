// Versión Arquitectura: V1.1 - Blindaje de métodos .log() y .debug() para evitar TypeError en producción
/**
 * Ubicación: C:\Users\USUARIO\ProyectosCIMCO\frontend\src\utils\logger.js
 * Misión: Centralizar logs del cliente con compatibilidad completa de métodos (log, info, warn, error, debug).
 */

export const logger = {
  log: (...args) => console.log('[LOG]', ...args),
  info: (...args) => console.log('[INFO]', ...args),
  warn: (...args) => console.warn('[WARN]', ...args),
  error: (...args) => console.error('[ERROR]', ...args),
  debug: (...args) => console.debug('[DEBUG]', ...args)
};

export default logger;