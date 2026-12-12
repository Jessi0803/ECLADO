import { expect, test } from '@playwright/test';
import { getProfessionalOrderProgress, hasProfessionalOrderRules, getProfessionalShoppingNotice } from '../src/domain/memberShopping.js';
import { calculateShipping } from '../src/domain/shipping.js';

test('內部人員可低於 NT$5,000 下單並享固定免運', () => {
  const staff = { role: 'staff' };
  for (const amount of [1, 4500, 4999, 5000, 15000]) {
    const progress = getProfessionalOrderProgress(amount, staff, { id: 'group', effectiveTotal: 20000 });
    expect(progress).toMatchObject({ eligible: true, freeShipping: true, remaining: 0 });
    expect(progress?.additionalOrder).toBeUndefined();
    expect(calculateShipping([{ id: 1 }], staff, amount)).toBe(0);
  }
  expect(hasProfessionalOrderRules(staff)).toBe(false);
  expect(getProfessionalShoppingNotice(staff)).toMatchObject({ fixedFreeShipping: true });
  expect(getProfessionalShoppingNotice(staff)?.minimum).toBeUndefined();
  for (const role of ['pro', 'instructor', 'distributor']) {
    expect(getProfessionalOrderProgress(4999, { role })?.eligible).toBe(false);
  }
  expect(getProfessionalOrderProgress(4999, {role:'consumer'})).toBeNull();
  expect(getProfessionalOrderProgress(100, {role:'instructor'}, {id:'group',effectiveTotal:5000})?.eligible).toBe(true);
});
