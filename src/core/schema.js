// Small JSON-schema check for action arguments: type, enum, required, min/max, lengths, pattern, items. Unknown keys are refused.
const typeOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : Number.isInteger(v) ? 'integer' : typeof v);

export function validate(schema, value, at = 'args') {
  if (!schema) return null;
  const types = [].concat(schema.type ?? []);
  const got = typeOf(value);
  if (types.length && !types.includes(got) && !(got === 'integer' && types.includes('number'))) return `${at}: expected ${types.join('/')}`;
  if (schema.enum && !schema.enum.includes(value)) return `${at}: must be one of ${schema.enum.join(', ')}`;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return `${at}: not a number`;
    if (schema.minimum !== undefined && value < schema.minimum) return `${at}: minimum ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${at}: maximum ${schema.maximum}`;
  }
  if (typeof value === 'string') {
    if (value.length > (schema.maxLength ?? 2000)) return `${at}: too long`;
    if (value.length < (schema.minLength ?? 0)) return `${at}: too short`;
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return `${at}: wrong format`;
  }
  if (got === 'array') {
    if (value.length > (schema.maxItems ?? 100)) return `${at}: too many items`;
    if (value.length < (schema.minItems ?? 0)) return `${at}: too few items`;
    for (let i = 0; i < value.length; i++) { const e = validate(schema.items, value[i], `${at}[${i}]`); if (e) return e; }
  }
  if (got === 'object') {
    const props = schema.properties ?? {};
    for (const k of schema.required ?? []) if (!Object.hasOwn(value, k)) return `${at}.${k}: required`;
    for (const [k, v] of Object.entries(value)) {
      if (!Object.hasOwn(props, k)) { if (schema.additionalProperties === true) continue; return `${at}.${k}: unknown`; }
      const e = validate(props[k], v, `${at}.${k}`);
      if (e) return e;
    }
  }
  return null;
}
