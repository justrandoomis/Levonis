import { badRequest, int, oneOf, str } from './http';
import { normalizeGovernorate } from './iraqGovernorates';
import { ENTRY_NOTE_PREFIX } from './requestBudget';

export const ASSISTANT_ENTRY = ENTRY_NOTE_PREFIX + 'assistant:';

function objectOnly(raw: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(key => !allowed.includes(key))) {
    throw badRequest('Invalid print brief', 'INVALID_PRINT_BRIEF');
  }
  return raw as Record<string, unknown>;
}

function single(raw: unknown, allowed: readonly string[]) {
  if (!Array.isArray(raw) || raw.length !== 1) throw badRequest('Expected a single part, material and colour', 'INVALID_PRINT_BRIEF');
  return objectOnly(raw[0], allowed);
}

const empty = (v: unknown) => v === undefined || (Array.isArray(v) && v.length === 0);

/**
 * The bot can only propose one unaddressed print job. Files, links, audience
 * changes, extra parts and publication all belong to the owner's editor.
 * saveDraft still applies the editor's field, date and model validation.
 */
export function assistantSeed(raw: unknown): Record<string, unknown> {
  const brief = objectOnly(raw, [
    'schema_version', 'title', 'description', 'quantity', 'quality', 'parts', 'sources',
    'customer_notes', 'governorate', 'delivery_pref', 'deadline', 'budget_iqd', 'budget_visible',
  ]);
  if (brief.schema_version !== 3 || !empty(brief.sources) ||
      (brief.budget_visible !== undefined && brief.budget_visible !== false)) {
    throw badRequest('Assistant drafts start without files and with a private budget', 'INVALID_PRINT_BRIEF');
  }
  const title = str(brief.title, 'title', { min: 4, max: 140 });
  const description = str(brief.description, 'description', { min: 10, max: 6000 });
  const quantity = int(brief.quantity, 'quantity', { min: 1, max: 10000 });
  const quality = oneOf(brief.quality ?? 'standard', 'quality', ['draft', 'standard', 'fine', 'ultra']);
  const governorate = normalizeGovernorate(brief.governorate);
  if (brief.governorate && !governorate) throw badRequest('Unknown governorate', 'INVALID_PRINT_BRIEF');
  if (brief.delivery_pref !== undefined) oneOf(brief.delivery_pref, 'delivery_pref', ['', 'delivery', 'pickup']);
  const part = single(brief.parts, [
    'name', 'quantity', 'process', 'stated_dimensions_mm', 'measured_file_id', 'notes', 'assembly_notes', 'source_ids', 'materials',
  ]);
  if (!empty(part.source_ids) || part.measured_file_id != null || part.quantity !== 1) {
    throw badRequest('Only a single part without files is allowed', 'INVALID_PRINT_BRIEF');
  }
  oneOf(part.process, 'process', ['fdm', 'resin', 'unsure']);
  if (part.stated_dimensions_mm != null) objectOnly(part.stated_dimensions_mm, ['x', 'y', 'z']);
  const material = single(part.materials, ['material_id', 'colors', 'finish', 'region_reference', 'requirements']);
  str(material.material_id, 'material_id', { min: 1, max: 60 });
  const colour = single(material.colors, ['mode', 'hex', 'label']);
  oneOf(colour.mode, 'mode', ['any', 'custom', 'catalogue']);
  return { ...brief, title, description, quantity, quality, governorate, sources: [], budget_visible: false };
}
