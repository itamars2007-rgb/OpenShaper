import { describe, expect, it } from 'vitest';
import { feetText, inchesText } from './format';

describe('format', () => {
  it('writes inches in sixteenths, rounded down', () => {
    expect(inchesText(50.8)).toBe('20"');
    expect(inchesText(6.741444)).toBe('2 5/8"');
    expect(inchesText(1.27)).toBe('1/2"');
    expect(inchesText(0)).toBe('0"');
  });

  it('writes lengths in feet and inches', () => {
    expect(feetText(167.6)).toBe(`5' 5"`);
    expect(feetText(170.2)).toBe(`5' 7"`);
    expect(feetText(213.4)).toBe(`7' 0"`);
  });
});
