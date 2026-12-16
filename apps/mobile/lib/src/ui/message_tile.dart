import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/ui/chat_image.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// A message in the chat, like in the web app (FR-CHAT-02): avatar, name, time and text with @mentions; agents are
/// marked. Images, the coordinator's plan and the card of a task appear below the text.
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

  /// The job of the message if known (for status and title of the card).
  final Job? job;

  /// Opens the thread of the job with this ID.
  final void Function(String jobId)? onOpenJob;

  /// Builds the plan card; without it only a notice appears.
  final Widget Function(String planId)? planBuilder;

  /// Loads images; without it the message shows only the file names.
  final ImageLoader? imageLoader;

  /// Images from the job's thread as a preview on the card (in the main channel).
  final List<ChatAttachment> previews;

  /// Show the job card; it is omitted in the thread of the same job.
  final bool showJobCard;

  /// Current time for durations (tests); otherwise now.
  final DateTime? now;

  String _authorLabel(AppLocalizations l10n) => switch (message.kind) {
    ChatMessageKind.human => message.authorName ?? l10n.authorUnknown,
    ChatMessageKind.agent => message.authorName ?? l10n.authorAgent,
    ChatMessageKind.jobStatus => l10n.authorTask,
    ChatMessageKind.system => l10n.authorSystem,
  };

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final authorLabel = _authorLabel(l10n);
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
            authorLabel,
            style: textTheme.titleSmall?.copyWith(
              color: muted ? colors.mutedForeground : null,
            ),
          ),
          if (message.kind == ChatMessageKind.agent)
            Pill(label: l10n.agentBadge, tone: Tone.info),
          Text(
            timeLabel(message.createdAt, l10n.localeName),
            style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
        ],
      ),
      if (question != null)
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Text(
            l10n.questionFrom(
              job?.agentHandle ?? message.authorName ?? l10n.authorAgent,
            ),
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
                l10n.coordinatorPlan,
                style: TextStyle(color: colors.mutedForeground),
              ),
        ),
      if (question != null)
        Padding(
          padding: const EdgeInsets.only(top: 4),
          child: Text(
            switch (question.status) {
              QuestionStatus.pending => l10n.questionPending,
              QuestionStatus.answered => l10n.questionAnswered,
              QuestionStatus.closed => l10n.questionClosed,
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
          Avatar(name: authorLabel),
          const SizedBox(width: 12),
          Expanded(child: body),
        ],
      ),
    );
  }
}

/// Compact card of a task: status, “#142 title”, agent and duration, “Open ›”.
class JobCard extends StatelessWidget {
  const JobCard({required this.job, this.onTap, this.now, super.key});

  final Job? job;
  final VoidCallback? onTap;
  final DateTime? now;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final current = job;
    final duration = current == null
        ? null
        : jobDuration(l10n, current, now ?? DateTime.now().toUtc());
    return OrcaCard(
      key: const Key('job-card'),
      onTap: onTap,
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (current != null) ...[
            Pill(
              label: jobStatusLabel(l10n, current.status),
              tone: jobStatusTone(current.status),
            ),
            const SizedBox(height: 8),
          ],
          Text(
            current == null
                ? l10n.taskTitle
                : l10n.taskHeadline(current.number, jobTitle(current)),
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
                l10n.openTask,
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

/// Preview of the images of a job thread on the card (at most four, then “+n”).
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
