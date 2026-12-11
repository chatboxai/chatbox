import { type ClassValue, clsx } from 'clsx'
import dayjs from 'dayjs'
import { getDefaultStore } from 'jotai'
import { twMerge } from 'tailwind-merge'
import { initLogAtom } from '@/stores/atoms/utilAtoms'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function getLogger(logId: string) {
  const serializeArg = (arg: unknown): string => {
    if (arg instanceof Error) {
      return JSON.stringify({
        name: arg.name,
        message: arg.message,
        stack: arg.stack,
      })
    }
    if (typeof arg === 'string') {
      return arg
    }
    if (arg === undefined) {
      return 'undefined'
    }
    if (arg === null) {
      return 'null'
    }
    if (typeof arg === 'object') {
      try {
        return JSON.stringify(arg)
      } catch (_error) {
        return String(arg)
      }
    }
    return String(arg)
  }

  // const logger = log.create({ logId })
  // logger.transports.console.format = '{h}:{i}:{s}.{ms} › [{logId}] › {text}'
  // return logger
  return {
    log(level: string, ...args: unknown[]) {
      const store = getDefaultStore()
      const now = dayjs().format('HH:mm:ss.SSS')
      const message = args.map((arg) => serializeArg(arg)).join(' ')
      store.set(initLogAtom, [...store.get(initLogAtom), `[${now}][${logId}] ${message}`])
      import('@/platform')
        .then(({ default: platform }) => platform.appLog(level, message))
        .catch((e) => {
          console.error('Failed to send log to main process', e)
        })
    },
    info(...args: unknown[]) {
      this.log('info', ...args)
    },
    warn(...args: unknown[]) {
      this.log('warn', ...args)
    },
    error(...args: unknown[]) {
      this.log('error', ...args)
    },
    debug(...args: unknown[]) {
      console.debug('debug', ...args)
    },
  }
}
