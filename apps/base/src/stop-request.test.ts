import { describe, expect, it } from 'vitest';
import { createStopRequest } from './stop-request';

describe('关停请求入口', () => {
  it('先请求后接上：接上时补跑一次，之后的请求不再跑', () => {
    const stop = createStopRequest();
    const calls: string[] = [];
    expect(stop.request()).toBe(false);
    expect(stop.request()).toBe(false);
    expect(calls).toEqual([]);

    expect(
      stop.attach(() => {
        calls.push('stop');
      }),
    ).toBe(true);
    expect(calls).toEqual(['stop']);

    expect(stop.request()).toBe(false);
    expect(calls).toEqual(['stop']);
  });

  it('接上后请求：当次直接跑', () => {
    const stop = createStopRequest();
    const calls: string[] = [];
    expect(
      stop.attach(() => {
        calls.push('stop');
      }),
    ).toBe(false);
    expect(calls).toEqual([]);

    expect(stop.request()).toBe(true);
    expect(calls).toEqual(['stop']);
  });

  it('重复请求只跑一次，记下和接上后都一样', () => {
    const stop = createStopRequest();
    const calls: number[] = [];
    expect(stop.request()).toBe(false);
    expect(stop.request()).toBe(false);
    expect(stop.request()).toBe(false);
    expect(calls).toEqual([]);

    expect(
      stop.attach(() => {
        calls.push(calls.length + 1);
      }),
    ).toBe(true);
    expect(stop.request()).toBe(false);
    expect(stop.request()).toBe(false);
    expect(calls).toEqual([1]);
  });
});
