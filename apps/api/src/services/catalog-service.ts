import type {
  AcademicYear,
  CatalogSubject,
  EducationLevel,
  Faculty,
  Lesson,
  Subject,
  SubjectOutline,
  University,
} from '@plengo/contracts';
import { AppError } from '../lib/app-error.js';
import type { StructureRepository, SubjectFilter } from '../repositories/structure-repository.js';
import { subjectScope, trackScope, type AccessService } from './access-service.js';
import type { UsersRepository } from '../repositories/users-repository.js';
import type { ObjectStorage } from '../storage/storage.js';
import { resolveCollegePath, type CollegePathInput } from './college-path.js';
import { toAcademicYear, toFaculty, toLesson, toSubject, toUnit, toUniversity } from './structure-mappers.js';

/**
 * What students browse (spec §8.9): every level is browsable regardless of the profile level; only
 * active, non-deleted nodes are shown. Outlines carry the student's access to the subject and to each
 * track (§8.6); items inside are flagged individually from Phase 5 on.
 */
export function createCatalogService(deps: {
  repo: StructureRepository;
  usersRepo: UsersRepository;
  storage: ObjectStorage;
  access: AccessService;
  questionCounts: (scope: ReturnType<typeof subjectScope>) => Promise<SubjectOutline['questionCount']>;
  deckCounts: (scope: ReturnType<typeof subjectScope>) => Promise<SubjectOutline['deckCount']>;
  quizCounts: (scope: ReturnType<typeof subjectScope>) => Promise<SubjectOutline['quizCount']>;
  /** Tracks of a subject, supplied by the teacher service (kept separate to avoid a cycle). */
  subjectTracks: (subjectId: string) => Promise<Omit<SubjectOutline['tracks'][number], 'hasAccess'>[]>;
}) {
  const { repo, usersRepo, storage, access, questionCounts, deckCounts, quizCounts, subjectTracks } = deps;
  const notFound = (): never => {
    throw new AppError('NOT_FOUND');
  };

  async function visibleSubject(id: string) {
    return (await repo.getSubject(id, { studentVisible: true })) ?? notFound();
  }

  /** The signed-in user with a signed avatar URL (private bucket, 1 hour). */
  async function me(userId: string) {
    const row = (await usersRepo.getMe(userId)) ?? notFound();
    const { avatar, ...rest } = row;
    const key = avatar?.variants.full?.key;
    return {
      ...rest,
      avatarUrl: avatar && key ? await storage.getSignedGetUrl(avatar.bucket, key, 3600) : null,
    };
  }

  return {
    async levels(): Promise<EducationLevel[]> {
      return (await repo.listLevels()).map((l) => ({
        id: l.id,
        code: l.code,
        nameAr: l.nameAr,
        sortOrder: l.sortOrder,
        isCollege: l.code === 'college',
      }));
    },

    universities: async (): Promise<University[]> =>
      (await repo.listUniversities({ activeOnly: true })).map(toUniversity),

    async faculties(universityId: string): Promise<Faculty[]> {
      const university = await repo.getUniversity(universityId);
      if (!university?.isActive) notFound();
      return (await repo.listFaculties(universityId, { activeOnly: true })).map(toFaculty);
    },

    async academicYears(facultyId: string): Promise<AcademicYear[]> {
      const faculty = await repo.getFaculty(facultyId);
      if (!faculty?.isActive) notFound();
      const university = await repo.getUniversity(faculty!.universityId);
      if (!university?.isActive) notFound();
      return (await repo.listAcademicYears(facultyId, { activeOnly: true })).map(toAcademicYear);
    },

    async subjects(filter: SubjectFilter): Promise<Subject[]> {
      return (await repo.listSubjects(filter, { studentVisible: true })).map((r) => toSubject(r, storage));
    },

    /**
     * The student catalog list: each subject says whether its general content is open to the student
     * (§8.6), from one access snapshot for the whole list.
     */
    async studentSubjects(userId: string, filter: SubjectFilter): Promise<CatalogSubject[]> {
      const [rows, ctx] = await Promise.all([
        repo.listSubjects(filter, { studentVisible: true }),
        access.context(userId),
      ]);
      return rows.map((r) => ({
        ...toSubject(r, storage),
        hasAccess: ctx.scopeAccess(subjectScope(r.id)).hasAccess,
      }));
    },

    async outline(userId: string, subjectId: string): Promise<SubjectOutline> {
      const subject = await visibleSubject(subjectId);
      const [unitRows, lessonRows, tracks, ctx, questionCount, deckCount, quizCount] = await Promise.all([
        repo.listUnits(subjectId),
        repo.listLessons(subjectId),
        subjectTracks(subjectId),
        access.context(userId),
        questionCounts(subjectScope(subjectId)),
        deckCounts(subjectScope(subjectId)),
        quizCounts(subjectScope(subjectId)),
      ]);
      // Hidden units and lessons (and the lessons of a hidden unit) are left out.
      const visibleUnits = unitRows.filter((u) => !u.isHidden);
      const lessons = lessonRows.filter((l) => !l.isHidden).map(toLesson);
      return {
        subject: toSubject(subject, storage),
        units: visibleUnits.map((u) => ({
          ...toUnit(u),
          lessons: lessons.filter((l) => l.unitId === u.id),
        })),
        lessons: lessons.filter((l) => l.unitId === null),
        tracks: tracks.map((t) => ({ ...t, hasAccess: ctx.scopeAccess(trackScope(t.id)).hasAccess })),
        access: ctx.scopeAccess(subjectScope(subjectId)),
        questionCount,
        deckCount,
        quizCount,
      };
    },

    async unit(unitId: string) {
      const unit = (await repo.getUnit(unitId)) ?? notFound();
      if (unit.isHidden) notFound();
      await visibleSubject(unit.subjectId);
      return {
        ...toUnit(unit),
        lessons: (await repo.listLessons(unit.subjectId, unit.id)).filter((l) => !l.isHidden).map(toLesson),
      };
    },

    async lesson(lessonId: string): Promise<Lesson> {
      const lesson = (await repo.getLesson(lessonId)) ?? notFound();
      if (lesson.isHidden || (lesson.unitId && (await repo.getUnit(lesson.unitId))?.isHidden)) notFound();
      await visibleSubject(lesson.subjectId);
      return toLesson(lesson);
    },

    /**
     * Profile level and college path only set defaults; they never restrict browsing (§8.9). Sending
     * the level or any college layer replaces the whole placement: layers not sent become empty.
     */
    me,

    async updateProfile(
      userId: string,
      input: CollegePathInput & {
        fullName?: string | undefined;
        educationLevelId?: string | undefined;
        avatarMediaId?: string | null | undefined;
      },
    ) {
      const current = (await usersRepo.getMe(userId)) ?? notFound();
      const fields: Parameters<UsersRepository['updateProfile']>[1] = {};
      if (input.fullName) fields.fullName = input.fullName;
      if (input.avatarMediaId !== undefined) {
        if (input.avatarMediaId) {
          // Only the student's own processed avatar upload.
          const m = await usersRepo.getMedia(input.avatarMediaId);
          if (!m || m.deletedAt || m.kind !== 'avatar' || m.status !== 'ready' || m.ownerUserId !== userId) {
            throw new AppError('VALIDATION_ERROR', { details: { field: 'avatarMediaId' } });
          }
        }
        fields.avatarMediaId = input.avatarMediaId;
      }

      const collegeGiven =
        input.universityId !== undefined ||
        input.facultyId !== undefined ||
        input.academicYearId !== undefined;
      const levelId = input.educationLevelId ?? current.educationLevelId;
      if (collegeGiven || input.educationLevelId !== undefined) {
        if (!levelId) throw new AppError('VALIDATION_ERROR', { details: { field: 'educationLevelId' } });
        const path = await resolveCollegePath(
          repo,
          levelId,
          {
            universityId: input.universityId ?? null,
            facultyId: input.facultyId ?? null,
            academicYearId: input.academicYearId ?? null,
          },
          { requireActive: true },
        );
        Object.assign(fields, { educationLevelId: levelId, ...path });
      }
      if (Object.keys(fields).length) await usersRepo.updateProfile(userId, fields);
      return me(userId);
    },

    /** Validates a registration's optional level + college path before the account is created. */
    async validateRegistrationPath(levelId: string | undefined, input: CollegePathInput) {
      if (!levelId) {
        if (input.universityId || input.facultyId || input.academicYearId) {
          throw new AppError('VALIDATION_ERROR', { details: { field: 'educationLevelId' } });
        }
        return { universityId: null, facultyId: null, academicYearId: null };
      }
      return resolveCollegePath(repo, levelId, input, { requireActive: true });
    },
  };
}

export type CatalogService = ReturnType<typeof createCatalogService>;
