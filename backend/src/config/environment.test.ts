import { describe, expect, it } from 'vitest';
import { isProductionLike } from './environment';

describe('isProductionLike', () => {
  it('solo development y test son entornos de desarrollo', () => {
    expect(isProductionLike({ NODE_ENV: 'development' })).toBe(false);
    expect(isProductionLike({ NODE_ENV: 'test' })).toBe(false);
    expect(isProductionLike({ NODE_ENV: ' Development ' })).toBe(false);
  });

  it('producción, ausente, vacío o mal escrito se tratan como producción', () => {
    for (const NODE_ENV of ['production', '', 'prod', 'develop', undefined]) {
      expect(isProductionLike({ NODE_ENV }), String(NODE_ENV)).toBe(true);
    }
    expect(isProductionLike({})).toBe(true);
  });
});
