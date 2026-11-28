// SemVer ordering is shared by the downloaded-app installer and release tools.
function parts(value) {
  const m =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      value,
    );
  if (!m) throw new Error(`Invalid version: ${value}`);
  return { numbers: m.slice(1, 4).map(Number), pre: m[4]?.split(".") };
}
function compareVersions(a, b) {
  const x = parts(a),
    y = parts(b);
  for (let i = 0; i < 3; i++)
    if (x.numbers[i] !== y.numbers[i])
      return x.numbers[i] > y.numbers[i] ? 1 : -1;
  if (!x.pre || !y.pre) return x.pre ? -1 : y.pre ? 1 : 0;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i],
      q = y.pre[i];
    if (p === undefined || q === undefined)
      return p === q ? 0 : p === undefined ? -1 : 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p),
      qn = /^\d+$/.test(q);
    if (pn && qn) return BigInt(p) > BigInt(q) ? 1 : -1;
    if (pn !== qn) return pn ? -1 : 1;
    return p > q ? 1 : -1;
  }
  return 0;
}
module.exports = {
  compareVersions,
  validVersion: (value) => {
    try {
      parts(value);
      return true;
    } catch {
      return false;
    }
  },
};
