// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'offline_question_category.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

OfflineQuestionCategory _$OfflineQuestionCategoryFromJson(
  Map<String, dynamic> json,
) => OfflineQuestionCategory(
  id: json['id'] as String,
  subjectId: json['subjectId'] as String?,
  parentId: json['parentId'] as String?,
  code: json['code'] as String,
  nameAr: json['nameAr'] as String,
  sortOrder: (json['sortOrder'] as num).toInt(),
);

Map<String, dynamic> _$OfflineQuestionCategoryToJson(
  OfflineQuestionCategory instance,
) => <String, dynamic>{
  'id': instance.id,
  'subjectId': instance.subjectId,
  'parentId': instance.parentId,
  'code': instance.code,
  'nameAr': instance.nameAr,
  'sortOrder': instance.sortOrder,
};
