// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'offline_diagram_label.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

OfflineDiagramLabel _$OfflineDiagramLabelFromJson(Map<String, dynamic> json) =>
    OfflineDiagramLabel(
      id: json['id'] as String,
      number: (json['number'] as num).toInt(),
      x: json['x'] as num?,
      y: json['y'] as num?,
      acceptedAnswers: (json['acceptedAnswers'] as List<dynamic>)
          .map((e) => OfflineAcceptedAnswer.fromJson(e as Map<String, dynamic>))
          .toList(),
    );

Map<String, dynamic> _$OfflineDiagramLabelToJson(
  OfflineDiagramLabel instance,
) => <String, dynamic>{
  'id': instance.id,
  'number': instance.number,
  'x': instance.x,
  'y': instance.y,
  'acceptedAnswers': instance.acceptedAnswers,
};
