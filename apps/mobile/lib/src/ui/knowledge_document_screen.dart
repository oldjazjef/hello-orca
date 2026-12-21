import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/knowledge_connectors.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/knowledge/knowledge_repository.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/knowledge_detail_screen.dart';
import 'package:orca_mobile/src/ui/knowledge_sources_view.dart';
import 'package:orca_mobile/src/ui/knowledge_widgets.dart';
import 'package:orca_mobile/src/ui/rich_body.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';
import 'package:url_launcher/url_launcher.dart';

/// Longest text the viewer shows at once; longer documents end with a note (the agents read the rest on demand).
const int documentViewerMaxChars = 30000;

Future<void> _launch(Uri uri) async {
  final opened = await launchUrl(uri, mode: LaunchMode.externalApplication);
  if (!opened) {
    throw StateError('not opened');
  }
}

String documentStateLabel(
  AppLocalizations l10n,
  KnowledgeDocumentState state,
) => switch (state) {
  KnowledgeDocumentState.newDocument => l10n.documentStateNew,
  KnowledgeDocumentState.changed => l10n.documentStateChanged,
  KnowledgeDocumentState.extracted => l10n.documentStateExtracted,
  KnowledgeDocumentState.removed => l10n.documentStateRemoved,
};

Tone documentStateTone(KnowledgeDocumentState state) => switch (state) {
  KnowledgeDocumentState.newDocument => Tone.info,
  KnowledgeDocumentState.changed => Tone.warning,
  KnowledgeDocumentState.extracted => Tone.success,
  KnowledgeDocumentState.removed => Tone.neutral,
};

/// The documents of a source with a search field, inline in the source screen: the page of documents grows with
/// "Load more".
class KnowledgeDocumentsSection extends StatefulWidget {
  const KnowledgeDocumentsSection({
    required this.repository,
    required this.source,
    required this.readOnly,
    required this.revision,
    super.key,
  });

  final KnowledgeRepository repository;
  final ConnectorSource source;
  final bool readOnly;

  /// Changes when the source changed: the list reloads.
  final int revision;

  @override
  State<KnowledgeDocumentsSection> createState() =>
      _KnowledgeDocumentsSectionState();
}

class _KnowledgeDocumentsSectionState extends State<KnowledgeDocumentsSection> {
  final TextEditingController _search = TextEditingController();
  Timer? _debounce;
  String _query = '';
  List<KnowledgeDocumentSummary> _documents = const [];
  int _total = 0;
  bool _loading = true;
  bool _loadingMore = false;
  Object? _error;
  int _generation = 0;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void didUpdateWidget(KnowledgeDocumentsSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.revision != widget.revision) {
      unawaited(_load(keepList: true));
    }
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  Future<void> _load({bool keepList = false}) async {
    final generation = ++_generation;
    if (!keepList) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final response = await widget.repository.documents(
        sourceId: widget.source.id,
        query: _query,
      );
      if (mounted && generation == _generation) {
        setState(() {
          _documents = response.documents;
          _total = response.total;
          _loading = false;
          _error = null;
        });
      }
    } on OrcaException catch (error) {
      if (mounted && generation == _generation) {
        setState(() {
          _loading = false;
          _error = error;
        });
      }
    }
  }

  Future<void> _loadMore() async {
    if (_loadingMore) {
      return;
    }
    final generation = _generation;
    setState(() => _loadingMore = true);
    try {
      final response = await widget.repository.documents(
        sourceId: widget.source.id,
        query: _query,
        offset: _documents.length,
      );
      if (mounted && generation == _generation) {
        setState(() {
          final known = {for (final document in _documents) document.id};
          _documents = [
            ..._documents,
            for (final document in response.documents)
              if (!known.contains(document.id)) document,
          ];
          _total = response.total;
        });
      }
    } on OrcaException catch (error) {
      if (mounted) {
        showKnowledgeSnack(
          context,
          localizedErrorText(AppLocalizations.of(context), error),
        );
      }
    } finally {
      if (mounted) {
        setState(() => _loadingMore = false);
      }
    }
  }

  void _onChanged(String text) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), () => _apply(text));
  }

  void _apply(String text) {
    final query = text.trim();
    if (query != _query) {
      _query = query;
      unawaited(_load());
    }
  }

  void _open(KnowledgeDocumentSummary document) {
    unawaited(
      Navigator.of(context).push<void>(
        MaterialPageRoute(
          builder: (_) => KnowledgeDocumentScreen(
            repository: widget.repository,
            document: document,
            readOnly: widget.readOnly,
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final Widget list;
    if (_loading) {
      list = const Padding(
        padding: EdgeInsets.all(16),
        child: Center(child: CircularProgressIndicator()),
      );
    } else if (_error case final error?) {
      list = Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(
          children: [
            Expanded(
              child: Text(
                error is OrcaException
                    ? localizedErrorText(l10n, error)
                    : l10n.documentsLoadFailed,
                style: TextStyle(color: colors.danger.foreground),
              ),
            ),
            TextButton(
              onPressed: () => unawaited(_load()),
              child: Text(l10n.retry),
            ),
          ],
        ),
      );
    } else if (_documents.isEmpty) {
      list = Padding(
        padding: const EdgeInsets.all(16),
        child: Text(
          _query.isEmpty ? l10n.documentsEmpty : l10n.documentsEmptyFiltered,
          textAlign: TextAlign.center,
          style: TextStyle(color: colors.mutedForeground),
        ),
      );
    } else {
      list = Column(
        key: const Key('knowledge-documents'),
        children: [
          for (final document in _documents)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: KnowledgeDocumentTile(
                document: document,
                onTap: () => _open(document),
              ),
            ),
          if (_documents.length < _total)
            _loadingMore
                ? const Padding(
                    padding: EdgeInsets.all(8),
                    child: CircularProgressIndicator(),
                  )
                : TextButton(
                    key: const Key('documents-more'),
                    onPressed: () => unawaited(_loadMore()),
                    child: Text(
                      l10n.documentsLoadMore(_documents.length, _total),
                    ),
                  ),
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 16, bottom: 8),
          child: Text(
            l10n.sourceDocuments,
            style: Theme.of(context).textTheme.titleMedium,
          ),
        ),
        TextField(
          key: const Key('documents-search'),
          controller: _search,
          textInputAction: TextInputAction.search,
          onChanged: (text) {
            _onChanged(text);
            setState(() {});
          },
          onSubmitted: _apply,
          decoration: InputDecoration(
            hintText: l10n.documentsSearchHint,
            prefixIcon: const Icon(Icons.search),
            isDense: true,
            suffixIcon: _search.text.isEmpty
                ? null
                : IconButton(
                    icon: const Icon(Icons.clear),
                    onPressed: () {
                      _search.clear();
                      _apply('');
                      setState(() {});
                    },
                  ),
          ),
        ),
        const SizedBox(height: 10),
        list,
      ],
    );
  }
}

/// A document in a list: title, passage that matched the search, state and size.
class KnowledgeDocumentTile extends StatelessWidget {
  const KnowledgeDocumentTile({
    required this.document,
    required this.onTap,
    super.key,
  });

  final KnowledgeDocumentSummary document;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final small = TextStyle(fontSize: 12, color: colors.mutedForeground);
    return OrcaCard(
      key: Key('knowledge-document-${document.id}'),
      onTap: onTap,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  document.title,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.titleSmall,
                ),
                if (document.snippet case final snippet?) ...[
                  const SizedBox(height: 2),
                  Text(
                    snippet,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: small,
                  ),
                ],
                const SizedBox(height: 6),
                Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Pill(
                      label: documentStateLabel(l10n, document.state),
                      tone: documentStateTone(document.state),
                    ),
                    Text(
                      dateLabel(document.changedAt, l10n.localeName),
                      style: small,
                    ),
                    Text(
                      l10n.documentChars(
                        knowledgeNumber(document.chars, l10n.localeName),
                      ),
                      style: small,
                    ),
                  ],
                ),
              ],
            ),
          ),
          Icon(Icons.chevron_right, color: colors.mutedForeground),
        ],
      ),
    );
  }
}

/// Viewer of a stored document: its text (Markdown or plain), the original in the source system, facts, links and the
/// knowledge entries that came from it.
class KnowledgeDocumentScreen extends StatefulWidget {
  const KnowledgeDocumentScreen({
    required this.repository,
    required this.document,
    required this.readOnly,
    this.openLink = _launch,
    super.key,
  });

  final KnowledgeRepository repository;

  /// The document as the list had it; its title is shown while the text loads.
  final KnowledgeDocumentSummary document;
  final bool readOnly;

  /// Opens the original; replaced in tests.
  final LinkOpener openLink;

  @override
  State<KnowledgeDocumentScreen> createState() =>
      _KnowledgeDocumentScreenState();
}

class _KnowledgeDocumentScreenState extends State<KnowledgeDocumentScreen> {
  late Future<KnowledgeDocumentDetail> _detail = widget.repository.document(
    widget.document.id,
  );

  void _reload() => setState(() {
    _detail = widget.repository.document(widget.document.id);
  });

  Future<void> _openOriginal(String url) async {
    final l10n = AppLocalizations.of(context);
    final uri = Uri.tryParse(url);
    try {
      if (uri == null || !uri.hasScheme) {
        throw StateError('no link');
      }
      await widget.openLink(uri);
    } on Object {
      if (mounted) {
        showKnowledgeSnack(context, l10n.documentOpenFailed);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.documentTitle)),
      body: FutureBuilder<KnowledgeDocumentDetail>(
        future: _detail,
        builder: (context, snapshot) {
          final error = snapshot.error;
          if (error != null) {
            return ErrorRetry(
              message: error is OrcaException
                  ? localizedErrorText(l10n, error)
                  : l10n.documentsLoadFailed,
              onRetry: _reload,
            );
          }
          final detail = snapshot.data;
          if (detail == null) {
            return const Center(child: CircularProgressIndicator());
          }
          return _DocumentBody(
            detail: detail,
            repository: widget.repository,
            readOnly: widget.readOnly,
            openLink: widget.openLink,
            onOpenOriginal: _openOriginal,
          );
        },
      ),
    );
  }
}

class _DocumentBody extends StatelessWidget {
  const _DocumentBody({
    required this.detail,
    required this.repository,
    required this.readOnly,
    required this.openLink,
    required this.onOpenOriginal,
  });

  final KnowledgeDocumentDetail detail;
  final KnowledgeRepository repository;
  final bool readOnly;
  final LinkOpener openLink;
  final ValueChanged<String> onOpenOriginal;

  bool get _markdown =>
      detail.summary.mime.contains('markdown') ||
      detail.summary.mime == 'text/html';

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final small = textTheme.bodySmall?.copyWith(color: colors.mutedForeground);
    final summary = detail.summary;
    final locale = l10n.localeName;
    final content = detail.content.trim();
    final cut = content.length > documentViewerMaxChars;
    final shown = cut ? content.substring(0, documentViewerMaxChars) : content;
    final url = summary.url;
    return ListView(
      key: const Key('knowledge-document'),
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
      children: [
        Wrap(
          spacing: 6,
          runSpacing: 6,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Pill(
              label: summary.sourceName,
              tone: Tone.info,
              leading: const Icon(Icons.cable, size: 12),
            ),
            Pill(
              label: documentStateLabel(l10n, summary.state),
              tone: documentStateTone(summary.state),
            ),
          ],
        ),
        const SizedBox(height: 10),
        Text(summary.title, style: textTheme.titleLarge),
        const SizedBox(height: 6),
        Wrap(
          spacing: 12,
          runSpacing: 2,
          children: [
            Text(
              l10n.documentChangedOn(knowledgeWhen(summary.changedAt, locale)),
              style: small,
            ),
            Text(
              l10n.documentChars(knowledgeNumber(summary.chars, locale)),
              style: small,
            ),
            Text(
              detail.extractedAt == null
                  ? l10n.documentNotExtracted
                  : l10n.documentExtractedOn(
                      knowledgeWhen(detail.extractedAt!, locale),
                    ),
              style: small,
            ),
          ],
        ),
        if (url != null) ...[
          const SizedBox(height: 12),
          Align(
            alignment: Alignment.centerLeft,
            child: OutlinedButton.icon(
              key: const Key('document-open-original'),
              onPressed: () => onOpenOriginal(url),
              icon: const Icon(Icons.open_in_new, size: 18),
              label: Text(l10n.documentOpenOriginal),
            ),
          ),
        ],
        if (detail.labels.isNotEmpty) ...[
          const SizedBox(height: 12),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [for (final label in detail.labels) Pill(label: label)],
          ),
        ],
        const SizedBox(height: 16),
        Container(
          key: const Key('document-content'),
          width: double.infinity,
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: colors.card,
            border: Border.all(color: colors.border),
            borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
          ),
          child: shown.isEmpty
              ? Text(l10n.documentEmptyContent, style: small)
              : _markdown
              ? RichBody(
                  cut ? '$shown …' : shown,
                  style: textTheme.bodyMedium?.copyWith(height: 1.4),
                  openLink: openLink,
                )
              : SelectableText(
                  cut ? '$shown …' : shown,
                  style: textTheme.bodyMedium?.copyWith(
                    fontFamily: 'monospace',
                    height: 1.4,
                  ),
                ),
        ),
        if (detail.extra.isNotEmpty) ...[
          _Title(l10n.documentDetails),
          for (final MapEntry(:key, :value) in detail.extra.entries)
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: Text.rich(
                TextSpan(
                  children: [
                    TextSpan(
                      text: '$key: ',
                      style: TextStyle(color: colors.mutedForeground),
                    ),
                    TextSpan(text: value),
                  ],
                ),
              ),
            ),
        ],
        if (detail.links.isNotEmpty) ...[
          _Title(l10n.documentLinks),
          for (final link in detail.links.take(20))
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: InkWell(
                onTap: link.url == null
                    ? null
                    : () => onOpenOriginal(link.url!),
                child: Text(
                  link.title ?? link.target,
                  style: TextStyle(
                    color: link.url == null ? null : colors.primary,
                  ),
                ),
              ),
            ),
        ],
        _Title(l10n.documentEntries),
        _EntriesFromDocument(
          repository: repository,
          document: summary,
          readOnly: readOnly,
        ),
      ],
    );
  }
}

class _Title extends StatelessWidget {
  const _Title(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 24, bottom: 8),
    child: Text(text, style: Theme.of(context).textTheme.titleMedium),
  );
}

/// The entries whose source is this document: the list is searched for the title, and the sources of the hits are
/// compared with the reference of the document (`sourceId:externalId`).
class _EntriesFromDocument extends StatefulWidget {
  const _EntriesFromDocument({
    required this.repository,
    required this.document,
    required this.readOnly,
  });

  final KnowledgeRepository repository;
  final KnowledgeDocumentSummary document;
  final bool readOnly;

  @override
  State<_EntriesFromDocument> createState() => _EntriesFromDocumentState();
}

class _EntriesFromDocumentState extends State<_EntriesFromDocument> {
  late Future<List<KnowledgeEntry>> _entries = _find();

  Future<List<KnowledgeEntry>> _find() async {
    final response = await widget.repository.list(
      query: widget.document.title,
      scope: KnowledgeScopeFilter.own,
    );
    final ref = widget.document.ref;
    final found = <KnowledgeEntry>[];
    final candidates = response.entries.take(12).toList();
    final details = await Future.wait([
      for (final entry in candidates)
        widget.repository
            .detail(entry.id)
            .then<KnowledgeEntryDetail?>((detail) => detail)
            .catchError((Object _) => null),
    ]);
    for (final detail in details) {
      if (detail != null &&
          detail.sources.any(
            (source) =>
                source.kind == KnowledgeSourceKind.document &&
                source.ref == ref,
          )) {
        found.add(detail.entry);
      }
    }
    return found;
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return FutureBuilder<List<KnowledgeEntry>>(
      future: _entries,
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          return Row(
            children: [
              Expanded(
                child: Text(
                  l10n.knowledgeLoadFailed,
                  style: TextStyle(color: colors.mutedForeground),
                ),
              ),
              TextButton(
                onPressed: () => setState(() => _entries = _find()),
                child: Text(l10n.retry),
              ),
            ],
          );
        }
        final entries = snapshot.data;
        if (entries == null) {
          return const Padding(
            padding: EdgeInsets.all(8),
            child: Center(child: CircularProgressIndicator()),
          );
        }
        if (entries.isEmpty) {
          return Text(
            l10n.documentNoEntries,
            style: TextStyle(fontSize: 12, color: colors.mutedForeground),
          );
        }
        return Column(
          key: const Key('document-entries'),
          children: [
            for (final entry in entries)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: OrcaCard(
                  key: Key('document-entry-${entry.id}'),
                  onTap: () => unawaited(
                    Navigator.of(context).push<bool>(
                      MaterialPageRoute(
                        builder: (_) => KnowledgeDetailScreen(
                          repository: widget.repository,
                          entry: entry,
                          canReview: false,
                          readOnly: widget.readOnly,
                        ),
                      ),
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      KnowledgeBadges(entry: entry),
                      const SizedBox(height: 6),
                      Text(
                        entry.title,
                        style: Theme.of(context).textTheme.titleSmall,
                      ),
                    ],
                  ),
                ),
              ),
          ],
        );
      },
    );
  }
}
