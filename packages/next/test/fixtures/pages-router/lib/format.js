// A plain utility with no JSX: the loader must return it byte-identical.
export function formatPrice(cents) {
  const sign = cents < 0 ? "-" : "";
  return sign + "$" + (Math.abs(cents) / 100).toFixed(2);
}

export const isCheap = (a, b) => a < b && b > 0;
