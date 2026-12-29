import path from 'node:path';
import { app } from 'electron';
import { createLogger, format, transports } from 'winston';
import { redactValue } from './util/redact';

// import DailyRotateFile from 'winston-daily-rotate-file';

// The terminal that started the app can close while the app is still running.
// Writing to it then fails with EPIPE, which would crash the app if not handled.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code !== 'EPIPE') {
      throw err;
    }
  });
}

const logsPath = path.join(app.getPath('userData'), 'logs');
console.log('set log path to: ', logsPath);
app.setAppLogsPath(logsPath);
console.log('get Electron log path: ', app.getPath('logs'));
console.log(
  'app log path: ',
  path.join(app.getPath('logs'), 'application-%DATE%.log'),
);

// const combinedTransport: DailyRotateFile = new DailyRotateFile({
//   filename: path.join(app.getPath('logs'), 'application-%DATE%.log'),
//   datePattern: 'YYYY-MM-DD-HH',
//   maxSize: '50m',
//   maxFiles: 1,
// });

const SPLAT = Symbol.for('splat');

/**
 * Hides credentials, tokens and private endpoint details (see
 * util/redact.ts) in every log entry before it is written to disk.
 */
const redactSecrets = format((info) => {
  const entry = info as Record<string | symbol, unknown>;
  const { level, ...rest } = entry as Record<string, unknown>;
  // Redacting the fields as one object also hides sensitive field names.
  Object.assign(entry, redactValue(rest), { level });
  const splat = entry[SPLAT];
  if (Array.isArray(splat)) entry[SPLAT] = splat.map((v) => redactValue(v));
  return info;
});

const defaultFormat = format.combine(
  redactSecrets(),
  format.timestamp(),
  format.prettyPrint(),
);
const logger = createLogger({
  level: 'info',
  format: defaultFormat,
  defaultMeta: { service: 'kind-node-service' },
  transports: [
    //
    // - Write all logs with importance level of `error` or less to `error.log`
    // - Write all logs with importance level of `info` or less to `application.log`
    //
    new transports.File({
      filename: path.join(app.getPath('logs'), 'application.log'),
      level: 'info',
      maxFiles: 3,
      maxsize: 50000000, // 50 MB
    }),
    new transports.File({
      filename: path.join(app.getPath('logs'), 'error.log'),
      level: 'error',
      maxFiles: 3,
      maxsize: 50000000, // 50 MB
    }),
  ],
});

export const autoUpdateLogger = createLogger({
  level: 'info',
  format: defaultFormat,
  defaultMeta: { service: 'auto-updater-service' },
  transports: [
    new transports.File({
      filename: path.join(app.getPath('logs'), 'auto-updater-application.log'),
      level: 'info',
      maxFiles: 3,
      maxsize: 10000000, // 50 MB
    }),
    new transports.File({
      filename: path.join(app.getPath('logs'), 'auto-updater-error.log'),
      level: 'error',
      maxFiles: 3,
      maxsize: 10000000, // 50 MB
    }),
  ],
});

// const gethRotateTransport: DailyRotateFile = new DailyRotateFile({
//   // filename: path.join(app.getPath('logs'), 'geth', 'application-%DATE%.log'),
//   filename: path.join(app.getPath('logs'), 'geth', 'application.log'),
//   // datePattern: 'YYYY-MM-DD-HH',
//   maxSize: '50m',
//   maxFiles: 1,
//   level: 'info',
// });

// const gethErrorRotateTransport: DailyRotateFile = new DailyRotateFile({
//   filename: path.join(app.getPath('logs'), 'geth', 'error-%DATE%.log'),
//   datePattern: 'YYYY-MM-DD-HH',
//   maxSize: '50m',
//   maxFiles: 1,
//   level: 'error',
// });

// gethRotateTransport.on('rotate', (oldFilename, newFilename) => {
//   logger.info(
//     `Rotating geth logs! Old file: ${oldFilename} new file: ${newFilename}`
//   );
// });

//
// If we're not in production then log to the `console` with the format:
// `${info.level}: ${info.message} JSON.stringify({ ...rest }) `
if (process.env.NODE_ENV !== 'production') {
  logger.add(
    new transports.Console({
      format: defaultFormat,
    }),
  );
  autoUpdateLogger.add(
    new transports.Console({
      format: defaultFormat,
    }),
  );
}

export default logger;
