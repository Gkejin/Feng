import { describe, expect, it, vi } from 'vitest';
import { STORE_FAULT_MESSAGE_TYPE } from '@feng/contracts';
import { buildStoreFaultMessage, reportStoreFault } from './store-fault';

interface ParentPortLike {
  postMessage(message: unknown): void;
}

const fault = { code: 'SQLITE_IOERR', reason: 'disk I/O error', at: 5 };
const expectedMessage = { type: STORE_FAULT_MESSAGE_TYPE, ...fault };
const expectedLog = '数据盘读写出错，已停下写入：' + fault.code + ' ' + fault.reason;

function withProcessParentPort<T>(parentPort: ParentPortLike | null | undefined, run: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'parentPort');
  Object.defineProperty(process, 'parentPort', {
    configurable: true,
    writable: true,
    value: parentPort,
  });
  try {
    return run();
  } finally {
    if (descriptor) Object.defineProperty(process, 'parentPort', descriptor);
    else Reflect.deleteProperty(process, 'parentPort');
  }
}

describe('buildStoreFaultMessage', () => {
  it('消息格式和契约一致', () => {
    expect(buildStoreFaultMessage(fault)).toEqual(expectedMessage);
  });
});

describe('reportStoreFault', () => {
  it('显式传入 parentPort 时先报给壳，再记日志', () => {
    const order: string[] = [];
    const parentPort = { postMessage: vi.fn(() => order.push('post')) };

    reportStoreFault(fault, () => order.push('log'), parentPort);

    expect(parentPort.postMessage).toHaveBeenCalledWith(expectedMessage);
    expect(order).toEqual(['post', 'log']);
  });

  it('postMessage 抛错时也照样记日志，并把错误留给调用方', () => {
    const writeLog = vi.fn();
    const broken = {
      postMessage: () => {
        throw new Error('通道断了');
      },
    };

    expect(() => reportStoreFault(fault, writeLog, broken)).toThrow('通道断了');
    expect(writeLog).toHaveBeenCalledWith(expectedLog);
  });

  it('显式传 null 时不发消息但仍记日志', () => {
    const writeLog = vi.fn();

    expect(() => reportStoreFault(fault, writeLog, null)).not.toThrow();
    expect(writeLog).toHaveBeenCalledWith(expectedLog);
  });

  it('未显式传通道时从 process.parentPort 取到通道并投递', () => {
    const order: string[] = [];
    const parentPort = { postMessage: vi.fn(() => order.push('post')) };

    withProcessParentPort(parentPort, () => {
      reportStoreFault(fault, () => order.push('log'));
    });

    expect(parentPort.postMessage).toHaveBeenCalledWith(expectedMessage);
    expect(order).toEqual(['post', 'log']);
  });

  it('process 上没有 parentPort 时只记日志，不抛错', () => {
    const writeLog = vi.fn();

    withProcessParentPort(undefined, () => {
      expect(() => reportStoreFault(fault, writeLog)).not.toThrow();
    });
    expect(writeLog).toHaveBeenCalledWith(expectedLog);
  });

  it('process.parentPort 为 null 时走空通道兜底，只记日志', () => {
    const writeLog = vi.fn();

    withProcessParentPort(null, () => {
      expect(() => reportStoreFault(fault, writeLog)).not.toThrow();
    });
    expect(writeLog).toHaveBeenCalledWith(expectedLog);
  });

  it('空通道兜底时写日志抛错，日志错误留给调用方', () => {
    const logError = new Error('日志盘写不进去');

    withProcessParentPort(undefined, () => {
      expect(() =>
        reportStoreFault(fault, () => {
          throw logError;
        }),
      ).toThrow(logError);
    });
  });

  it('写日志抛错时消息已经投递，日志错误留给调用方', () => {
    const order: string[] = [];
    const parentPort = { postMessage: vi.fn(() => order.push('post')) };

    expect(() =>
      reportStoreFault(
        fault,
        () => {
          order.push('log');
          throw new Error('日志盘写不进去');
        },
        parentPort,
      ),
    ).toThrow('日志盘写不进去');
    expect(parentPort.postMessage).toHaveBeenCalledWith(expectedMessage);
    expect(order).toEqual(['post', 'log']);
  });

  it('通道和日志同时抛错时仍尝试两者，并向上抛日志错误', () => {
    const order: string[] = [];
    const broken = {
      postMessage: () => {
        order.push('post');
        throw new Error('通道断了');
      },
    };
    const logError = new Error('日志盘写不进去');

    expect(() =>
      reportStoreFault(
        fault,
        () => {
          order.push('log');
          throw logError;
        },
        broken,
      ),
    ).toThrow(logError);
    expect(order).toEqual(['post', 'log']);
  });

  it('挡板通道换成可用通道后，下一次上报恢复投递', () => {
    const writeLog = vi.fn();
    const broken = {
      postMessage: () => {
        throw new Error('通道断了');
      },
    };
    const recovered = { postMessage: vi.fn() };

    expect(() => reportStoreFault(fault, writeLog, broken)).toThrow('通道断了');
    expect(recovered.postMessage).not.toHaveBeenCalled();
    reportStoreFault(fault, writeLog, recovered);
    expect(recovered.postMessage).toHaveBeenCalledWith(expectedMessage);
    expect(writeLog).toHaveBeenCalledTimes(2);
  });
});
