import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
import 'package:orca_mobile/src/chat/review_actions.dart';
import 'package:orca_mobile/src/ui/chain_limit_notice.dart';
import 'package:orca_mobile/src/ui/chat_image.dart';
import 'package:orca_mobile/src/ui/image_gallery.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/knowledge_hint_card.dart';
import 'package:orca_mobile/src/ui/question_card.dart';
import 'package:orca_mobile/src/ui/rich_body.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';
import 'package:orca_mobile/src/ui/work_steps.dart';

/// A message in the chat, like in the web app (FR-CHAT-02): avatar, name, time and text with @mentions; agents are
/// marked. Images, the coordinator's plan and the card of a task appear below the text.
class MessageTile extends StatelessWidget {
  const MessageTile({
    required this.message,
    this.job,
    this.onOpenJob,
    this.planBuilder,
    this.imageLoader,
    this.thumbnailLoader,
    this.previewLoader,
    this.fileLoader,
    this.filePreviewLoader,
    this.previews = const <ChatAttachment>[],
    this.showJobCard = true,
    this.questionActions,
    this.reviewActions,
    this.chainActions,
    this.hintActions,
    this.onOpenKnowledgeEntry,
    this.now,
    this.steps = const <Job>[],
    this.showWork = false,
    this.highlighted = false,
    this.cardOnly = false,
    this.onLongPress,
    super.key,
  });

  /// Only the job card, without avatar, name and text: a task's root right below the request that started it would
  /// only repeat that request.
  final bool cardOnly;

  /// Loads a smaller version of message images (the full image opens on tap); without it [imageLoader] is used.
  final ImageLoader? thumbnailLoader;

  /// Loads small versions for the previews on a card.
  final ImageLoader? previewLoader;

  final ChatMessage message;

  /// Long press on the message (menu with "Save as knowledge"); also offered in the menu of a text selection.
  /// `null` = none (read-only project).
  final VoidCallback? onLongPress;

  /// Steps of the work this card stands for (its sub-tasks), shown below the card in the main chat.
  final List<Job> steps;

  /// This card stands for a work (its root in the main chat): it shows [steps] and a plan waiting for approval.
  final bool showWork;

  /// Marks the message in focus (a sub-task's root in its work's thread).
  final bool highlighted;

  /// The job of the message if known (for status and title of the card).
  final Job? job;

  /// Opens the thread of the job with this ID.
  final void Function(String jobId)? onOpenJob;

  /// Builds the plan card; without it only a notice appears.
  final Widget Function(String planId)? planBuilder;

  /// Loads images; without it the message shows only the file names.
  final ImageLoader? imageLoader;

  /// Loads images from Files (files of a message); without it they appear as a file.
  final ImageLoader? fileLoader;

  /// Loads smaller versions of images from Files (review cards); without it [fileLoader] is used.
  final SizedImageLoader? filePreviewLoader;

  /// Images from the job's thread as a preview on the card (in the main channel).
  final List<ChatAttachment> previews;

  /// Show the job card; it is omitted in the thread of the same job.
  final bool showJobCard;

  /// Answers questions via their card; without it the card only shows the state.
  final QuestionActions? questionActions;

  /// Reviews submitted images via their card; `null` in a read-only project.
  final ReviewActions? reviewActions;

  /// Loop protection decisions on the job card; `null` in a read-only project.
  final ChainActions? chainActions;

  /// Answers "Related knowledge" cards of the kind `ask`; `null` in a read-only project (the card only shows).
  final KnowledgeHintActions? hintActions;

  /// Opens an entry named by a "Related knowledge" card.
  final ValueChanged<KnowledgeHintEntry>? onOpenKnowledgeEntry;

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
    final hint = message.knowledgeHint;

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
            // The copy in the main chat names its task, like the web app.
            [
              l10n.questionFrom(
                job?.agentHandle ?? message.authorName ?? l10n.authorAgent,
              ),
              if (question.mirror && job != null)
                '#${job!.number} ${jobTitle(job!)}',
            ].join(' · '),
            style: TextStyle(
              color: colors.warning.foreground,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
      if (message.body.isNotEmpty && hint == null)
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: RichBody(
            message.body,
            extraAction: onLongPress == null
                ? null
                : (label: l10n.knowledgeSaveAs, onPressed: onLongPress!),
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
              : Align(
                  alignment: Alignment.centerLeft,
                  child: ConstrainedBox(
                    // A preview: the full image opens on tap.
                    constraints: const BoxConstraints(maxWidth: 260),
                    child: ChatImage(
                      imageId: image.id,
                      fileName: image.fileName,
                      loader: imageLoader!,
                      previewLoader: thumbnailLoader,
                      maxHeight: 200,
                    ),
                  ),
                ),
        ),
      if (message.files.isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: _Files(files: message.files, loader: fileLoader),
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
      if (hint != null)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: KnowledgeHintCard(
            hint: hint,
            actions: hintActions,
            onOpenEntry: onOpenKnowledgeEntry,
          ),
        ),
      if (question != null)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: QuestionCard(
            question: question,
            actions: questionActions,
            reviewActions: reviewActions,
            fileLoader: fileLoader,
            filePreviewLoader: filePreviewLoader,
            threadLabel: job == null
                ? null
                : AppLocalizations.of(context).threadOfTask(job!.number),
            onOpenThread: question.mirror && jobId != null && onOpenJob != null
                ? () => onOpenJob!(jobId)
                : null,
          ),
        ),
      if (jobId != null && showJobCard && question?.mirror != true) ...[
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: JobCard(
            job: job,
            now: now,
            chainActions: chainActions,
            onTap: onOpenJob == null ? null : () => onOpenJob!(jobId),
          ),
        ),
        if (showWork && job != null)
          WorkSteps(
            work: job!,
            steps: steps,
            onOpen: onOpenJob,
            // The coordinator's own plan message shows its plan already.
            planBuilder: job!.plan?.id == planId ? null : planBuilder,
          ),
        if (previews.isNotEmpty && imageLoader != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: _Previews(
              images: previews,
              loader: imageLoader!,
              previewLoader: previewLoader,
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

    if (cardOnly && jobId != null) {
      // Indented like the text of the message above (avatar 32 + gap 12).
      return Container(
        key: highlighted ? const Key('focused-message') : null,
        color: highlighted ? colors.info.background : null,
        padding: const EdgeInsets.fromLTRB(60, 0, 16, 8),
        child: JobCard(
          key: const Key('attached-job-card'),
          job: job,
          now: now,
          chainActions: chainActions,
          onTap: onOpenJob == null ? null : () => onOpenJob!(jobId),
        ),
      );
    }
    final tile = Container(
      key: highlighted ? const Key('focused-message') : null,
      color: highlighted ? colors.info.background : null,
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
    final longPress = onLongPress;
    if (longPress == null || message.body.trim().isEmpty) {
      return tile;
    }
    return GestureDetector(
      key: Key('message-${message.id}'),
      behavior: HitTestBehavior.translucent,
      onLongPress: longPress,
      child: tile,
    );
  }
}

/// Compact card of a task like in the web app: status, "#142 title", agent and duration, "Open ›", below that
/// where the work stands and the agent's newest reply.
class JobCard extends StatelessWidget {
  const JobCard({
    required this.job,
    this.onTap,
    this.now,
    this.chainActions,
    super.key,
  });

  final Job? job;

  /// `null`: no buttons on the loop protection notice (read-only project).
  final ChainActions? chainActions;
  final VoidCallback? onTap;
  final DateTime? now;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final current = job;
    final at = now ?? DateTime.now().toUtc();
    final duration = current == null ? null : jobDuration(l10n, current, at);
    final status = current == null ? null : jobStatusDisplay(l10n, current);
    final progress = current == null
        ? null
        : jobProgressText(l10n, current, at);
    final login = current?.waitingForLogin;
    final reply = current?.latestReply;
    final small = textTheme.bodySmall?.copyWith(color: colors.mutedForeground);
    return OrcaCard(
      key: const Key('job-card'),
      onTap: onTap,
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (status != null) ...[
            Pill(label: status.label, tone: status.tone),
            const SizedBox(height: 8),
          ],
          Text(
            current == null
                ? l10n.taskTitle
                : '${jobNumberLabel(l10n, current)} ${jobTitle(current)}',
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
                    style: small,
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
          if (progress != null) ...[
            const SizedBox(height: 8),
            Row(
              key: const Key('job-progress'),
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: const EdgeInsets.only(top: 5, right: 8),
                  child: StatusDot(color: colors.dotBusy),
                ),
                Expanded(
                  child: Text(
                    progress,
                    style: small,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ],
            ),
          ],
          if (login != null) ...[
            const SizedBox(height: 8),
            Text(
              l10n.loginSignedOutOnHost(login.provider.label, login.hostName),
              style: textTheme.bodySmall?.copyWith(
                color: colors.warning.foreground,
                fontWeight: FontWeight.w600,
              ),
            ),
          ],
          if (current != null && current.chainHeld)
            ChainLimitNotice(job: current, actions: chainActions),
          if (reply != null && current != null) ...[
            const SizedBox(height: 10),
            Container(
              key: const Key('job-latest-reply'),
              width: double.infinity,
              padding: const EdgeInsets.fromLTRB(10, 8, 10, 8),
              decoration: BoxDecoration(
                color: colors.muted,
                borderRadius: BorderRadius.circular(8),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    current.agentName,
                    style: textTheme.bodySmall?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 2),
                  RichBody(
                    reply.body,
                    maxLines: 6,
                    style: textTheme.bodyMedium?.copyWith(height: 1.35),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Files of a message: images large (loaded from Files), other files as a chip with name and size.
class _Files extends StatelessWidget {
  const _Files({required this.files, required this.loader});

  final List<ChatFile> files;
  final ImageLoader? loader;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final load = loader;
    final images = [
      for (final file in files)
        if (file.isPreviewImage && load != null) file,
    ];
    final others = [
      for (final file in files)
        if (!images.contains(file)) file,
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final image in images)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: ChatImage(
              imageId: image.fileId!,
              fileName: image.fileName,
              loader: load!,
            ),
          ),
        if (others.isNotEmpty)
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final file in others)
                Container(
                  key: const Key('file-chip'),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 6,
                  ),
                  decoration: BoxDecoration(
                    color: colors.card,
                    border: Border.all(color: colors.border),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        Icons.description_outlined,
                        size: 16,
                        color: colors.mutedForeground,
                      ),
                      const SizedBox(width: 6),
                      ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 200),
                        child: Text(
                          file.fileName,
                          overflow: TextOverflow.ellipsis,
                          style: textTheme.bodySmall?.copyWith(
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Text(
                        fileSizeLabel(file.sizeBytes),
                        style: textTheme.bodySmall?.copyWith(
                          color: colors.mutedForeground,
                        ),
                      ),
                    ],
                  ),
                ),
            ],
          ),
      ],
    );
  }
}

/// File size for humans: "812 B", "14 KB", "2.3 MB".
String fileSizeLabel(int bytes) {
  if (bytes < 1024) {
    return '$bytes B';
  }
  if (bytes < 1024 * 1024) {
    return '${(bytes / 1024).round()} KB';
  }
  return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
}

/// Preview of the images of a job thread on the card (the newest four, then "+n"). A tap opens the image right away
/// in the full-screen view, where all images of the job can be browsed.
class _Previews extends StatelessWidget {
  const _Previews({
    required this.images,
    required this.loader,
    this.previewLoader,
  });

  static const int _max = 4;

  final List<ChatAttachment> images;
  final ImageLoader loader;
  final ImageLoader? previewLoader;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final start = images.length > _max ? images.length - _max : 0;
    final gallery = [
      for (final image in images)
        GalleryImage(
          id: image.id,
          name: image.fileName,
          loader: loader,
          mimeType: image.mimeType.wire,
        ),
    ];
    return ImageGallery(
      images: gallery,
      child: Row(
        children: [
          for (final image in images.sublist(start))
            Padding(
              padding: const EdgeInsets.only(right: 6),
              child: SizedBox(
                key: const Key('job-preview'),
                width: 64,
                height: 64,
                child: ChatImage(
                  imageId: image.id,
                  fileName: image.fileName,
                  loader: loader,
                  previewLoader: previewLoader,
                  maxHeight: 64,
                  fit: BoxFit.cover,
                ),
              ),
            ),
          if (start > 0)
            Material(
              color: colors.muted,
              borderRadius: BorderRadius.circular(OrcaSizes.radius),
              child: InkWell(
                key: const Key('job-previews-more'),
                borderRadius: BorderRadius.circular(OrcaSizes.radius),
                onTap: () => unawaited(openImageGallery(context, gallery, 0)),
                child: SizedBox(
                  width: 64,
                  height: 64,
                  child: Center(
                    child: Text(
                      '+$start',
                      style: TextStyle(
                        color: colors.mutedForeground,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
