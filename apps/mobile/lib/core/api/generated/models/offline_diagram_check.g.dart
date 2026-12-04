// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'offline_diagram_check.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

OfflineDiagramCheck _$OfflineDiagramCheckFromJson(Map<String, dynamic> json) =>
    OfflineDiagramCheck(
      clientCheckId: json['clientCheckId'] as String,
      diagramId: json['diagramId'] as String,
      answers: (json['answers'] as List<dynamic>)
          .map((e) => Answers2.fromJson(e as Map<String, dynamic>))
          .toList(),
      checkedAt: DateTime.parse(json['checkedAt'] as String),
    );

Map<String, dynamic> _$OfflineDiagramCheckToJson(
  OfflineDiagramCheck instance,
) => <String, dynamic>{
  'clientCheckId': instance.clientCheckId,
  'diagramId': instance.diagramId,
  'answers': instance.answers,
  'checkedAt': instance.checkedAt.toIso8601String(),
};
