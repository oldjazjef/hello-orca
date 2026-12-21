import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/references.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/chat_image.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/image_gallery.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Loads the project's references.
typedef ReferencesLoader = Future<List<ProjectReference>> Function();

/// The references of a project (read only): style guides, characters, templates with their rules, colors and images.
class ReferencesView extends StatefulWidget {
  const ReferencesView({required this.load, required this.bytes, super.key});

  final ReferencesLoader load;

  /// Loads the bytes of an image in Files (by file ID).
  final ImageLoader bytes;

  @override
  State<ReferencesView> createState() => _ReferencesViewState();
}

class _ReferencesViewState extends State<ReferencesView> {
  late Future<List<ProjectReference>> _references = widget.load();

  Future<void> _reload() async {
    final next = widget.load();
    setState(() => _references = next);
    try {
      await next;
    } on OrcaException {
      // Shown by the FutureBuilder.
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return FutureBuilder<List<ProjectReference>>(
      future: _references,
      builder: (context, snapshot) {
        final error = snapshot.error;
        if (error != null) {
          return ErrorRetry(
            message: error is OrcaException
                ? localizedErrorText(l10n, error)
                : l10n.referencesLoadFailed,
            onRetry: () => unawaited(_reload()),
          );
        }
        final references = snapshot.data;
        if (references == null) {
          return const Center(child: CircularProgressIndicator());
        }
        return RefreshIndicator(
          onRefresh: _reload,
          child: references.isEmpty
              ? ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  children: [
                    Padding(
                      padding: const EdgeInsets.all(32),
                      child: Text(
                        l10n.referencesEmpty,
                        textAlign: TextAlign.center,
                        style: TextStyle(color: colors.mutedForeground),
                      ),
                    ),
                  ],
                )
              : ListView.builder(
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(12, 4, 12, 24),
                  itemCount: references.length,
                  itemBuilder: (context, index) => _ReferenceCard(
                    reference: references[index],
                    bytes: widget.bytes,
                  ),
                ),
        );
      },
    );
  }
}

/// Display name of a reference kind.
String referenceKindLabel(AppLocalizations l10n, ReferenceKind kind) =>
    switch (kind) {
      ReferenceKind.style => l10n.referenceKindStyle,
      ReferenceKind.brand => l10n.referenceKindBrand,
      ReferenceKind.character => l10n.referenceKindCharacter,
      ReferenceKind.place => l10n.referenceKindPlace,
      ReferenceKind.object => l10n.referenceKindObject,
      ReferenceKind.template => l10n.referenceKindTemplate,
      ReferenceKind.other => l10n.referenceKindOther,
    };

String _historyKindLabel(AppLocalizations l10n, ReferenceHistoryKind kind) =>
    switch (kind) {
      ReferenceHistoryKind.created => l10n.referenceHistoryCreated,
      ReferenceHistoryKind.edited => l10n.referenceHistoryEdited,
      ReferenceHistoryKind.rule => l10n.referenceHistoryRule,
      ReferenceHistoryKind.decision => l10n.referenceHistoryDecision,
      ReferenceHistoryKind.context => l10n.referenceHistoryContext,
      ReferenceHistoryKind.file => l10n.referenceHistoryFile,
      ReferenceHistoryKind.review => l10n.referenceHistoryReview,
      ReferenceHistoryKind.note => l10n.referenceHistoryNote,
    };

String _fieldLabel(AppLocalizations l10n, String field) => switch (field) {
  'name' => l10n.referenceFieldName,
  'kind' => l10n.referenceFieldKind,
  'description' => l10n.referenceFieldDescription,
  'context' => l10n.referenceFieldContext,
  'rules' => l10n.referenceFieldRules,
  'decisions' => l10n.referenceFieldDecisions,
  'palette' => l10n.referenceFieldPalette,
  'promptTemplate' => l10n.referenceFieldPrompt,
  _ => field,
};

/// E.g. "Decision: No hat" or "Edited: description, palette".
String referenceHistoryText(
  AppLocalizations l10n,
  ReferenceHistoryEntry entry,
) {
  final kind = _historyKindLabel(l10n, entry.kind);
  if (entry.kind == ReferenceHistoryKind.edited) {
    final fields = entry.fields.map((field) => _fieldLabel(l10n, field));
    return fields.isEmpty ? kind : '$kind: ${fields.join(', ')}';
  }
  return entry.text.isEmpty ? kind : '$kind: ${entry.text}';
}

/// `#rrggbb` as a color; `null` if the text is not a hex color.
Color? hexColor(String hex) {
  final match = RegExp(r'^#([0-9a-fA-F]{6})$').firstMatch(hex);
  if (match == null) {
    return null;
  }
  return Color(0xFF000000 | int.parse(match.group(1)!, radix: 16));
}

/// "7.12.2026 · Eme" (with time: "7.12.2026 16:42 · Eme").
String _meta(DateTime at, String by, String locale, {bool withTime = false}) {
  final date = withTime
      ? '${dateLabel(at, locale)} ${timeLabel(at, locale)}'
      : dateLabel(at, locale);
  return by.isEmpty ? date : '$date · $by';
}

class _ReferenceCard extends StatelessWidget {
  const _ReferenceCard({required this.reference, required this.bytes});

  final ProjectReference reference;
  final ImageLoader bytes;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final sheet = reference.sheet;
    final muted = textTheme.bodySmall?.copyWith(color: colors.mutedForeground);
    final locale = Localizations.localeOf(context).toLanguageTag();
    return OrcaCard(
      key: Key('reference-${reference.slug}'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(reference.title, style: textTheme.titleMedium),
              ),
              if (sheet != null)
                Pill(
                  label: referenceKindLabel(l10n, sheet.kind),
                  tone: Tone.purple,
                ),
            ],
          ),
          const SizedBox(height: 2),
          Text(
            [
              l10n.referencesImageCount(reference.images.length),
              if (reference.files.isNotEmpty)
                l10n.referencesFileCount(reference.files.length),
            ].join(' · '),
            style: muted,
          ),
          if (reference.problem != null && sheet == null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                l10n.referencesNoSheet(reference.problem!),
                style: TextStyle(color: colors.destructive),
              ),
            ),
          if (sheet != null && sheet.description.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(sheet.description),
            ),
          if (reference.images.isNotEmpty) ...[
            const SizedBox(height: 10),
            SizedBox(
              height: 96,
              child: ImageGallery(
                images: [
                  for (final image in reference.images)
                    GalleryImage(id: image.id, name: image.name, loader: bytes),
                ],
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  itemCount: reference.images.length,
                  separatorBuilder: (_, _) => const SizedBox(width: 8),
                  itemBuilder: (context, index) {
                    final image = reference.images[index];
                    return ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: SizedBox(
                        width: 96,
                        child: ChatImage(
                          imageId: image.id,
                          fileName: image.name,
                          loader: bytes,
                          maxHeight: 96,
                          fit: BoxFit.cover,
                        ),
                      ),
                    );
                  },
                ),
              ),
            ),
          ],
          if (sheet != null && sheet.context.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(l10n.referencesContext, style: textTheme.labelLarge),
            const SizedBox(height: 2),
            Text(sheet.context),
          ],
          if (sheet != null && sheet.traits.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(l10n.referencesTraits, style: textTheme.labelLarge),
            for (final trait in sheet.traits)
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Text('• $trait'),
              ),
          ],
          if (sheet != null && sheet.decisions.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(l10n.referencesDecisions, style: textTheme.labelLarge),
            for (final decision in sheet.decisions)
              Padding(
                key: const Key('reference-decision'),
                padding: const EdgeInsets.only(top: 4),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('• ${decision.decision}'),
                    if (decision.reason.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(left: 10),
                        child: Text(
                          l10n.referencesDecisionReason(decision.reason),
                          style: textTheme.bodySmall,
                        ),
                      ),
                    Padding(
                      padding: const EdgeInsets.only(left: 10),
                      child: Text(
                        _meta(decision.at, decision.by, locale),
                        style: muted,
                      ),
                    ),
                  ],
                ),
              ),
          ],
          if (sheet != null && sheet.palette.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(l10n.referencesPalette, style: textTheme.labelLarge),
            const SizedBox(height: 4),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                for (final hex in sheet.palette)
                  if (hexColor(hex) case final color?)
                    Tooltip(
                      message: hex,
                      child: Container(
                        width: 28,
                        height: 28,
                        decoration: BoxDecoration(
                          color: color,
                          borderRadius: BorderRadius.circular(6),
                          border: Border.all(color: colors.border),
                        ),
                      ),
                    ),
              ],
            ),
          ],
          if (sheet != null && sheet.promptTemplate.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(l10n.referencesPrompt, style: textTheme.labelLarge),
            const SizedBox(height: 4),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: colors.muted,
                borderRadius: BorderRadius.circular(6),
              ),
              child: Text(
                sheet.promptTemplate,
                style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
              ),
            ),
          ],
          if (sheet != null && sheet.history.isNotEmpty)
            Theme(
              data: Theme.of(context)
                  .copyWith(dividerColor: Colors.transparent),
              child: ExpansionTile(
                key: const Key('reference-history'),
                tilePadding: EdgeInsets.zero,
                childrenPadding: EdgeInsets.zero,
                expandedCrossAxisAlignment: CrossAxisAlignment.start,
                title: Text(
                  l10n.referencesHistory(sheet.history.length),
                  style: textTheme.labelLarge,
                ),
                children: [
                  for (final entry in sheet.history.reversed)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 6),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            _meta(entry.at, entry.by, locale, withTime: true),
                            style: muted,
                          ),
                          Text(referenceHistoryText(l10n, entry)),
                        ],
                      ),
                    ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
