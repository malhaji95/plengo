// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'offline_diagram.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

OfflineDiagram _$OfflineDiagramFromJson(Map<String, dynamic> json) =>
    OfflineDiagram(
      id: json['id'] as String,
      subjectId: json['subjectId'] as String,
      teacherTrackId: json['teacherTrackId'] as String?,
      unitId: json['unitId'] as String?,
      lessonId: json['lessonId'] as String?,
      titleAr: json['titleAr'] as String,
      isFree: json['isFree'] as bool,
      sortOrder: (json['sortOrder'] as num).toInt(),
      image: OfflineImage.fromJson(json['image'] as Map<String, dynamic>),
      labels: (json['labels'] as List<dynamic>)
          .map((e) => OfflineDiagramLabel.fromJson(e as Map<String, dynamic>))
          .toList(),
    );

Map<String, dynamic> _$OfflineDiagramToJson(OfflineDiagram instance) =>
    <String, dynamic>{
      'id': instance.id,
      'subjectId': instance.subjectId,
      'teacherTrackId': instance.teacherTrackId,
      'unitId': instance.unitId,
      'lessonId': instance.lessonId,
      'titleAr': instance.titleAr,
      'isFree': instance.isFree,
      'sortOrder': instance.sortOrder,
      'image': instance.image,
      'labels': instance.labels,
    };
