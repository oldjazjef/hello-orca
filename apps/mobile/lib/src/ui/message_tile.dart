import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/ui/chat_image.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Eine Nachricht im Chat, wie in der Webapp (FR-CHAT-02): Avatar, Name, Zeit und Text mit @mentions; Agents sind
/// markiert. Bilder, der Plan des Koordinators und die Karte eines Auftrags stehen unter dem Text.
class MessageTile extends StatelessWidget {
  const MessageTile({
    required this.message,
    this.job,
    this.onOpenJob,
    this.planBuilder,
    this.imageLoader,
    this.previews = const <ChatAttachment>[],
    this.showJobCard = true,
    this.now,
    super.key,
  });

  final ChatMessage message;

  /// Der Job der Nachricht, sofern bekannt (für Status und Titel der Karte).
  final Job? job;

  /// Öffnet den Thread des Jobs mit dieser ID.
  final void Function(String jobId)? onOpenJob;

  /// Baut die Plan-Karte; ohne ihn erscheint nur ein Hinweis.
  final Widget Function(String planId)? planBuilder;

  /// Lädt Bilder; ohne ihn zeigt die Nachricht nur die Dateinamen.
  final ImageLoader? imageLoader;

  /// Bilder aus dem Thread des Jobs als Vorschau an der Karte (im Hauptkanal).
  final List<ChatAttachment> previews;

  /// Die Job-Karte zeigen; im Thread desselben Jobs entfällt sie.
  final bool showJobCard;

  /// Uhrzeit für Laufzeiten (Tests); sonst jetzt.
  final DateTime? now;

  String get _authorLabel => switch (message.kind) {
    ChatMessageKind.human => message.authorName ?? 'Unbekannt',
    ChatMessageKind.agent => message.authorName ?? 'Agent',
    ChatMessageKind.jobStatus => 'Auftrag',
    ChatMessageKind.system => 'System',
  };

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final question = message.question;
    final muted =
        message.kind == ChatMessageKind.system ||
        message.kind == ChatMessageKind.jobStatus;
    final jobId = message.jobId;
    final planId = message.planId;

    final content = <Widget>[
      Wrap(
        spacing: 8,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Text(
            _authorLabel,
            style: textTheme.titleSmall?.copyWith(
              color: muted ? colors.mutedForeground : null,
            ),
          ),
          if (message.kind == ChatMessageKind.agent)
            const Pill(label: 'Agent', tone: Tone.info),
          Text(
            timeLabel(message.createdAt),
            style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
        ],
      ),
      if (question != null)
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Text(
            'Frage von @${job?.agentHandle ?? message.authorName ?? 'Agent'}',
            style: TextStyle(
              color: colors.warning.foreground,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
      if (message.body.isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: MentionText(
            message.body,
            style: muted
                ? textTheme.bodyMedium?.copyWith(
                    color: colors.mutedForeground,
                    fontStyle: message.kind == ChatMessageKind.system
                        ? FontStyle.italic
                        : null,
                  )
                : textTheme.bodyLarge?.copyWith(height: 1.4),
          ),
        ),
      for (final image in message.attachments)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: imageLoader == null
              ? Text(image.fileName)
              : ChatImage(attachment: image, loader: imageLoader!),
        ),
      if (planId != null)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child:
              planBuilder?.call(planId) ??
              Text(
                'Plan des Koordinators',
                style: TextStyle(color: colors.mutedForeground),
              ),
        ),
      if (question != null)
        Padding(
          padding: const EdgeInsets.only(top: 4),
          child: Text(
            switch (question.status) {
              QuestionStatus.pending =>
                'Wartet auf Antwort: im Thread antworten',
              QuestionStatus.answered => 'Beantwortet',
              QuestionStatus.closed => 'Ohne Antwort beendet',
            },
            style: textTheme.bodySmall?.copyWith(
              color: question.status == QuestionStatus.pending
                  ? colors.warning.foreground
                  : colors.mutedForeground,
              fontWeight: question.status == QuestionStatus.pending
                  ? FontWeight.w600
                  : null,
            ),
          ),
        ),
      if (jobId != null && showJobCard) ...[
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: JobCard(
            job: job,
            now: now,
            onTap: onOpenJob == null ? null : () => onOpenJob!(jobId),
          ),
        ),
        if (previews.isNotEmpty && imageLoader != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: _Previews(
              images: previews,
              loader: imageLoader!,
              onTap: onOpenJob == null ? null : () => onOpenJob!(jobId),
            ),
          ),
      ],
    ];

    Widget body = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: content,
    );
    if (question != null) {
      body = Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: colors.warning.background,
          borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
        ),
        child: body,
      );
    }

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Avatar(name: _authorLabel),
          const SizedBox(width: 12),
          Expanded(child: body),
        ],
      ),
    );
  }
}

/// Kompakte Karte eines Auftrags: Status, «#142 Titel», Agent und Laufzeit, «Öffnen ›».
class JobCard extends StatelessWidget {
  const JobCard({required this.job, this.onTap, this.now, super.key});

  final Job? job;
  final VoidCallback? onTap;
  final DateTime? now;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final current = job;
    final duration = current == null
        ? null
        : jobDuration(current, now ?? DateTime.now().toUtc());
    return OrcaCard(
      key: const Key('job-card'),
      onTap: onTap,
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (current != null) ...[
            Pill(
              label: jobStatusLabel(current.status),
              tone: jobStatusTone(current.status),
            ),
            const SizedBox(height: 8),
          ],
          Text(
            current == null
                ? 'Auftrag'
                : '#${current.number} ${jobTitle(current)}',
            style: textTheme.titleSmall,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
          ),
          const SizedBox(height: 6),
          Row(
            children: [
              if (current != null)
                Expanded(
                  child: Text(
                    '@${current.agentHandle}${duration == null ? '' : ' · $duration'}',
                    style: textTheme.bodySmall?.copyWith(
                      color: colors.mutedForeground,
                    ),
                    overflow: TextOverflow.ellipsis,
                  ),
                )
              else
                const Spacer(),
              Text(
                'Öffnen ›',
                style: textTheme.bodySmall?.copyWith(
                  color: colors.primary,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// Vorschau der Bilder eines Job-Threads an der Karte (höchstens vier, dann «+n»).
class _Previews extends StatelessWidget {
  const _Previews({required this.images, required this.loader, this.onTap});

  static const int _max = 4;

  final List<ChatAttachment> images;
  final ImageLoader loader;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final shown = images.length > _max
        ? images.sublist(images.length - _max)
        : images;
    return Row(
      children: [
        for (final image in shown)
          Padding(
            padding: const EdgeInsets.only(right: 6),
            child: SizedBox(
              width: 64,
              height: 64,
              child: ChatImage(
                attachment: image,
                loader: loader,
                maxHeight: 64,
                fit: BoxFit.cover,
                onTap: onTap,
              ),
            ),
          ),
        if (images.length > _max)
          Text(
            '+${images.length - _max}',
            style: TextStyle(
              color: colors.mutedForeground,
              fontWeight: FontWeight.w600,
            ),
          ),
      ],
    );
  }
}
