import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';

/// Eine Nachricht im Chat. Die Darstellung richtet sich nach dem Typ (FR-CHAT-02): Mensch, Agent, Job-Status, System.
class MessageTile extends StatelessWidget {
  const MessageTile({
    required this.message,
    this.onOpenJob,
    this.onOpenPlan,
    super.key,
  });

  final ChatMessage message;

  /// Öffnet den Job-Thread, wenn die Nachricht zu einem Job gehört.
  final void Function(String jobId)? onOpenJob;

  /// Öffnet den Plan, wenn die Nachricht einen Koordinator-Plan zeigt.
  final void Function(String planId)? onOpenPlan;

  @override
  Widget build(BuildContext context) {
    return switch (message.kind) {
      ChatMessageKind.human => _HumanBubble(
        message: message,
        onOpenPlan: onOpenPlan,
      ),
      ChatMessageKind.agent => _AgentBubble(
        message: message,
        onOpenPlan: onOpenPlan,
      ),
      ChatMessageKind.jobStatus => _JobStatusCard(
        message: message,
        onOpenJob: onOpenJob,
      ),
      ChatMessageKind.system => _SystemLine(message: message),
    };
  }
}

class _HumanBubble extends StatelessWidget {
  const _HumanBubble({required this.message, this.onOpenPlan});

  final ChatMessage message;
  final void Function(String planId)? onOpenPlan;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Align(
      alignment: Alignment.centerRight,
      child: Container(
        margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
        padding: const EdgeInsets.all(12),
        constraints: const BoxConstraints(maxWidth: 520),
        decoration: BoxDecoration(
          color: scheme.primaryContainer,
          borderRadius: BorderRadius.circular(12),
        ),
        child: _Body(
          name: message.authorName ?? 'Unbekannt',
          message: message,
          onOpenPlan: onOpenPlan,
        ),
      ),
    );
  }
}

class _AgentBubble extends StatelessWidget {
  const _AgentBubble({required this.message, this.onOpenPlan});

  final ChatMessage message;
  final void Function(String planId)? onOpenPlan;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Align(
      alignment: Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
        padding: const EdgeInsets.all(12),
        constraints: const BoxConstraints(maxWidth: 520),
        decoration: BoxDecoration(
          color: scheme.surfaceContainerHighest,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: scheme.outlineVariant),
        ),
        child: _Body(
          name: '${message.authorName ?? 'Agent'} (Agent)',
          message: message,
          onOpenPlan: onOpenPlan,
        ),
      ),
    );
  }
}

/// Inhalt einer Benutzer- oder Agent-Nachricht: Name, Text, Frage-Status und Plan-Knopf.
class _Body extends StatelessWidget {
  const _Body({required this.name, required this.message, this.onOpenPlan});

  final String name;
  final ChatMessage message;
  final void Function(String planId)? onOpenPlan;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final question = message.question;
    final planId = message.planId;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(name, style: theme.textTheme.labelMedium),
        const SizedBox(height: 4),
        SelectableText(message.body),
        if (question != null) ...[
          const SizedBox(height: 6),
          Text(switch (question.status) {
            QuestionStatus.pending => 'Offene Frage: Antwort im Thread senden',
            QuestionStatus.answered => 'Frage beantwortet',
            QuestionStatus.closed => 'Frage ohne Antwort geschlossen',
          }, style: theme.textTheme.labelSmall),
        ],
        if (planId != null && onOpenPlan != null)
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              onPressed: () => onOpenPlan!(planId),
              icon: const Icon(Icons.assignment_outlined),
              label: const Text('Plan ansehen'),
            ),
          ),
      ],
    );
  }
}

class _JobStatusCard extends StatelessWidget {
  const _JobStatusCard({required this.message, this.onOpenJob});

  final ChatMessage message;
  final void Function(String jobId)? onOpenJob;

  @override
  Widget build(BuildContext context) {
    final jobId = message.jobId;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
      child: Card.outlined(
        child: ListTile(
          leading: const Icon(Icons.play_circle_outline),
          title: Text(message.body),
          trailing: jobId == null ? null : const Icon(Icons.chevron_right),
          onTap: jobId == null || onOpenJob == null
              ? null
              : () => onOpenJob!(jobId),
        ),
      ),
    );
  }
}

class _SystemLine extends StatelessWidget {
  const _SystemLine({required this.message});

  final ChatMessage message;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      child: Text(
        message.body,
        textAlign: TextAlign.center,
        style: Theme.of(context).textTheme.bodySmall
            ?.copyWith(fontStyle: FontStyle.italic),
      ),
    );
  }
}
