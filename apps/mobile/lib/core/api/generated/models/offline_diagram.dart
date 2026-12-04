// coverage:ignore-file
// GENERATED CODE - DO NOT MODIFY BY HAND
// ignore_for_file: type=lint, unused_import, invalid_annotation_target, unnecessary_import

import 'package:json_annotation/json_annotation.dart';

import 'offline_diagram_label.dart';
import 'offline_image.dart';

part 'offline_diagram.g.dart';

@JsonSerializable()
class OfflineDiagram {
  const OfflineDiagram({
    required this.id,
    required this.subjectId,
    required this.teacherTrackId,
    required this.unitId,
    required this.lessonId,
    required this.titleAr,
    required this.isFree,
    required this.sortOrder,
    required this.image,
    required this.labels,
  });
  
  factory OfflineDiagram.fromJson(Map<String, Object?> json) => _$OfflineDiagramFromJson(json);
  
  final String id;
  final String subjectId;
  @JsonKey(includeIfNull: true)
  final String? teacherTrackId;
  @JsonKey(includeIfNull: true)
  final String? unitId;
  @JsonKey(includeIfNull: true)
  final String? lessonId;
  final String titleAr;
  final bool isFree;
  final int sortOrder;
  final OfflineImage image;
  final List<OfflineDiagramLabel> labels;

  Map<String, Object?> toJson() => _$OfflineDiagramToJson(this);
}
