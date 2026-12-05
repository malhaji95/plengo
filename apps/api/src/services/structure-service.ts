import type { AcademicYear, AdminLesson, AdminUnit, Faculty, Subject, University } from '@plengo/contracts';
import type { Db } from '@plengo/db';
import { AppError } from '../lib/app-error.js';
import type {
  OrderedTableName,
  SiblingScope,
  StructureRepository,
} from '../repositories/structure-repository.js';
import type { ObjectStorage } from '../storage/storage.js';
import type { AuditService } from './audit-service.js';
import { resolveCollegePath, type CollegePathInput } from './college-path.js';
import {
  toAcademicYear,
  toAdminLesson,
  toAdminUnit,
  toFaculty,
  toSubject,
  toUniversity,
} from './structure-mappers.js';

export interface AdminActor {
  adminId: string;
  ip: string | null;
}

type Patch<T> = { [K in keyof T]?: T[K] | undefined };

/** Postgres unique violation on a `*_code_live_idx` / `*_slug_live_idx` index → CODE_TAKEN. */
function rethrowCodeTaken(err: unknown): never {
  const pg = ((err as { cause?: unknown }).cause ?? err) as { code?: string; constraint?: string };
  if (pg.code === '23505' && /_(code|slug)_live_idx$/.test(pg.constraint ?? ''))
    throw new AppError('CODE_TAKEN');
  throw err;
}

export async function guardCode<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (err) {
    rethrowCodeTaken(err);
  }
}

export const RESOURCE: Record<OrderedTableName, string> = {
  teachers: 'teacher',
  teacherTracks: 'teacher_track',
  universities: 'university',
  faculties: 'faculty',
  academicYears: 'academic_year',
  subjects: 'subject',
  units: 'unit',
  lessons: 'lesson',
};

/**
 * Admin management of the education structure (spec §6, §26.2). Deletes are soft and are refused
 * while live children exist; every change is audited (spec §32).
 */
export function createStructureService(deps: {
  db: Db;
  repo: StructureRepository;
  audit: AuditService;
  storage: ObjectStorage;
}) {
  const { db, repo, audit, storage } = deps;

  const record = (actor: AdminActor, name: OrderedTableName, verb: string, id: string, metadata = {}) =>
    audit.record({
      actorAdminId: actor.adminId,
      action: `structure.${RESOURCE[name]}.${verb}`,
      resourceType: RESOURCE[name],
      resourceId: id,
      metadata,
      ip: actor.ip,
    });

  function notFound(): never {
    throw new AppError('NOT_FOUND');
  }

  async function create<N extends OrderedTableName>(
    actor: AdminActor,
    name: N,
    scope: SiblingScope,
    values: Parameters<StructureRepository['insertRow']>[1],
  ) {
    const row = await guardCode(() =>
      db.transaction(async (tx) => {
        const sortOrder = await repo.nextSortOrder(name, scope, tx);
        return repo.insertRow(name, { ...values, sortOrder } as never, tx);
      }),
    );
    await record(actor, name, 'created', row.id, { code: (row as { code: string }).code });
    return row as ReturnType<StructureRepository['insertRow']> extends Promise<infer R> ? R : never;
  }

  async function update<N extends OrderedTableName>(
    actor: AdminActor,
    name: N,
    id: string,
    values: Record<string, unknown>,
  ) {
    const row = await guardCode(() => repo.updateRow(name, id, values as never));
    if (!row) notFound();
    await record(actor, name, 'updated', id, { fields: Object.keys(values) });
    return row;
  }

  async function remove(actor: AdminActor, name: OrderedTableName, id: string) {
    // Lessons and tracks have no children yet; content (Phase 5+) will add checks for them.
    if (await repo.isInUse(name, id)) {
      throw new AppError('RESOURCE_IN_USE');
    }
    if (!(await repo.softDelete(name, id))) notFound();
    await record(actor, name, 'deleted', id);
    return { deleted: true };
  }

  /** `ids` must be exactly the live siblings of one scope, in their new order. */
  async function reorder(actor: AdminActor, name: OrderedTableName, ids: string[]) {
    if (new Set(ids).size !== ids.length)
      throw new AppError('VALIDATION_ERROR', { details: { reason: 'duplicate_ids' } });
    await db.transaction(async (tx) => {
      const scopes = await repo.scopesOf(name, ids, tx);
      if (scopes.length !== ids.length) notFound();
      const scope = scopes[0]!;
      const key = JSON.stringify(scope);
      if (scopes.some((s) => JSON.stringify(s) !== key)) {
        throw new AppError('VALIDATION_ERROR', { details: { reason: 'mixed_parents' } });
      }
      const siblings = await repo.siblingIds(name, scope, tx);
      if (siblings.length !== ids.length) {
        throw new AppError('VALIDATION_ERROR', { details: { reason: 'incomplete_order' } });
      }
      await repo.setSortOrders(name, ids, tx);
    });
    await record(actor, name, 'reordered', ids[0]!, { count: ids.length });
    return { reordered: true };
  }

  const assertCover = (coverMediaId: string | null | undefined) =>
    assertReadyImage(repo, coverMediaId, 'cover', 'coverMediaId');

  async function subjectOrFail(id: string) {
    return (await repo.getSubject(id, { studentVisible: false })) ?? notFound();
  }

  return {
    // Shared with the teacher service so all ordered entities behave the same way.
    create,
    update,

    // ---- levels (fixed set; rename and reorder only) ----
    async updateLevel(
      actor: AdminActor,
      id: string,
      fields: { nameAr?: string | undefined; sortOrder?: number | undefined },
    ) {
      const row = await repo.updateLevel(id, fields);
      if (!row) notFound();
      await audit.record({
        actorAdminId: actor.adminId,
        action: 'structure.level.updated',
        resourceType: 'education_level',
        resourceId: id,
        metadata: { fields: Object.keys(fields) },
        ip: actor.ip,
      });
      return row;
    },

    // ---- universities ----
    listUniversities: async (): Promise<University[]> =>
      (await repo.listUniversities({ activeOnly: false })).map(toUniversity),

    async createUniversity(
      actor: AdminActor,
      input: { code: string; nameAr: string; isActive?: boolean | undefined },
    ) {
      return toUniversity((await create(actor, 'universities', {}, input)) as never);
    },

    async updateUniversity(
      actor: AdminActor,
      id: string,
      input: Patch<{ code: string; nameAr: string; isActive: boolean }>,
    ) {
      return toUniversity((await update(actor, 'universities', id, input)) as never);
    },

    // ---- faculties ----
    async listFaculties(universityId: string): Promise<Faculty[]> {
      return (await repo.listFaculties(universityId, { activeOnly: false })).map(toFaculty);
    },

    async createFaculty(
      actor: AdminActor,
      input: { universityId: string; code: string; nameAr: string; isActive?: boolean | undefined },
    ) {
      if (!(await repo.getUniversity(input.universityId))) {
        throw new AppError('VALIDATION_ERROR', { details: { field: 'universityId' } });
      }
      return toFaculty(
        (await create(actor, 'faculties', { universityId: input.universityId }, input)) as never,
      );
    },

    async updateFaculty(
      actor: AdminActor,
      id: string,
      input: Patch<{ code: string; nameAr: string; isActive: boolean }>,
    ) {
      return toFaculty((await update(actor, 'faculties', id, input)) as never);
    },

    // ---- academic years ----
    async listAcademicYears(facultyId: string): Promise<AcademicYear[]> {
      return (await repo.listAcademicYears(facultyId, { activeOnly: false })).map(toAcademicYear);
    },

    async createAcademicYear(
      actor: AdminActor,
      input: { facultyId: string; code: string; nameAr: string; isActive?: boolean | undefined },
    ) {
      if (!(await repo.getFaculty(input.facultyId))) {
        throw new AppError('VALIDATION_ERROR', { details: { field: 'facultyId' } });
      }
      return toAcademicYear(
        (await create(actor, 'academicYears', { facultyId: input.facultyId }, input)) as never,
      );
    },

    async updateAcademicYear(
      actor: AdminActor,
      id: string,
      input: Patch<{ code: string; nameAr: string; isActive: boolean }>,
    ) {
      return toAcademicYear((await update(actor, 'academicYears', id, input)) as never);
    },

    // ---- subjects ----
    async listSubjects(filter: {
      levelId?: string | undefined;
      universityId?: string | undefined;
      facultyId?: string | undefined;
      academicYearId?: string | undefined;
    }): Promise<Subject[]> {
      return (await repo.listSubjects(filter, { studentVisible: false })).map((r) => toSubject(r, storage));
    },

    async getSubject(id: string): Promise<Subject> {
      return toSubject(await subjectOrFail(id), storage);
    },

    async createSubject(
      actor: AdminActor,
      input: CollegePathInput & {
        educationLevelId: string;
        code: string;
        nameAr: string;
        description?: string | null | undefined;
        coverMediaId?: string | null | undefined;
        isActive?: boolean | undefined;
      },
    ): Promise<Subject> {
      const path = await resolveCollegePath(repo, input.educationLevelId, input, { requireActive: false });
      await assertCover(input.coverMediaId);
      const row = await create(
        actor,
        'subjects',
        { educationLevelId: input.educationLevelId, ...path },
        {
          educationLevelId: input.educationLevelId,
          ...path,
          code: input.code,
          nameAr: input.nameAr,
          description: input.description ?? null,
          coverMediaId: input.coverMediaId ?? null,
          isActive: input.isActive ?? true,
        },
      );
      return toSubject((await repo.getSubject(row.id, { studentVisible: false }))!, storage);
    },

    async updateSubject(
      actor: AdminActor,
      id: string,
      input: CollegePathInput & {
        educationLevelId?: string | undefined;
        code?: string | undefined;
        nameAr?: string | undefined;
        description?: string | null | undefined;
        coverMediaId?: string | null | undefined;
        isActive?: boolean | undefined;
      },
    ): Promise<Subject> {
      const current = await subjectOrFail(id);
      const values: Record<string, unknown> = {};
      // Sending the level or any college layer replaces the whole placement; layers not sent (or
      // null) become empty, and the deepest given layer determines the ones above it.
      const collegeGiven =
        input.universityId !== undefined ||
        input.facultyId !== undefined ||
        input.academicYearId !== undefined;
      const levelId = input.educationLevelId ?? current.educationLevelId;
      if (collegeGiven || input.educationLevelId !== undefined) {
        const path = await resolveCollegePath(
          repo,
          levelId,
          {
            universityId: input.universityId ?? null,
            facultyId: input.facultyId ?? null,
            academicYearId: input.academicYearId ?? null,
          },
          { requireActive: false },
        );
        const moved =
          levelId !== current.educationLevelId ||
          path.universityId !== current.universityId ||
          path.facultyId !== current.facultyId ||
          path.academicYearId !== current.academicYearId;
        if (moved) {
          Object.assign(values, { educationLevelId: levelId, ...path });
          // A subject moved to other siblings goes to the end of their order.
          values.sortOrder = await repo.nextSortOrder('subjects', { educationLevelId: levelId, ...path });
        }
      }
      if (input.coverMediaId !== undefined) {
        await assertCover(input.coverMediaId);
        values.coverMediaId = input.coverMediaId;
      }
      for (const key of ['code', 'nameAr', 'description', 'isActive'] as const) {
        if (input[key] !== undefined) values[key] = input[key];
      }
      await update(actor, 'subjects', id, values);
      return toSubject((await repo.getSubject(id, { studentVisible: false }))!, storage);
    },

    // ---- units ----
    async listUnits(subjectId: string): Promise<AdminUnit[]> {
      return (await repo.listUnits(subjectId)).map(toAdminUnit);
    },

    async createUnit(actor: AdminActor, input: { subjectId: string; code: string; titleAr: string }) {
      if (!(await repo.getSubject(input.subjectId, { studentVisible: false }))) {
        throw new AppError('VALIDATION_ERROR', { details: { field: 'subjectId' } });
      }
      return toAdminUnit((await create(actor, 'units', { subjectId: input.subjectId }, input)) as never);
    },

    async updateUnit(
      actor: AdminActor,
      id: string,
      input: Patch<{ code: string; titleAr: string; isHidden: boolean }>,
    ) {
      return toAdminUnit((await update(actor, 'units', id, input)) as never);
    },

    // ---- lessons ----
    async listLessons(subjectId: string, unitId?: string): Promise<AdminLesson[]> {
      return (await repo.listLessons(subjectId, unitId)).map(toAdminLesson);
    },

    async createLesson(
      actor: AdminActor,
      input: { subjectId: string; unitId?: string | null | undefined; code: string; titleAr: string },
    ) {
      if (!(await repo.getSubject(input.subjectId, { studentVisible: false }))) {
        throw new AppError('VALIDATION_ERROR', { details: { field: 'subjectId' } });
      }
      const unitId = input.unitId ?? null;
      await assertUnitInSubject(unitId, input.subjectId);
      return toAdminLesson(
        (await create(
          actor,
          'lessons',
          { subjectId: input.subjectId, unitId },
          { ...input, unitId },
        )) as never,
      );
    },

    async updateLesson(
      actor: AdminActor,
      id: string,
      input: Patch<{ unitId: string | null; code: string; titleAr: string; isHidden: boolean }>,
    ) {
      const lesson = (await repo.getLesson(id)) ?? notFound();
      const values: Record<string, unknown> = { ...input };
      if (input.unitId !== undefined && input.unitId !== lesson.unitId) {
        await assertUnitInSubject(input.unitId, lesson.subjectId);
        // Moving to another unit appends the lesson at the end of its new siblings.
        values.sortOrder = await repo.nextSortOrder('lessons', {
          subjectId: lesson.subjectId,
          unitId: input.unitId,
        });
      }
      const moved = input.unitId !== undefined && input.unitId !== lesson.unitId;
      const row = await update(actor, 'lessons', id, values);
      if (moved) await repo.relocateLessonContent(id, input.unitId ?? null);
      return toAdminLesson(row as never);
    },

    // ---- shared ----
    remove,
    reorder,
  };

  async function assertUnitInSubject(unitId: string | null, subjectId: string) {
    if (!unitId) return;
    const unit = await repo.getUnit(unitId);
    // spec §6.1: a lesson's unit must belong to the same subject (also enforced by a composite FK).
    if (!unit || unit.subjectId !== subjectId) {
      throw new AppError('VALIDATION_ERROR', { details: { field: 'unitId', reason: 'other_subject' } });
    }
  }
}

export type StructureService = ReturnType<typeof createStructureService>;

/** An uploaded image may be attached only once processed, and only for its intended kind. */
export async function assertReadyImage(
  repo: StructureRepository,
  mediaId: string | null | undefined,
  kind: 'cover' | 'teacher',
  field: string,
) {
  if (!mediaId) return;
  const media = await repo.getCoverMedia(mediaId);
  if (!media || media.deletedAt || media.kind !== kind || media.status !== 'ready') {
    throw new AppError('VALIDATION_ERROR', { details: { field } });
  }
}
