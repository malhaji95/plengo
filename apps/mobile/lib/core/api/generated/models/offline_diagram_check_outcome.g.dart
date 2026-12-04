// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'offline_diagram_check_outcome.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

OfflineDiagramCheckOutcome _$OfflineDiagramCheckOutcomeFromJson(
  Map<String, dynamic> json,
) => OfflineDiagramCheckOutcome(
  clientCheckId: json['clientCheckId'] as String,
  status: $enumDecode(
    _$OfflineDiagramCheckOutcomeStatusEnumMap,
    json['status'],
  ),
  reason: json['reason'] as String?,
  correctCount: (json['correctCount'] as num?)?.toInt(),
  totalCount: (json['totalCount'] as num?)?.toInt(),
);

Map<String, dynamic> _$OfflineDiagramCheckOutcomeToJson(
  OfflineDiagramCheckOutcome instance,
) => <String, dynamic>{
  'clientCheckId': instance.clientCheckId,
  'status': instance.status,
  'reason': instance.reason,
  'correctCount': instance.correctCount,
  'totalCount': instance.totalCount,
};

const _$OfflineDiagramCheckOutcomeStatusEnumMap = {
  OfflineDiagramCheckOutcomeStatus.accepted: 'accepted',
  OfflineDiagramCheckOutcomeStatus.rejected: 'rejected',
};
