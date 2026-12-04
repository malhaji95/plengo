// coverage:ignore-file
// GENERATED CODE - DO NOT MODIFY BY HAND
// ignore_for_file: type=lint, unused_import, invalid_annotation_target, unnecessary_import

import 'package:json_annotation/json_annotation.dart';

import 'offline_diagram_check_outcome_status.dart';

part 'offline_diagram_check_outcome.g.dart';

@JsonSerializable()
class OfflineDiagramCheckOutcome {
  const OfflineDiagramCheckOutcome({
    required this.clientCheckId,
    required this.status,
    required this.reason,
    required this.correctCount,
    required this.totalCount,
  });
  
  factory OfflineDiagramCheckOutcome.fromJson(Map<String, Object?> json) => _$OfflineDiagramCheckOutcomeFromJson(json);
  
  final String clientCheckId;
  final OfflineDiagramCheckOutcomeStatus status;
  @JsonKey(includeIfNull: true)
  final String? reason;
  @JsonKey(includeIfNull: true)
  final int? correctCount;
  @JsonKey(includeIfNull: true)
  final int? totalCount;

  Map<String, Object?> toJson() => _$OfflineDiagramCheckOutcomeToJson(this);
}
