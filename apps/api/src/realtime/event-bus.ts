import { EventEmitter } from 'node:events';

export interface FlagConfigChangedEvent {
  environmentId: string;
  flagKey: string;
  version: number;
}

export interface RealtimeEventMap {
  'flag.changed': [FlagConfigChangedEvent];
}

export class TypedEventBus extends EventEmitter {
  override emit<K extends keyof RealtimeEventMap>(
    eventName: K,
    ...args: RealtimeEventMap[K]
  ): boolean {
    return super.emit(eventName, ...args);
  }

  override on<K extends keyof RealtimeEventMap>(
    eventName: K,
    listener: (...args: RealtimeEventMap[K]) => void,
  ): this {
    return super.on(eventName, listener);
  }

  override off<K extends keyof RealtimeEventMap>(
    eventName: K,
    listener: (...args: RealtimeEventMap[K]) => void,
  ): this {
    return super.off(eventName, listener);
  }
}

export const eventBus = new TypedEventBus();
