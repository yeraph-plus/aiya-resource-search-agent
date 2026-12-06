export const MEDIA = ['anime', 'film', 'series', 'game', 'comic', 'book', 'audio', 'gallery', 'software', 'live', 'doujin'];
// R3-H: one flat tag layer (resource forms). It replaces the former task / resourceKind / delivery triple.
export const FORMS = ['info', 'official', 'full_work', 'subtitle', 'patch', 'mod', 'collection', 'play', 'magnet', 'netdisk', 'store'];
const strings = (items?: string[]) => ({ type: 'array', items: { type: 'string', ...(items ? { enum: items } : {}), minLength: 1, maxLength: 100 }, maxItems: 10, uniqueItems: true });
export const INTENT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['subject', 'mediaTypes', 'forms', 'constraints', 'needsClarification', 'claims'],
  properties: {
    subject: { type: 'string', maxLength: 160 }, mediaTypes: strings(MEDIA),
    forms: { type: 'array', items: { type: 'string', enum: FORMS, minLength: 1, maxLength: 100 }, maxItems: 4, uniqueItems: true },
    constraints: {
      type: 'object', additionalProperties: false,
      required: ['season', 'year', 'platform', 'language', 'siteScope', 'siteIds', 'excludedSiteIds'],
      properties: {
        season: { type: ['integer', 'null'], minimum: 1, maximum: 999 },
        year: { type: ['integer', 'null'], minimum: 1000, maximum: 9999 },
        platform: { type: ['string', 'null'], minLength: 1, maxLength: 60 },
        language: { type: ['string', 'null'], minLength: 1, maxLength: 60 },
        siteScope: { type: 'string', enum: ['any', 'prefer', 'only'] },
        siteIds: strings(), excludedSiteIds: strings(),
      },
    },
    needsClarification: { type: 'boolean' },
    claims: { type: 'array', maxItems: 24, items: {
      type: 'object', additionalProperties: false, required: ['field', 'userTurn', 'quote'],
      properties: { field: { type: 'string', enum: ['mediaTypes', 'forms', 'constraints.season', 'constraints.year', 'constraints.platform', 'constraints.language', 'constraints.siteScope', 'constraints.siteIds', 'constraints.excludedSiteIds'] }, userTurn: { type: 'integer', minimum: 0, maximum: 39 }, quote: { type: 'string', minLength: 1, maxLength: 300 } },
    } },
  },
};
export type Intent = { subject: string; mediaTypes: string[]; forms: string[]; constraints: { season: number | null; year: number | null; platform: string | null; language: string | null; siteScope: string; siteIds: string[]; excludedSiteIds: string[] }; needsClarification: boolean; claims: {field: string; userTurn: number; quote: string}[] };
export type Message = {role: string; content: string; [key: string]: unknown};
export type Source = {id: string; enabled: boolean; mediaTypes: string[]; forms: string[]; general: boolean; priority: number; access: string; engine?: string};
export type Hit = {id: string; title: string; url: string; sourceId: string; level: string; fields: Record<string, unknown>; forms: string[]; aliases?: string[]; workId?: string; originId?: string; observations?: {id: string; sourceId: string; level: string; originId?: string}[]};

// A small validator for the schema vocabulary used here, not a general JSON Schema implementation.
export function schemaErrors(value: unknown, schema: any, path = '$'): string[] {
  const errors: string[] = [];
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const matches = (t: string) => t === 'null' ? value === null : t === 'array' ? Array.isArray(value) : t === 'integer' ? Number.isInteger(value) : t === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value) : typeof value === t;
  if (!types.some(matches)) return [`${path}: invalid type`];
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: invalid enum`);
  if (typeof value === 'string' && (value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity))) errors.push(`${path}: invalid length`);
  if (typeof value === 'number' && (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))) errors.push(`${path}: out of range`);
  if (Array.isArray(value)) {
    if (value.length > (schema.maxItems ?? Infinity)) errors.push(`${path}: too many items`);
    if (schema.uniqueItems && new Set(value.map(x => JSON.stringify(x))).size !== value.length) errors.push(`${path}: duplicate items`);
    value.forEach((v, i) => errors.push(...schemaErrors(v, schema.items, `${path}[${i}]`)));
  } else if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!Object.hasOwn(obj, key)) errors.push(`${path}.${key}: required`);
    for (const [key, val] of Object.entries(obj)) {
      if (!Object.hasOwn(schema.properties ?? {}, key)) { if (schema.additionalProperties === false) errors.push(`${path}.${key}: unknown field`); }
      else errors.push(...schemaErrors(val, schema.properties[key], `${path}.${key}`));
    }
  }
  return errors;
}
export function validateIntent(value: unknown, messages?: Message[]): Intent {
  const errors = schemaErrors(value, INTENT_SCHEMA);
  if (errors.length) throw new Error(errors.join('; '));
  const intent = structuredClone(value) as Intent;
  const c = intent.constraints;
  if (!intent.subject.trim() && !intent.needsClarification) throw new Error('empty subject requires clarification');
  if (c.siteScope !== 'any' && !c.siteIds.length) throw new Error('siteScope requires siteIds');
  if (c.siteScope === 'any' && c.siteIds.length) throw new Error('any scope must not include siteIds');
  if (c.siteIds.some(id => c.excludedSiteIds.includes(id))) throw new Error('contradictory source constraints');
  if (messages) {
    const users = messages.filter(m => m.role === 'user');
    for (const claim of intent.claims) if (!users[claim.userTurn]?.content.includes(claim.quote)) throw new Error('claim quote is not in the referenced user turn');
    for (const key of ['season', 'year', 'platform', 'language', 'siteIds', 'excludedSiteIds']) {
      const val = c[key as keyof typeof c];
      if (val !== null && (!Array.isArray(val) || val.length) && !intent.claims.some(x => x.field === `constraints.${key}`)) throw new Error(`missing user evidence for ${key}`);
    }
    if (intent.mediaTypes.length && !intent.claims.some(x => x.field === 'mediaTypes')) throw new Error('missing user evidence for mediaTypes');
    if (intent.forms.length && !intent.claims.some(x => x.field === 'forms')) throw new Error('missing user evidence for forms');
    if (c.siteScope !== 'any' && !intent.claims.some(x => x.field === 'constraints.siteScope')) throw new Error('missing user evidence for siteScope');
  }
  return intent;
}
export function parseJson(text: string): unknown {
  const clean = text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1');
  return JSON.parse(clean);
}
