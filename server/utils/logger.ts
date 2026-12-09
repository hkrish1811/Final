import { redactPii } from './pii-redactor.ts';

type LogLevel = 'info' | 'warn' | 'error';

function emit(level: LogLevel, message: string, context?: Record<string, unknown>): void {
  if (process.env.NODE_ENV === 'test' && level === 'info') {
    return;
  }
  const payload = {
    timestamp: new Date().toISOString(),
    level,
    message: redactPii(message),
    ...(context ? { context: redactPii(context) } : {}),
  };
  const serialized = JSON.stringify(payload);
  if (level === 'error') {
    console.error(serialized);
  } else if (level === 'warn') {
    console.warn(serialized);
  } else {
    console.log(serialized);
  }
}

export const logger = {
  info(message: string, context?: Record<string, unknown>): void {
    emit('info', message, context);
  },
  warn(message: string, context?: Record<string, unknown>): void {
    emit('warn', message, context);
  },
  error(message: string, context?: Record<string, unknown>): void {
    emit('error', message, context);
  },
};
