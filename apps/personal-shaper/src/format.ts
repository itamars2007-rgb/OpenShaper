/** Display helpers: centimetres with the shaper's feet-and-inches alongside. */
const CM_PER_IN = 2.54;

/** Inches rounded down to 1/16, as shapers write them (and as OpenShaper shows them). */
export function inchesText(cm: number): string {
  const sixteenths = Math.floor((cm / CM_PER_IN) * 16 + 1e-9);
  const whole = Math.floor(sixteenths / 16);
  let n = sixteenths % 16;
  let d = 16;
  while (n > 0 && n % 2 === 0) {
    n /= 2;
    d /= 2;
  }
  return n === 0 ? `${whole}"` : whole === 0 ? `${n}/${d}"` : `${whole} ${n}/${d}"`;
}

/** Length in feet and inches, e.g. 5' 6". */
export function feetText(cm: number): string {
  const totalIn = Math.floor(cm / CM_PER_IN + 1e-9);
  return `${Math.floor(totalIn / 12)}' ${totalIn % 12}"`;
}
