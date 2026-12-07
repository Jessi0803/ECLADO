// Expiration values are Taiwan calendar dates, not UTC timestamps.
export function formatShoppingCreditDate(value) {
  const [year, month, day] = value.split('-');
  return `${year}/${Number(month)}/${Number(day)}`;
}
