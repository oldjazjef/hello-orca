import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Kind of a reference (`ReferenceKind`).
enum ReferenceKind {
  style('style'),
  brand('brand'),
  character('character'),
  place('place'),
  object('object'),
  template('template'),
  other('other');

  const ReferenceKind(this.wire);

  final String wire;

  /// Unknown kinds from a newer server count as [other].
  static ReferenceKind fromWire(String wire) => values.firstWhere(
    (kind) => kind.wire == wire,
    orElse: () => ReferenceKind.other,
  );
}

/// A decision about a reference (`ReferenceDecision`): what, why, when and by whom.
class ReferenceDecision {
  const ReferenceDecision({
    required this.at,
    required this.by,
    required this.decision,
    required this.reason,
  });

  /// `null` for an entry that does not have the expected shape (skipped).
  static ReferenceDecision? tryFromJson(Object? json) => switch (json) {
    {'at': String at, 'decision': String decision} when isIsoTimestamp(at) =>
      ReferenceDecision(
        at: parseIsoTimestamp(at),
        by: switch (json['by']) {
          String by => by,
          _ => '',
        },
        decision: decision,
        reason: switch (json['reason']) {
          String reason => reason,
          _ => '',
        },
      ),
    _ => null,
  };

  final DateTime at;

  /// Display name of a human or e.g. "Agent (job #12)"; empty if unknown.
  final String by;
  final String decision;
  final String reason;
}

/// What a history entry records (`ReferenceHistoryKind`); unknown kinds from a newer server count as [note].
enum ReferenceHistoryKind {
  created('created'),
  edited('edited'),
  rule('rule'),
  decision('decision'),
  context('context'),
  file('file'),
  review('review'),
  note('note');

  const ReferenceHistoryKind(this.wire);

  final String wire;

  static ReferenceHistoryKind fromWire(String wire) => values.firstWhere(
    (kind) => kind.wire == wire,
    orElse: () => ReferenceHistoryKind.note,
  );
}

/// One step in the history of a reference (`ReferenceHistoryEntry`).
class ReferenceHistoryEntry {
  const ReferenceHistoryEntry({
    required this.at,
    required this.by,
    required this.kind,
    required this.text,
    required this.fields,
  });

  /// `null` for an entry that does not have the expected shape (skipped).
  static ReferenceHistoryEntry? tryFromJson(Object? json) => switch (json) {
    {'at': String at, 'kind': String kind} when isIsoTimestamp(at) =>
      ReferenceHistoryEntry(
        at: parseIsoTimestamp(at),
        by: switch (json['by']) {
          String by => by,
          _ => '',
        },
        kind: ReferenceHistoryKind.fromWire(kind),
        text: switch (json['text']) {
          String text => text,
          _ => '',
        },
        fields: switch (json['fields']) {
          List<Object?> fields => fields.whereType<String>().toList(),
          _ => const <String>[],
        },
      ),
    _ => null,
  };

  final DateTime at;
  final String by;
  final ReferenceHistoryKind kind;

  /// The rule, decision, file name, review result or note.
  final String text;

  /// For [ReferenceHistoryKind.edited]: the changed fields (`ReferenceSheetField`).
  final List<String> fields;
}

/// The sheet of a reference (`ReferenceSheet`): what it is and which rules always hold.
class ReferenceSheet {
  const ReferenceSheet({
    required this.name,
    required this.kind,
    required this.description,
    required this.traits,
    required this.palette,
    required this.promptTemplate,
    this.context = '',
    this.decisions = const [],
    this.history = const [],
  });

  factory ReferenceSheet.fromJson(Object? json) => switch (json) {
    {
      'name': String name,
      'kind': String kind,
      'description': String description,
      'traits': List<Object?> traits,
      'palette': List<Object?> palette,
      'promptTemplate': String promptTemplate,
    } =>
      ReferenceSheet(
        name: name,
        kind: ReferenceKind.fromWire(kind),
        description: description,
        traits: traits.whereType<String>().toList(),
        palette: palette.whereType<String>().toList(),
        promptTemplate: promptTemplate,
        // Older servers send no context, decisions or history.
        context: switch (json['context']) {
          String context => context,
          _ => '',
        },
        decisions: switch (json['decisions']) {
          List<Object?> decisions =>
            decisions.map(ReferenceDecision.tryFromJson).nonNulls.toList(),
          _ => const <ReferenceDecision>[],
        },
        history: switch (json['history']) {
          List<Object?> history =>
            history.map(ReferenceHistoryEntry.tryFromJson).nonNulls.toList(),
          _ => const <ReferenceHistoryEntry>[],
        },
      ),
    _ => throw ApiFormatException.shape('ReferenceSheet'),
  };

  final String name;
  final ReferenceKind kind;
  final String description;
  final List<String> traits;

  /// Hex colors (`#aabbcc`); empty = no fixed palette.
  final List<String> palette;
  final String promptTemplate;

  /// Background: where it comes from, goals, limits.
  final String context;

  /// Decisions, oldest first.
  final List<ReferenceDecision> decisions;

  /// How the reference came to be, oldest first.
  final List<ReferenceHistoryEntry> history;
}

/// A reference with its sheet, images and other files (`ProjectReference`).
class ProjectReference {
  const ProjectReference({
    required this.slug,
    required this.sheet,
    required this.problem,
    required this.images,
    required this.files,
    required this.updatedAt,
  });

  factory ProjectReference.fromJson(Object? json) => switch (json) {
    {
      'slug': String slug,
      'sheet': Object? sheet,
      'problem': String? problem,
      'images': List<Object?> images,
      'updatedAt': String updatedAt,
    }
        when slug.isNotEmpty && isIsoTimestamp(updatedAt) =>
      ProjectReference(
        slug: slug,
        sheet: sheet == null ? null : ReferenceSheet.fromJson(sheet),
        problem: problem,
        images: images.map(ProjectFile.fromJson).toList(),
        files: switch (json['files']) {
          List<Object?> files => files.map(ProjectFile.fromJson).toList(),
          _ => const <ProjectFile>[],
        },
        updatedAt: parseIsoTimestamp(updatedAt),
      ),
    _ => throw ApiFormatException.shape('ProjectReference'),
  };

  /// Folder name below `references/`.
  final String slug;

  /// `null` if the folder has no valid sheet (yet); [problem] then says why.
  final ReferenceSheet? sheet;
  final String? problem;
  final List<ProjectFile> images;

  /// Other reference files (PDF, text …) without the sheet.
  final List<ProjectFile> files;
  final DateTime updatedAt;

  /// Display name: the sheet's name, otherwise the folder name.
  String get title => sheet?.name ?? slug;
}

/// Response of `GET .../references` (`ProjectReferenceListResponse`).
class ProjectReferenceListResponse {
  const ProjectReferenceListResponse({required this.references});

  factory ProjectReferenceListResponse.fromJson(Object? json) => switch (json) {
    {'references': List<Object?> references} => ProjectReferenceListResponse(
      references: references.map(ProjectReference.fromJson).toList(),
    ),
    _ => throw ApiFormatException.shape('ProjectReferenceListResponse'),
  };

  final List<ProjectReference> references;
}
