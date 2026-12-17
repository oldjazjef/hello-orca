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

/// The sheet of a reference (`ReferenceSheet`): what it is and which rules always hold.
class ReferenceSheet {
  const ReferenceSheet({
    required this.name,
    required this.kind,
    required this.description,
    required this.traits,
    required this.palette,
    required this.promptTemplate,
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
