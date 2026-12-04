// coverage:ignore-file
// GENERATED CODE - DO NOT MODIFY BY HAND
// ignore_for_file: type=lint, unused_import, invalid_annotation_target, unnecessary_import

import 'package:json_annotation/json_annotation.dart';

import 'offline_accepted_answer.dart';

part 'offline_diagram_label.g.dart';

@JsonSerializable()
class OfflineDiagramLabel {
  const OfflineDiagramLabel({
    required this.id,
    required this.number,
    required this.x,
    required this.y,
    required this.acceptedAnswers,
  });
  
  factory OfflineDiagramLabel.fromJson(Map<String, Object?> json) => _$OfflineDiagramLabelFromJson(json);
  
  final String id;
  final int number;
  @JsonKey(includeIfNull: true)
  final num? x;
  @JsonKey(includeIfNull: true)
  final num? y;
  final List<OfflineAcceptedAnswer> acceptedAnswers;

  Map<String, Object?> toJson() => _$OfflineDiagramLabelToJson(this);
}
