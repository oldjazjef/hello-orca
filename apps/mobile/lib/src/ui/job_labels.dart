import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Texte und Farben für Jobs, Change Sets und Pläne (wie `job-labels.ts` der Webapp).
String jobStatusLabel(JobStatus status) => switch (status) {
  JobStatus.queued => 'In der Warteschlange',
  JobStatus.assigned => 'Zugewiesen',
  JobStatus.running => 'Läuft',
  JobStatus.waitingForInput => 'Wartet auf Antwort',
  JobStatus.succeeded => 'Erfolgreich',
  JobStatus.failed => 'Fehlgeschlagen',
  JobStatus.cancelled => 'Abgebrochen',
};

Tone jobStatusTone(JobStatus status) => switch (status) {
  JobStatus.queued || JobStatus.cancelled => Tone.neutral,
  JobStatus.assigned || JobStatus.running => Tone.warning,
  JobStatus.waitingForInput => Tone.purple,
  JobStatus.succeeded => Tone.success,
  JobStatus.failed => Tone.danger,
};

final RegExp _leadingMentions = RegExp(r'^(\s*@[a-zA-Z0-9-]+)+\s*');

/// Kurzer Titel eines Jobs: die erste Zeile des Auftrags ohne führende @mentions, höchstens 70 Zeichen.
String jobTitle(Job job) {
  final line = job.instruction
      .split('\n')
      .first
      .replaceFirst(_leadingMentions, '')
      .trim();
  final text = line.isEmpty ? job.instruction.trim() : line;
  return text.length > 70 ? '${text.substring(0, 69)}…' : text;
}

/// Laufzeit als «4 Min.» oder «1 Std. 5 Min.»; `null`, solange der Job nicht gestartet ist.
String? jobDuration(Job job, DateTime now) {
  final started = job.startedAt;
  if (started == null) {
    return null;
  }
  final end = job.finishedAt ?? now;
  final minutes = end.difference(started).inMinutes;
  if (minutes < 1) {
    return '< 1 Min.';
  }
  if (minutes < 60) {
    return '$minutes Min.';
  }
  final rest = minutes % 60;
  final hours = minutes ~/ 60;
  return rest == 0 ? '$hours Std.' : '$hours Std. $rest Min.';
}

String changeSetLabel(ChangeSetStatus status) => switch (status) {
  ChangeSetStatus.open => 'Wartet auf Freigabe',
  ChangeSetStatus.approved => 'Freigegeben',
  ChangeSetStatus.merging => 'Wird gemergt',
  ChangeSetStatus.merged => 'Gemergt',
  ChangeSetStatus.partiallyMerged => 'Teilweise gemergt',
  ChangeSetStatus.conflict => 'Konflikt',
  ChangeSetStatus.failed => 'Merge fehlgeschlagen',
  ChangeSetStatus.closed => 'Geschlossen',
};

Tone changeSetTone(ChangeSetStatus status) => switch (status) {
  ChangeSetStatus.open => Tone.purple,
  ChangeSetStatus.approved || ChangeSetStatus.merging => Tone.warning,
  ChangeSetStatus.merged => Tone.success,
  ChangeSetStatus.partiallyMerged ||
  ChangeSetStatus.conflict ||
  ChangeSetStatus.failed => Tone.danger,
  ChangeSetStatus.closed => Tone.neutral,
};

/// Zeile eines Repositories im Change Set: Commits und ob gepusht.
String repositoryNote(JobRepository repository) {
  if (repository.commitCount == 0) {
    return repository.error == null ? 'keine Änderungen' : '';
  }
  final commits = repository.commitCount == 1
      ? '1 Commit'
      : '${repository.commitCount} Commits';
  return repository.pushed ? commits : '$commits, nicht gepusht';
}

String planStatusLabel(PlanStatus status) => switch (status) {
  PlanStatus.proposed => 'Wartet auf Freigabe',
  PlanStatus.approved => 'Freigegeben',
  PlanStatus.rejected => 'Abgelehnt',
  PlanStatus.executing => 'Läuft',
  PlanStatus.done => 'Abgeschlossen',
  PlanStatus.failed => 'Fehlgeschlagen',
};

Tone planStatusTone(PlanStatus status) => switch (status) {
  PlanStatus.proposed => Tone.purple,
  PlanStatus.approved || PlanStatus.executing => Tone.warning,
  PlanStatus.done => Tone.success,
  PlanStatus.rejected => Tone.neutral,
  PlanStatus.failed => Tone.danger,
};

/// Stand einer Teilaufgabe im Plan.
String planTaskStatus(PlanTaskView task) {
  final status = task.jobStatus;
  if (status == null) {
    return 'Noch nicht gestartet';
  }
  final number = task.jobNumber == null ? '' : '#${task.jobNumber} · ';
  return '$number${jobStatusLabel(status)}';
}
