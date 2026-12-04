import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createFlashcardImportService } from '../services/flashcard-import-service.js';

/** Writes the flashcard import templates the admin serves into docs/templates (kept in the repo). */
const templates = createFlashcardImportService({} as never);
for (const format of ['xlsx', 'csv'] as const) {
  const out = fileURLToPath(
    new URL(`../../../../docs/templates/flashcards_import_template.${format}`, import.meta.url),
  );
  writeFileSync(out, templates.template(format).body);
  console.log(`wrote ${out}`);
}
