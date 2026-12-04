// coverage:ignore-file
// GENERATED CODE - DO NOT MODIFY BY HAND
// ignore_for_file: type=lint, unused_import, invalid_annotation_target, unnecessary_import

import 'package:json_annotation/json_annotation.dart';

import 'answers2.dart';

part 'offline_diagram_check.g.dart';

@JsonSerializable()
class OfflineDiagramCheck {
  const OfflineDiagramCheck({
    required this.clientCheckId,
    required this.diagramId,
    required this.answers,
    required this.checkedAt,
  });
  
  factory OfflineDiagramCheck.fromJson(Map<String, Object?> json) => _$OfflineDiagramCheckFromJson(json);
  
  final String clientCheckId;
  final String diagramId;
  final List<Answers2> answers;
  final DateTime checkedAt;

  Map<String, Object?> toJson() => _$OfflineDiagramCheckToJson(this);
}
