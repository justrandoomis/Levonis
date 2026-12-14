/**
 * ROUTE CLASSIFICATION — «ملاحظات الفريق», staff notes (migration 0270; DECISIONS row 403;
 * worker/routes/adminStaffNotes.ts; the vocabulary is in ./_types.ts).
 *
 * Operations: any admin who can open the admin, assistants included. A note is staff text about a customer,
 * ticket, chat, trade-in, price report or review; the router reads `staff_notes` and the author's name from
 * `users`, and no cost, price or money column.
 */
import type { RouteClassFile } from './_types';
import { adminStaffNotesRoutes } from '../../worker/routes/adminStaffNotes';

export default {
  family: 'staffNotes',
  mounts: [
    {
      prefix: '/api/admin/notes',
      name: 'adminStaffNotesRoutes',
      router: adminStaffNotesRoutes,
      routes: {
        'GET /': { cls: 'op', path: '/api/admin/notes?subject_type=user&subject_id=u1' },
        'POST /': { cls: 'op', body: { subject_type: 'user', subject_id: 'u1', body: 'route sweep note' } },
        'PATCH /:id': {
          cls: 'op',
          noBody: 'edits the text of a staff note the caller wrote: the empty body is refused (400 NOTE_BODY_REQUIRED) and an invented id answers 404, as the sweep has no note of its own; answers the note only',
        },
        'DELETE /:id': {
          cls: 'op',
          noBody: 'soft-deletes a staff note (author or owner); an invented id answers 404; answers the note id only',
        },
      },
    },
  ],
} satisfies RouteClassFile;
