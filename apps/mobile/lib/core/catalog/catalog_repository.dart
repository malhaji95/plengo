import 'dart:convert';

import '../api/api_client.dart';
import '../api/api_exception.dart';
import '../api/generated/export.dart';
import '../db/app_database.dart';

/// Which subjects to list: a level plus an optional college filter (spec §6, §8.9).
typedef SubjectQuery = ({String levelId, String? universityId, String? facultyId, String? academicYearId});

/// A student's placement: level plus the optional University → Faculty → Year layers.
typedef Placement = ({String levelId, String? universityId, String? facultyId, String? academicYearId});

/// Read access to the education structure, and the student's own placement.
class CatalogRepository {
  CatalogRepository(this.client, {this.db});

  final ApiClient client;

  /// Where the last subject lists and outlines are kept, so screens that work from downloaded packs
  /// (spec §22, e.g. رسمات العلوم) can still show the subject's units and lessons offline. Cleared on
  /// logout with the rest of the local data.
  final AppDatabase? db;

  /// [load] from the server, remembered under [key]; when the server cannot be reached, the
  /// remembered copy (if any) instead of the network error.
  Future<T> _cached<T>(String key, Future<T> Function() load, T Function(Object? json) read) async {
    try {
      final value = await guardApi(load);
      await db?.setValue(key, jsonEncode(value));
      return value;
    } on ApiException catch (e) {
      if (e.code != 'NETWORK_ERROR' || db == null) rethrow;
      final json = await db!.getValue(key);
      if (json == null) rethrow;
      return read(jsonDecode(json));
    }
  }

  Future<List<EducationLevel>> levels() => guardApi(() async => (await client.api.structure.listLevels()).data);

  Future<List<University>> universities() => guardApi(() async => (await client.api.structure.listUniversities()).data);

  Future<List<Faculty>> faculties(String universityId) =>
      guardApi(() async => (await client.api.structure.listFaculties(universityId: universityId)).data);

  Future<List<AcademicYear>> academicYears(String facultyId) =>
      guardApi(() async => (await client.api.structure.listAcademicYears(facultyId: facultyId)).data);

  Future<List<CatalogSubject>> subjects(SubjectQuery q) => _cached(
    'catalog.subjects.${q.levelId}.${q.universityId}.${q.facultyId}.${q.academicYearId}',
    () async => (await client.api.structure.listSubjects(
      levelId: q.levelId,
      universityId: q.universityId,
      facultyId: q.facultyId,
      academicYearId: q.academicYearId,
    )).data,
    (json) => [for (final s in json! as List) CatalogSubject.fromJson(s as Map<String, Object?>)],
  );

  Future<SubjectOutline> outline(String subjectId) => _cached(
    'catalog.outline.$subjectId',
    () async => (await client.api.structure.getSubjectOutline(id: subjectId)).data,
    (json) => SubjectOutline.fromJson(json! as Map<String, Object?>),
  );

  /// Sends the whole placement; layers left null are cleared on the server.
  Future<Me> updatePlacement(Placement p) => guardApi(
    () async => (await client.api.me.updateMe(
      body: UpdateProfileRequest(
        educationLevelId: p.levelId,
        // Only the deepest chosen layer is needed; the API derives the ones above it.
        academicYearId: p.academicYearId,
        facultyId: p.academicYearId == null ? p.facultyId : null,
        universityId: p.academicYearId == null && p.facultyId == null ? p.universityId : null,
      ),
    )).data,
  );

  /// Sets (or with null, removes) the profile photo; the upload must be processed first.
  Future<Me> updateAvatar(String? mediaId) =>
      guardApi(() async => (await client.api.me.updateMe(body: UpdateProfileRequest(avatarMediaId: mediaId))).data);
}
