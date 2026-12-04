// coverage:ignore-file
// GENERATED CODE - DO NOT MODIFY BY HAND
// ignore_for_file: type=lint, unused_import, invalid_annotation_target, unnecessary_import

import 'package:json_annotation/json_annotation.dart';

part 'answers2.g.dart';

@JsonSerializable()
class Answers2 {
  const Answers2({
    required this.number,
    required this.answer,
  });
  
  factory Answers2.fromJson(Map<String, Object?> json) => _$Answers2FromJson(json);
  
  final int number;
  final String answer;

  Map<String, Object?> toJson() => _$Answers2ToJson(this);
}
